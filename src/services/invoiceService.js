const PDFDocument = require('pdfkit');
const PaymentPlanModel = require('../models/PaymentPlanModel');

const inr = n => 'Rs ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fdate = d => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-');

async function buildStatementData(propertyId) {
  const ctx = await PaymentPlanModel.getContext(propertyId);
  if (!ctx) return null;
  const plan = await PaymentPlanModel.getPlan(propertyId);
  const summary = await PaymentPlanModel.getSummary(propertyId);
  return { ctx, plan, summary };
}

const PRIMARY = '#2E4374';
const LEFT = 40;
const RIGHT = 555;

// Stream a structured A4 statement/invoice PDF to an Express response.
async function streamStatementPdf(res, propertyId) {
  const data = await buildStatementData(propertyId);
  if (!data) { res.status(404).json({ success: false, message: 'Property not found' }); return; }
  const { ctx, plan, summary } = data;

  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="statement-${String(ctx.flatNo || ctx.propertyId).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60)}.pdf"`);
  doc.pipe(res);
  drawStatement(doc, data);
  doc.end();
}

// Same statement as a Buffer (for email attachments). null if no property.
async function statementPdfBuffer(propertyId, opts) {
  const data = await buildStatementData(propertyId);
  if (!data) return null;
  return toBuffer(doc => drawStatement(doc, data, opts));
}

function toBuffer(draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try { draw(doc); doc.end(); } catch (e) { reject(e); }
  });
}

// Draw one property's statement starting on the current page.
function drawStatement(doc, data, { heading = 'Payment Statement & Invoice' } = {}) {
  const { ctx, plan, summary } = data;

  // ---- header ----
  doc.rect(0, 0, 595, 92).fill(PRIMARY);
  doc.fillColor('#fff').fontSize(20).font('Helvetica-Bold').text('Shri Yamuna Infra', LEFT, 26);
  doc.fontSize(10).font('Helvetica').text(heading, LEFT, 52);
  doc.fontSize(9).text(`Generated: ${fdate(new Date().toISOString())}`, 0, 30, { align: 'right', width: RIGHT });
  doc.fontSize(9).text(`Statement #YI-${ctx.propertyId}`, 0, 44, { align: 'right', width: RIGHT });

  let y = 108;
  doc.fillColor('#111');

  // ---- resident + property ----
  doc.fontSize(11).font('Helvetica-Bold').text('Resident', LEFT, y);
  doc.font('Helvetica').fontSize(10);
  doc.text(ctx.residentName || '-', LEFT, y + 16);
  doc.text(ctx.residentEmail || '-', LEFT, y + 30);
  doc.text(ctx.residentMobile ? `+91 ${ctx.residentMobile}` : '-', LEFT, y + 44);

  doc.fontSize(11).font('Helvetica-Bold').text('Property', 320, y);
  doc.font('Helvetica').fontSize(10);
  doc.text([ctx.label, ctx.flatNo].filter(Boolean).join(' / ') || 'Property', 320, y + 16);
  doc.text([ctx.projectName, ctx.tower && `Tower ${ctx.tower}`].filter(Boolean).join(' / ') || '-', 320, y + 30);
  doc.text([ctx.addressLine, ctx.city, ctx.state, ctx.pincode].filter(Boolean).join(', ') || '-', 320, y + 44, { width: 235 });

  y += 74;

  // ---- statistics (as of today) ----
  doc.roundedRect(LEFT, y, RIGHT - LEFT, 56, 6).fill('#EEF2FF');
  const stats = [
    ['Agreement value', inr(summary.totalAgreementValue)],
    ['Paid till date', inr(summary.totalPaid)],
    ['Outstanding', inr(summary.outstanding)],
    ['Late charges', inr(summary.lateCharges)],
    ['Total payable', inr(summary.totalPayable)],
  ];
  const sw = (RIGHT - LEFT) / stats.length;
  stats.forEach((s, i) => {
    const x = LEFT + i * sw;
    doc.fillColor('#64748B').fontSize(7.5).font('Helvetica').text(s[0].toUpperCase(), x + 8, y + 9, { width: sw - 12 });
    doc.fillColor(PRIMARY).fontSize(12).font('Helvetica-Bold').text(s[1], x + 8, y + 24, { width: sw - 12 });
  });
  y += 66;

  // ---- next due highlight ----
  if (summary.nextDue) {
    doc.roundedRect(LEFT, y, RIGHT - LEFT, 34, 6).fillAndStroke('#FFF7ED', '#FED7AA');
    doc.fillColor('#9A3412').fontSize(9).font('Helvetica-Bold').text('NEXT DUE', LEFT + 10, y + 7);
    doc.fillColor('#111').fontSize(13).font('Helvetica-Bold')
      .text(`${inr(Number(summary.nextDue.amount) + Number(summary.nextDue.lateFee || 0))}  -  ${summary.nextDue.label}`, LEFT + 10, y + 18);
    doc.fillColor('#9A3412').fontSize(10).font('Helvetica')
      .text(`due ${fdate(summary.nextDue.dueDate)} (${String(summary.nextDue.status).toUpperCase()})`, 0, y + 12, { align: 'right', width: RIGHT - 10 });
    y += 44;
  }

  // ---- plan line ----
  if (plan) {
    doc.fillColor('#334155').fontSize(8.5).font('Helvetica').text(
      [`Down payment: ${inr(plan.downpayment)}`,
       `${plan.installmentCount} installments of ${inr(plan.installmentAmount)} (${plan.frequency})`,
       `First due ${fdate(plan.firstDueDate)}`, `Ends ${fdate(plan.endDate)}`,
       plan.lateFeeEnabled ? `Late fee: ${plan.lateFeeType === 'percent' ? plan.lateFeeValue + '%' : inr(plan.lateFeeValue)} after ${plan.lateFeeGraceDays}d` : 'No late fee',
      ].join('   |   '), LEFT, y, { width: RIGHT - LEFT });
    y = doc.y + 10;
  }

  // ---- sections ----
  y = section(doc, y, 'OVERDUE', '#B91C1C', summary.overdue, true);
  y = section(doc, y, 'DUE / UPCOMING', '#B45309', [...summary.due, ...summary.upcoming], true);
  y = section(doc, y, 'PAID', '#15803D', summary.paid, false);

  // ---- totals ----
  if (y > 760) { doc.addPage(); y = 50; }
  y += 6;
  doc.moveTo(LEFT, y).lineTo(RIGHT, y).strokeColor('#CBD5E1').stroke();
  y += 8;
  doc.fillColor('#111').fontSize(10).font('Helvetica-Bold');
  doc.text(`Total paid: ${inr(summary.totalPaid)}`, LEFT, y);
  doc.text(`Outstanding: ${inr(summary.outstanding)}`, 200, y);
  if (summary.lateCharges > 0) doc.fillColor('#B91C1C').text(`+ Late: ${inr(summary.lateCharges)}`, 360, y);
  doc.fillColor(PRIMARY).text(`Payable: ${inr(summary.totalPayable)}`, 0, y, { align: 'right', width: RIGHT });

  doc.fontSize(8).fillColor('#94A3B8').font('Helvetica')
    .text('System-generated statement from Shri Yamuna Infra. Amounts are computed as of the generation date. For queries, contact the office.',
      LEFT, 808, { width: RIGHT - LEFT, align: 'center' });
}

