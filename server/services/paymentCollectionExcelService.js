const ExcelJS = require('exceljs');
const db = require('../config/db');
const { getDaysInMonth, parseCustomDays, billCoversMonth } = require('./billingService');
const { calculateDeliveryChargesForCustomerDay } = require('./deliveryChargeService');

const NOISE_FLAT_TOKENS = new Set([
  'FLAT', 'FLT', 'APT', 'APARTMENT', 'NO', 'NUM', 'NUMBER',
  'BLOCK', 'BLK', 'WING', 'TOWER', 'TWR'
]);

function parseFlatTokens(flatNo) {
  const raw = String(flatNo || '').trim().toUpperCase();
  if (!raw) return [];
  const matches = raw.match(/[A-Z]+|\d+/g);
  if (!matches || matches.length === 0) return [];
  const tokens = matches.map((tok) => (/^\d+$/.test(tok) ? parseInt(tok, 10) : tok));
  const filtered = tokens.filter((tok) => typeof tok === 'number' || !NOISE_FLAT_TOKENS.has(tok));
  return filtered.length > 0 ? filtered : tokens;
}

function compareFlatNumbers(aFlat, bFlat) {
  const aTokens = parseFlatTokens(aFlat);
  const bTokens = parseFlatTokens(bFlat);
  if (aTokens.length === 0 && bTokens.length === 0) return 0;
  if (aTokens.length === 0) return 1;
  if (bTokens.length === 0) return -1;
  const minLen = Math.min(aTokens.length, bTokens.length);
  for (let i = 0; i < minLen; i++) {
    const ta = aTokens[i];
    const tb = bTokens[i];
    if (ta === tb) continue;
    if (typeof ta === 'number' && typeof tb === 'number') return ta - tb;
    if (typeof ta === 'number') return -1;
    if (typeof tb === 'number') return 1;
    const cmp = String(ta).localeCompare(String(tb));
    if (cmp !== 0) return cmp;
  }
  return aTokens.length - bTokens.length;
}

function toNum(val) {
  const n = parseFloat(val);
  return Number.isFinite(n) ? parseFloat(n.toFixed(2)) : 0;
}

function sortCustomersForSheet(a, b) {
  const orderA = Number(a.zone_route_order || 9999);
  const orderB = Number(b.zone_route_order || 9999);
  if (orderA !== orderB) return orderA - orderB;

  const zoneCmp = String(a.zone_name || '').localeCompare(String(b.zone_name || ''));
  if (zoneCmp !== 0) return zoneCmp;

  const flatCmp = compareFlatNumbers(a.flat_no, b.flat_no);
  if (flatCmp !== 0) return flatCmp;

  return String(a.name || '').localeCompare(String(b.name || ''));
}

/**
 * Estimates a customer's monthly subscription amount when no saved bill exists yet for targetMonth,
 * so newly added customers immediately show their expected payment amount in the collection Excel.
 */
function projectSubscriptionTotalForMonth(customer, subs, targetMonth) {
  if (!Array.isArray(subs) || subs.length === 0) return 0;
  const daysInMonth = getDaysInMonth(targetMonth);
  const [y, m] = targetMonth.split('-').map(Number);
  let total = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const dayDate = `${targetMonth}-${String(d).padStart(2, '0')}`;
    const dow = new Date(y, m - 1, d).getDay();

    const daySubs = subs.filter((s) => {
      if (s.start_date > dayDate) return false;
      if (s.end_date && String(s.end_date).trim() !== '' && s.end_date < dayDate) return false;
      const customDows = parseCustomDays(s.custom_days);
      if (customDows && customDows.length > 0) return customDows.includes(dow);
      if (s.frequency === 'ALTERNATE_DAYS') {
        const startDay = parseInt(String(s.start_date || '').split('-')[2], 10) || 1;
        return (d - startDay) % 2 === 0;
      }
      return true;
    });

    if (daySubs.length === 0) continue;

    const items = daySubs.map((s) => ({
      subscriptionId: s.id,
      productId: s.product_id,
      productName: s.product_name,
      category: s.category,
      variantLabel: s.variant_label,
      unitVolumeLitres: s.unit_volume_litres,
      quantity: Number(s.quantity || 0),
      sellingPrice: Number(s.selling_price || 0),
      deliveryChargeType: s.delivery_charge_type,
      fixedDeliveryCharge: s.fixed_delivery_charge
    }));

    const calculated = calculateDeliveryChargesForCustomerDay(customer, items);
    for (const item of calculated) {
      total += (Number(item.sellingPrice || 0) * Number(item.quantity || 0)) + Number(item.deliveryCharge || 0);
    }
  }

  return toNum(total);
}

