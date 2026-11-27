// Site Overview per project (property). A resident sees the sites of the
// projects their properties belong to (user_properties.project_name matches
// the Inventory project name). Each site has short/long descriptions, a media
// gallery (images + videos), map, progress, and posts (each with several
// images / videos).
const { pool } = require('../config/db');
const { ensureColumns } = require('../utils/ensureColumns');

let ready = null;
function ensure() {
  if (!ready) {
    ready = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS project_sites (
          project_id       BIGINT UNSIGNED NOT NULL,
          short_desc       VARCHAR(300)    NULL,
          long_desc        TEXT            NULL,
          address          VARCHAR(300)    NULL,
          map_url          VARCHAR(600)    NULL,
          progress_percent INT             NOT NULL DEFAULT 0,
          progress_note    VARCHAR(500)    NULL,
          updated_at       TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (project_id)
        ) ENGINE=InnoDB`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS project_site_media (
          id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          project_id BIGINT UNSIGNED NOT NULL,
          kind       VARCHAR(10)     NOT NULL DEFAULT 'image',
          url        VARCHAR(800)    NOT NULL,
          thumb_url  VARCHAR(800)    NULL,
          caption    VARCHAR(200)    NULL,
          sort_order INT             NOT NULL DEFAULT 0,
          created_at TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_psm_project (project_id, sort_order)
        ) ENGINE=InnoDB`);
      // Posts: the existing site_updates table gains a project + media list.
      await ensureColumns('site_updates', { project_id: 'BIGINT UNSIGNED NULL', media: 'TEXT NULL' });
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

// "youtube.com/watch?v=x" / "youtu.be/x" → id; else null
function youtubeId(url) {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,})/);
  return m ? m[1] : null;
}
function mediaKind(url, hint) {
  if (hint === 'video' || hint === 'image') return hint;
  if (youtubeId(url) || /\.(mp4|mov|m4v|webm|3gp)(\?|$)/i.test(url) || /\/video\/upload\//.test(url)) return 'video';
  return 'image';
}
// Cloudinary video → jpg poster; YouTube → hqdefault.
function thumbFor(url, kind) {
  if (kind !== 'video') return null;
  const yt = youtubeId(url);
  if (yt) return `https://img.youtube.com/vi/${yt}/hqdefault.jpg`;
  if (/res\.cloudinary\.com\/.+\/video\/upload\//.test(url)) return url.replace(/\.(mp4|mov|m4v|webm|3gp)(\?.*)?$/i, '.jpg').replace('/video/upload/', '/video/upload/so_1/');
  return null;
}
function normMedia(list) {
  return (Array.isArray(list) ? list : []).filter(m => m && m.url).slice(0, 30).map(m => {
    const kind = mediaKind(m.url, m.type || m.kind);
    return { type: kind, url: String(m.url).slice(0, 800), thumb: m.thumb || thumbFor(m.url, kind), caption: m.caption || null };
  });
}
function parseMedia(s, legacyUrl) {
  let list = [];
  try { list = s ? JSON.parse(s) : []; } catch (_) { list = []; }
  if (!list.length && legacyUrl) list = normMedia([{ url: legacyUrl }]);
  return list;
}

const ProjectSiteModel = {
  ensure,
  normMedia,

  // Inventory projects with a site summary + how many residents are linked.
  async listProjects() {
    await ensure();
    const [rows] = await pool.query(
      `SELECT p.id, p.name, p.city, p.location, p.status, p.image_url AS imageUrl,
              s.short_desc AS shortDesc, s.progress_percent AS progressPercent, s.updated_at AS siteUpdatedAt,
              (SELECT COUNT(*) FROM project_site_media m WHERE m.project_id = p.id) AS mediaCount,
              (SELECT COUNT(*) FROM site_updates u WHERE u.project_id = p.id) AS postCount,
              (SELECT COUNT(DISTINCT up.user_id) FROM user_properties up
                 WHERE LOWER(TRIM(up.project_name)) = LOWER(TRIM(p.name))) AS residentCount
       FROM agent_projects p LEFT JOIN project_sites s ON s.project_id = p.id
       ORDER BY p.sort_order ASC, p.name ASC`,
    );
    return rows;
  },

  async getSite(projectId) {
    await ensure();
    const [[p]] = await pool.query(
      `SELECT p.id, p.name, p.city, p.state, p.location, p.status, p.image_url AS imageUrl, p.description AS projectDescription,
              s.short_desc AS shortDesc, s.long_desc AS longDesc, s.address, s.map_url AS mapUrl,
              s.progress_percent AS progressPercent, s.progress_note AS progressNote, s.updated_at AS updatedAt
       FROM agent_projects p LEFT JOIN project_sites s ON s.project_id = p.id WHERE p.id = ?`, [projectId],
    );
    if (!p) return null;
    const [media] = await pool.query(
      `SELECT id, kind AS type, url, thumb_url AS thumb, caption, sort_order AS sortOrder
       FROM project_site_media WHERE project_id = ? ORDER BY sort_order ASC, id ASC`, [projectId],
    );
    const [ups] = await pool.query(
      `SELECT id, title, description, media_url AS mediaUrl, media, posted_at AS postedAt
       FROM site_updates WHERE project_id = ? ORDER BY posted_at DESC, id DESC LIMIT 100`, [projectId],
    );
    return {
      project: { id: p.id, name: p.name, city: p.city, state: p.state, location: p.location, status: p.status, imageUrl: p.imageUrl },
      config: {
        shortDesc: p.shortDesc || '', longDesc: p.longDesc || p.projectDescription || '', address: p.address || p.location || '',
        mapUrl: p.mapUrl || '', progressPercent: p.progressPercent || 0, progressNote: p.progressNote || '', updatedAt: p.updatedAt,
        title: p.name,
      },
      media,
      updates: ups.map(u => ({ id: u.id, title: u.title, description: u.description, postedAt: u.postedAt, media: parseMedia(u.media, u.mediaUrl), mediaUrl: u.mediaUrl })),
    };
  },

  async saveSite(projectId, d) {
    await ensure();
    await pool.query(
      `INSERT INTO project_sites (project_id, short_desc, long_desc, address, map_url, progress_percent, progress_note)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE short_desc = VALUES(short_desc), long_desc = VALUES(long_desc), address = VALUES(address),
         map_url = VALUES(map_url), progress_percent = VALUES(progress_percent), progress_note = VALUES(progress_note)`,
      [projectId, d.shortDesc || null, d.longDesc || null, d.address || null, d.mapUrl || null,
       Math.max(0, Math.min(100, Number(d.progressPercent) || 0)), d.progressNote || null],
    );
    return this.getSite(projectId);
  },

  async addMedia(projectId, items) {
    await ensure();
    const list = normMedia(items);
    const [[mx]] = await pool.query('SELECT COALESCE(MAX(sort_order),-1)+1 AS next FROM project_site_media WHERE project_id = ?', [projectId]);
    const ids = [];
    for (const [i, m] of list.entries()) {
      const [r] = await pool.query(
        'INSERT INTO project_site_media (project_id, kind, url, thumb_url, caption, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
        [projectId, m.type, m.url, m.thumb, m.caption, mx.next + i],
      );
      ids.push(r.insertId);
    }
    return { ids, list };
  },

  async removeMedia(id) {
    await ensure();
    const [r] = await pool.query('DELETE FROM project_site_media WHERE id = ?', [id]);
    return r.affectedRows > 0;
  },

  async addPost(projectId, d) {
    await ensure();
    const media = normMedia(d.media);
    const [r] = await pool.query(
      'INSERT INTO site_updates (project_id, title, description, media_url, media) VALUES (?, ?, ?, ?, ?)',
      [projectId, d.title, d.description || null, media.find(m => m.type === 'image')?.url || media[0]?.thumb || null, JSON.stringify(media)],
    );
    return r.insertId;
  },

  async removePost(id) {
    await ensure();
    const [r] = await pool.query('DELETE FROM site_updates WHERE id = ?', [id]);
    return r.affectedRows > 0;
  },

  async projectName(projectId) {
    const [[p]] = await pool.query('SELECT name FROM agent_projects WHERE id = ?', [projectId]);
    return p ? p.name : null;
  },

  // Residents whose properties belong to this project.
  async residentIds(projectId) {
    const [rows] = await pool.query(
      `SELECT DISTINCT up.user_id AS id FROM user_properties up
       JOIN agent_projects p ON LOWER(TRIM(p.name)) = LOWER(TRIM(up.project_name))
       JOIN users u ON u.id = up.user_id AND u.is_active = 1
       WHERE p.id = ?`, [projectId],
    );
    return rows.map(r => r.id);
  },

  // What a resident sees: one site per project they own a property in.
  async forUser(userId) {
    await ensure();
    const [rows] = await pool.query(
      `SELECT DISTINCT p.id FROM user_properties up
       JOIN agent_projects p ON LOWER(TRIM(p.name)) = LOWER(TRIM(up.project_name))
       WHERE up.user_id = ? ORDER BY p.id`, [userId],
    );
    const sites = [];
    for (const r of rows) { const s = await this.getSite(r.id); if (s) sites.push(s); }
    return sites;
  },
};

module.exports = ProjectSiteModel;