// Render one labelled section table; returns the new y.
function section(doc, y, title, color, rows, showStatus) {
  if (!rows || rows.length === 0) return y;
  if (y > 740) { doc.addPage(); y = 50; }
  doc.fillColor(color).fontSize(10).font('Helvetica-Bold').text(`${title} (${rows.length})`, LEFT, y);
  y += 15;

  const cols = showStatus
    ? [['#', LEFT, 22], ['Installment', LEFT + 22, 150], ['Due', LEFT + 172, 75], ['Amount', LEFT + 247, 75], ['Late', LEFT + 322, 60], ['Status', LEFT + 382, 70], ['', LEFT + 452, 103]]
    : [['#', LEFT, 22], ['Installment', LEFT + 22, 150], ['Paid on', LEFT + 172, 80], ['Amount', LEFT + 252, 80], ['Method', LEFT + 332, 90], ['Source', LEFT + 422, 80], ['Txn', LEFT + 502, 53]];

  doc.rect(LEFT, y, RIGHT - LEFT, 16).fill('#F1F5F9');
  doc.fillColor('#475569').fontSize(7.5).font('Helvetica-Bold');
  cols.forEach(c => doc.text(c[0], c[1] + 3, y + 4, { width: c[2] - 5 }));
  y += 18;

  doc.font('Helvetica').fontSize(8);
  for (const r of rows) {
    if (y > 800) { doc.addPage(); y = 50; }
    doc.fillColor('#111');
    if (showStatus) {
      doc.text(String(r.seq), cols[0][1] + 3, y, { width: cols[0][2] - 5 });
      doc.text(r.label, cols[1][1] + 3, y, { width: cols[1][2] - 5 });
      doc.text(fdate(r.dueDate), cols[2][1] + 3, y, { width: cols[2][2] - 5 });
      doc.text(inr(r.amount), cols[3][1] + 3, y, { width: cols[3][2] - 5 });
      doc.fillColor(r.lateFee > 0 ? '#B91C1C' : '#94A3B8').text(r.lateFee > 0 ? inr(r.lateFee) : '-', cols[4][1] + 3, y, { width: cols[4][2] - 5 });
      doc.fillColor(color).text(String(r.status).toUpperCase(), cols[5][1] + 3, y, { width: cols[5][2] - 5 });
    } else {
      doc.text(String(r.seq), cols[0][1] + 3, y, { width: cols[0][2] - 5 });
      doc.text(r.label, cols[1][1] + 3, y, { width: cols[1][2] - 5 });
      doc.text(fdate(r.paidAt), cols[2][1] + 3, y, { width: cols[2][2] - 5 });
      doc.text(inr(r.paidAmount ?? r.amount), cols[3][1] + 3, y, { width: cols[3][2] - 5 });
      doc.text(r.method || '-', cols[4][1] + 3, y, { width: cols[4][2] - 5 });
      doc.text(r.source || '-', cols[5][1] + 3, y, { width: cols[5][2] - 5 });
      doc.fillColor('#94A3B8').fontSize(6.5).text(r.txnId || '-', cols[6][1] + 3, y, { width: cols[6][2] - 5 });
      doc.fontSize(8);
    }
    y += 14;
    doc.moveTo(LEFT, y - 3).lineTo(RIGHT, y - 3).strokeColor('#F1F5F9').stroke();
  }
  return y + 8;
}