/**
 * Compiles live customer payment collection data separated into Prepaid (Advance),
 * Postpaid, and Other (Weekly/Daily/Coupon) groups for a selected month (YYYY-MM).
 * Always pulls current portal customers so newly added customers appear immediately.
 */
async function compilePaymentCollectionData(targetMonth, agentId = 1) {
  const daysInMonth = getDaysInMonth(targetMonth);
  const monthStart = `${targetMonth}-01`;
  const monthEnd = `${targetMonth}-${String(daysInMonth).padStart(2, '0')}`;

  const [customers, subscriptions, candidateBills, monthDeliveries, monthPayments] = await Promise.all([
    db.prepare(`
      SELECT c.*, z.name as zone_name, z.route_order as zone_route_order
      FROM customers c
      LEFT JOIN zones z ON c.zone_id = z.id
      WHERE c.status = 'ACTIVE' AND COALESCE(c.agent_id, 1) = ?
    `).all(agentId),
    db.prepare(`
      SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
             p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge
      FROM subscriptions s
      JOIN products p ON s.product_id = p.id
      JOIN customers c ON s.customer_id = c.id
      WHERE COALESCE(c.agent_id, 1) = ? AND c.status = 'ACTIVE' AND s.is_active = 1
        AND s.start_date <= ?
        AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
    `).all(agentId, monthEnd, monthStart),
    db.prepare(`
      SELECT b.*
      FROM bills b
      JOIN customers c ON b.customer_id = c.id
      WHERE COALESCE(c.agent_id, 1) = ? AND b.status != 'CANCELLED'
        AND (b.billing_month = ? OR b.billing_month LIKE '% to %' OR (b.start_date IS NOT NULL AND b.end_date IS NOT NULL AND b.start_date <= ? AND b.end_date >= ?))
      ORDER BY b.id DESC
    `).all(agentId, targetMonth, monthEnd, monthStart),
    db.prepare(`
      SELECT d.customer_id, COALESCE(SUM(d.total_amount), 0) as delivered_total, COUNT(*) as del_count
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      WHERE COALESCE(c.agent_id, 1) = ? AND d.delivery_date >= ? AND d.delivery_date <= ? AND d.status = 'DELIVERED'
      GROUP BY d.customer_id
    `).all(agentId, monthStart, monthEnd),
    db.prepare(`
      SELECT p.customer_id, COALESCE(SUM(p.amount), 0) as paid_in_month
      FROM payments p
      JOIN customers c ON p.customer_id = c.id
      WHERE COALESCE(c.agent_id, 1) = ? AND p.payment_date >= ? AND p.payment_date <= ?
        AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
        AND (p.notes IS NULL OR LOWER(p.notes) NOT LIKE '%coupon book%')
      GROUP BY p.customer_id
    `).all(agentId, monthStart, monthEnd)
  ]);

  const subsByCust = new Map();
  for (const s of (subscriptions || [])) {
    if (!subsByCust.has(s.customer_id)) subsByCust.set(s.customer_id, []);
    subsByCust.get(s.customer_id).push(s);
  }

  const billsByCust = new Map();
  for (const b of (candidateBills || [])) {
    if (!billCoversMonth(b, targetMonth)) continue;
    if (!billsByCust.has(b.customer_id)) billsByCust.set(b.customer_id, []);
    billsByCust.get(b.customer_id).push(b);
  }

  const delTotalByCust = new Map();
  for (const d of (monthDeliveries || [])) {
    delTotalByCust.set(d.customer_id, toNum(d.delivered_total));
  }

  const paidInMonthByCust = new Map();
  for (const pm of (monthPayments || [])) {
    paidInMonthByCust.set(pm.customer_id, toNum(pm.paid_in_month));
  }

  const sortedCustomers = [...(customers || [])].sort(sortCustomersForSheet);

  const prepaidRows = [];
  const postpaidRows = [];
  const otherRows = [];

  for (const cust of sortedCustomers) {
    const custSubs = subsByCust.get(cust.id) || [];
    const custBills = billsByCust.get(cust.id) || [];
    const primaryBills = custBills.filter((b) => b.billing_type !== 'PREPAID_ADDON');
    const addonBills = custBills.filter((b) => b.billing_type === 'PREPAID_ADDON');
    const primaryBill = primaryBills[0] || null;
    const deliveredAmt = delTotalByCust.get(cust.id) || 0;
    const monthPaidAmt = paidInMonthByCust.get(cust.id) || 0;

    let billRef = 'New / Live Estimate';
    let previousDue = 0;
    let thisMonthBill = 0;
    let portalPaidOrAdv = 0;
    let amountToPay = 0;

    if (custBills.length > 0) {
      const relevantBills = primaryBill ? [primaryBill, ...addonBills] : addonBills;
      billRef = relevantBills.map((b) => b.bill_number).filter(Boolean).join(', ') || 'Monthly Bill';
      previousDue = toNum(primaryBill ? primaryBill.previous_due : 0);

      for (const b of relevantBills) {
        const isMerged = String(b.billing_month || '').includes(' to ');
        if (isMerged && b.status === 'PAID') {
          thisMonthBill = toNum(thisMonthBill + Number(b.gross_amount || 0));
          portalPaidOrAdv = toNum(portalPaidOrAdv + Number(b.gross_amount || 0));
        } else {
          thisMonthBill = toNum(thisMonthBill + Number(b.gross_amount || 0));
          portalPaidOrAdv = toNum(portalPaidOrAdv + Number(b.advance_adjusted || 0) + Number(b.paid_amount || 0));
          amountToPay = toNum(amountToPay + Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0)));
        }
      }
      amountToPay = toNum(amountToPay + previousDue);
    } else {
      // Newly added customer or customer without a generated bill yet
      const projectedSub = projectSubscriptionTotalForMonth(cust, custSubs, targetMonth);
      if (cust.billing_type === 'POSTPAID' || cust.customer_category === 'BULK_HOTEL') {
        thisMonthBill = deliveredAmt > 0 ? deliveredAmt : projectedSub;
        billRef = deliveredAmt > 0 ? 'Delivered (No Bill Yet)' : (projectedSub > 0 ? 'New / Sub Estimate' : 'No Active Order');
      } else {
        thisMonthBill = projectedSub;
        billRef = projectedSub > 0 ? 'New / Sub Estimate' : 'No Active Order';
      }

      const walletAdv = Math.max(0, toNum(cust.advance_balance));
      const priorPend = Math.max(0, toNum(cust.pending_balance));
      previousDue = priorPend;

      if (cust.billing_type === 'COUPON') {
        thisMonthBill = 0;
        previousDue = priorPend;
        portalPaidOrAdv = monthPaidAmt;
        amountToPay = priorPend;
        billRef = `Coupons Bal: ${cust.coupon_balance || 0}`;
      } else {
        const appliedAdv = Math.min(walletAdv, thisMonthBill);
        portalPaidOrAdv = toNum(appliedAdv + monthPaidAmt);
        amountToPay = toNum(Math.max(0, thisMonthBill - appliedAdv) + previousDue);
      }
    }

    const planDetail = custSubs.length > 0
      ? custSubs.map((s) => `${s.product_name} (${s.variant_label}) × ${s.quantity}`).join(', ')
      : (cust.customer_category === 'BULK_HOTEL' ? 'Bulk / Hotel Order' : 'No active subscription');

    const rowObj = {
      customer_id: cust.id,
      flat_no: cust.flat_no || '—',
      name: cust.name || 'Customer',
      phone: cust.phone || '—',
      zone_route: [cust.zone_name, cust.route].filter(Boolean).join(' • ') || 'General',
      customer_category: cust.customer_category || 'HOUSE',
      billing_type: cust.billing_type || 'POSTPAID',
      delivery_charge_type: cust.delivery_charge_type || 'STANDARD',
      bill_ref: billRef,
      subscription_summary: planDetail,
      previous_due: previousDue,
      this_month_bill: thisMonthBill,
      portal_paid_or_adv: portalPaidOrAdv,
      amount_to_pay: amountToPay,
      wallet_advance: toNum(cust.advance_balance)
    };

    if (cust.billing_type === 'PREPAID') {
      prepaidRows.push(rowObj);
    } else if (cust.billing_type === 'POSTPAID') {
      postpaidRows.push(rowObj);
    } else {
      otherRows.push(rowObj);
    }
  }

  return {
    targetMonth,
    prepaidRows,
    postpaidRows,
    otherRows
  };
}

