// Built-in Braj / Vrindavan knowledge for the Vrindavan Companion.
//
// Always available, even when the admin knowledge base is empty or the
// embeddings provider is down. Retrieved by keyword match (English, Hinglish
// and Hindi), merged with the admin's own sources, and ranked BELOW them, so an
// admin entry (e.g. exact aarti timings for this season) always wins.
//
// Timings at Braj temples shift with the season (summer/winter schedules) and
// on festival days, so entries give typical windows and tell the model to say
// so, instead of presenting them as exact.

const GUIDE = [
  {
    id: 'banke-bihari',
    title: 'Shri Banke Bihari Mandir',
    keywords: ['banke', 'bihari', 'बांके', 'बिहारी', 'bihariji', 'bihari ji'],
    text: 'Shri Banke Bihari Mandir is Vrindavan\'s most visited temple, established by Swami Haridas. The deity is darshan-only through a curtain that is drawn every few minutes. There are two darshan sessions a day (morning and evening) with a long afternoon break; exact hours change between the summer and winter schedules, so residents should confirm before going. Mangala aarti is performed only once a year, on Janmashtami night. Festivals here are famous: Phoolon wali Holi and Rangbhari Ekadashi (around Holi), the golden swing (Hindola) on Hariyali Teej, and Sharad Purnima, when the deity holds a flute. Crowds are heaviest on weekends, Ekadashi and festival days; elderly visitors should go on weekday mornings, avoid carrying bags, and keep a companion.',
  },
  {
    id: 'prem-mandir',
    title: 'Prem Mandir',
    keywords: ['prem mandir', 'प्रेम मंदिर', 'prem', 'kripalu'],
    text: 'Prem Mandir is a large white Italian-marble temple built by Jagadguru Kripalu Parishat, dedicated to Radha-Krishna and Sita-Ram. Its gardens have tableaux of Krishna\'s leelas (Govardhan, Kaliya Naag, Raas). After sunset the temple is lit with changing colours, and there is an evening fountain/light show; evenings are the most popular (and most crowded) time. It is wheelchair-friendly compared with older Braj temples. Photography inside the sanctum is not allowed.',
  },
  {
    id: 'iskcon',
    title: 'ISKCON Vrindavan (Krishna Balaram Mandir)',
    keywords: ['iskcon', 'इस्कॉन', 'krishna balaram', 'balaram', 'prabhupada'],
    text: 'ISKCON Vrindavan, the Sri Sri Krishna Balaram Mandir in Raman Reti, was founded by Srila Prabhupada and also houses his samadhi. Mangala aarti is early morning (around 4:30 AM) and there are several aartis through the day, with continuous kirtan. Prasadam is available at the temple restaurant, and the guesthouse is popular with visitors. It is generally calmer and better organised than the old-town temples.',
  },
  {
    id: 'radha-raman',
    title: 'Radha Raman Mandir',
    keywords: ['radha raman', 'राधा रमण', 'raman'],
    text: 'Radha Raman Mandir is one of the seven principal Goswami temples of Vrindavan. The deity self-manifested from a shaligram shila worshipped by Gopal Bhatta Goswami in 1542. The temple kitchen fire is said to have been kept burning continuously for centuries. It is in the old town near Seva Kunj, with narrow lanes, so it is best reached on foot or by e-rickshaw.',
  },
  {
    id: 'nidhivan-sevakunj',
    title: 'Nidhivan and Seva Kunj',
    keywords: ['nidhivan', 'निधिवन', 'seva kunj', 'सेवा कुंज', 'sevakunj', 'raas'],
    text: 'Nidhivan and Seva Kunj are sacred groves in old Vrindavan, associated with Radha-Krishna\'s raas leela. By tradition both are closed to everyone after the evening aarti, and visitors are asked to leave before dusk. Monkeys are very active here: keep spectacles, phones and bags secured.',
  },
  {
    id: 'yamuna-ghats',
    title: 'Keshi Ghat and Yamuna Aarti',
    keywords: ['keshi', 'केशी', 'ghat', 'घाट', 'yamuna aarti', 'yamuna', 'यमुना', 'boat', 'nauka'],
    text: 'Keshi Ghat is the main ghat on the Yamuna in Vrindavan, where Krishna is said to have defeated the demon Keshi. The Yamuna aarti is held here every evening around sunset, and boat rides on the river are available nearby. Steps can be steep and slippery; elderly residents should go with a companion and avoid the river edge.',
  },
  {
    id: 'other-temples',
    title: 'Other important Vrindavan temples',
    keywords: ['govind dev', 'madan mohan', 'radha vallabh', 'shahji', 'rangji', 'rang ji', 'gopinath', 'jaipur mandir', 'glass temple', 'kanch', 'pagal baba', 'temples list', 'mandir list'],
    text: 'Other important temples in Vrindavan: Govind Dev Ji (red-sandstone 1590 temple built by Raja Man Singh), Madan Mohan Ji (on a hill near Kali Ghat, among the oldest), Radha Vallabh Ji, Shri Rangji (South Indian style with a gold-plated pillar, famous for the Brahmotsav chariot festival), Shahji Temple (spiral marble pillars), Gopinath Ji, Jaipur Mandir, and Pagal Baba Mandir on the Mathura road.',
  },
  {
    id: 'parikrama',
    title: 'Vrindavan Parikrama',
    keywords: ['parikrama', 'परिक्रमा', 'pradakshina', 'panchkosi'],
    text: 'Vrindavan Parikrama (Panchkosi Parikrama) is a walk of roughly 10-11 km around Vrindavan town, passing ghats and temples; most people complete it in 3-4 hours, traditionally barefoot and often on Ekadashi. Elderly residents can do part of it by e-rickshaw. Start early to avoid heat and carry water.',
  },
  {
    id: 'govardhan',
    title: 'Govardhan Parikrama',
    keywords: ['govardhan', 'गोवर्धन', 'giriraj', 'गिरिराज', 'radha kund', 'kusum sarovar', 'mansi ganga'],
    text: 'Govardhan Hill (Giriraj ji) is about 22-25 km from Vrindavan. The Govardhan Parikrama is about 21 km and passes Mansi Ganga, Daan Ghati, Kusum Sarovar, Radha Kund and Shyam Kund. Many devotees walk it on Guru Purnima (Mudiya Purnima) and Govardhan Puja; e-rickshaw parikrama is available for elderly people. A darshan cab from the township is the easiest way to get there.',
  },
  {
    id: 'barsana-nandgaon-gokul',
    title: 'Barsana, Nandgaon, Gokul and other Braj places',
    keywords: ['barsana', 'बरसाना', 'nandgaon', 'नंदगांव', 'gokul', 'गोकुल', 'raval', 'baldeo', 'dauji', 'braj', 'ब्रज', 'braj yatra', '84 kos'],
    text: 'Barsana (about 45-50 km away) is Radha Rani\'s village with the hilltop Shriji (Radha Rani) temple, famous for Lathmar Holi. Nandgaon, next to Barsana, is Nand Baba\'s village. Gokul (across the Yamuna near Mathura) is where Krishna was raised; Raval is Radha\'s birthplace; Baldeo (Dauji) has the Balarama temple. The full Braj 84 Kos Yatra covers these over several weeks. Day trips to Barsana and Nandgaon are best done by booked cab.',
  },
  {
    id: 'mathura',
    title: 'Mathura',
    keywords: ['mathura', 'मथुरा', 'janmabhoomi', 'जन्मभूमि', 'vishram ghat', 'dwarkadhish'],
    text: 'Mathura is about 12-15 km from Vrindavan. Key places: Shri Krishna Janmabhoomi (Krishna\'s birthplace; strict security, phones and bags are not allowed inside), Dwarkadhish Temple, and Vishram Ghat on the Yamuna with its evening aarti. Mathura Junction is the main railway station for the area.',
  },
  {
    id: 'festivals',
    title: 'Braj festival calendar',
    keywords: ['festival', 'त्योहार', 'tyohar', 'utsav', 'उत्सव', 'janmashtami', 'जन्माष्टमी', 'radhashtami', 'राधाष्टमी', 'holi', 'होली', 'lathmar', 'kartik', 'कार्तिक', 'sharad purnima', 'jhulan', 'hariyali teej', 'annakut', 'diwali', 'ekadashi', 'एकादशी', 'guru purnima'],
    text: 'Main Braj festivals: Holi season (Lathmar Holi in Barsana and Nandgaon, Phoolon wali Holi and Rangbhari Ekadashi at Banke Bihari, about a week of celebrations before Holi); Hariyali Teej and Jhulan Yatra in Shravan (deities on swings); Janmashtami (Bhadrapada, midnight celebrations, Banke Bihari\'s once-a-year mangala aarti); Radhashtami 15 days later (biggest in Barsana); Sharad Purnima; Kartik month (deepdaan at the ghats, Govardhan Puja/Annakut the day after Diwali); Guru Purnima (Mudiya Purnima at Govardhan). Exact dates follow the Hindu lunar calendar and change every year; the app\'s Temples section lists the upcoming dates the management has published. Festival days bring very large crowds, road diversions and closed lanes.',
  },
  {
    id: 'darshan-tips',
    title: 'Darshan tips for elderly residents',
    keywords: ['tips', 'senior', 'elderly', 'बुजुर्ग', 'buzurg', 'crowd', 'भीड़', 'bheed', 'rush', 'wheelchair', 'safety', 'safe', 'monkey', 'bandar', 'बंदर'],
    text: 'Darshan tips for elderly residents: prefer weekday mornings and avoid weekends, Ekadashi and festival days; keep a companion and the township SOS number saved; wear slip-on footwear (it is removed at temple entrances); carry water and any medicines; do not carry bags, spectacles or phones loosely in the old town because monkeys snatch them; use e-rickshaws for narrow lanes; and book a darshan cab from the app for longer trips (Govardhan, Barsana, Mathura). Prem Mandir and ISKCON are the most wheelchair-friendly; the old-town temples have steps and narrow lanes.',
  },
  {
    id: 'food-prasad',
    title: 'Food and prasad in Vrindavan',
    keywords: ['prasad', 'प्रसाद', 'satvik', 'सात्विक', 'onion', 'garlic', 'pyaz', 'lahsun', 'peda', 'पेड़ा', 'rabri', 'kachori', 'lassi', 'street food', 'restaurant'],
    text: 'Vrindavan is a vegetarian town: eggs, meat and alcohol are not sold, and many eateries and temple kitchens cook satvik food without onion and garlic. Well-known local treats are Mathura peda, rabri, kachori-jalebi breakfasts and lassi. Temple prasad (e.g. at ISKCON and Banke Bihari) is widely available. Residents can order satvik/Jain meals and tiffin plans from the Food section of the app.',
  },
  {
    id: 'getting-around',
    title: 'Getting around and reaching Vrindavan',
    keywords: ['distance', 'दूरी', 'how far', 'kitni door', 'kitna door', 'delhi', 'दिल्ली', 'agra', 'आगरा', 'airport', 'station', 'railway', 'train', 'expressway', 'e-rickshaw', 'erickshaw', 'tonga', 'reach'],
    text: 'Getting around: Vrindavan is about 12-15 km from Mathura, about 70-80 km from Agra, and about 160-180 km from Delhi via the Yamuna Expressway (roughly 3-4 hours by car). Mathura Junction is the nearest major railway station; the nearest airports are Agra and Delhi (IGI), and Noida International Airport at Jewar is closer than IGI. Inside Vrindavan, e-rickshaws are the easiest way through narrow old-town lanes; for temple circuits and outstation trips, book a cab from the Transport section of the app.',
  },
  {
    id: 'weather',
    title: 'Weather and best time to visit',
    keywords: ['weather', 'मौसम', 'mausam', 'garmi', 'गर्मी', 'sardi', 'सर्दी', 'thand', 'fog', 'kohra', 'monsoon', 'barish', 'बारिश', 'best time'],
    text: 'Weather: summers (April-June) are very hot, often above 40°C, so plan darshan early morning or evening and stay hydrated. Monsoon (July-September) is humid and lanes can waterlog. Winters (November-February) are pleasant by day but cold at night, with dense morning fog in December-January, which delays trains and road travel. October-March is the most comfortable season for parikrama and outings.',
  },
  {
    id: 'etiquette',
    title: 'Temple etiquette',
    keywords: ['etiquette', 'dress', 'kapde', 'कपड़े', 'rules', 'niyam', 'नियम', 'photo', 'camera', 'shoes', 'joote', 'जूते', 'greeting', 'radhe radhe', 'राधे राधे'],
    text: 'Temple etiquette in Braj: the common greeting is "Radhe Radhe"; dress modestly; remove footwear at the entrance (shoe stands are available); photography is often prohibited inside sanctums; maintain queue discipline; and accept prasad with the right hand. Donations should be made at official counters or via official links rather than to touts.',
  },
];

// Return the best-matching guide entries for a question (max `limit`).
function search(question, limit = 2) {
  const q = ` ${String(question || '').toLowerCase()} `;
  const scored = GUIDE.map(g => {
    let score = 0;
    for (const k of g.keywords) if (q.includes(k.toLowerCase())) score += k.length > 6 ? 2 : 1;
    return { g, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(x => ({
    text: x.g.text,
    sourceTitle: `Vrindavan guide: ${x.g.title}`,
    score: x.score,
    builtin: true,
  }));
}

module.exports = { GUIDE, search };
