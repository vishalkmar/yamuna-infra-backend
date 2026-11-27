const express = require('express');
const { requireAuth } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const SiteModel = require('../models/SiteModel');
const ProjectSiteModel = require('../models/ProjectSiteModel');

const router = express.Router();

// GET /api/site/overview — the site(s) of the projects this resident owns a
// property in: { sites: [{ project, config, media, updates }] }. The legacy
// top-level { config, images, updates } mirrors the first site (or the old
// global overview) so older app builds keep working.
router.get('/overview', requireAuth, asyncHandler(async (req, res) => {
  const sites = await ProjectSiteModel.forUser(req.user.sub);
  if (!sites.length) {
    const g = await SiteModel.getOverview();
    return success(res, { ...g, sites: [] });
  }
  const s = sites[0];
  return success(res, {
    sites,
    config: { ...s.config, title: s.project.name },
    images: s.media.filter(m => m.type === 'image').map(m => ({ id: m.id, url: m.url, caption: m.caption })),
    updates: s.updates.map(u => ({ id: u.id, title: u.title, description: u.description, postedAt: u.postedAt, mediaUrl: u.media.find(m => m.type === 'image')?.url || u.mediaUrl || null })),
  });
}));

module.exports = router;