function buildCollectionWorksheet(wb, sheetName, rows, {
  title,
  subtitle,
  portalHeaderBg,
  targetMonth
}) {
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: 'frozen', xSplit: 0, ySplit: 5 }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    }
  });

  // Column widths sized cleanly to prevent truncation while keeping the sheet fit-friendly
  ws.columns = [
    { key: 'sno', width: 6 },
    { key: 'flat', width: 13 },
    { key: 'name', width: 24 },
    { key: 'phone', width: 14 },
    { key: 'zoneRoute', width: 26 },
    { key: 'billRef', width: 19 },
    { key: 'prevDue', width: 14 },
    { key: 'monthBill', width: 15 },
    { key: 'portalPaid', width: 16 },
    { key: 'toPay', width: 17 },
    { key: 'greenMark', width: 14 },
    { key: 'greenAmt', width: 16 },
    { key: 'greenBal', width: 16 },
    { key: 'greenDate', width: 14 },
    { key: 'greenNote', width: 24 }
  ];

  // Row 1: Title Banner
  ws.mergeCells('A1:O1');
  const titleCell = ws.getCell('A1');
  titleCell.value = `NANDINI MILK PARLOUR — ${title}`;
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: portalHeaderBg } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(1).height = 26;

  // Row 2: Subtitle / live timestamp
  ws.mergeCells('A2:O2');
  const subCell = ws.getCell('A2');
  subCell.value = `${subtitle} | Month: ${targetMonth} | Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | All new portal customers auto-included`;
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: '475569' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(2).height = 19;

  // Row 3: Quick Reference Bar
  ws.mergeCells('A3:O3');
  const tipCell = ws.getCell('A3');
  tipCell.value = 'TIP: Use the GREEN block on the right (Cols K–O) to mark PAID, enter Amt Received, Date & UPI/Cash note. Balance Left (Col M) updates automatically!';
  tipCell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: '166534' } };
  tipCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'DCFCE7' } };
  tipCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(3).height = 20;

  // Row 4: Group Super-Header (Portal Details vs Simple Green Record Block)
  ws.mergeCells('A4:J4');
  const leftSuper = ws.getCell('A4');
  leftSuper.value = 'CUSTOMER DETAILS & PORTAL AMOUNT TO PAY';
  leftSuper.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFF' } };
  leftSuper.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: portalHeaderBg } };
  leftSuper.alignment = { vertical: 'middle', horizontal: 'center' };

  ws.mergeCells('K4:O4');
  const rightSuper = ws.getCell('K4');
  rightSuper.value = 'SIMPLE GREEN PAYMENT RECORD BLOCK (MARK YOUR REFERENCE HERE)';
  rightSuper.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFF' } };
  rightSuper.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '15803D' } };
  rightSuper.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(4).height = 22;

  // Row 5: Column Headers
  const headerRow = ws.getRow(5);
  headerRow.values = [
    'S.No',
    'Flat / Unit',
    'Customer Name',
    'Phone',
    'Zone & Route',
    'Bill # / Source',
    'Prev Due (₹)',
    'Month Bill (₹)',
    'Adv / Paid (₹)',
    'Amount to Pay (₹)',
    'Mark Status',
    'Amt Received (₹)',
    'Balance Left (₹)',
    'Paid Date',
    'Mode / Ref Note'
  ];
  headerRow.height = 28;
  for (let c = 1; c <= 15; c++) {
    const cell = headerRow.getCell(c);
    const isGreenBlock = c >= 11;
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: isGreenBlock ? '16A34A' : '1E293B' }
    };
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFF' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: '94A3B8' } },
      bottom: { style: 'medium', color: { argb: '0F172A' } },
      left: { style: c === 11 ? 'thick' : 'thin', color: { argb: c === 11 ? '14532D' : '94A3B8' } },
      right: { style: 'thin', color: { argb: '94A3B8' } }
    };
  }

  ws.autoFilter = { from: 'A5', to: 'O5' };

  const startDataRow = 6;
  rows.forEach((r, idx) => {
    const rowNum = startDataRow + idx;
    const row = ws.getRow(rowNum);
    const isZeroDue = Number(r.amount_to_pay || 0) <= 0;

    row.values = [
      idx + 1,
      r.flat_no,
      r.customer_category === 'BULK_HOTEL' ? `${r.name} [Bulk]` : r.name,
      r.phone,
      r.zone_route,
      r.bill_ref,
      r.previous_due,
      r.this_month_bill,
      r.portal_paid_or_adv,
      r.amount_to_pay,
      isZeroDue ? 'PAID (Portal)' : '',
      isZeroDue ? 0 : null,
      { formula: `MAX(0,J${rowNum}-L${rowNum})`, result: r.amount_to_pay },
      '',
      ''
    ];
    row.height = 23;

    const zebraPortal = idx % 2 === 0 ? 'FFFFFF' : 'F8FAFC';

    for (let c = 1; c <= 15; c++) {
      const cell = row.getCell(c);
      const isGreenCol = c >= 11;
      cell.font = { name: 'Calibri', size: 10.5, color: { argb: '0F172A' } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: (c === 1 || c === 2 || c === 4 || c === 11 || c === 14) ? 'center' : (c >= 7 && c <= 10 || c === 12 || c === 13 ? 'right' : 'left')
      };

      if (c === 2) {
        // Flat No highlight
        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: '1D4ED8' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'EFF6FF' } };
      } else if (c === 10) {
        // Amount to Pay highlight
        cell.font = {
          name: 'Calibri',
          size: 11,
          bold: true,
          color: { argb: isZeroDue ? '15803D' : 'B91C1C' }
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isZeroDue ? 'ECFDF5' : 'FEF2F2' }
        };
      } else if (isGreenCol) {
        // Simple Green Fit Record Block
        const greenFill = (c === 11 || c === 13) ? 'DCFCE7' : 'F0FDF4';
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: greenFill } };
        if (c === 11) {
          cell.font = {
            name: 'Calibri',
            size: 10,
            bold: true,
            color: { argb: isZeroDue ? '15803D' : '166534' }
          };
          cell.dataValidation = {
            type: 'list',
            allowBlank: true,
            formulae: ['"PAID,PARTIAL,PENDING,CASH,UPI"']
          };
        } else if (c === 13) {
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: '14532D' } };
        }
      } else {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebraPortal } };
      }

      if ((c >= 7 && c <= 10) || c === 12 || c === 13) {
        cell.numFmt = '#,##0.00';
      }

      cell.border = {
        top: { style: 'thin', color: { argb: isGreenCol ? '86EFAC' : 'E2E8F0' } },
        bottom: { style: 'thin', color: { argb: isGreenCol ? '86EFAC' : 'E2E8F0' } },
        left: { style: c === 11 ? 'thick' : 'thin', color: { argb: c === 11 ? '15803D' : (isGreenCol ? '86EFAC' : 'E2E8F0') } },
        right: { style: 'thin', color: { argb: isGreenCol ? '86EFAC' : 'E2E8F0' } }
      };
    }
  });

  // Totals Footer Row
  const endDataRow = Math.max(startDataRow, startDataRow + rows.length - 1);
  const totalRowNum = rows.length > 0 ? endDataRow + 1 : startDataRow;
  const totalRow = ws.getRow(totalRowNum);
  totalRow.values = [
    '',
    'TOTAL',
    `${rows.length} Customer${rows.length === 1 ? '' : 's'}`,
    '',
    '',
    '',
    rows.length > 0 ? { formula: `SUM(G${startDataRow}:G${endDataRow})` } : 0,
    rows.length > 0 ? { formula: `SUM(H${startDataRow}:H${endDataRow})` } : 0,
    rows.length > 0 ? { formula: `SUM(I${startDataRow}:I${endDataRow})` } : 0,
    rows.length > 0 ? { formula: `SUM(J${startDataRow}:J${endDataRow})` } : 0,
    '',
    rows.length > 0 ? { formula: `SUM(L${startDataRow}:L${endDataRow})` } : 0,
    rows.length > 0 ? { formula: `SUM(M${startDataRow}:M${endDataRow})` } : 0,
    '',
    ''
  ];
  totalRow.height = 25;
  for (let c = 1; c <= 15; c++) {
    const cell = totalRow.getCell(c);
    const isGreen = c >= 11;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isGreen ? 'BBF7D0' : 'E2E8F0' } };
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: isGreen ? '14532D' : '0F172A' } };
    if ((c >= 7 && c <= 10) || c === 12 || c === 13) {
      cell.numFmt = '#,##0.00';
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    }
    cell.border = {
      top: { style: 'medium', color: { argb: '0F172A' } },
      bottom: { style: 'double', color: { argb: '0F172A' } },
      left: { style: c === 11 ? 'thick' : 'thin', color: { argb: c === 11 ? '15803D' : '94A3B8' } },
      right: { style: 'thin', color: { argb: '94A3B8' } }
    };
  }

  return ws;
}

