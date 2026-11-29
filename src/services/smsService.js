const config = require('../config/env');

// Never print a one-time code in production logs (Render logs are readable by
// anyone with dashboard access). Dev shows it so the flow can be tested.
const mask = msg => (config.env === 'production' ? String(msg).replace(/\d{4,}/g, '******') : msg);

// Pluggable SMS sender. "console" only logs; swap with MSG91/Twilio in prod.
async function sendSms(mobile, message) {
  if (config.sms.provider === 'console') {
    console.log(`[SMS → +91 ******${String(mobile).slice(-4)}] ${mask(message)}`);
    return { delivered: config.env !== 'production', provider: 'console' };
  }
  // TODO: integrate real provider here using config.sms.apiKey
  console.warn(`[sms] provider "${config.sms.provider}" not implemented yet`);
  return { delivered: false };
}

async function sendWhatsApp(mobile, message) {
  // TODO: hook up WhatsApp Business API.
  console.log(`[WhatsApp → +91 ******${String(mobile).slice(-4)}] ${mask(message)}`);
  return { delivered: config.env !== 'production', provider: 'console' };
}

module.exports = { sendSms, sendWhatsApp };
