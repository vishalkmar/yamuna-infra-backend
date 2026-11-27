const config = require('../config/env');

// Thin OpenAI-compatible client for NVIDIA NIM (or any compatible endpoint).
// All calls are server-side; keys never reach the app. Every function degrades
// gracefully so the chatbot keeps working even if the provider is unreachable.

function llmReady() {
  return Boolean(config.llm.baseUrl && config.llm.apiKey && config.llm.model && config.llm.provider !== 'mock');
}
function embeddingsReady() {
  return Boolean(config.embeddings.baseUrl && config.embeddings.apiKey && config.embeddings.model && config.embeddings.provider !== 'mock');
}

// Every upstream call is time-boxed. Without this a model that has been retired
// (NIM keeps accepting the request and never answers) hangs the resident's chat
// request forever instead of falling back.
async function postJson(url, apiKey, body, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function reason(e) {
  return e.name === 'AbortError' ? 'timeout' : e.message;
}

// Embed an array of strings → array of float vectors (or null on failure).
// NVIDIA's retrieval embeddings need an input_type ('passage' | 'query').
async function embed(texts, inputType = 'passage') {
  if (!embeddingsReady() || !texts.length) return null;
  try {
    const res = await postJson(
      `${config.embeddings.baseUrl}/embeddings`,
      config.embeddings.apiKey,
      {
        model: config.embeddings.model,
        input: texts,
        input_type: inputType,
        encoding_format: 'float',
        truncate: 'END',
        // Matryoshka models (nemotron-3.5-embed) emit 2048 dims by default; ask
        // for the Pinecone index's size so old and new vectors stay comparable.
        ...(config.embeddings.sendDimensions ? { dimensions: config.embeddings.dim } : {}),
      },
      config.embeddings.timeoutMs,
    );
    if (!res.ok) {
      console.warn(`[ai] embeddings ${config.embeddings.model} -> HTTP ${res.status}`);
      return null;
    }
    const data = await res.json();
    const vecs = data.data.map(d => d.embedding);
    if (vecs[0] && vecs[0].length !== config.embeddings.dim) {
      // A dimension mismatch would make Pinecone reject every upsert/query.
      console.warn(`[ai] embeddings ${config.embeddings.model} -> got ${vecs[0].length} dims, expected ${config.embeddings.dim}`);
      return null;
    }
    return vecs;
  } catch (e) {
    console.warn(`[ai] embeddings ${config.embeddings.model} -> ${reason(e)}`);
    return null;
  }
}

// One chat attempt against a single model. Returns text, or null if the model
// failed / timed out / answered with nothing usable.
async function chatOnce(model, messages, temperature, maxTokens) {
  try {
    const res = await postJson(
      `${config.llm.baseUrl}/chat/completions`,
      config.llm.apiKey,
      { model, messages, temperature, max_tokens: maxTokens },
      config.llm.timeoutMs,
    );
    if (!res.ok) {
      console.warn(`[ai] chat ${model} -> HTTP ${res.status}`);
      return null;
    }
    const data = await res.json();
    // Reasoning-style models put their thinking in `reasoning_content` and can
    // leave `content` empty — that is a miss, not an answer, so try the next model.
    // Some also inline it as <think>…</think>; never show that to a resident.
    const text = String(data.choices?.[0]?.message?.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^[\s\S]*<\/think>/i, '')
      .trim();
    if (!text) {
      console.warn(`[ai] chat ${model} -> empty content`);
      return null;
    }
    return text;
  } catch (e) {
    console.warn(`[ai] chat ${model} -> ${reason(e)}`);
    return null;
  }
}

// Chat completion → assistant text (or null if every configured model failed).
// Walks the primary model then each fallback, so one retired model on the
// provider's side can't take the whole concierge down.
async function chatComplete(messages, opts = {}) {
  const r = await chatCompleteDetailed(messages, opts);
  return r ? r.text : null;
}

// Same as chatComplete but also reports which model answered and how long the
// whole chain took — shown in the admin test console.
//
// Hedged, not sequential: the primary starts at once; if it hasn't answered
// within `hedgeMs` (or fails), the next model starts in parallel, and so on.
// The first non-empty answer wins. A slow or retired free-tier model therefore
// costs ~hedgeMs instead of a full timeout, which keeps the resident's chat
// under the app's request timeout. Reasoning models get a bigger token cap
// because their hidden thinking counts against max_tokens.
async function chatCompleteDetailed(messages, { temperature = 0.4, maxTokens = 900 } = {}) {
  if (!llmReady()) return null;
  const chain = [config.llm.model, ...config.llm.fallbackModels].filter(
    (m, i, a) => m && a.indexOf(m) === i,
  );
  const t0 = Date.now();
  const hedgeMs = config.llm.hedgeMs;
  const tried = [];

  return new Promise(resolve => {
    let next = 0;
    let pending = 0;
    let done = false;
    let timer = null;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!val) console.warn(`[ai] chat: all models failed (${tried.join(', ')})`);
      resolve(val);
    };
    const launch = () => {
      if (done || next >= chain.length) return;
      const model = chain[next++];
      tried.push(model);
      pending++;
      const cap = /lightning|reason|think|r1/i.test(model) ? Math.max(maxTokens, 2500) : maxTokens;
      chatOnce(model, messages, temperature, cap).then(text => {
        pending--;
        if (text) {
          if (!done && model !== config.llm.model) console.warn(`[ai] chat served by fallback model ${model}`);
          return finish({ text, model, ms: Date.now() - t0, tried: [...tried] });
        }
        // This model failed outright — don't wait for the hedge timer.
        if (next < chain.length) { clearTimeout(timer); launch(); }
        else if (pending === 0) finish(null);
      });
      if (next < chain.length) {
        clearTimeout(timer);
        timer = setTimeout(launch, hedgeMs);
      }
    };
    launch();
  });
}

