const { pool } = require('../config/db');
const ai = require('../services/aiService');
const extract = require('../services/extractText');
const vstore = require('../services/vectorStore');

const AdminAiModel = {
  // ---------- Sources ----------
  async listSources() {
    const [rows] = await pool.query(
      `SELECT id, type, title, filename, content, is_active AS isActive,
              chunk_count AS chunkCount, char_count AS charCount, updated_at AS updatedAt
       FROM ai_knowledge_sources ORDER BY id ASC`,
    );
    // Trim long content in the list (full text still on the row for edit).
    return rows.map(r => ({ ...r, preview: (r.content || '').slice(0, 240) }));
  },

  async createSource(d) {
    let content = d.content || '';
    // For URL sources, fetch + extract the page text now.
    if (d.type === 'url' && d.content) {
      try { content = await extract.fromUrl(d.content.trim()); } catch (e) { content = `(${e.message}) ${d.content}`; }
    }
    const [r] = await pool.query(
      `INSERT INTO ai_knowledge_sources (type, title, filename, content, is_active, char_count) VALUES (?, ?, ?, ?, ?, ?)`,
      [d.type || 'text', d.title, d.filename || null, content, d.isActive ? 1 : 0, content.length],
    );
    await this.reindexSource(r.insertId);
    return { id: r.insertId };
  },

  // Create a source from an uploaded file's extracted text.
  async createFromFile({ title, type, filename, text, isActive = true }) {
    const [r] = await pool.query(
      `INSERT INTO ai_knowledge_sources (type, title, filename, content, is_active, char_count) VALUES (?, ?, ?, ?, ?, ?)`,
      [type || 'text', title, filename || null, text || '', isActive ? 1 : 0, (text || '').length],
    );
    await this.reindexSource(r.insertId);
    return { id: r.insertId };
  },

  async updateSource(id, d) {
    let content = d.content || '';
    if (d.type === 'url' && d.content) {
      try { content = await extract.fromUrl(d.content.trim()); } catch (e) { content = `(${e.message}) ${d.content}`; }
    }
    const [r] = await pool.query(
      `UPDATE ai_knowledge_sources SET type = ?, title = ?, content = ?, is_active = ?, char_count = ? WHERE id = ?`,
      [d.type || 'text', d.title, content, d.isActive ? 1 : 0, content.length, id],
    );
    if (r.affectedRows === 0) return false;
    await this.reindexSource(id);
    return true;
  },

  // Active instruction sources — always injected into the system prompt.
  async getInstructions() {
    const [rows] = await pool.query(
      `SELECT content FROM ai_knowledge_sources WHERE type = 'instruction' AND is_active = 1 ORDER BY id ASC`,
    );
    return rows.map(r => r.content).join('\n');
  },

  async deleteSource(id) {
    const [old] = await pool.query(`SELECT id FROM ai_chunks WHERE source_id = ?`, [id]);
    if (old.length && vstore.pineconeReady()) await vstore.deleteByIds(old.map(o => o.id));
    const [r] = await pool.query(`DELETE FROM ai_knowledge_sources WHERE id = ?`, [id]);
    return r.affectedRows > 0;
  },

  // ---------- Indexing ----------
  async reindexSource(id) {
    const [[src]] = await pool.query(`SELECT id, title, content FROM ai_knowledge_sources WHERE id = ? LIMIT 1`, [id]);
    if (!src) return { chunks: 0 };
    // Remove old chunks (and their Pinecone vectors) before re-chunking.
    const [old] = await pool.query(`SELECT id FROM ai_chunks WHERE source_id = ?`, [id]);
    await pool.query(`DELETE FROM ai_chunks WHERE source_id = ?`, [id]);
    if (old.length && vstore.pineconeReady()) await vstore.deleteByIds(old.map(o => o.id));

    const chunks = ai.chunkText(src.content);
    const vecs = await ai.embed(chunks, 'passage'); // null if embeddings unavailable
    const toUpsert = [];
    for (let i = 0; i < chunks.length; i++) {
      const [ins] = await pool.query(
        `INSERT INTO ai_chunks (source_id, chunk_index, text, embedding) VALUES (?, ?, ?, ?)`,
        [id, i, chunks[i], vecs ? JSON.stringify(vecs[i]) : null],
      );
      if (vecs && vstore.pineconeReady()) {
        toUpsert.push({ id: String(ins.insertId), values: vecs[i], metadata: { sourceId: id, sourceTitle: src.title || '', text: chunks[i] } });
      }
    }
    if (toUpsert.length) {
      try { await vstore.upsert(toUpsert); } catch (e) { console.warn(`[ai] pinecone upsert failed: ${e.message}`); /* keep DB cosine fallback */ }
    }
    await pool.query(
      `UPDATE ai_knowledge_sources SET chunk_count = ?, char_count = ? WHERE id = ?`,
      [chunks.length, String(src.content || '').length, id],
    );
    return { chunks: chunks.length, embedded: Boolean(vecs), pinecone: vstore.pineconeReady() && !!vecs };
  },

  async reindexAll() {
    const [rows] = await pool.query(`SELECT id FROM ai_knowledge_sources WHERE is_active = 1`);
    let total = 0;
    for (const r of rows) { const res = await this.reindexSource(r.id); total += res.chunks; }
    return { sources: rows.length, chunks: total };
  },

  // ---------- Retrieval ----------
  // Hybrid retrieval: vector similarity (Pinecone, else in-DB cosine) merged
  // with keyword overlap, de-duplicated, and topped up with the built-in
  // Vrindavan guide. Admin sources always rank above the built-in guide.
  // Returns [{ text, sourceTitle, score, via }].
  async retrieve(query, k = 5) {
    const guide = require('../services/vrindavanGuide');
    const [qVec] = (await ai.embed([query], 'query')) || [null];

    const [rows] = await pool.query(
      `SELECT c.id, c.text, c.embedding, c.source_id AS sourceId, s.title AS sourceTitle
       FROM ai_chunks c JOIN ai_knowledge_sources s ON s.id = c.source_id
       WHERE s.is_active = 1 AND s.type <> 'instruction'`,
    );
    const activeIds = new Set(rows.map(r => String(r.sourceId)));
    const merged = new Map(); // text → hit
    const add = (hit) => {
      const key = hit.text.slice(0, 160);
      const prev = merged.get(key);
      if (!prev || hit.score > prev.score) merged.set(key, { ...hit, via: prev ? `${prev.via}+${hit.via}` : hit.via });
    };

    // 1) Vector — Pinecone first, in-DB cosine as fallback.
    let vectorHits = [];
    if (qVec && vstore.pineconeReady()) {
      try {
        const matches = await vstore.query(qVec, k * 2);
        // Pinecone keeps vectors of deactivated sources; drop them here.
        vectorHits = matches.filter(m => !m.sourceId || activeIds.has(String(m.sourceId)));
      } catch (e) { /* fall back to DB */ }
    }
    if (qVec && !vectorHits.length) {
      vectorHits = rows
        .filter(r => r.embedding)
        .map(r => {
          let vec = null;
          try { vec = JSON.parse(r.embedding); } catch (_) { /* bad row */ }
          return { text: r.text, sourceTitle: r.sourceTitle, score: ai.cosineSim(qVec, vec) };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, k * 2);
    }
    // Cosine below ~0.2 is noise for these models; keep the context clean.
    vectorHits.filter(h => h.score >= 0.2).forEach(h => add({ text: h.text, sourceTitle: h.sourceTitle, score: h.score, via: 'vector' }));

    // 2) Keyword overlap (works with no embeddings at all, and catches exact
    //    names/numbers that embeddings blur). Normalised to 0..1.
    const words = [...new Set(String(query).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2))];
    if (words.length) {
      rows.map(r => {
        const t = r.text.toLowerCase();
        const hitCount = words.reduce((s, w) => s + (t.includes(w) ? 1 : 0), 0);
        return { text: r.text, sourceTitle: r.sourceTitle, score: hitCount / words.length };
      })
        .filter(r => r.score >= 0.34)
        .sort((a, b) => b.score - a.score)
        .slice(0, k)
        .forEach(h => add({ ...h, score: h.score * 0.9, via: 'keyword' }));
    }

    const admin = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, k);
    // 3) Built-in Braj guide fills the remaining slots.
    const builtin = guide.search(query, Math.max(1, Math.min(2, k - admin.length + 1)))
      .map(g => ({ text: g.text, sourceTitle: g.sourceTitle, score: g.score, via: 'guide' }));
    return [...admin, ...builtin];
  },

  // Full RAG answer for a question. Returns
  // { answer, sources, mode, model, ms, retrieved, live, personal }.
  // opts.userId: the signed-in resident (adds their own payment/property data).
  async answer(question, history = [], persona, opts = {}) {
    const tools = require('../services/aiTools');
    const residentCtx = require('../services/residentContext');

    // Short follow-ups ("aur kal?", "uska time?") retrieve poorly on their own;
    // borrow the previous user turn for retrieval only.
    const prevUser = [...history].reverse().find(m => m.role === 'user' && m.content !== question);
    const retrievalQuery = question.split(/\s+/).length < 6 && prevUser ? `${prevUser.content} ${question}` : question;

    const skills = require('../services/assistantSkills');
    const [ctx, instructions, live, personal, skill] = await Promise.all([
      this.retrieve(retrievalQuery, 5),
      this.getInstructions(),
      tools.gather(retrievalQuery), // live GET-API data matching the query
      opts.userId && residentCtx.wantsPersonal(retrievalQuery)
        ? residentCtx.build(opts.userId).catch(() => '')
        : Promise.resolve(''),
      // the resident's own data as in-chat cards + app how-to steps
      opts.userId ? skills.run(opts.userId, question, history).catch(() => null) : Promise.resolve(null),
    ]);
    const cards = skill ? skill.cards : [];
    const contextText = ctx.map((c, i) => `[${i + 1}] (${c.sourceTitle}) ${c.text}`).join('\n');
    const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

    // Default persona (ported from the app, which used to prompt the model
    // directly). Admin instructions from the knowledge base are layered on top.
    const intro = persona || [
      'You are the "Vrindavan Companion", the in-app assistant for residents of Shri Yamuna Infra,',
      'a premium residential community in Vrindavan (Braj), near Mathura, India. Many residents are senior citizens and devotees.',
      'You help with: temple darshan & aarti timings (Banke Bihari, Prem Mandir, ISKCON, Radha Raman and more), Braj festivals,',
      'parikrama and local places, darshan cabs/transport, home services (cleaning, cook, housekeeping, attendant),',
      'doctors & healthcare, wheelchair/mobility aids, wellness & puja services, food & satvik tiffin,',
      'clubhouse & amenity bookings, visitors, community events, rewards, and the resident\'s own property, payments, installments and documents.',
      'Tone: warm, respectful and devotional; you may greet with "Radhe Radhe 🙏" at the start of a conversation.',
      'If anyone mentions an emergency, chest pain, a fall or danger, FIRST tell them to press and hold the red SOS button in the app for 3 seconds, and give the emergency numbers if listed.',
    ].join(' ');

    const rules = [
      'RULES:',
      '- Reply in the same language AND script the user wrote in: Hindi in Devanagari → Devanagari; Hindi in English letters (Hinglish) → Hinglish in English letters; English → English.',
      '- Keep it short: 2-5 sentences, or a short bullet list for lists/timings. Bold key times, dates and amounts.',
      '- Prefer LIVE DATA, then RESIDENT DATA, then KNOWLEDGE, then the Vrindavan guide. If sources conflict, trust LIVE DATA.',
      '- Never invent prices, timings, phone numbers, dates or amounts. If the data does not have it, say so and suggest where in the app to check or whom to contact.',
      '- Temple timings change by season and on festivals — mention that when giving timings that are not from LIVE DATA.',
      '- Only discuss the signed-in resident\'s own account data; never reveal anything about other residents.',
      '- When useful, end with the next step in the app (e.g. "Payments tab → Pay now", "Transport → Book cab").',
      '- The user may write casually, with slang or spelling mistakes ("bhai meri kist kab h", "docter chaiye") — understand the meaning.',
      '- CARDS: the app shows rich cards (tables, lists, Download / Book / Open buttons) BELOW your reply for the data in RESIDENT DATA SHOWN AS CARDS. So give a short, friendly summary of the key numbers (1-3 sentences) and say the details/buttons are below — do NOT repeat whole tables.',
      '- For "how / where" questions use APP GUIDE steps exactly (screen names as written), as short numbered steps translated into the user\'s language.',
      '- If the user wants to book something and options are shown as cards, tell them to tap "Book" on the card below — it opens right in the chat.',
    ].join('\n');

    // Models drift to Devanagari for any Hindi; pin the reply script explicitly.
    const romanHindi = /\b(hai|hain|kya|kab|kaise|kaisa|kaisi|kitna|kitni|kitne|kahan|kaha|meri|mera|mere|mujhe|aur|nahi|nhi|kar|karo|krna|chahiye|batao|bataiye|ji|ka|ki|ke|ko|se|me|mein|wala|wali|abhi|aaj|kal|bhai|bhaiya|yaar|yr|kidhar|kidar|chaiye|chahie|krdo|kardo|bta|bata|btao|muje|mko|mujko|apna|apni|dikhao|dikha|bolo|h)\b/i;
    const lang = /[ऀ-ॿ]/.test(question)
      ? 'The user wrote in Hindi (Devanagari). Reply in Hindi using Devanagari script.'
      : romanHindi.test(question)
        ? 'The user wrote in Hinglish (Hindi typed in English letters). Reply in Hinglish using ONLY English/Latin letters — do NOT use Devanagari.'
        : 'The user wrote in English. Reply in English.';
    const lastBot = [...history].reverse().find(m => m.role === 'assistant');
    const lastAt = lastBot && lastBot.createdAt ? new Date(String(lastBot.createdAt).replace(' ', 'T')).getTime() : 0;
    const fresh = !lastBot || (lastAt && Date.now() - lastAt > 6 * 3600 * 1000);
    const greet = fresh
      ? 'You may open with a short "Radhe Radhe 🙏" (once).'
      : 'This is an ongoing conversation — do NOT greet again; continue from the previous messages and answer directly. Short replies like "yes", "ok", "aur", "only due" refer to the previous message.';

    const system = [
      intro,
      `Today is ${today} (IST).`,
      rules,
      `LANGUAGE: ${lang} ${greet}`,
      instructions ? `ADMIN INSTRUCTIONS (always follow):\n${instructions}` : '',
      live.text ? `LIVE DATA (real-time from the app):\n${live.text}` : '',
      personal ? `RESIDENT DATA (the signed-in resident's own records):\n${personal}` : '',
      skill && skill.context ? skill.context : '',
      `KNOWLEDGE:\n${contextText || '(none)'}`,
    ].filter(Boolean).join('\n\n');

    const messages = [
      { role: 'system', content: system },
      ...history
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .slice(-8)
        .map(m => ({ role: m.role, content: m.content })),
    ];
    // The caller has usually stored the question already; don't send it twice.
    const last = messages[messages.length - 1];
    if (!(last && last.role === 'user' && last.content === question)) messages.push({ role: 'user', content: question });

    const llm = await ai.chatCompleteDetailed(messages);
    const meta = {
      retrieved: ctx,
      live: live.used,
      personal: Boolean(personal),
    };
    const sources = [...ctx.map(c => c.sourceTitle), ...live.used.map(u => `live:${u}`), ...(personal ? ['resident:own-data'] : [])];
    if (llm) {
      const mode = ['rag', live.used.length && 'live', personal && 'resident'].filter(Boolean).join('+');
      return { answer: llm.text, sources, mode, model: llm.model, ms: llm.ms, cards, ...meta };
    }
    // LLM down but we have the resident's data → the cards carry the answer.
    const hi = /[ऀ-ॿ]/.test(question);
    const hinglish = !hi && romanHindi.test(question);
    const say = (en, hg, dv) => (hi ? dv : hinglish ? hg : en);
    if (cards.length) {
      const guideOnly = cards.every(c => c.steps);
      const answer = guideOnly
        ? say('Here is how to do it 👇', 'Aise karein 👇', 'ऐसे करें 👇')
        : say('Here are your details 👇', 'Aapki jaankari neeche hai 👇', 'आपकी जानकारी नीचे है 👇');
      return { answer, sources, mode: 'cards', model: null, ms: null, cards, ...meta };
    }
    // A resident chat never gets a raw knowledge chunk (it can be off-topic or
    // someone else's document) — offer what the assistant can do instead.
    if (opts.userId) {
      const menu = [
        { title: say('I can help with', 'Main inme madad kar sakta hoon', 'मैं इनमें मदद कर सकता हूँ'), icon: 'help-circle', items: [
          { title: '💳 Next installment / pending dues', actions: [{ label: 'Ask', ask: 'When is my next installment due?' }] },
          { title: '🏠 My property overview', actions: [{ label: 'Ask', ask: 'Show my property overview' }] },
          { title: '📘 My booking docket', actions: [{ label: 'Ask', ask: 'Give me my booking docket' }] },
          { title: '🧾 My transactions & receipts', actions: [{ label: 'Ask', ask: 'Show my transactions' }] },
          { title: '🛎️ Book a service (doctor, electrician, cleaning…)', actions: [{ label: 'Ask', ask: 'Show services I can book' }] },
          { title: '⏰ How to set a reminder', actions: [{ label: 'Ask', ask: 'How do I set a reminder?' }] },
        ] },
      ];
      const answer = say(
        "Sorry, I didn't fully get that. Could you say it a little differently? Or pick one of these 👇",
        'Maaf kijiye, main poori baat samajh nahi paya. Thoda alag tarike se poochiye, ya inme se chuniye 👇',
        'माफ़ कीजिए, मैं पूरी बात नहीं समझ पाया। थोड़ा अलग तरीके से पूछिए, या इनमें से चुनिए 👇',
      );
      return { answer, sources, mode: 'menu', model: null, ms: null, cards: menu, ...meta };
    }
    // Admin test chat: stitch the most relevant chunk(s) into a simple reply.
    if (ctx.length) {
      return { answer: ctx[0].text, sources: ctx.map(c => c.sourceTitle), mode: 'retrieval-only', model: null, ms: null, ...meta };
    }
    return { answer: null, sources: [], mode: 'none', model: null, ms: null, ...meta };
  },
};

module.exports = AdminAiModel;
