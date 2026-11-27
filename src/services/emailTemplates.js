// Branded HTML emails. Table-based, inline styles only (what Gmail/Outlook
// actually render). Every builder returns { subject, html, text }.

const NAVY = '#1F2F5C';
const GOLD = '#B8893B';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const fdate = d => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-');

function layout({ preheader, heading, intro, body, cta, footerNote }) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#EDF1F8;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1E293B">
<span style="display:none;max-height:0;overflow:hidden">${esc(preheader || '')}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EDF1F8;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 8px 24px rgba(31,47,92,.12)">
  <tr><td style="background:${NAVY};padding:26px 28px">
    <div style="font-size:22px;font-weight:800;color:#fff;letter-spacing:.3px">Shri Yamuna Infra</div>
    <div style="font-size:12px;color:#C9D3EA;margin-top:4px">Vrindavan · Uttar Pradesh</div>
  </td></tr>
  <tr><td style="height:4px;background:${GOLD}"></td></tr>
  <tr><td style="padding:28px">
    <h1 style="margin:0 0 10px;font-size:21px;color:${NAVY}">${heading}</h1>
    ${intro ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#334155">${intro}</p>` : ''}
    ${body || ''}
    ${cta ? `<p style="margin:22px 0 0"><a href="${esc(cta.href)}" style="display:inline-block;background:${NAVY};color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:700;font-size:14px">${esc(cta.label)}</a></p>` : ''}
  </td></tr>
  <tr><td style="padding:18px 28px;background:#F8FAFC;border-top:1px solid #E2E8F0;font-size:12px;color:#64748B;line-height:1.6">
    ${footerNote ? `${footerNote}<br/>` : ''}
    Need help? Reply to this email or use <b>Support</b> in the Yamuna Infra app.<br/>
    This is an automated message from Shri Yamuna Infra.
  </td></tr>
</table></td></tr></table></body></html>`;
}

// Two-column key/value card.
function kvTable(title, rows) {
  const r = rows.filter(([, v]) => v != null && v !== '');
  if (!r.length) return '';
  return `<div style="margin:0 0 18px">
  ${title ? `<div style="font-size:13px;font-weight:800;color:${NAVY};text-transform:uppercase;letter-spacing:.6px;margin:0 0 8px">${esc(title)}</div>` : ''}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:12px;border-collapse:separate;overflow:hidden">
  ${r.map(([k, v], i) => `<tr style="background:${i % 2 ? '#fff' : '#F8FAFC'}">
    <td style="padding:9px 12px;font-size:13px;color:#64748B;width:42%">${esc(k)}</td>
    <td style="padding:9px 12px;font-size:13px;color:#0F172A;font-weight:600">${v && v.__html ? v.__html : esc(v)}</td></tr>`).join('')}
  </table></div>`;
}

function table(title, head, rows) {
  if (!rows.length) return '';
  return `<div style="margin:0 0 18px">
  <div style="font-size:13px;font-weight:800;color:${NAVY};text-transform:uppercase;letter-spacing:.6px;margin:0 0 8px">${esc(title)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:12px;border-collapse:separate;overflow:hidden;font-size:12px">
    <tr style="background:#EEF2FF">${head.map(h => `<th align="left" style="padding:8px 10px;color:${NAVY}">${esc(h)}</th>`).join('')}</tr>
    ${rows.map((r, i) => `<tr style="background:${i % 2 ? '#fff' : '#F8FAFC'}">${r.map(c => `<td style="padding:7px 10px;color:#0F172A">${esc(c)}</td>`).join('')}</tr>`).join('')}
  </table></div>`;
}

function stat(label, value, color = NAVY) {
  return `<td style="padding:12px;background:#F1F5FB;border-radius:12px;text-align:center">
    <div style="font-size:11px;color:#64748B;text-transform:uppercase;letter-spacing:.5px">${esc(label)}</div>
    <div style="font-size:17px;font-weight:800;color:${color};margin-top:4px">${esc(value)}</div></td>`;
}
const stats = cells => `<table role="presentation" width="100%" cellpadding="0" cellspacing="6" style="margin:0 0 16px"><tr>${cells.join('')}</tr></table>`;

const propName = p => [p.projectName, p.tower && `Tower ${p.tower}`, p.flatNo && `Unit ${p.flatNo}`].filter(Boolean).join(' · ') || p.label || 'Your property';

function lateRule(plan) {
  if (!plan || !plan.lateFeeEnabled || !Number(plan.lateFeeValue)) return null;
  const fee = plan.lateFeeType === 'percent' ? `${plan.lateFeeValue}% of the installment` : inr(plan.lateFeeValue);
  return `${fee}, charged if an installment is still unpaid ${plan.lateFeeGraceDays || 0} day(s) after its due date`;
}

// ------------------------------------------------------------------ welcome
function welcome({ user, properties }) {
  const body = [
    kvTable('Your details', [
      ['Name', user.name], ['Mobile', user.mobile ? `+91 ${user.mobile}` : null], ['Email', user.email],
      ['Address', [user.addressLine, user.city, user.state, user.pincode].filter(Boolean).join(', ')],
      ['Customer ID', `YI-C-${user.id}`],
    ]),
    ...properties.map(({ ctx, plan, summary }) => [
      `<div style="margin:6px 0 10px;padding:14px 16px;border-radius:14px;background:${NAVY};color:#fff">
        <div style="font-size:12px;color:#C9D3EA">Property</div>
        <div style="font-size:17px;font-weight:800">${esc(propName(ctx))}</div></div>`,
      kvTable('', [
        ['Type', ctx.propertyType], ['Floor', ctx.floor],
        ['Area', ctx.areaSqft ? `${Number(ctx.areaSqft).toLocaleString('en-IN')} sq.ft` : null],
        ['Address', [ctx.addressLine, ctx.city, ctx.state, ctx.pincode].filter(Boolean).join(', ')],
      ]),
      summary.installments.length ? stats([
        stat('Agreement value', inr(summary.totalAgreementValue)),
        stat('Paid', inr(summary.totalPaid), '#047857'),
        stat('Outstanding', inr(summary.outstanding), '#B45309'),
      ]) : '',
      plan ? kvTable('Payment plan', [
        ['Down payment', inr(plan.downpayment)],
        ['Installments', plan.installmentCount ? `${plan.installmentCount} × ${inr(plan.installmentAmount)} (${plan.frequency})` : null],
        ['First due date', fdate(plan.firstDueDate)], ['Last due date', fdate(plan.endDate)],
        ['Late fee', lateRule(plan) || 'No late fee'],
      ]) : '',
      table(`Payment schedule (${summary.installments.length})`, ['#', 'Installment', 'Due date', 'Amount', 'Status'],
        summary.installments.slice(0, 60).map(i => [i.seq, i.label, fdate(i.dueDate), inr(i.amount), i.isPaid ? 'Paid' : i.status])),
    ].join('')),
  ].join('');
  return {
    subject: 'Welcome to Shri Yamuna Infra — your account & property details',
    html: layout({
      preheader: 'Your account is ready. Property, payment plan and schedule inside.',
      heading: `Welcome, ${esc(user.name || 'Resident')} 🙏`,
      intro: 'Your Yamuna Infra account is ready. Below are your personal details, your property and its complete payment schedule. The same details are attached as a PDF for your records.',
      body,
      footerNote: 'Log in to the Yamuna Infra app with your registered mobile number to see payments, dues and documents any time.',
    }),
    text: `Welcome to Shri Yamuna Infra, ${user.name || 'Resident'}. Your account details, property and payment schedule are attached as a PDF.`,
  };
}

// ------------------------------------------------------------------ payment receipt
function paymentReceipt(r) {
  const body = [
    `<div style="text-align:center;padding:18px;border-radius:16px;background:#ECFDF5;margin:0 0 18px">
      <div style="font-size:12px;color:#047857;font-weight:700;letter-spacing:.6px">PAYMENT SUCCESSFUL</div>
      <div style="font-size:30px;font-weight:800;color:#065F46;margin-top:4px">${inr(r.amount)}</div>
      <div style="font-size:12px;color:#047857;margin-top:4px">Receipt #${esc(r.receiptNo)}</div></div>`,
    table('What you paid for', ['Item', 'Details', 'Amount'], (r.items || []).map(i => [i.description, i.detail || '-', inr(i.amount)])),
    kvTable('Transaction details', r.payment || []),
    r.property ? kvTable('Property', [['Property', propName(r.property)], ['Address', [r.property.city, r.property.state].filter(Boolean).join(', ')]]) : '',
    kvTable('Your account after this payment', r.balance || []),
  ].join('');
  return {
    subject: `Payment received — ${inr(r.amount)} | Receipt ${r.receiptNo}`,
    html: layout({
      preheader: `We received ${inr(r.amount)}. Receipt ${r.receiptNo} attached.`,
      heading: 'Thank you — payment received',
      intro: `Dear ${esc(r.resident?.name || 'Resident')}, we have received your payment. Your receipt (PDF) is attached to this email — open or download it directly.`,
      body,
    }),
    text: `Payment of ${inr(r.amount)} received. Receipt ${r.receiptNo} is attached.`,
  };
}