// Diagnostics for the admin console: does each leg of the AI stack actually
// answer right now? Never throws.
async function health() {
  const out = {
    llmReady: llmReady(),
    embeddingsReady: embeddingsReady(),
    baseUrl: config.llm.baseUrl || null,
    models: [],
    embeddings: { model: config.embeddings.model, ok: false, dim: null, ms: null },
  };
  const chain = [config.llm.model, ...config.llm.fallbackModels].filter(
    (m, i, a) => m && a.indexOf(m) === i,
  );
  // Probe every model in parallel so the admin page answers in one timeout.
  out.models = await Promise.all(chain.map(async model => {
    const t0 = Date.now();
    // Generous cap: reasoning models spend tokens thinking before "PONG".
    const text = llmReady()
      ? await chatOnce(model, [{ role: 'user', content: 'Reply with exactly: PONG' }], 0, 1500)
      : null;
    return {
      model,
      primary: model === config.llm.model,
      ok: Boolean(text),
      ms: Date.now() - t0,
      sample: text ? text.slice(0, 80) : null,
    };
  }));
  const t0 = Date.now();
  const vec = await embed(['health check'], 'query');
  out.embeddings.ok = Boolean(vec);
  out.embeddings.dim = vec ? vec[0].length : null;
  out.embeddings.ms = Date.now() - t0;
  return out;
}

function cosineSim(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

// Split text into ~maxLen-char chunks on sentence boundaries (Hindi '।' too),
// carrying the last sentence(s) into the next chunk (`overlap` chars) so a fact
// that straddles a boundary is still retrievable as a whole. Over-long single
// sentences (tables, CSV rows) are hard-split.
function chunkText(text, maxLen = 800, overlap = 150) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean ? [clean] : [];
  const raw = clean.match(/[^.!?।]+[.!?।]*/g) || [clean];
  const sentences = [];
  for (const s of raw) {
    if (s.length <= maxLen) { sentences.push(s); continue; }
    for (let i = 0; i < s.length; i += maxLen) sentences.push(s.slice(i, i + maxLen));
  }
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > maxLen && cur) {
      chunks.push(cur.trim());
      // Seed the next chunk with the tail of this one.
      const tail = cur.slice(-overlap);
      const cut = tail.search(/[.!?।]\s/);
      cur = cut >= 0 ? tail.slice(cut + 2) : '';
    }
    cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

module.exports = { embed, chatComplete, chatCompleteDetailed, cosineSim, chunkText, llmReady, embeddingsReady, health };
