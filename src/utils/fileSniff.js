// Upload validation by CONTENT, not by what the client claims.
//
// The browser/app sends a `Content-Type` and a filename — both are attacker
// controlled. We read the first bytes ("magic numbers") to learn what the file
// really is, refuse anything not on the route's allow-list (HTML, SVG, scripts,
// executables are never accepted), overwrite the mimetype with the detected one
// and clean the filename (no paths, no control chars, no double extensions).
const path = require('path');

const KINDS = {
  image: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic'],
  pdf: ['application/pdf'],
  video: ['video/mp4', 'video/quicktime', 'video/webm'],
  office: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/msword', // legacy .doc / .xls (OLE container)
  ],
  text: ['text/plain', 'text/csv'],
};

const startsWith = (b, sig, off = 0) => b.length >= off + sig.length && sig.every((v, i) => b[off + i] === v);

function detect(buf, filename = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  const ext = path.extname(String(filename)).toLowerCase();
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', ext: '.jpg' };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', ext: '.png' };
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return { mime: 'image/gif', ext: '.gif' };
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && buf.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: 'application/pdf', ext: '.pdf' };
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) return { mime: 'video/webm', ext: '.webm' };
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (/^(heic|heix|mif1|msf1|hevc)/.test(brand)) return { mime: 'image/heic', ext: '.heic' };
    if (brand === 'qt  ') return { mime: 'video/quicktime', ext: '.mov' };
    return { mime: 'video/mp4', ext: '.mp4' };
  }
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) {
    // OOXML is a zip whose entries include word/ or xl/ parts.
    const head = buf.toString('latin1', 0, Math.min(buf.length, 64 * 1024));
    if (head.includes('word/')) return { mime: KINDS.office[0], ext: '.docx' };
    if (head.includes('xl/')) return { mime: KINDS.office[1], ext: '.xlsx' };
    if (ext === '.docx') return { mime: KINDS.office[0], ext: '.docx' };
    if (ext === '.xlsx') return { mime: KINDS.office[1], ext: '.xlsx' };
    return null; // any other zip (apk, jar…) is refused
  }
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return { mime: 'application/msword', ext: ext === '.xls' ? '.xls' : '.doc' };
  // Plain text / CSV: valid UTF-8, no NUL bytes, and not markup or script.
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.includes(0)) return null;
  const txt = sample.toString('utf8');
  if (txt.includes('�')) return null;
  if (/<\s*(script|html|svg|iframe|object|embed|body|\?xml)|<!doctype/i.test(txt)) return null;
  return ext === '.csv' ? { mime: 'text/csv', ext: '.csv' } : { mime: 'text/plain', ext: '.txt' };
}

function cleanName(name, ext) {
  let base = path.basename(String(name || 'file')).normalize('NFKC');
  base = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*‮]+/g, '_'); // control, path & bidi-override chars
  base = base.replace(/\.[^.]*$/, '').replace(/\./g, '_').trim().slice(0, 100) || 'file';
  return base + ext;
}

// Express middleware to run AFTER multer: validates req.file / req.files.
function uploadGuard(kinds) {
  const allowed = new Set(kinds.flatMap(k => KINDS[k] || []));
  return (req, res, next) => {
    const files = [].concat(req.file || [], Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat());
    for (const f of files) {
      const d = detect(f.buffer, f.originalname);
      if (!d || !allowed.has(d.mime)) {
        return res.status(415).json({ success: false, message: `"${cleanName(f.originalname, '')}" is not an allowed file type` });
      }
      f.mimetype = d.mime;
      f.originalname = cleanName(f.originalname, d.ext);
    }
    return next();
  };
}

module.exports = { detect, cleanName, uploadGuard, KINDS };
