require('dotenv').config();

const required = ['DB_HOST', 'DB_USER', 'DB_NAME', 'JWT_SECRET'];
for (const key of required) {
  if (!process.env[key]) {
    console.warn(`[env] Missing ${key} — please set it in .env`);
  }
}

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '4000', 10),

  db: {
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
    connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT || '10', 10),
  },

  jwt: {
    secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },

  // Admin portal auth — separate from resident OTP tokens. Falls back to the
  // resident JWT secret if a dedicated one isn't set.
  adminJwt: {
    secret: process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET || 'dev-admin-secret-change-me',
    expiresIn: process.env.ADMIN_JWT_EXPIRES_IN || '12h',
  },

  // Agent portal auth (AMS) — a third, separate auth domain (`type:'agent'`) so
  // resident / admin / agent tokens can never be confused. Falls back to the
  // resident JWT secret if a dedicated one isn't set.
  agentJwt: {
    secret: process.env.AGENT_JWT_SECRET || process.env.JWT_SECRET || 'dev-agent-secret-change-me',
    expiresIn: process.env.AGENT_JWT_EXPIRES_IN || '7d',
  },

  otp: {
    length: parseInt(process.env.OTP_LENGTH || '6', 10),
    ttlSeconds: parseInt(process.env.OTP_TTL_SECONDS || '300', 10),
  },

  // App-store review account. A Play/App Store reviewer has no access to our
  // inbox or SIM, so one designated resident signs in with a fixed code instead
  // of a delivered OTP. The bypass is OFF unless DEMO_LOGIN_OTP is set, and it
  // only ever applies to the exact email/mobile named here — every other
  // account still goes through the normal delivered-OTP flow.
  demoLogin: {
    email: (process.env.DEMO_LOGIN_EMAIL || '').toLowerCase().trim(),
    mobile: (process.env.DEMO_LOGIN_MOBILE || '').trim(),
    otp: (process.env.DEMO_LOGIN_OTP || '').trim(),
  },

  sms: {
    provider: process.env.SMS_PROVIDER || 'console',
    apiKey: process.env.SMS_API_KEY,
  },

  smtp: {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '465', 10),
    secure: String(process.env.SMTP_SECURE || 'true') === 'true',
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
  },

  // Brevo HTTP email API — primary transport (works where SMTP is blocked).
  brevo: {
    apiKey: process.env.BREVO_API_KEY,
  },

  // Sender for outgoing email (must be a verified sender in Brevo).
  // Accepts "Name <email>" or a plain email.
  email: {
    from: process.env.EMAIL_FROM || process.env.SMTP_FROM
      || 'Shri Yamuna Infra <traveonventures@gmail.com>',
  },

  app: {
    baseUrl: process.env.APP_BASE_URL || 'http://localhost:4000',
    mobileScheme: process.env.MOBILE_APP_SCHEME || 'yamunainfra',
    // Public URL of this API, for download links inside emails (works from
    // background jobs too, where there is no request to read the host from).
    publicApiUrl: (process.env.PUBLIC_API_URL
      || (process.env.APP_BASE_URL && !/localhost|127\.0\.0\.1/.test(process.env.APP_BASE_URL) ? process.env.APP_BASE_URL : '')
      || 'https://yamuna-infra-backend-0rqc.onrender.com').replace(/\/+$/, ''),
  },

  // Cloudinary — signed uploads from the admin portal (key stays server-side).
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
    folder: process.env.CLOUDINARY_FOLDER || 'yamuna',
  },

  // LLM + embeddings for the AI Concierge (Module A15). NVIDIA NIM is
  // OpenAI-compatible. Keys stay server-side (never exposed to the app).
  llm: {
    provider: process.env.LLM_PROVIDER || 'mock',
    baseUrl: process.env.LLM_BASE_URL,
    apiKey: process.env.LLM_API_KEY,
    model: process.env.LLM_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b',
    // Tried in order when the primary model errors, times out, or answers with
    // nothing. Providers retire hosted models without notice — a chain keeps the
    // concierge answering instead of silently going dead.
    fallbackModels: (process.env.LLM_FALLBACK_MODELS
      || 'stepfun-ai/step-5-preview,minimaxai/minimax-m3.1-flash,nvidia/nemotron-3.5-lightning-30b-a3b')
      .split(',').map(s => s.trim()).filter(Boolean),
    timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || '15000', 10),
    // Start the next model in parallel if the current one hasn't answered by then.
    hedgeMs: parseInt(process.env.LLM_HEDGE_MS || '6000', 10),
  },
  embeddings: {
    provider: process.env.EMBEDDINGS_PROVIDER || process.env.LLM_PROVIDER || 'mock',
    baseUrl: process.env.EMBEDDINGS_BASE_URL || process.env.LLM_BASE_URL,
    apiKey: process.env.EMBEDDINGS_API_KEY || process.env.LLM_API_KEY,
    model: process.env.EMBEDDINGS_MODEL || 'nvidia/nemotron-3.5-embed-1b',
    // Must equal the Pinecone index dimension (1024). nemotron-3.5-embed is a
    // Matryoshka model, so we request exactly this many dims from it.
    dim: parseInt(process.env.EMBEDDINGS_DIM || '1024', 10),
    sendDimensions: (process.env.EMBEDDINGS_SEND_DIMENSIONS || 'true') !== 'false',
    timeoutMs: parseInt(process.env.EMBEDDINGS_TIMEOUT_MS || '20000', 10),
  },

  // Pinecone vector DB (optional). When set, RAG retrieval uses Pinecone instead
  // of the in-DB cosine fallback.
  pinecone: {
    apiKey: process.env.PINECONE_API_KEY,
    index: process.env.PINECONE_INDEX || 'yamunainfra',
    cloud: process.env.PINECONE_CLOUD || 'aws',
    region: process.env.PINECONE_REGION || 'us-east-1',
  },

  cashfree: {
    env: (process.env.CASHFREE_ENV || process.env.CASHFREE_MODE || 'sandbox').toLowerCase() === 'test'
      ? 'sandbox'
      : (process.env.CASHFREE_ENV || process.env.CASHFREE_MODE || 'sandbox').toLowerCase(),
    appId: process.env.CASHFREE_APP_ID,
    // Accept both naming conventions
    secretKey: process.env.CASHFREE_SECRET_KEY || process.env.CASHFREE_APP_SECRET,
    apiVersion: process.env.CASHFREE_API_VERSION || '2023-08-01',
    webhookSecret:
      process.env.CASHFREE_WEBHOOK_SECRET ||
      process.env.CASHFREE_SECRET_KEY ||
      process.env.CASHFREE_APP_SECRET,
    apiBase:
      process.env.CASHFREE_API_URL ||
      ((process.env.CASHFREE_ENV || 'sandbox') === 'production'
        ? 'https://api.cashfree.com/pg'
        : 'https://sandbox.cashfree.com/pg'),
  },
};
