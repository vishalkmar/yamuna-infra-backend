// Extracts plain text from uploaded knowledge files (PDF / DOCX / XLSX / CSV /
// TXT) and from URLs, for the RAG ingestion pipeline (Module A15 / Task 5).
const path = require('path');

function kindFromName(name = '') {
  const ext = path.extname(name).toLowerCase().replace('.', '');
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx' || ext === 'doc') return 'docx';
  if (ext === 'xlsx' || ext === 'xls') return 'excel';
  if (ext === 'csv') return 'csv';
  return 'text';
}

// Extract text from a PDF, supporting both pdf-parse v2 (PDFParse class) and
// the legacy v1 callable export.
async function extractPdf(buffer) {
  const mod = require('pdf-parse');
  if (mod && typeof mod.PDFParse === 'function') {
    const parser = new mod.PDFParse({ data: buffer });
    try {
      const data = await parser.getText();
      return (data.text || '').replace(/\n--\s*\d+ of \d+\s*--/g, '').trim();
    } finally {
      if (typeof parser.destroy === 'function') await parser.destroy();
    }
  }
  // v1 fallback: module itself is the parser function.
  const fn = typeof mod === 'function' ? mod : mod.default;
  const data = await fn(buffer);
  return (data.text || '').trim();
}

// Sum the uncompressed sizes in a zip's central directory (xlsx/docx are zips).
function assertZipSize(buf, max) {
  if (buf.readUInt32LE(0) !== 0x04034b50) return; // not a zip (legacy .xls)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw Object.assign(new Error('Damaged spreadsheet file'), { statusCode: 400 });
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let total = 0;
  for (let n = 0; n < entries && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const size = buf.readUInt32LE(p + 24);
    total += size === 0xffffffff ? Infinity : size;
    if (total > max) throw Object.assign(new Error('Spreadsheet is too large to import'), { statusCode: 413 });
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
}

async function fromBuffer(buffer, filename) {
  const kind = kindFromName(filename);
  if (kind === 'pdf') {
    return { kind, text: await extractPdf(buffer) };
  }
  if (kind === 'docx') {
    const mammoth = require('mammoth');
    const { value } = await mammoth.extractRawText({ buffer });
    return { kind, text: (value || '').trim() };
  }
  if (kind === 'excel' || kind === 'csv') {
    const XLSX = require('xlsx');
    // Zip-bomb guard: refuse spreadsheets that expand past 50 MB, and read a
    // bounded number of rows.
    if (kind === 'excel') assertZipSize(buffer, 50 * 1024 * 1024);
    const wb = XLSX.read(buffer, { type: 'buffer', sheetRows: 20000, cellFormula: false, cellHTML: false });
    // Render each sheet as a Markdown-ish table so the LLM keeps row/column
    // structure when answering from spreadsheets.
    const parts = wb.SheetNames.map(name => {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, blankrows: false, defval: '' });
      if (!rows.length) return `# ${name}\n(empty)`;
      const lines = rows.map(r => r.map(c => String(c).replace(/\s+/g, ' ').trim()).join(' | '));
      return `# ${name}\n${lines.join('\n')}`;
    });
    return { kind, text: parts.join('\n\n').trim() };
  }
  return { kind: 'text', text: buffer.toString('utf8').trim() };
}

// Remove <tag ...> ... </tag> blocks with indexOf (linear time, no regex).
function stripBlocks(html, tag) {
  const lower = html.toLowerCase();
  const open = `<${tag}`;
  const close = `</${tag}`;
  let out = '';
  let i = 0;
  for (;;) {
    const s = lower.indexOf(open, i);
    if (s === -1) { out += html.slice(i); break; }
    out += html.slice(i, s) + ' ';
    const e = lower.indexOf(close, s + open.length);
    if (e === -1) break; // unterminated block: drop the rest
    const gt = lower.indexOf('>', e);
    i = gt === -1 ? html.length : gt + 1;
  }
  return out;
}

// Fetch a URL and reduce the HTML to readable text.
async function fromUrl(url) {
  // SSRF-safe: public http(s) hosts only, pinned DNS, size/time capped.
  const res = await require('../utils/safeFetch').safeFetchText(url);
  if (res.status < 200 || res.status >= 300) throw new Error(`Could not fetch URL (${res.status})`);
  // Cap first, then strip with linear-time steps only: the old regexes were
  // quadratic, so a page full of "<" could freeze the whole API (ReDoS).
  const html = stripBlocks(stripBlocks(String(res.body).slice(0, 300 * 1024), 'script'), 'style');
  const text = html
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

module.exports = { fromBuffer, fromUrl, kindFromName };