function buildGuideWorksheet(wb, data) {
  const ws = wb.addWorksheet('How to Use (Guide)', {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1 }
  });
  ws.columns = [
    { key: 'step', width: 12 },
    { key: 'section', width: 28 },
    { key: 'details', width: 78 }
  ];

  ws.mergeCells('A1:C1');
  const h = ws.getCell('A1');
  h.value = `NANDINI MILK PARLOUR — PAYMENT COLLECTION EXCEL GUIDE (${data.targetMonth})`;
  h.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFF' } };
  h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '15803D' } };
  h.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(1).height = 28;

  const prepaidTotal = toNum(data.prepaidRows.reduce((s, r) => s + r.amount_to_pay, 0));
  const postpaidTotal = toNum(data.postpaidRows.reduce((s, r) => s + r.amount_to_pay, 0));
  const otherTotal = toNum(data.otherRows.reduce((s, r) => s + r.amount_to_pay, 0));

  const guideRows = [
    ['SUMMARY', 'Prepaid (Advance) Customers', `${data.prepaidRows.length} active customers | Total Amount to Pay: ₹${prepaidTotal.toFixed(2)}`],
    ['SUMMARY', 'Postpaid Customers', `${data.postpaidRows.length} active customers | Total Amount to Pay: ₹${postpaidTotal.toFixed(2)}`],
    ['SUMMARY', 'Weekly / Daily / Coupon', `${data.otherRows.length} active customers | Total Pending: ₹${otherTotal.toFixed(2)}`],
    ['', '', ''],
    ['STEP 1', 'Pick Your Tab (Sheet)', 'Open "Prepaid (Advance)" for advance monthly customers or "Postpaid" for postpaid customers. Both are kept strictly separate.'],
    ['STEP 2', 'Check Customer & Amount', 'Columns A–J show Flat No, Name, Phone, Zone & Route, Bill #, Previous Due, Month Bill, Portal Paid/Advance, and exact "Amount to Pay (₹)".'],
    ['STEP 3', 'Mark in Green Record Block', 'Use Columns K–O (light green block on the right) to mark collection for your reference: pick "PAID" / "PARTIAL" in Col K, type Amt Received in Col L, Paid Date in Col N, and UPI/Cash Note in Col O.'],
    ['STEP 4', 'Auto Balance Formula', 'Column M ("Balance Left") automatically calculates =MAX(0, Amount to Pay - Amt Received) as soon as you type the received amount.'],
    ['STEP 5', 'New Customers Auto-Added', 'Whenever you add a new customer in the portal, simply download this Excel again from Payments -> Collection Excel — they appear automatically sorted by Zone & Flat No with their calculated amount!']
  ];

  guideRows.forEach((gr, idx) => {
    const row = ws.getRow(idx + 3);
    row.values = gr;
    row.height = idx === 3 ? 10 : 24;
    if (idx === 3) return;
    const isSummary = gr[0] === 'SUMMARY';
    for (let c = 1; c <= 3; c++) {
      const cell = row.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isSummary ? 'EFF6FF' : 'F0FDF4' } };
      cell.font = {
        name: 'Calibri',
        size: 10.5,
        bold: c <= 2,
        color: { argb: isSummary ? '1E3A8A' : '14532D' }
      };
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'center' : 'left', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'CBD5E1' } },
        bottom: { style: 'thin', color: { argb: 'CBD5E1' } },
        left: { style: 'thin', color: { argb: 'CBD5E1' } },
        right: { style: 'thin', color: { argb: 'CBD5E1' } }
      };
    }
  });
}

