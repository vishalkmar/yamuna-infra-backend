const express = require('express');
const Joi = require('joi');
const validate = require('../../middleware/validate');
const { requireAdmin } = require('../../middleware/requireAdmin');
const ctrl = require('../../controllers/adminSiteController');

const router = express.Router();
const MUT = ['superadmin', 'manager'];

router.get('/overview', requireAdmin(), ctrl.getOverview);

router.put('/config', requireAdmin(MUT), validate({
  body: Joi.object({
    title: Joi.string().allow('', null).max(180),
    address: Joi.string().allow('', null).max(300),
    mapUrl: Joi.string().uri({ scheme: ['https', 'http'] }).allow('', null).max(600),
    progressPercent: Joi.number().integer().min(0).max(100),
    progressNote: Joi.string().allow('', null).max(500),
  }).min(1),
}), ctrl.setConfig);

router.post('/images', requireAdmin(MUT), validate({
  body: Joi.object({ url: Joi.string().uri({ scheme: ['https', 'http'] }).max(600).required(), caption: Joi.string().allow('', null).max(200) }),
}), ctrl.addImage);
router.delete('/images/:id', requireAdmin(MUT), ctrl.deleteImage);

router.post('/updates', requireAdmin(MUT), validate({
  body: Joi.object({
    title: Joi.string().min(2).max(200).required(),
    description: Joi.string().allow('', null).max(2000),
    mediaUrl: Joi.string().uri({ scheme: ['https', 'http'] }).allow('', null).max(600),
  }),
}), ctrl.addUpdate);
router.delete('/updates/:id', requireAdmin(MUT), ctrl.deleteUpdate);

// ---------------- per-project site overview ----------------
const ProjectSiteModel = require('../../models/ProjectSiteModel');
const events = require('../../services/customerEvents');
const AppError = require('../../utils/AppError');
const wrap = fn => (req, res, next) => fn(req, res).then(([data, message]) => res.json({ success: true, message: message || 'OK', data })).catch(next);
const mediaItem = Joi.object({ url: Joi.string().uri({ scheme: ['https', 'http'] }).max(800).required(), type: Joi.string().valid('image', 'video').allow(null, ''), caption: Joi.string().allow('', null).max(200), thumb: Joi.string().uri({ scheme: ['https', 'http'] }).allow('', null).max(800) });

router.get('/projects', requireAdmin(), wrap(async () => [await ProjectSiteModel.listProjects()]));
router.get('/project/:projectId', requireAdmin(), wrap(async req => {
  const s = await ProjectSiteModel.getSite(req.params.projectId);
  if (!s) throw new AppError('Project not found', 404);
  return [s];
}));
router.put('/project/:projectId', requireAdmin(MUT), validate({
  body: Joi.object({
    shortDesc: Joi.string().allow('', null).max(300), longDesc: Joi.string().allow('', null).max(10000),
    address: Joi.string().allow('', null).max(300), mapUrl: Joi.string().uri({ scheme: ['https', 'http'] }).allow('', null).max(600),
    progressPercent: Joi.number().integer().min(0).max(100), progressNote: Joi.string().allow('', null).max(500),
  }),
}), wrap(async req => [await ProjectSiteModel.saveSite(req.params.projectId, req.body), 'Site details saved']));
router.post('/project/:projectId/media', requireAdmin(MUT), validate({ body: Joi.object({ items: Joi.array().items(mediaItem).min(1).max(30).required() }) }), wrap(async req => {
  const r = await ProjectSiteModel.addMedia(req.params.projectId, req.body.items);
  const imgs = r.list.filter(m => m.type === 'image').length; const vids = r.list.length - imgs;
  events.siteUpdate({ kind: 'media', id: r.ids.join('-'), projectId: Number(req.params.projectId),
    title: [imgs && `${imgs} new photo${imgs > 1 ? 's' : ''}`, vids && `${vids} new video${vids > 1 ? 's' : ''}`].filter(Boolean).join(' & '), actor: req.admin?.name });
  return [await ProjectSiteModel.getSite(req.params.projectId), 'Media added'];
}));
router.delete('/media/:id', requireAdmin(MUT), wrap(async req => {
  if (!(await ProjectSiteModel.removeMedia(req.params.id))) throw new AppError('Not found', 404);
  return [null, 'Removed'];
}));
router.post('/project/:projectId/posts', requireAdmin(MUT), validate({
  body: Joi.object({ title: Joi.string().min(2).max(200).required(), description: Joi.string().allow('', null).max(5000), media: Joi.array().items(mediaItem).max(30).default([]) }),
}), wrap(async req => {
  const id = await ProjectSiteModel.addPost(req.params.projectId, req.body);
  events.siteUpdate({ kind: 'post', id, projectId: Number(req.params.projectId), title: req.body.title, description: req.body.description, actor: req.admin?.name });
  return [await ProjectSiteModel.getSite(req.params.projectId), 'Update posted'];
}));
router.delete('/posts/:id', requireAdmin(MUT), wrap(async req => {
  if (!(await ProjectSiteModel.removePost(req.params.id))) throw new AppError('Not found', 404);
  return [null, 'Removed'];
}));

module.exports = router;