// ---------------------------------------------------------------------------
// Payment receipt / voucher — one page, every detail of one transaction.
//   r = { receiptNo, title, paidAt, amount, resident:{name,email,mobile},
//         items:[{ description, detail?, amount }], payment:[[label, value]...],
//         property?: ctx, balance?: [[label, value]...], note? }
// ---------------------------------------------------------------------------
// Built-in PDF fonts are WinAnsi: no ₹ or arrows.
const pdfText = v => String(v ?? '').replace(/₹s?/g, 'Rs ').replace(/[→⟶]/g, 'to');
function cleanReceipt(r) {
  const rows = list => (list || []).map(([k, v]) => [k, v == null ? v : pdfText(v)]);
  return { ...r, payment: rows(r.payment), balance: rows(r.balance), note: r.note && pdfText(r.note),
    items: (r.items || []).map(i => ({ ...i, description: pdfText(i.description), detail: i.detail && pdfText(i.detail) })) };
}

function receiptPdfBuffer(raw) {
  const r = cleanReceipt(raw);
  return toBuffer(doc => {
    doc.rect(0, 0, 595, 92).fill(PRIMARY);
    doc.fillColor('#fff').fontSize(20).font('Helvetica-Bold').text('Shri Yamuna Infra', LEFT, 26);
    doc.fontSize(10).font('Helvetica').text(r.title || 'Payment Receipt', LEFT, 52);
    doc.fontSize(9).text(`Receipt #${r.receiptNo}`, 0, 30, { align: 'right', width: RIGHT });
    doc.fontSize(9).text(`Date: ${fdatetime(r.paidAt)}`, 0, 44, { align: 'right', width: RIGHT });

    let y = 110;
    // PAID stamp + amount
    doc.roundedRect(LEFT, y, RIGHT - LEFT, 60, 8).fill('#ECFDF5');
    doc.fillColor('#047857').fontSize(9).font('Helvetica-Bold').text('AMOUNT PAID', LEFT + 14, y + 12);
    doc.fillColor('#065F46').fontSize(22).text(inr(r.amount), LEFT + 14, y + 26);
    doc.roundedRect(RIGHT - 110, y + 16, 96, 28, 6).lineWidth(2).strokeColor('#059669').stroke();
    doc.fillColor('#059669').fontSize(14).text('PAID', RIGHT - 110, y + 23, { width: 96, align: 'center' });
    y += 76;

    // Billed to / property
    doc.fillColor('#111').fontSize(11).font('Helvetica-Bold').text('Received from', LEFT, y);
    doc.font('Helvetica').fontSize(10);
    doc.text(r.resident?.name || '-', LEFT, y + 16);
    doc.text(r.resident?.email || '-', LEFT, y + 30);
    doc.text(r.resident?.mobile ? `+91 ${r.resident.mobile}` : '-', LEFT, y + 44);
    if (r.property) {
      const p = r.property;
      doc.fontSize(11).font('Helvetica-Bold').text('Property', 320, y);
      doc.font('Helvetica').fontSize(10);
      doc.text([p.label, p.flatNo].filter(Boolean).join(' / ') || 'Property', 320, y + 16, { width: 235 });
      doc.text([p.projectName, p.tower && `Tower ${p.tower}`, p.floor != null && p.floor !== '' && `Floor ${p.floor}`].filter(Boolean).join(' / ') || '-', 320, y + 30, { width: 235 });
      doc.text([p.city, p.state, p.pincode].filter(Boolean).join(', ') || '-', 320, y + 44, { width: 235 });
    }
    y += 72;

    // Items
    doc.rect(LEFT, y, RIGHT - LEFT, 18).fill('#F1F5F9');
    doc.fillColor('#475569').fontSize(8).font('Helvetica-Bold');
    doc.text('DESCRIPTION', LEFT + 8, y + 5);
    doc.text('AMOUNT', 0, y + 5, { align: 'right', width: RIGHT - 8 });
    y += 24;
    for (const it of r.items || []) {
      doc.fillColor('#111').fontSize(10).font('Helvetica-Bold').text(it.description, LEFT + 8, y, { width: 380 });
      doc.font('Helvetica').text(inr(it.amount), 0, y, { align: 'right', width: RIGHT - 8 });
      y += 14;
      if (it.detail) { doc.fillColor('#64748B').fontSize(8.5).text(it.detail, LEFT + 8, y, { width: 400 }); y += doc.heightOfString(it.detail, { width: 400 }) + 2; }
      y += 6;
      doc.moveTo(LEFT, y - 3).lineTo(RIGHT, y - 3).strokeColor('#E2E8F0').stroke();
    }
    doc.fillColor(PRIMARY).fontSize(11).font('Helvetica-Bold').text('Total paid', LEFT + 8, y + 4);
    doc.text(inr(r.amount), 0, y + 4, { align: 'right', width: RIGHT - 8 });
    y += 30;

    // Transaction details
    const table = (title, rows) => {
      if (!rows || !rows.length) return;
      doc.fillColor('#111').fontSize(11).font('Helvetica-Bold').text(title, LEFT, y);
      y += 16;
      rows.filter(([, v]) => v != null && v !== '').forEach(([k, v], i) => {
        if (i % 2 === 0) doc.rect(LEFT, y - 3, RIGHT - LEFT, 16).fill('#F8FAFC');
        doc.fillColor('#64748B').fontSize(9).font('Helvetica').text(k, LEFT + 8, y, { width: 180 });
        doc.fillColor('#111').font('Helvetica-Bold').text(String(v), LEFT + 190, y, { width: RIGHT - LEFT - 200 });
        y += 16;
      });
      y += 10;
    };
    table('Transaction details', r.payment);
    table('Account after this payment', r.balance);

    if (r.note) { doc.fillColor('#475569').fontSize(9).font('Helvetica').text(r.note, LEFT, y, { width: RIGHT - LEFT }); }
    doc.fontSize(8).fillColor('#94A3B8').font('Helvetica')
      .text('This is a computer-generated receipt from Shri Yamuna Infra and does not need a signature. Keep it for your records.',
        LEFT, 790, { width: RIGHT - LEFT, align: 'center' });
  });
}

