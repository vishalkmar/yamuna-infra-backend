// Pure helpers for the AI Concierge / My Vrindavan Companion (Module 26).

const TIME_RX = /^\d{2}:\d{2}$/;

// Rule-based assistant reply — keyword routing into helpful, on-brand answers.
function aiReply(message = '') {
  const m = String(message).toLowerCase();
  if (/\b(aarti|darshan|temple|mandir)\b/.test(m)) {
    return 'Banke Bihari morning shringar aarti is at 9:00 AM. Would you like me to book a shuttle to the temple?';
  }
  if (/\b(payment|payments|installment|installments|due|dues|emi|kist)\b/.test(m)) {
    return 'Your next installment is shown on the Payments screen. I can open the Pay Now sheet for you.';
  }
  if (/\b(doctor|health|medicine|appointment)\b/.test(m)) {
    return 'I can book a doctor consultation or set a medicine reminder. Which would you prefer?';
  }
  if (/\b(cleaning|clean|cook|maid|housekeeping)\b/.test(m)) {
    return 'You can book cleaning, a cook or housekeeping from Resident Services. Want me to take you there?';
  }
  if (/\b(sos|emergency|ambulance)\b/.test(m)) {
    return 'For emergencies, press and hold the red SOS button for 3 seconds. Are you safe right now?';
  }
  if (/^\s*(hello|hi|hii|hey|namaste|radhe radhe|radhe)\s*[!.]*\s*$/.test(m)) {
    return 'Radhe Radhe! 🙏 How can I help you today — temple visit, payments, or home services?';
  }
  return "I'm your Vrindavan Companion. I can help with darshan, payments, home services, healthcare and reminders. What do you need?";
}

module.exports = { TIME_RX, aiReply };
