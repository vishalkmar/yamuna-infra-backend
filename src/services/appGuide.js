// How-to guide for the Yamuna Infra app, used by the assistant to answer
// "where / how do I …" questions in any language. Each topic has keywords
// (English, Hinglish incl. casual/slang spellings, Devanagari), the exact
// steps in the app, and the screen link the chat shows as a button.
// Links are understood by the app (services/liveNotifications.openLink).

const T = (id, title, kw, steps, link, linkLabel) => ({ id, title, kw, steps, link, linkLabel });

const TOPICS = [
  T('pay_installment', 'Pay an installment',
    ['pay', 'payment', 'kist', 'kisht', 'installment', 'emi', 'bharna', 'bharu', 'bhare', 'jama', 'pay karu', 'pay kru', 'paisa bhej', 'online pay', 'भुगतान', 'किस्त', 'भरना', 'जमा'],
    ['Home ▸ Payments (or Quick Access ▸ Payments)', 'Choose your property at the top if you have more than one', 'In "All status", tap Pay Now on the installment', 'Pay on Cashfree with UPI, card or net banking', 'The receipt PDF comes on your email and in Payments ▸ Transactions'],
    'payment', 'Open Payments'),
  T('dues_status', 'See dues, overdue & payment status',
    ['status', 'due', 'dues', 'overdue', 'baaki', 'baki', 'bakaya', 'pending', 'kitna dena', 'kab dena', 'next due', 'agli kist', 'ledger', 'history', 'statement', 'बकाया', 'बाकी', 'स्थिति', 'स्टेटमेंट'],
    ['Home ▸ Payments', '"All status" shows every installment as Paid / Due / Overdue / Upcoming', '"History" lists what you paid, "Ledger" shows the full account', '"Transactions" shows every online attempt — paid, pending or failed', 'Tap "Download Statement (PDF)" for a full statement'],
    'payment', 'Open Payments'),
  T('receipts', 'Find receipts / vouchers',
    ['receipt', 'reciept', 'voucher', 'vaucher', 'rasid', 'raseed', 'bill', 'invoice', 'pdf', 'proof', 'रसीद', 'वाउचर', 'बिल'],
    ['Property installments: Home ▸ Payments ▸ Transactions ▸ tap the download icon', 'Service bookings (cleaning, doctor, food, ride…): Home ▸ Transactions or My Bookings ▸ Details ▸ Download receipt', 'Every receipt is also emailed to you as a PDF when you pay', 'Files are saved to Downloads ▸ YamunaInfra on your phone'],
    'transactions', 'Open Transactions'),
  T('dockets', 'Download your booking docket',
    ['docket', 'doket', 'document', 'documents', 'agreement', 'kagaz', 'kaagaz', 'papers', 'allotment', 'डॉकेट', 'दस्तावेज़', 'कागज़'],
    ['Home ▸ Booking Docket (Quick Access)', 'Tap Download on the docket', 'It is saved to Downloads ▸ YamunaInfra and opens in any PDF viewer', 'You also get it on email when the office uploads it'],
    'docket', 'Open Booking Docket'),
  T('reminder', 'Set a reminder / alarm',
    ['reminder', 'remainder', 'alarm', 'alaram', 'yaad', 'yaad dila', 'remind', 'dawai ka time', 'medicine time', 'रिमाइंडर', 'अलार्म', 'याद'],
    ['Profile ▸ Set Reminder', 'Tap "＋ Set reminder"', 'Choose one or more times, and repeat: Once / Daily / Mon–Fri / Weekends / Custom days', 'Give it a title (e.g. BP tablet) and Save', 'It rings like an alarm even when the app is closed; use the switch to turn it on/off'],
    'reminders', 'Open Set Reminder'),
  T('my_bookings', 'See your service bookings',
    ['my booking', 'meri booking', 'mera booking', 'bookings', 'booked', 'order status', 'mera order', 'booking status', 'मेरी बुकिंग'],
    ['Home ▸ My Bookings (Quick Access)', 'Every service you booked with its status and payment', 'Tap Details for everything and the receipt download'],
    'mybookings', 'Open My Bookings'),
  T('book_doctor', 'Book a doctor',
    ['doctor', 'daktar', 'docter', 'dr ', 'physician', 'clinic', 'consult', 'checkup', 'bimar', 'tabiyat', 'डॉक्टर', 'बीमार'],
    ['Services tab ▸ Healthcare', 'Pick a doctor ▸ Book', 'Choose Video / Home / Clinic, date and time slot', 'Pay the fee on Cashfree — the booking shows in My Bookings'],
    'healthcare', 'Open Healthcare'),
  T('book_cleaning', 'Book cleaning',
    ['cleaning', 'safai', 'saaf', 'jhadu', 'pocha', 'deep clean', 'सफाई'],
    ['Services tab ▸ Cleaning', 'Pick a professional (or tap Book Cleaning)', 'Choose one-time or daily/weekly, date and time', 'Pay on Cashfree'],
    'cleaning', 'Open Cleaning'),
  T('book_cook', 'Book a cook',
    ['cook', 'rasoiya', 'maharaj', 'khana banane', 'bawarchi', 'रसोइया'],
    ['Services tab ▸ Book a Cook', 'Pick a cook, choose meals, diet and number of persons', 'Choose date & time and pay'],
    'cook', 'Open Book a Cook'),
  T('book_maintenance', 'Book a plumber / electrician / repair',
    ['plumber', 'electrician', 'bijli', 'nal', 'tap leak', 'leak', 'carpenter', 'mistri', 'ac repair', 'ac service', 'painter', 'pest', 'ro service', 'maintenance', 'repair', 'theek', 'kharab', 'मरम्मत', 'प्लंबर'],
    ['Services tab ▸ Maintenance', 'Pick the service (Plumber, Electrician, Carpenter, AC & Appliance, Painter, Pest Control, RO)', 'See the jobs & rates, tap Book a Technician', 'Pay on Cashfree'],
    'maintenance', 'Open Maintenance'),
  T('book_food', 'Order food / tiffin',
    ['food', 'khana', 'khaana', 'menu', 'order food', 'nashta', 'lunch', 'dinner', 'tiffin', 'thali', 'खाना', 'टिफिन'],
    ['Services tab ▸ Meal Tiffin (or Home ▸ Vrindavan Kitchen)', 'Pick a category, add items to the cart', 'Open the cart ▸ Pay & Place Order'],
    'food', 'Open Food'),
  T('book_cab', 'Book a cab / darshan transport',
    ['cab', 'taxi', 'auto', 'ride', 'gaadi', 'gadi', 'transport', 'e-rickshaw', 'कैब', 'टैक्सी'],
    ['Services tab ▸ Darshan', 'Set pickup and drop', 'Choose cab, auto or shared bus and confirm', 'Pay online or to the driver'],
    'transport', 'Open Darshan & Transport'),
  T('book_darshan', 'Book darshan / VIP darshan',
    ['darshan', 'vip darshan', 'mandir jana', 'temple visit', 'aarti', 'दर्शन'],
    ['Services tab ▸ Spiritual / Temples', 'Pick the temple ▸ Book Darshan', 'Choose date, slot, persons and transport'],
    'darshan', 'Open Temples'),
  T('book_wellness', 'Book wellness / spa / yoga',
    ['wellness', 'spa', 'massage', 'malish', 'maalish', 'yoga', 'therapy', 'ayurveda', 'panchakarma', 'मालिश', 'योग'],
    ['Services tab ▸ Wellness & Spa', 'Pick a therapy ▸ choose date & slot', 'Pay on Cashfree'],
    'wellness', 'Open Wellness'),
  T('book_mobility', 'Rent / buy a wheelchair or mobility aid',
    ['wheelchair', 'walker', 'mobility', 'crutch', 'commode', 'hospital bed', 'व्हीलचेयर'],
    ['Services tab ▸ Mobility Aid', 'Pick an aid, choose rent or buy, dates and attendant', 'Pay on Cashfree'],
    'mobility', 'Open Mobility Aid'),
  T('amenity', 'Book clubhouse / amenity',
    ['clubhouse', 'club', 'hall', 'pool', 'swimming', 'court', 'gym', 'party hall', 'amenity'],
    ['Community tab ▸ Book Amenity', 'Pick the facility, date and slot', 'Confirm the booking'],
    'amenity', 'Open Amenities'),
  T('support', 'Chat with the office / support',
    ['support', 'help', 'complaint', 'shikayat', 'problem', 'issue', 'office se baat', 'contact office', 'chat', 'सहायता', 'शिकायत'],
    ['Home ▸ Support (Quick Access)', 'Type your message, attach a photo or document if needed', 'The office replies right there — you also get a notification'],
    'support', 'Open Support Chat'),
  T('sos', 'Emergency SOS',
    ['sos', 'emergency', 'ambulance', 'accident', 'danger', 'madad', 'bachao', 'इमरजेंसी', 'मदद'],
    ['Home ▸ SOS (or Site Overview ▸ Emergency & SOS)', 'Press and HOLD the SOS button for 3 seconds', 'Reception and your emergency contacts are alerted with your location'],
    'sos', 'Open SOS'),
  T('language', 'Change the app language',
    ['language', 'bhasha', 'hindi', 'english', 'भाषा', 'हिंदी'],
    ['Profile ▸ Settings', 'App language ▸ English or हिन्दी', 'The app changes immediately on the same screen'],
    'settings', 'Open Settings'),
  T('notifications', 'See notifications',
    ['notification', 'notifications', 'alert', 'bell', 'suchna', 'सूचना'],
    ['Tap the bell 🔔 at the top of Home or Profile', 'Tap a notification to open it; "Mark all read" clears the count'],
    'notifications', 'Open Notifications'),
  T('site', 'See site overview, photos & construction progress',
    ['site', 'construction', 'progress', 'kaam kitna', 'photo', 'video', 'nirman', 'possession', 'निर्माण', 'प्रगति'],
    ['Home ▸ Site Overview — photos, videos, map and posts of your project', 'Home ▸ Progress — construction progress of your property'],
    'site', 'Open Site Overview'),
  T('profile', 'Update profile / KYC / family',
    ['profile', 'kyc', 'aadhaar', 'pan', 'family', 'details update', 'naam badal', 'mobile change', 'प्रोफ़ाइल'],
    ['Profile ▸ Profile Details', 'Your details are managed by the office — for changes use Support chat'],
    'profile', 'Open Profile'),
  T('emergency_contacts', 'Add emergency contacts',
    ['emergency contact', 'emergency person', 'family alert', 'contact add'],
    ['Home ▸ SOS ▸ Emergency persons ▸ Add person'],
    'sos', 'Open SOS'),
  T('visitors', 'Pre-authorise a visitor / guest pass',
    ['visitor', 'guest', 'mehman', 'guest pass', 'gate pass', 'मेहमान'],
    ['Community tab ▸ Visitors ▸ Pre-authorize a Guest', 'Fill the guest name & phone — the QR goes to them on WhatsApp'],
    'visitors', 'Open Visitors'),
  T('rewards', 'Rewards & referrals',
    ['reward', 'points', 'refer', 'referral', 'offer', 'redeem'],
    ['Profile ▸ Rewards', 'See points, redeem offers, or refer a friend'],
    'rewards', 'Open Rewards'),
];

const HOW = /\b(how|kaise|kese|kaisey|kaise kare|kaise kru|kaise karu|kaha|kahan|kidhar|kidar|where|kaun sa|which|process|steps|tarika|kya karna|batao|bta|bata|samjhao|help me|guide)\b|कैसे|कहाँ|कहां|किधर|तरीका|बताओ/i;

function norm(s) { return ` ${String(s || '').toLowerCase().replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ')} `; }

// Best-matching topics for a question (needs a how/where word, or a strong hit).
function match(question, limit = 2) {
  const q = norm(question);
  const asking = HOW.test(question);
  const scored = TOPICS.map(t => ({ t, s: t.kw.reduce((n, k) => n + (q.includes(` ${k}`) || q.includes(k.trim()) ? 1 : 0), 0) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s);
  if (!scored.length || !asking) return [];
  return scored.slice(0, limit).map(x => x.t);
}

function asText(topics) {
  return topics.map(t => `${t.title}:\n${t.steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`).join('\n');
}

module.exports = { TOPICS, match, asText, HOW };
