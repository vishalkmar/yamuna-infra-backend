const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const M = require('../models/AdminAiModel');
const ai = require('../services/aiService');
const extract = require('../services/extractText');

// POST /api/admin/ai/sources/upload  (multipart: file + title)
exports.uploadSource = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('No file uploaded', 400);
  const { kind, text } = await extract.fromBuffer(req.file.buffer, req.file.originalname);
  if (!text || !text.trim()) throw new AppError('Could not extract any text from this file', 422);
  const r = await M.createFromFile({
    title: req.body.title || req.file.originalname,
    type: kind,
    filename: req.file.originalname,
    text,
    isActive: req.body.isActive !== 'false',
  });
  return success(res, { ...r, chars: text.length }, 'File imported & indexed', 201);
});

// ---------- Sources ----------
const vstore = require('../services/vectorStore');
exports.listSources = asyncHandler(async (req, res) => {
  const sources = await M.listSources();
  return success(res, { sources, llmReady: ai.llmReady(), embeddingsReady: ai.embeddingsReady(), pineconeReady: vstore.pineconeReady() });
});
exports.createSource = asyncHandler(async (req, res) => success(res, await M.createSource(req.body), 'Source added & indexed', 201));
exports.updateSource = asyncHandler(async (req, res) => {
  const ok = await M.updateSource(req.params.id, req.body);
  if (!ok) throw new AppError('Source not found', 404);
  return success(res, { id: Number(req.params.id) }, 'Source updated & reindexed');
});
exports.deleteSource = asyncHandler(async (req, res) => {
  const ok = await M.deleteSource(req.params.id);
  if (!ok) throw new AppError('Source not found', 404);
  return success(res, null, 'Source deleted');
});

// ---------- Health ----------
// GET /api/admin/ai/health — actually calls the provider so a retired model
// shows up as a red light here instead of as a silently dead chatbot.
exports.health = asyncHandler(async (req, res) => {
  const llm = await ai.health();
  const pinecone = { configured: vstore.pineconeReady(), ok: false, error: null };
  if (pinecone.configured) {
    try { await vstore.ensureIndex(); pinecone.ok = true; }
    catch (e) { pinecone.error = e.message; }
  }
  const healthy = llm.models.some(m => m.ok) && llm.embeddings.ok;
  return success(res, { healthy, llm, pinecone });
});

// ---------- Reindex ----------
exports.reindex = asyncHandler(async (req, res) => success(res, await M.reindexAll(), 'Knowledge base reindexed'));

// ---------- Test console ----------
// Optional `asUserId` lets an admin preview what a specific resident would get
// (their own payments/properties are included), e.g. "meri agli kist kab hai?".
exports.testChat = asyncHandler(async (req, res) => {
  const { message, asUserId } = req.body;
  const result = await M.answer(message, [], undefined, { userId: asUserId || null });
  return success(res, result);
});

module.exports = exports;

// GET /api/admin/ai/capabilities — what the bot can draw on besides the
// admin's own sources (built-in Braj guide topics + live data tools).
exports.capabilities = asyncHandler(async (req, res) => {
  const { GUIDE } = require('../services/vrindavanGuide');
  const { TOOLS } = require('../services/aiTools');
  const config = require('../config/env');
  return success(res, {
    guide: GUIDE.map(g => ({ id: g.id, title: g.title, text: g.text })),
    tools: TOOLS.map(t => ({ name: t.name, route: t.route, keywords: t.keywords })),
    models: { primary: config.llm.model, fallbacks: config.llm.fallbackModels, embeddings: config.embeddings.model, hedgeMs: config.llm.hedgeMs },
  });
});