// ------------------------------------------------------------------ due reminder
function dueReminder({ name, ctx, inst, daysLeft, plan, lateFeeIfMissed }) {
  const when = daysLeft === 0 ? 'today' : daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`;
  const rule = lateRule(plan);
  const color = daysLeft <= 1 ? '#B91C1C' : '#B45309';
  const body = [
    `<div style="text-align:center;padding:18px;border-radius:16px;background:${daysLeft <= 1 ? '#FEF2F2' : '#FFF7ED'};margin:0 0 18px">
      <div style="font-size:12px;color:${color};font-weight:800;letter-spacing:.6px">${daysLeft === 0 ? 'DUE TODAY' : `${daysLeft} DAY${daysLeft === 1 ? '' : 'S'} LEFT`}</div>
      <div style="font-size:30px;font-weight:800;color:${color};margin-top:4px">${inr(inst.amount)}</div>
      <div style="font-size:13px;color:#334155;margin-top:4px">${esc(inst.label)} · due ${fdate(inst.dueDate)}</div></div>`,
    kvTable('Installment', [
      ['Property', propName(ctx)], ['Installment', inst.label], ['Due date', fdate(inst.dueDate)], ['Amount', inr(inst.amount)],
    ]),
    rule ? `<div style="padding:14px 16px;border-radius:12px;background:#FEF2F2;border:1px solid #FECACA;margin:0 0 16px;font-size:13px;line-height:1.6;color:#7F1D1D">
      <b>Avoid the late fee.</b> If this installment is not paid on time, a late fee of <b>${inr(lateFeeIfMissed)}</b> will be added.<br/>
      How it is calculated: ${esc(rule)}.</div>` : '',
    `<div style="font-size:13px;color:#334155;line-height:1.7"><b>How to pay:</b> open the Yamuna Infra app → <b>Payments</b> → tap <b>Pay now</b> on this installment (UPI, card or net banking via Cashfree). You get a receipt instantly.</div>`,
  ].join('');
  return {
    subject: `Reminder: ${inr(inst.amount)} due ${when} — ${inst.label}`,
    html: layout({ preheader: `${inst.label} of ${inr(inst.amount)} is due ${when}.`, heading: `Your installment is due ${when}`, intro: `Dear ${esc(name || 'Resident')}, this is a friendly reminder about your upcoming payment.`, body }),
    text: `${inst.label} of ${inr(inst.amount)} is due ${when} (${fdate(inst.dueDate)}).${rule ? ` Late fee if missed: ${inr(lateFeeIfMissed)} (${rule}).` : ''}`,
  };
}

// ------------------------------------------------------------------ docket
function docketUploaded({ name, title, downloadUrl }) {
  return {
    subject: `Your booking docket is ready — ${title}`,
    html: layout({
      preheader: 'Your booking docket PDF is attached.',
      heading: 'Your booking docket is ready 📄',
      intro: `Dear ${esc(name || 'Resident')}, the office has shared your booking docket <b>${esc(title)}</b>. The PDF is attached to this email — download it straight from here.`,
      body: `<div style="font-size:13px;color:#334155;line-height:1.7">You can also find it any time in the app under <b>Home → Booking Docket</b>, where the Download button saves it to your phone.</div>`,
      cta: downloadUrl ? { href: downloadUrl, label: 'Download PDF' } : null,
    }),
    text: `Your booking docket "${title}" is attached.${downloadUrl ? ` Download: ${downloadUrl}` : ''}`,
  };
}

module.exports = { welcome, paymentReceipt, dueReminder, docketUploaded, layout, kvTable, inr, fdate, propName, lateRule };