// ---------------------------------------------------------------------------
// Account summary (sent when an account is created): personal details, every
// property, then each property's full payment schedule.
// ---------------------------------------------------------------------------
async function accountPdfBuffer(user, propertyIds) {
  const datas = [];
  for (const id of propertyIds) { const d = await buildStatementData(id); if (d) datas.push(d); }
  return toBuffer(doc => {
    doc.rect(0, 0, 595, 92).fill(PRIMARY);
    doc.fillColor('#fff').fontSize(20).font('Helvetica-Bold').text('Shri Yamuna Infra', LEFT, 26);
    doc.fontSize(10).font('Helvetica').text('Welcome — Account Summary', LEFT, 52);
    doc.fontSize(9).text(`Generated: ${fdate(new Date().toISOString())}`, 0, 30, { align: 'right', width: RIGHT });
    doc.fontSize(9).text(`Customer ID: YI-C-${user.id}`, 0, 44, { align: 'right', width: RIGHT });
    let y = 112;
    const kv = (rows) => {
      rows.filter(([, v]) => v != null && v !== '').forEach(([k, v], i) => {
        if (i % 2 === 0) doc.rect(LEFT, y - 3, RIGHT - LEFT, 16).fill('#F8FAFC');
        doc.fillColor('#64748B').fontSize(9).font('Helvetica').text(k, LEFT + 8, y, { width: 170 });
        doc.fillColor('#111').font('Helvetica-Bold').text(String(v), LEFT + 180, y, { width: RIGHT - LEFT - 190 });
        y += 16;
      });
    };
    doc.fillColor(PRIMARY).fontSize(13).font('Helvetica-Bold').text('Personal details', LEFT, y); y += 20;
    kv([
      ['Name', user.name], ['Mobile', user.mobile ? `+91 ${user.mobile}` : null], ['Email', user.email],
      ['Address', [user.addressLine, user.city, user.state, user.pincode].filter(Boolean).join(', ')],
      ['Customer since', fdate(user.createdAt || new Date().toISOString())],
    ]);
    y += 14;
    doc.fillColor(PRIMARY).fontSize(13).font('Helvetica-Bold').text(`Your properties (${datas.length})`, LEFT, y); y += 20;
    for (const { ctx, plan, summary } of datas) {
      if (y > 640) { doc.addPage(); y = 50; }
      doc.roundedRect(LEFT, y, RIGHT - LEFT, 18, 4).fill('#EEF2FF');
      doc.fillColor(PRIMARY).fontSize(10).font('Helvetica-Bold')
        .text([ctx.projectName, ctx.tower && `Tower ${ctx.tower}`, ctx.flatNo && `Unit ${ctx.flatNo}`].filter(Boolean).join(' · ') || ctx.label || 'Property', LEFT + 8, y + 5);
      y += 24;
      kv([
        ['Type', ctx.propertyType], ['Floor', ctx.floor], ['Area', ctx.areaSqft ? `${Number(ctx.areaSqft).toLocaleString('en-IN')} sq.ft` : null],
        ['Address', [ctx.addressLine, ctx.city, ctx.state, ctx.pincode].filter(Boolean).join(', ')],
        ['Agreement value', inr(summary.totalAgreementValue)],
        ['Down payment', plan ? inr(plan.downpayment) : null],
        ['Installments', plan && plan.installmentCount ? `${plan.installmentCount} × ${inr(plan.installmentAmount)} (${plan.frequency})` : `${summary.installments.length}`],
        ['First due / last due', plan ? `${fdate(plan.firstDueDate)}  to  ${fdate(plan.endDate)}` : null],
        ['Paid till date', inr(summary.totalPaid)], ['Outstanding', inr(summary.outstanding)],
        ['Late fee rule', plan && plan.lateFeeEnabled ? `${plan.lateFeeType === 'percent' ? `${plan.lateFeeValue}% of the installment` : inr(plan.lateFeeValue)} if unpaid ${plan.lateFeeGraceDays} day(s) after the due date` : 'No late fee'],
      ]);
      y += 12;
    }
    doc.fontSize(8).fillColor('#94A3B8').font('Helvetica')
      .text('The full payment schedule for each property follows on the next pages.', LEFT, 790, { width: RIGHT - LEFT, align: 'center' });
    for (const d of datas) { doc.addPage(); drawStatement(doc, d, { heading: 'Payment Schedule' }); }
  });
}

function fdatetime(d) {
  const dt = d ? new Date(d) : new Date();
  return dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}

module.exports = { streamStatementPdf, buildStatementData, statementPdfBuffer, receiptPdfBuffer, accountPdfBuffer, fdatetime };
