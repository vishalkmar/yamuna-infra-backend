// Pure helpers for the AI Concierge / My Vrindavan Companion (Module 26).

const TIME_RX = /^\d{2}:\d{2}$/;

// Rule-based assistant reply — keyword routing into helpful, on-brand answers.
function aiReply(message = '') {
  const m = String(message).toLowerCase();
  if (/aarti|darshan|temple|mandir/.test(m)) {
    return 'Banke Bihari morning shringar aarti is at 9:00 AM. Would you like me to book a shuttle to the temple?';
  }
  if (/payment|installment|due|emi/.test(m)) {
    return 'Your next installment is shown on the Payments screen. I can open the Pay Now sheet for you.';
  }
  if (/doctor|health|medicine|appointment/.test(m)) {
    return 'I can book a doctor consultation or set a medicine reminder. Which would you prefer?';
  }
  if (/clean|cook|maid|housekeep/.test(m)) {
    return 'You can book cleaning, a cook or housekeeping from Resident Services. Want me to take you there?';
  }
  if (/sos|emergency|help|ambulance/.test(m)) {
    return 'For emergencies, press and hold the red SOS button for 3 seconds. Are you safe right now?';
  }
  if (/hello|hi|namaste|radhe/.test(m)) {
    return 'Radhe Radhe! 🙏 How can I help you today — temple visit, payments, or home services?';
  }
  return "I'm your Vrindavan Companion. I can help with darshan, payments, home services, healthcare and reminders. What do you need?";
}

module.exports = { TIME_RX, aiReply };