async function buildPaymentCollectionWorkbook(targetMonth, agentId = 1) {
  const data = await compilePaymentCollectionData(targetMonth, agentId);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Nandini Milk Parlour';
  wb.created = new Date();

  buildCollectionWorksheet(wb, 'Prepaid (Advance)', data.prepaidRows, {
    title: 'PREPAID / ADVANCE PAYMENT COLLECTION REGISTER',
    subtitle: 'Prepaid & Advance Monthly Customers Only',
    portalHeaderBg: '0F766E',
    targetMonth
  });

  buildCollectionWorksheet(wb, 'Postpaid', data.postpaidRows, {
    title: 'POSTPAID PAYMENT COLLECTION REGISTER',
    subtitle: 'Postpaid Monthly Customers Only',
    portalHeaderBg: '1E3A8A',
    targetMonth
  });

  if (data.otherRows.length > 0) {
    buildCollectionWorksheet(wb, 'Weekly-Daily-Coupon', data.otherRows, {
      title: 'WEEKLY, DAILY & COUPON ACCOUNTS',
      subtitle: 'Non-Monthly Billing Accounts (Reference Only)',
      portalHeaderBg: '475569',
      targetMonth
    });
  }

  buildGuideWorksheet(wb, data);

  return { workbook: wb, data };
}

module.exports = {
  compilePaymentCollectionData,
  buildPaymentCollectionWorkbook
};
