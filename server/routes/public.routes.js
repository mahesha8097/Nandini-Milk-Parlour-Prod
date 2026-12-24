const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { calculateDeliveryChargesForCustomerDay } = require('../services/deliveryChargeService');
const { parseCustomDays } = require('../services/billingService');
const { getLocalDateString } = require('../utils/dateUtils');
const { resolveCustomerByToken } = require('../services/portalTokenService');
const {
  addDays,
  getPortalSettings,
  getCutoffDateInfo,
  estimateSubscriptionMonthlySummary,
  computeLivePortalWalletSummary,
  getPortalAvailableDeliveryProducts,
  handlePortalPause,
  handlePortalResume,
  handlePortalSubscriptionChange,
  writePortalAuditLog
} = require('../services/portalService');

// Helper to format date like "16 Jul 2026, Thursday"
function formatDeliveryDate(dateStr) {
  if (!dateStr) return '';
  const [year, month, day] = dateStr.split('-').map(Number);
  const d = new Date(year, month - 1, day);
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `${day} ${monthNames[d.getMonth()]} ${year}, ${dayNames[d.getDay()]}`;
}

// Helper to format delivery timestamp into readable 12-hour AM/PM time
function formatDeliveryTime(timestampStr) {
  if (!timestampStr) return null;
  try {
    let hours, minutes;
    if (timestampStr.includes('T')) {
      const d = new Date(timestampStr);
      if (isNaN(d.getTime())) return null;
      hours = d.getHours();
      minutes = d.getMinutes();
    } else if (timestampStr.includes(' ')) {
      const parts = timestampStr.split(' ');
      const timeParts = parts[1].split(':');
      hours = parseInt(timeParts[0], 10);
      minutes = parseInt(timeParts[1], 10);
    } else {
      return null;
    }
    const ampm = hours >= 12 ? 'PM' : 'AM';
    const formattedHours = hours % 12 || 12;
    const formattedMinutes = String(minutes).padStart(2, '0');
    return `${formattedHours}:${formattedMinutes} ${ampm}`;
  } catch (e) {
    return null;
  }
}

// Helper to mask phone for public sharing privacy (shows first 2 and last 4 digits)
function maskPhone(phone) {
  if (!phone) return '';
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length >= 10) {
    return `${digits.slice(0, 2)}****${digits.slice(-4)}`;
  }
  return phone;
}

// Helper: check whether a subscription runs on a given YYYY-MM-DD date
function isSubScheduledOnDate(sub, dateStr) {
  if (!sub) return false;
  if (sub.start_date && sub.start_date > dateStr) return false;
  if (sub.end_date && String(sub.end_date).trim() !== '' && sub.end_date < dateStr) return false;

  const freq = String(sub.frequency || 'DAILY').toUpperCase();
  if (freq === 'DAILY') return true;
  if (freq === 'ALTERNATE') {
    const startMs = new Date(`${sub.start_date || dateStr}T12:00:00Z`).getTime();
    const curMs = new Date(`${dateStr}T12:00:00Z`).getTime();
    const diffDays = Math.round((curMs - startMs) / (1000 * 60 * 60 * 24));
    return diffDays >= 0 && diffDays % 2 === 0;
  }
  if (freq === 'WEEKDAYS') {
    const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
    return dow >= 1 && dow <= 5;
  }
  if (freq === 'WEEKENDS') {
    const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
    return dow === 0 || dow === 6;
  }
  if (freq === 'CUSTOM' && sub.custom_days) {
    const customSet = parseCustomDays(sub.custom_days);
    if (!customSet || customSet.size === 0) return true;
    const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    return customSet.has(dow) || customSet.has(String(dow)) || customSet.has(dayNames[dow]);
  }
  return true;
}

// Helper: build unified daily calendar + upcoming deliveries slice across [rangeStart .. rangeEnd]
async function buildCalendarScheduleRange({ customer, rangeStart, rangeEnd, todayStr }) {
  const subs = await db.prepare(`
    SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
           p.selling_price, p.fixed_delivery_charge, p.delivery_charge_type
    FROM subscriptions s
    JOIN products p ON s.product_id = p.id
    WHERE s.customer_id = ? AND s.is_active = 1
  `).all(customer.id);

  const deliveryRows = await db.prepare(`
    SELECT d.*, p.name as product_name, p.category, p.variant_label
    FROM deliveries d
    LEFT JOIN products p ON d.product_id = p.id
    WHERE d.customer_id = ? AND d.delivery_date >= ? AND d.delivery_date <= ?
    ORDER BY d.delivery_date ASC, d.id ASC
  `).all(customer.id, rangeStart, rangeEnd);

  const customReqs = await db.prepare(`
    SELECT r.*, p.name as product_name, p.category, p.variant_label, p.selling_price
    FROM daily_delivery_requirements r
    LEFT JOIN products p ON r.product_id = p.id
    WHERE r.customer_id = ? AND r.delivery_date >= ? AND r.delivery_date <= ? AND r.status = 'ACTIVE'
  `).all(customer.id, rangeStart, rangeEnd);

  const vacations = await db.prepare(`
    SELECT * FROM customer_vacations
    WHERE customer_id = ? AND status = 'ACTIVE' AND start_date <= ? AND end_date >= ?
  `).all(customer.id, rangeEnd, rangeStart);

  const delivByDate = {};
  for (const row of (deliveryRows || [])) {
    if (!delivByDate[row.delivery_date]) delivByDate[row.delivery_date] = [];
    delivByDate[row.delivery_date].push(row);
  }

  const reqsByDate = {};
  for (const r of (customReqs || [])) {
    if (!reqsByDate[r.delivery_date]) reqsByDate[r.delivery_date] = [];
    reqsByDate[r.delivery_date].push(r);
  }

  const resultDays = [];
  let cursor = rangeStart;
  let guard = 0;
  while (cursor <= rangeEnd && guard < 95) {
    guard++;
    const dateStr = cursor;
    cursor = addDays(cursor, 1);

    const actualRows = delivByDate[dateStr] || [];
    const dayReqs = reqsByDate[dateStr] || [];
    const activeVacation = (vacations || []).find(v => v.start_date <= dateStr && v.end_date >= dateStr);
    const anyDelivered = actualRows.some(r => r.status === 'DELIVERED');

    if (anyDelivered || (dateStr <= todayStr && actualRows.length > 0)) {
      const items = actualRows.map(r => {
        const qty = Number(r.quantity || 0);
        const pAmt = Number(r.total_product_amount || 0);
        const unitPrice = qty > 0 && pAmt > 0 ? Number((pAmt / qty).toFixed(2)) : Number(r.unit_price || 0);
        return {
          productId: r.product_id,
          productName: r.product_name || 'Nandini Product',
          variantLabel: r.variant_label || '',
          quantity: qty,
          unitPrice,
          productAmount: pAmt,
          deliveryCharge: Number(r.delivery_charge_snapshot || 0),
          totalAmount: Number(r.total_amount || 0),
          status: r.status,
          deliveredTime: formatDeliveryTime(r.delivered_at || r.updated_at || r.created_at)
        };
      });
      const allSkipped = items.every(i => i.status === 'SKIPPED');
      const totalItems = items.reduce((s, i) => s + (i.status !== 'SKIPPED' ? i.quantity : 0), 0);
      const totalAmount = items.reduce((s, i) => s + (i.status !== 'SKIPPED' ? i.totalAmount : 0), 0);
      const deliveryCharge = items.reduce((s, i) => s + (i.status !== 'SKIPPED' ? i.deliveryCharge : 0), 0);

      resultDays.push({
        date: dateStr,
        formattedDate: formatDeliveryDate(dateStr),
        status: anyDelivered ? 'DELIVERED' : (allSkipped ? 'SKIPPED' : 'SCHEDULED'),
        isFuture: dateStr > todayStr,
        isToday: dateStr === todayStr,
        isPaused: allSkipped || Boolean(activeVacation && !anyDelivered),
        isModified: dayReqs.some(r => r.requirement_type !== 'SKIP_DELIVERY'),
        deliveredTime: items.find(i => i.deliveredTime)?.deliveredTime || null,
        totalItems,
        totalAmount: Number(totalAmount.toFixed(2)),
        deliveryCharge: Number(deliveryCharge.toFixed(2)),
        items
      });
      continue;
    }

    const scheduledSubs = (subs || []).filter(s => isSubScheduledOnDate(s, dateStr));
    const skippedByReq = Boolean(activeVacation) && scheduledSubs.length > 0 &&
      !dayReqs.some(r => r.requirement_type === 'EXTRA_QUANTITY' || r.requirement_type === 'CUSTOM_QUANTITY' || r.requirement_type === 'ADD_EXTRA_QUANTITY');

    const itemMap = new Map();
    for (const s of scheduledSubs) {
      itemMap.set(Number(s.product_id), {
        productId: Number(s.product_id),
        productName: s.product_name,
        variantLabel: s.variant_label || '',
        quantity: skippedByReq ? 0 : Number(s.quantity || 0),
        unitPrice: Number(s.selling_price || 0),
        status: skippedByReq ? 'SKIPPED' : 'SCHEDULED'
      });
    }

    let isModified = false;
    for (const reqItem of dayReqs) {
      const pid = Number(reqItem.product_id);
      if (reqItem.requirement_type === 'SKIP_DELIVERY') {
        if (itemMap.has(pid)) {
          const cur = itemMap.get(pid);
          cur.quantity = 0;
          cur.status = 'SKIPPED';
        }
      } else {
        isModified = true;
        const effQty = Number(reqItem.effective_quantity ?? reqItem.required_quantity ?? 0);
        const existing = itemMap.get(pid);
        if (existing) {
          existing.quantity = effQty;
          existing.status = effQty > 0 ? 'SCHEDULED' : 'SKIPPED';
        } else if (effQty > 0) {
          itemMap.set(pid, {
            productId: pid,
            productName: reqItem.product_name || 'Nandini Product',
            variantLabel: reqItem.variant_label || '',
            quantity: effQty,
            unitPrice: Number(reqItem.selling_price || 0),
            status: 'SCHEDULED'
          });
        }
      }
    }

    const activeItems = [];
    let totalItems = 0;
    let totalProductAmt = 0;
    let totalDeliveryCharge = 0;

    for (const it of itemMap.values()) {
      const productAmt = Number((it.quantity * it.unitPrice).toFixed(2));
      totalItems += it.quantity;
      totalProductAmt += productAmt;
      activeItems.push({
        productId: it.productId,
        productName: it.productName,
        variantLabel: it.variantLabel,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        productAmount: productAmt,
        deliveryCharge: 0,
        totalAmount: productAmt,
        status: it.status
      });
    }

    if (totalItems > 0) {
      const dayItemsForCharge = activeItems
        .filter(i => i.quantity > 0)
        .map(i => ({
          productId: i.productId,
          product_id: i.productId,
          quantity: i.quantity,
          fixed_delivery_charge: scheduledSubs.find(s => Number(s.product_id) === i.productId)?.fixed_delivery_charge || 0,
          delivery_charge_type: scheduledSubs.find(s => Number(s.product_id) === i.productId)?.delivery_charge_type || 'PER_DAY'
        }));
      const chargeRes = calculateDeliveryChargesForCustomerDay(customer, dayItemsForCharge);
      totalDeliveryCharge = Number(chargeRes?.totalCharge || 0);
    }

    const isPausedDay = activeItems.length > 0 && totalItems === 0;
    if (activeItems.length === 0 && !activeVacation) {
      resultDays.push({
        date: dateStr,
        formattedDate: formatDeliveryDate(dateStr),
        status: 'NONE',
        isFuture: dateStr > todayStr,
        isToday: dateStr === todayStr,
        isPaused: false,
        isModified: false,
        deliveredTime: null,
        totalItems: 0,
        totalAmount: 0,
        deliveryCharge: 0,
        items: []
      });
      continue;
    }

    resultDays.push({
      date: dateStr,
      formattedDate: formatDeliveryDate(dateStr),
      status: isPausedDay ? 'SKIPPED' : (isModified ? 'MODIFIED' : 'SCHEDULED'),
      isFuture: dateStr > todayStr,
      isToday: dateStr === todayStr,
      isPaused: isPausedDay || Boolean(activeVacation && totalItems === 0),
      isModified,
      deliveredTime: null,
      totalItems,
      totalAmount: Number((totalProductAmt + totalDeliveryCharge).toFixed(2)),
      deliveryCharge: Number(totalDeliveryCharge.toFixed(2)),
      items: activeItems
    });
  }

  return resultDays;
}

/**
 * Core statement computation shared between /statement (public/legacy) and /portal (token-authenticated).
 */
async function computeStatementPayload({ customer, bill: initialBill = null, targetMonth: initialMonth = null, isTokenVerified = false }) {
  let bill = initialBill;
  let targetMonth = initialMonth;

  if (!targetMonth && !bill) {
    targetMonth = new Date().toISOString().slice(0, 7);
  }

  if (!bill) {
    if (customer.billing_type === 'WEEKLY') {
      if (targetMonth && targetMonth.includes(' to ')) {
        bill = await db.prepare(`
          SELECT * FROM bills 
          WHERE customer_id = ? AND billing_type = 'WEEKLY' AND status != 'CANCELLED'
            AND (billing_month = ? OR (start_date <= ? AND end_date >= ?))
          ORDER BY CASE WHEN status IN ('PENDING', 'PARTIALLY_PAID') THEN 0 ELSE 1 END, COALESCE(end_date, bill_date) DESC, id DESC LIMIT 1
        `).get(customer.id, targetMonth, targetMonth.split(' to ')[1]?.trim() || '', targetMonth.split(' to ')[0]?.trim() || '');
      }
      if (!bill && targetMonth && typeof targetMonth === 'string' && targetMonth.length === 7) {
        bill = await db.prepare(`
          SELECT * FROM bills 
          WHERE customer_id = ? AND billing_type = 'WEEKLY' AND status != 'CANCELLED'
            AND (billing_month LIKE ? OR start_date LIKE ? OR end_date LIKE ?)
          ORDER BY CASE WHEN status IN ('PENDING', 'PARTIALLY_PAID') THEN 0 ELSE 1 END, COALESCE(end_date, bill_date) DESC, id DESC LIMIT 1
        `).get(customer.id, `%${targetMonth}%`, `${targetMonth}%`, `${targetMonth}%`);
      }
      if (!bill) {
        bill = await db.prepare(`
          SELECT * FROM bills 
          WHERE customer_id = ? AND billing_type = 'WEEKLY' AND status != 'CANCELLED'
          ORDER BY CASE WHEN status IN ('PENDING', 'PARTIALLY_PAID') THEN 0 ELSE 1 END, COALESCE(end_date, bill_date) DESC, id DESC LIMIT 1
        `).get(customer.id);
      }
    }

    if (!bill && targetMonth) {
      bill = await db.prepare(`
        SELECT * FROM bills 
        WHERE customer_id = ? AND billing_month = ? AND status != 'CANCELLED'
        ORDER BY CASE WHEN status IN ('PENDING', 'PARTIALLY_PAID') THEN 0 ELSE 1 END, id DESC LIMIT 1
      `).get(customer.id, targetMonth);
    }

    if (!bill && targetMonth && typeof targetMonth === 'string' && targetMonth.length === 7) {
      const [ymYear, ymMonth] = targetMonth.split('-').map(Number);
      const ymDays = new Date(ymYear, ymMonth, 0).getDate();
      const mStart = `${targetMonth}-01`;
      const mEnd = `${targetMonth}-${String(ymDays).padStart(2, '0')}`;
      bill = await db.prepare(`
        SELECT * FROM bills
        WHERE customer_id = ?
          AND status != 'CANCELLED'
          AND (
            billing_month = ?
            OR (start_date <= ? AND end_date >= ?)
          )
        ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END, id DESC LIMIT 1
      `).get(customer.id, targetMonth, mEnd, mStart);
    }

    if (!bill && (customer.billing_type === 'WEEKLY' || Number(customer.pending_balance || 0) > 0)) {
      bill = await db.prepare(`
        SELECT * FROM bills
        WHERE customer_id = ? AND status IN ('PENDING', 'PARTIALLY_PAID')
        ORDER BY id DESC LIMIT 1
      `).get(customer.id);
    }

    if (!bill) {
      bill = await db.prepare(`
        SELECT * FROM bills
        WHERE customer_id = ? AND status != 'CANCELLED'
        ORDER BY id DESC LIMIT 1
      `).get(customer.id);
    }
  }

  const resolvedPhone = isTokenVerified ? (customer.phone || '') : maskPhone(customer.phone);

    const isPrepaid = customer.billing_type === 'PREPAID';
    const isPostpaid = customer.billing_type === 'POSTPAID' || customer.customer_category === 'BULK_HOTEL';
    const hasScheduledBill = Boolean(
      bill && (
        bill.billing_type === 'PREPAID' ||
        bill.billing_type === 'PREPAID_ADDON' ||
        (bill.notes && bill.notes.includes('Advance Bill')) ||
        (bill.items_json && (bill.items_json.includes('selected_days') || bill.items_json.includes('selectedDays')))
      )
    );
    const isAdvanceCalendar = isPrepaid || hasScheduledBill;

    // Get Business Profile for the parlour
    const agentId = customer.agent_id || (bill && bill.agent_id) || 1;
    let profile = await db.prepare('SELECT * FROM business_profile WHERE id = ?').get(agentId);
    if (!profile) {
      profile = await db.prepare('SELECT * FROM business_profile WHERE id = 1').get();
    }

    // Fetch available bills for customer so they can toggle past weeks/months
    const billRows = await db.prepare(`
      SELECT id, bill_number, billing_month, billing_type, start_date, end_date,
             gross_amount, previous_due, net_payable, paid_amount, status
      FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED'
      ORDER BY COALESCE(end_date, bill_date) DESC, id DESC
      LIMIT 15
    `).all(customer.id);

    const availableBills = billRows.map(b => {
      const prevDue = Number(b.previous_due || 0);
      const netPay = Number(b.net_payable || 0);
      const paid = Number(b.paid_amount || 0);
      const totalPayable = Math.max(0, (netPay + prevDue) - paid);
      return {
        id: b.id,
        billNumber: b.bill_number,
        billingMonth: b.billing_month,
        period: b.billing_month || (b.start_date && b.end_date ? `${b.start_date} to ${b.end_date}` : ''),
        startDate: b.start_date,
        endDate: b.end_date,
        grossAmount: Number(b.gross_amount || 0),
        previousDue: prevDue,
        netPayable: totalPayable,
        paidAmount: paid,
        status: b.status,
        billingType: b.billing_type,
        isCurrent: Boolean(bill && bill.id === b.id)
      };
    });

    // Fetch verified payments for customer
    const paymentRows = await db.prepare(`
      SELECT id, receipt_number, amount, payment_date, payment_method, reference_number, notes, created_at
      FROM payments
      WHERE customer_id = ? AND (is_deleted = 0 OR is_deleted IS NULL)
      ORDER BY payment_date DESC, id DESC
      LIMIT 10
    `).all(customer.id);

    const payments = paymentRows.map(p => ({
      id: p.id,
      receiptNumber: p.receipt_number,
      amount: Number(p.amount || 0),
      paymentDate: p.payment_date,
      paymentMethod: p.payment_method,
      referenceNumber: p.reference_number || '',
      notes: p.notes || '',
      createdAt: p.created_at
    }));

    // Determine start date, end date, display month, and period label
    let startDate = '';
    let endDate = '';
    let daysInPeriod = 30;
    let periodLabel = '';
    let displayMonth = '';

    if (bill && bill.start_date && bill.end_date) {
      startDate = bill.start_date;
      endDate = bill.end_date;
      const isMultiMonthMergedPrepaid = Boolean(
        bill.billing_type === 'PREPAID' &&
        bill.billing_month &&
        bill.billing_month.includes(' to ')
      );
      if (isMultiMonthMergedPrepaid && targetMonth && /^\d{4}-\d{2}$/.test(targetMonth) &&
          bill.start_date <= `${targetMonth}-31` && bill.end_date >= `${targetMonth}-01`) {
        displayMonth = targetMonth;
      } else {
        displayMonth = (bill.end_date || bill.start_date || '').slice(0, 7);
      }
      periodLabel = isMultiMonthMergedPrepaid ? displayMonth : (bill.billing_month || `${startDate} to ${endDate}`);

      if (bill.billing_type !== 'WEEKLY' && displayMonth && displayMonth.length === 7) {
        const [y, m] = displayMonth.split('-').map(Number);
        const actualMonthDays = new Date(y, m, 0).getDate();
        if (startDate < `${displayMonth}-01`) {
          startDate = `${displayMonth}-01`;
        }
        if (endDate > `${displayMonth}-${String(actualMonthDays).padStart(2, '0')}`) {
          endDate = `${displayMonth}-${String(actualMonthDays).padStart(2, '0')}`;
        }
        daysInPeriod = actualMonthDays;
      } else {
        const d1 = new Date(startDate);
        const d2 = new Date(endDate);
        daysInPeriod = Math.max(1, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)) + 1);
      }
    } else if (typeof targetMonth === 'string' && targetMonth.includes(' to ')) {
      const parts = targetMonth.split(' to ');
      startDate = parts[0].trim();
      endDate = parts[1].trim();
      periodLabel = targetMonth;
      displayMonth = (endDate || startDate || '').slice(0, 7);
      const d1 = new Date(startDate);
      const d2 = new Date(endDate);
      daysInPeriod = Math.max(1, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)) + 1);
    } else {
      const ym = (typeof targetMonth === 'string' && targetMonth.length >= 7)
        ? targetMonth.slice(0, 7)
        : new Date().toISOString().slice(0, 7);
      const [yearStr, monthStr] = ym.split('-');
      const year = parseInt(yearStr, 10);
      const month = parseInt(monthStr, 10);
      daysInPeriod = new Date(year, month, 0).getDate();
      startDate = `${ym}-01`;
      endDate = `${ym}-${String(daysInPeriod).padStart(2, '0')}`;
      periodLabel = ym;
      displayMonth = ym;
    }
    const daysInMonth = daysInPeriod;
    const todayStr = getLocalDateString();

    // Fetch recorded deliveries for this customer within the period
    const deliveryRows = await db.prepare(`
      SELECT d.*, p.name as current_product_name, p.category as current_category,
             p.variant_label as current_variant_label, p.delivery_charge_type as current_charge_type,
             p.fixed_delivery_charge as current_fixed_charge
      FROM deliveries d
      LEFT JOIN products p ON d.product_id = p.id
      WHERE d.customer_id = ?
        AND d.delivery_date >= ?
        AND d.delivery_date <= ?
      ORDER BY d.delivery_date DESC, d.id ASC
    `).all(customer.id, startDate, endDate);

    // When viewing one of multiple bills in the same month (e.g. a PREPAID_ADDON Curd bill),
    // scope deliveries and subscriptions to ONLY the products covered by the selected bill.
    let billScopedProductIds = null;
    if (bill && bill.items_json && (bill.billing_type === 'PREPAID_ADDON' || availableBills.filter(ab => ab.billingMonth === bill.billing_month).length > 1)) {
      const { extractProductIdsFromBill } = require('../services/billingService');
      const extracted = extractProductIdsFromBill(bill);
      if (extracted.size > 0) {
        billScopedProductIds = extracted;
      }
    }

    const scopedDeliveryRows = billScopedProductIds
      ? deliveryRows.filter(row => billScopedProductIds.has(Number(row.product_id)))
      : deliveryRows;

    // Group actual deliveries by date
    const deliveriesByDate = {};
    const isHouse = customer.customer_category === 'HOUSE';

    for (const row of scopedDeliveryRows) {
      if (!deliveriesByDate[row.delivery_date]) {
        deliveriesByDate[row.delivery_date] = [];
      }

      let delCharge = row.delivery_charge_snapshot !== null && row.delivery_charge_snapshot !== undefined
        ? Number(row.delivery_charge_snapshot)
        : 0;
      let prodAmt = row.total_product_amount !== undefined && row.total_product_amount !== null
        ? Number(row.total_product_amount)
        : (Number(row.unit_price_snapshot || 0) * Number(row.quantity || 0));
      let totAmt = row.total_amount !== undefined && row.total_amount !== null
        ? Number(row.total_amount)
        : (prodAmt + delCharge);

      // Safety fallback: if delivery charge snapshot was 0 on a non-skipped HOUSE milk item, compute it accurately
      if (isHouse && row.quantity > 0 && delCharge === 0 && row.status !== 'SKIPPED') {
        const isMilk = Boolean(
          (row.category_snapshot && row.category_snapshot.toLowerCase() === 'milk') ||
          (row.current_category && row.current_category.toLowerCase() === 'milk') ||
          (row.product_name_snapshot && row.product_name_snapshot.toLowerCase().includes('milk'))
        );
        if (isMilk) {
          const vol = row.unit_volume_litres_snapshot || (row.variant_snapshot && row.variant_snapshot.includes('500') ? 0.5 : 1.0);
          const totalLitres = vol * row.quantity;
          delCharge = totalLitres <= 0.5 ? 2.0 : parseFloat((totalLitres * 3.0).toFixed(2));
          totAmt = parseFloat((prodAmt + delCharge).toFixed(2));
        }
      }

      deliveriesByDate[row.delivery_date].push({
        id: row.id,
        productId: row.product_id,
        productName: row.product_name_snapshot || row.current_product_name || 'Milk / Dairy Product',
        category: row.category_snapshot || row.current_category || 'Milk',
        variantLabel: row.variant_snapshot || row.current_variant_label || 'Pkt',
        volumeLitres: row.unit_volume_litres_snapshot || 0,
        quantity: row.quantity || 0,
        unitPrice: row.unit_price_snapshot || 0,
        productAmount: prodAmt,
        deliveryCharge: delCharge,
        totalAmount: totAmt,
        status: row.status || 'DELIVERED',
        notes: row.notes || '',
        updatedAt: row.updated_at || row.created_at || null,
        deliveredTime: formatDeliveryTime(row.updated_at || row.created_at)
      });
    }

    // Fetch active subscriptions that overlap with this billing month
    const subscriptions = await db.prepare(`
      SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres, p.selling_price, p.fixed_delivery_charge, p.delivery_charge_type
      FROM subscriptions s
      JOIN products p ON s.product_id = p.id
      WHERE s.customer_id = ? AND s.is_active = 1
        AND s.start_date <= ?
        AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
    `).all(customer.id, endDate, startDate);

    const rawAllCustomerSubs = (subscriptions && subscriptions.length > 0)
      ? subscriptions
      : await db.prepare(`
          SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres, p.selling_price, p.fixed_delivery_charge, p.delivery_charge_type
          FROM subscriptions s
          JOIN products p ON s.product_id = p.id
          WHERE s.customer_id = ? AND s.is_active = 1
        `).all(customer.id);

    const allCustomerSubs = billScopedProductIds
      ? (rawAllCustomerSubs || []).filter(s => billScopedProductIds.has(Number(s.product_id)))
      : (rawAllCustomerSubs || []);

    if (billScopedProductIds) {
      for (let i = subscriptions.length - 1; i >= 0; i--) {
        if (!billScopedProductIds.has(Number(subscriptions[i].product_id))) {
          subscriptions.splice(i, 1);
        }
      }
    }

    const formattedSubscriptions = (allCustomerSubs || []).map(s => ({
      id: s.id,
      productId: s.product_id,
      productName: s.product_name,
      category: s.category,
      variantLabel: s.variant_label,
      quantity: s.quantity,
      unitPrice: Number(s.selling_price || 0),
      frequency: s.frequency || 'DAILY',
      customDays: s.custom_days,
      startDate: s.start_date || null,
      endDate: s.end_date || null
    }));

    // Fetch custom requirements / vacations if any
    const customReqs = await db.prepare(`
      SELECT * FROM daily_delivery_requirements
      WHERE customer_id = ? AND delivery_date >= ? AND delivery_date <= ? AND status = 'ACTIVE'
    `).all(customer.id, startDate, endDate);
    const reqsByDate = {};
    for (const req of customReqs) {
      if (!reqsByDate[req.delivery_date]) {
        reqsByDate[req.delivery_date] = [];
      }
      reqsByDate[req.delivery_date].push(req);
    }

    // Fetch active customer vacations
    const activeVacations = await db.prepare(`
      SELECT * FROM customer_vacations
      WHERE customer_id = ? AND status = 'ACTIVE'
        AND start_date <= ? AND end_date >= ?
    `).all(customer.id, endDate, startDate);

    // Also check if the bill saved custom selected_days, activeDates, or off_days
    let billSelectedDays = null;
    let billActiveDates = null;
    let billOffDays = null;
    if (bill && bill.items_json) {
      try {
        const parsed = typeof bill.items_json === 'string' ? JSON.parse(bill.items_json) : bill.items_json;
        if (parsed) {
          if (Array.isArray(parsed) && parsed.length > 0) {
            const allActiveDates = new Set();
            const allSelectedDays = new Set();
            const allOffDays = new Set();
            let hasDateRestrictions = false;

            for (const it of parsed) {
              if (it.off_days && Array.isArray(it.off_days)) {
                it.off_days.forEach(d => allOffDays.add(Number(d)));
              }
              if (it.activeDates && Array.isArray(it.activeDates)) {
                it.activeDates.forEach(dt => allActiveDates.add(dt));
                hasDateRestrictions = true;
              }
              if (it.selected_days && Array.isArray(it.selected_days)) {
                it.selected_days.forEach(d => allSelectedDays.add(Number(d)));
                hasDateRestrictions = true;
              }
              if (it.selectedDays && Array.isArray(it.selectedDays)) {
                it.selectedDays.forEach(d => allSelectedDays.add(Number(d)));
                hasDateRestrictions = true;
              }
              // If an item has no explicit date restrictions, it is active across its date range
              if (!it.selected_days && !it.selectedDays && !it.activeDates) {
                const sDate = it.effective_start || bill.start_date;
                const eDate = (it.effective_end && it.effective_end !== 'Ongoing') ? it.effective_end : bill.end_date;
                if (sDate && eDate) {
                  const sD = new Date(sDate);
                  const eD = new Date(eDate);
                  for (let cur = new Date(sD); cur <= eD; cur.setDate(cur.getDate() + 1)) {
                    allActiveDates.add(cur.toISOString().slice(0, 10));
                  }
                  hasDateRestrictions = true;
                }
              }
            }

            if (hasDateRestrictions) {
              billActiveDates = allActiveDates;
              billSelectedDays = allSelectedDays;
            }
            if (allOffDays.size > 0) {
              billOffDays = allOffDays;
            }
          } else if (typeof parsed === 'object') {
            if (parsed.selected_days && Array.isArray(parsed.selected_days)) {
              billSelectedDays = new Set(parsed.selected_days.map(Number));
            }
            if (parsed.off_days && Array.isArray(parsed.off_days)) {
              billOffDays = new Set(parsed.off_days.map(Number));
            }
          }
        }
      } catch (e) {}
    }

    const daysList = [];

    // =========================================================================
    // CASE A: ADVANCE / SCHEDULED CALENDAR CUSTOMER (Prepaid or custom schedule)
    // Bill & Statement strictly based on SCHEDULED DAYS in active subscription
    // =========================================================================
    if (isAdvanceCalendar) {
      let projectedGross = 0;
      let projectedProductSubtotal = 0;
      let projectedDeliveryCharges = 0;
      let scheduledItemsCount = 0;

      const targetYm = (bill?.billing_month && !bill.billing_month.includes(' to ')) ? bill.billing_month : (displayMonth || targetMonth.slice(0, 7));

      // Loop days of month descending
      for (let d = daysInMonth; d >= 1; d--) {
        const dateStr = `${targetYm}-${String(d).padStart(2, '0')}`;
        const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
        
        // Check if customer had active subscriptions on this date
        const activeSubsOnDay = subscriptions.filter(s => {
          if (s.start_date > dateStr) return false;
          if (s.end_date && s.end_date.trim() !== '' && s.end_date < dateStr) return false;

          // Check custom days and frequency
          const customDows = (s.frequency === 'CUSTOM' || s.custom_days) ? parseCustomDays(s.custom_days) : null;
          if (customDows && customDows.length > 0) {
            return customDows.includes(dow);
          }
          if (s.frequency === 'ALTERNATE_DAYS' || s.frequency === 'ALTERNATE') {
            const startDayNum = parseInt(s.start_date.split('-')[2], 10) || 1;
            return (d - startDayNum) % 2 === 0;
          }
          if (s.frequency === 'WEEKDAYS') {
            return dow >= 1 && dow <= 5;
          }
          if (s.frequency === 'WEEKENDS') {
            return dow === 0 || dow === 6;
          }
          return true;
        });

        // Check if customer was subscribed at all in this month up to dateStr
        const anySubInMonth = subscriptions.some(s => s.start_date <= dateStr && (!s.end_date || s.end_date === '' || s.end_date >= dateStr));
        if (!anySubInMonth && (!deliveriesByDate[dateStr] || deliveriesByDate[dateStr].length === 0)) {
          continue;
        }

        const actualItems = deliveriesByDate[dateStr];
        const dayReqs = reqsByDate[dateStr] || [];

        // Check if this calendar day is an OFF / Paused day:
        const isVacationDay = activeVacations.some(v => v.start_date <= dateStr && v.end_date >= dateStr);
        let isBillOffDay = false;
        if (billOffDays && billOffDays.has(d)) {
          isBillOffDay = true;
        } else if (billActiveDates && billActiveDates.size > 0) {
          isBillOffDay = !billActiveDates.has(dateStr);
        } else if (billSelectedDays && billSelectedDays.size > 0) {
          isBillOffDay = !billSelectedDays.has(d);
        }
        const isReqSkip = dayReqs.some(r => r.requirement_type === 'SKIP_DELIVERY' || Number(r.required_quantity) === 0 || Number(r.effective_quantity) === 0);
        const isFrequencyOff = (activeSubsOnDay.length === 0 && anySubInMonth);

        const isCustomSkip = isBillOffDay || isVacationDay || isReqSkip || isFrequencyOff;

        // Ground truth: If actual recorded delivery items exist in the deliveries table,
        // respect them authoritative instead of overriding with custom skip
        if (actualItems && actualItems.length > 0) {
          const anyDelivered = actualItems.some(it => it.status === 'DELIVERED');
          const allSkipped = actualItems.every(it => it.status === 'SKIPPED');
          const timeStr = actualItems[0].deliveredTime;

          const totalItemsCount = actualItems.reduce((acc, it) => {
            if (it.status === 'SKIPPED') return acc;
            return acc + (it.quantity || 0);
          }, 0);

          const totalDayProductAmt = actualItems.reduce((acc, it) => {
            if (it.status === 'SKIPPED') return acc;
            return acc + (it.productAmount || 0);
          }, 0);

          const totalDayDelCharge = actualItems.reduce((acc, it) => {
            if (it.status === 'SKIPPED') return acc;
            return acc + (it.deliveryCharge || 0);
          }, 0);

          const totalAmount = actualItems.reduce((acc, it) => {
            if (it.status === 'SKIPPED') return acc;
            return acc + (it.totalAmount || 0);
          }, 0);

          projectedProductSubtotal += totalDayProductAmt;
          projectedDeliveryCharges += totalDayDelCharge;

          daysList.push({
            date: dateStr,
            formattedDate: formatDeliveryDate(dateStr),
            dayNumber: d,
            status: anyDelivered ? 'DELIVERED' : (allSkipped ? 'SKIPPED' : 'PENDING'),
            deliveredTime: anyDelivered ? timeStr : null,
            totalItems: totalItemsCount,
            totalAmount: totalAmount,
            deliveryCharge: totalDayDelCharge,
            isProjected: false,
            items: actualItems
          });
        } else {
          // Scheduled projected day under prepaid plan
          const isUpcoming = dateStr > todayStr;
          
          const subSource = (activeSubsOnDay && activeSubsOnDay.length > 0)
            ? activeSubsOnDay
            : subscriptions.filter(s => s.start_date <= dateStr && (!s.end_date || s.end_date === '' || s.end_date >= dateStr));

          const rawItems = subSource.map(sub => {
            const specificReq = dayReqs.find(r => r.product_id === sub.product_id);
            let itemQty = sub.quantity;
            if (isCustomSkip) {
              itemQty = 0;
            } else if (specificReq) {
              if (specificReq.requirement_type === 'SKIP_DELIVERY' || Number(specificReq.required_quantity) === 0 || Number(specificReq.effective_quantity) === 0) {
                itemQty = 0;
              } else if (specificReq.requirement_type === 'CHANGE_QUANTITY') {
                itemQty = specificReq.required_quantity || sub.quantity;
              } else if (specificReq.requirement_type === 'ADD_EXTRA_QUANTITY') {
                itemQty = sub.quantity + (specificReq.additional_quantity || 0);
              }
            }

            return {
              id: `sub-${sub.id}-${dateStr}`,
              subscriptionId: sub.id,
              productId: sub.product_id,
              productName: sub.product_name,
              category: sub.category || 'Milk',
              variantLabel: sub.variant_label,
              unitVolumeLitres: sub.unit_volume_litres || 0.5,
              quantity: itemQty,
              unitPrice: sub.selling_price || 0,
              sellingPrice: sub.selling_price || 0,
              deliveryChargeType: sub.delivery_charge_type || 'MILK_RULE',
              fixedDeliveryCharge: sub.fixed_delivery_charge !== undefined ? sub.fixed_delivery_charge : 0
            };
          });

          // Calculate delivery charges using the standard delivery charge service rules
          const calculatedItems = isCustomSkip
            ? rawItems.map(it => ({ ...it, deliveryCharge: 0 }))
            : calculateDeliveryChargesForCustomerDay(
                customer,
                rawItems,
                customer.billing_type
              );

          const projItems = calculatedItems.map(item => {
            const productAmount = parseFloat((item.unitPrice * item.quantity).toFixed(2));
            const deliveryCharge = item.quantity > 0 ? (item.deliveryCharge || 0) : 0;
            const lineTotal = parseFloat((productAmount + deliveryCharge).toFixed(2));

            return {
              id: item.id,
              productId: item.productId,
              productName: item.productName,
              variantLabel: item.variantLabel,
              volumeLitres: item.unitVolumeLitres,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              productAmount,
              deliveryCharge,
              totalAmount: lineTotal,
              status: (isCustomSkip || item.quantity === 0) ? 'SKIPPED' : (isUpcoming ? 'SCHEDULED' : 'PENDING'),
              notes: (isCustomSkip || item.quantity === 0) ? 'No Milk Required / Paused' : (isUpcoming ? 'Scheduled Daily Delivery' : ''),
              deliveredTime: null
            };
          });

          const totalItemsCount = projItems.reduce((acc, it) => acc + (it.status !== 'SKIPPED' ? it.quantity : 0), 0);
          const totalAmount = projItems.reduce((acc, it) => acc + (it.status !== 'SKIPPED' ? it.totalAmount : 0), 0);
          const totalDayDelCharge = projItems.reduce((acc, it) => acc + (it.status !== 'SKIPPED' ? it.deliveryCharge : 0), 0);
          const totalDayProductAmt = projItems.reduce((acc, it) => acc + (it.status !== 'SKIPPED' ? it.productAmount : 0), 0);

          projectedProductSubtotal += totalDayProductAmt;
          projectedDeliveryCharges += totalDayDelCharge;

          daysList.push({
            date: dateStr,
            formattedDate: formatDeliveryDate(dateStr),
            dayNumber: d,
            status: isCustomSkip ? 'SKIPPED' : (isUpcoming ? 'SCHEDULED' : 'PENDING'),
            deliveredTime: null,
            totalItems: totalItemsCount,
            totalAmount: totalAmount,
            deliveryCharge: totalDayDelCharge,
            isProjected: true,
            items: projItems
          });
        }
      }

      // Calculate scheduled items & monthly projection strictly for active days
      for (const d of daysList) {
        if (d.status !== 'SKIPPED') {
          scheduledItemsCount += d.totalItems;
          projectedGross += d.totalAmount;
        }
      }

      const scheduledDaysCount = daysList.filter(d => d.status !== 'SKIPPED' && d.totalItems > 0).length;
      const totalDeliveredDays = daysList.filter(d => d.status === 'DELIVERED' && d.totalItems > 0).length;
      const totalDeliveredItems = daysList.filter(d => d.status === 'DELIVERED').reduce((acc, d) => acc + d.totalItems, 0);

      // Resolve Month Bill Gross: use actual single-month bill if prepaid,
      // or single-month projection if DB holds a consolidated multi-month merged prepaid bill
      const isMultiMonthMergedPrepaid = Boolean(
        bill &&
        bill.billing_type === 'PREPAID' &&
        bill.billing_month &&
        bill.billing_month.includes(' to ')
      );
      const finalGross = (bill && bill.billing_type === 'PREPAID' && !isMultiMonthMergedPrepaid)
        ? Number(bill.gross_amount)
        : parseFloat(projectedGross.toFixed(2));
      const currentAdvance = customer.advance_balance || 0;
      const finalAdvanceAdjusted = (bill && bill.billing_type === 'PREPAID' && !isMultiMonthMergedPrepaid)
        ? Number(bill.advance_adjusted)
        : Math.min(currentAdvance, finalGross);
      const billPaidAmount = bill ? Number(bill.paid_amount || 0) : 0;
      const billNetBeforePaid = (bill && !isMultiMonthMergedPrepaid && bill.net_payable !== undefined && bill.net_payable !== null)
        ? Number(bill.net_payable)
        : Math.max(0, parseFloat((finalGross - finalAdvanceAdjusted).toFixed(2)));
      const thisMonthNet = isMultiMonthMergedPrepaid
        ? (bill.status === 'PAID' ? 0 : Math.min(finalGross, Math.max(0, parseFloat((Number(bill.net_payable || 0) - billPaidAmount).toFixed(2)))))
        : Math.max(0, parseFloat((billNetBeforePaid - billPaidAmount).toFixed(2)));

      const previousDue = (bill && bill.previous_due !== undefined && bill.previous_due !== null)
        ? Math.max(0, Number(bill.previous_due))
        : Math.max(0, parseFloat((Number(customer.pending_balance || 0) - thisMonthNet).toFixed(2)));
      const totalAmountToPay = parseFloat((thisMonthNet + previousDue).toFixed(2));
      const finalNetPayable = totalAmountToPay;
      const scopedBillPaidOut = isMultiMonthMergedPrepaid
        ? (thisMonthNet === 0 ? Math.max(0, parseFloat((finalGross - finalAdvanceAdjusted).toFixed(2))) : Math.min(billPaidAmount, finalGross))
        : Number(bill?.paid_amount || 0);
      const scopedAdvAdjustedOut = isMultiMonthMergedPrepaid
        ? Math.max(0, parseFloat((finalGross - scopedBillPaidOut - thisMonthNet).toFixed(2)))
        : finalAdvanceAdjusted;

      let parsedBillItems = bill?.items_json ? (typeof bill.items_json === 'string' ? JSON.parse(bill.items_json) : bill.items_json) : [];
      if (isMultiMonthMergedPrepaid && daysList.length > 0) {
        const singleMonthProdMap = new Map();
        for (const dl of daysList) {
          if (dl.status === 'SKIPPED') continue;
          for (const it of (dl.items || [])) {
            const q = Number(it.quantity || 0);
            if (q <= 0) continue;
            const pid = Number(it.productId);
            if (!singleMonthProdMap.has(pid)) {
              singleMonthProdMap.set(pid, {
                product_id: pid,
                productId: pid,
                product_name: it.productName,
                productName: it.productName,
                variant_label: it.variantLabel || '',
                variantLabel: it.variantLabel || '',
                unit_price: Number(it.unitPrice || 0),
                unitPrice: Number(it.unitPrice || 0),
                quantity: q,
                days: 1,
                total_quantity: q,
                totalQty: q,
                product_subtotal: Number(it.productAmount || (q * Number(it.unitPrice || 0))),
                milkSubtotal: Number(it.productAmount || (q * Number(it.unitPrice || 0)))
              });
            } else {
              const ex = singleMonthProdMap.get(pid);
              ex.days += 1;
              ex.total_quantity += q;
              ex.totalQty += q;
              ex.product_subtotal = parseFloat((ex.product_subtotal + Number(it.productAmount || (q * Number(it.unitPrice || 0)))).toFixed(2));
              ex.milkSubtotal = ex.product_subtotal;
            }
          }
        }
        parsedBillItems = Array.from(singleMonthProdMap.values()).map(it => ({
          ...it,
          days_active_in_month: it.days,
          itemDays: it.days,
          quantity_per_day: it.days > 0 ? parseFloat((it.total_quantity / it.days).toFixed(2)) : it.quantity,
          amount: it.product_subtotal
        }));
      }

      const outProductSubtotal = (bill && bill.billing_type === 'PREPAID' && !isMultiMonthMergedPrepaid)
        ? bill.product_subtotal
        : parseFloat(projectedProductSubtotal.toFixed(2));
      const outDeliveryChargesTotal = (bill && bill.billing_type === 'PREPAID' && !isMultiMonthMergedPrepaid)
        ? bill.delivery_charges_total
        : parseFloat(projectedDeliveryCharges.toFixed(2));
      const outScheduledDays = (bill && bill.total_deliveries_count && !isMultiMonthMergedPrepaid)
        ? bill.total_deliveries_count
        : scheduledDaysCount;

      return {
        success: true,
        month: displayMonth,
        todayStr,
        periodLabel: periodLabel || displayMonth,
        isWeekly: Boolean(bill?.billing_type === 'WEEKLY' || customer.billing_type === 'WEEKLY'),
        billingType: 'PREPAID',
        customer: {
          id: customer.id,
          name: customer.name,
          flatNo: customer.flat_no || '',
          address: customer.address || '',
          route: customer.route || '',
          phone: resolvedPhone,
          category: customer.customer_category,
          billingType: customer.billing_type,
          status: customer.status || 'ACTIVE',
          createdAt: customer.created_at || null,
          advanceBalance: customer.advance_balance || 0,
          pendingBalance: customer.pending_balance || 0
        },
        parlour: {
          businessName: (profile && (profile.invoice_business_name || profile.business_name)) || 'SS AGENCY [NANDINI MILK PARLOUR]',
          logo: (profile && (profile.invoice_logo || profile.business_logo)) || '',
          phone: (profile && (profile.phone || profile.upi_phone)) || '7022754524',
          email: (profile && profile.email) || '',
          address: (profile && profile.address) || 'towards panchayat road, opposite Nitesh Flushing Meadows, Seegehalli, kadugodi, Bengaluru, Shigehalli, Karnataka 560115',
          state: (profile && profile.state) || 'Karnataka',
          pincode: (profile && profile.pincode) || '560067',
          upiId: (profile && profile.upi_id) || '',
          upiPhone: (profile && profile.upi_phone) || '7022754524',
          upiQr: (profile && profile.upi_qr) || '',
          signature: (profile && profile.signature) || '',
          invoiceFooter: (profile && profile.invoice_footer) || 'Thank you for choosing Nandini Milk Parlour — Freshness delivered with care.'
        },
        bill: bill ? {
          id: bill.id,
          billNumber: bill.bill_number,
          billingMonth: isMultiMonthMergedPrepaid ? displayMonth : bill.billing_month,
          billingType: bill.billing_type,
          billDate: bill.bill_date,
          dueDate: bill.due_date,
          grossAmount: finalGross,
          advanceAdjusted: scopedAdvAdjustedOut,
          previousDue: previousDue,
          netPayable: isMultiMonthMergedPrepaid ? Math.max(0, parseFloat((finalGross - scopedAdvAdjustedOut).toFixed(2))) : billNetBeforePaid,
          totalAmountToPay: totalAmountToPay,
          paidAmount: scopedBillPaidOut,
          status: bill.status,
          createdAt: bill.created_at,
          totalDeliveriesCount: outScheduledDays,
          items: parsedBillItems
        } : null,
        summary: {
          todayStr,
          billingType: 'PREPAID',
          totalScheduledDays: outScheduledDays,
          totalScheduledItems: scheduledItemsCount,
          totalDeliveredDays,
          totalDeliveredItems,
          totalItemsCount: scheduledItemsCount,
          productSubtotal: outProductSubtotal,
          deliveryChargesTotal: outDeliveryChargesTotal,
          monthBillGross: finalGross,
          advanceAdjusted: scopedAdvAdjustedOut,
          paidAmount: scopedBillPaidOut,
          thisMonthNet,
          previousDue,
          totalAmountToPay,
          netPayable: finalNetPayable,
          daysInMonth
        },
        days: daysList,
        subscriptions: formattedSubscriptions,
        availableBills,
        payments
      };

    // =========================================================================
    // CASE B: POSTPAID CUSTOMER (or Bulk/Hotel)
    // Bill & Statement strictly based on ACTUAL DELIVERIES with time to time details
    // =========================================================================
    } else {
      // Collect dates with actual delivery rows in descending order
      const sortedDeliveryDates = Object.keys(deliveriesByDate).sort().reverse();

      let totalDeliveredDays = 0;
      let totalDeliveredItems = 0;
      let totalDeliveredAmount = 0;
      let totalDeliveredProductSubtotal = 0;
      let totalDeliveredCharges = 0;

      for (const dateStr of sortedDeliveryDates) {
        const items = deliveriesByDate[dateStr];
        const anyDelivered = items.some(it => it.status === 'DELIVERED');
        const allSkipped = items.every(it => it.status === 'SKIPPED');
        const deliveredItemsQty = items.reduce((acc, it) => acc + (it.status === 'DELIVERED' ? it.quantity : 0), 0);
        const deliveredAmount = items.reduce((acc, it) => acc + (it.status === 'DELIVERED' ? it.totalAmount : 0), 0);
        const deliveredProductAmt = items.reduce((acc, it) => acc + (it.status === 'DELIVERED' ? it.productAmount : 0), 0);
        const deliveredDelCharge = items.reduce((acc, it) => acc + (it.status === 'DELIVERED' ? it.deliveryCharge : 0), 0);
        const timeStr = items[0] ? items[0].deliveredTime : null;

        if (anyDelivered) {
          totalDeliveredDays++;
          totalDeliveredItems += deliveredItemsQty;
          totalDeliveredAmount += deliveredAmount;
          totalDeliveredProductSubtotal += deliveredProductAmt;
          totalDeliveredCharges += deliveredDelCharge;
        }

        daysList.push({
          date: dateStr,
          formattedDate: formatDeliveryDate(dateStr),
          status: anyDelivered ? 'DELIVERED' : (allSkipped ? 'SKIPPED' : 'PENDING'),
          deliveredTime: anyDelivered ? timeStr : null,
          totalItems: deliveredItemsQty,
          totalAmount: deliveredAmount,
          deliveryCharge: deliveredDelCharge,
          isProjected: false,
          items
        });
      }

      totalDeliveredAmount = parseFloat(totalDeliveredAmount.toFixed(2));
      const finalGross = bill ? Number(bill.gross_amount) : totalDeliveredAmount;
      const finalAdvanceAdjusted = bill ? Number(bill.advance_adjusted) : Math.min(Number(customer.advance_balance || 0), finalGross);
      const billPaidAmount = bill ? Number(bill.paid_amount || 0) : 0;
      const billNetBeforePaid = (bill && bill.net_payable !== undefined && bill.net_payable !== null)
        ? Number(bill.net_payable)
        : Math.max(0, parseFloat((finalGross - finalAdvanceAdjusted).toFixed(2)));
      const thisMonthNet = Math.max(0, parseFloat((billNetBeforePaid - billPaidAmount).toFixed(2)));

      const previousDue = (bill && bill.previous_due !== undefined && bill.previous_due !== null)
        ? Math.max(0, Number(bill.previous_due))
        : Math.max(0, parseFloat((Number(customer.pending_balance || 0) - thisMonthNet).toFixed(2)));
      const totalAmountToPay = parseFloat((thisMonthNet + previousDue).toFixed(2));
      const finalNetPayable = totalAmountToPay;

      return {
        success: true,
        month: displayMonth,
        todayStr,
        periodLabel: periodLabel || displayMonth,
        isWeekly: Boolean(bill?.billing_type === 'WEEKLY' || customer.billing_type === 'WEEKLY'),
        billingType: 'POSTPAID',
        customer: {
          id: customer.id,
          name: customer.name,
          flatNo: customer.flat_no || '',
          address: customer.address || '',
          route: customer.route || '',
          phone: resolvedPhone,
          category: customer.customer_category,
          billingType: customer.billing_type,
          status: customer.status || 'ACTIVE',
          createdAt: customer.created_at || null,
          advanceBalance: customer.advance_balance || 0,
          pendingBalance: customer.pending_balance || 0
        },
        parlour: {
          businessName: (profile && (profile.invoice_business_name || profile.business_name)) || 'SS AGENCY [NANDINI MILK PARLOUR]',
          logo: (profile && (profile.invoice_logo || profile.business_logo)) || '',
          phone: (profile && (profile.phone || profile.upi_phone)) || '7022754524',
          email: (profile && profile.email) || '',
          address: (profile && profile.address) || 'towards panchayat road, opposite Nitesh Flushing Meadows, Seegehalli, kadugodi, Bengaluru, Shigehalli, Karnataka 560115',
          state: (profile && profile.state) || 'Karnataka',
          pincode: (profile && profile.pincode) || '560067',
          upiId: (profile && profile.upi_id) || '',
          upiPhone: (profile && profile.upi_phone) || '7022754524',
          upiQr: (profile && profile.upi_qr) || '',
          signature: (profile && profile.signature) || '',
          invoiceFooter: (profile && profile.invoice_footer) || 'Thank you for choosing Nandini Milk Parlour — Freshness delivered with care.'
        },
        bill: bill ? {
          id: bill.id,
          billNumber: bill.bill_number,
          billingMonth: bill.billing_month,
          billingType: bill.billing_type,
          billDate: bill.bill_date,
          dueDate: bill.due_date,
          grossAmount: Number(bill.gross_amount || 0),
          advanceAdjusted: Number(bill.advance_adjusted || 0),
          previousDue: previousDue,
          netPayable: billNetBeforePaid,
          totalAmountToPay: totalAmountToPay,
          paidAmount: Number(bill.paid_amount || 0),
          status: bill.status,
          createdAt: bill.created_at,
          totalDeliveriesCount: bill.total_deliveries_count,
          items: bill.items_json ? (typeof bill.items_json === 'string' ? JSON.parse(bill.items_json) : bill.items_json) : []
        } : null,
        summary: {
          todayStr,
          billingType: 'POSTPAID',
          totalDeliveredDays,
          totalDeliveredItems,
          totalItemsCount: totalDeliveredItems,
          productSubtotal: bill ? Number(bill.product_subtotal || 0) : parseFloat(totalDeliveredProductSubtotal.toFixed(2)),
          deliveryChargesTotal: bill ? Number(bill.delivery_charges_total || 0) : parseFloat(totalDeliveredCharges.toFixed(2)),
          monthBillGross: finalGross,
          advanceAdjusted: finalAdvanceAdjusted,
          paidAmount: billPaidAmount,
          thisMonthNet,
          previousDue,
          totalAmountToPay,
          netPayable: finalNetPayable,
          daysInMonth: daysInPeriod,
          periodLabel: periodLabel || displayMonth
        },
        days: daysList,
        subscriptions: formattedSubscriptions,
        availableBills,
        payments
      };
    }
}

/**
 * GET /api/public/statement
 * Public endpoint for customers to view and download their monthly delivery statement & invoice.
 * Accepts secure portal token (?t=<token>&inv=<bill_number>&m=<month>), or legacy IDs only when allowed.
 */
router.get('/statement', async (req, res) => {
  try {
    const token = req.query.t || req.query.token;
    const billNumber = req.query.inv;
    const customerId = req.query.c || req.query.customer_id;
    const billId = req.query.b || req.query.bill_id;
    let targetMonth = req.query.m || req.query.month;

    let customer = null;
    let bill = null;
    let isTokenVerified = false;

    if (token) {
      const resolved = await resolveCustomerByToken(String(token));
      if (!resolved || !resolved.customer) {
        return res.status(401).json({ error: 'Invalid or expired portal link. Please request a fresh link from Nandini Milk Parlour.' });
      }
      customer = resolved.customer;
      isTokenVerified = true;

      if (billNumber) {
        bill = await db.prepare(`
          SELECT * FROM bills WHERE bill_number = ? AND customer_id = ? AND status != 'CANCELLED'
        `).get(String(billNumber), customer.id);
        if (bill && !targetMonth) {
          targetMonth = bill.billing_month;
        }
      }
    } else if (customerId || billId) {
      const portalSettings = await getPortalSettings();
      const allowLegacy = process.env.NODE_ENV === 'test' || portalSettings.allowLegacyIdLinks;
      if (!allowLegacy) {
        return res.status(403).json({
          error: 'Direct numeric links are disabled for privacy. Please open your secure personal portal link from your invoice or WhatsApp message.'
        });
      }

      if (billId) {
        bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
        if (bill) {
          if (!customerId) {
            customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id);
          }
          if (!targetMonth) {
            targetMonth = bill.billing_month;
          } else if (targetMonth !== bill.billing_month && !targetMonth.includes(bill.billing_month)) {
            bill = null;
          }
        }
      }

      if (!customer && customerId) {
        customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
      }
    }

    if (!customer) {
      return res.status(404).json({ error: 'Customer not found or invalid link' });
    }

    const payload = await computeStatementPayload({ customer, bill, targetMonth, isTokenVerified });
    res.json(payload);
  } catch (err) {
    console.error('Public statement endpoint error:', err);
    res.status(500).json({ error: 'Failed to generate delivery statement: ' + err.message });
  }
});

/**
 * Middleware: require valid, non-revoked customer portal token
 */
async function requirePortalToken(req, res, next) {
  try {
    const token = req.query.t || req.query.token || req.body?.token || req.headers['x-portal-token'];
    if (!token) {
      return res.status(401).json({ error: 'Portal access token is required.' });
    }
    const resolved = await resolveCustomerByToken(String(token));
    if (!resolved || !resolved.customer) {
      return res.status(401).json({ error: 'This portal link is invalid or has been revoked. Please contact Nandini Milk Parlour for a fresh link.' });
    }
    req.portalTokenRecord = resolved.tokenRecord;
    req.portalCustomer = resolved.customer;
    next();
  } catch (err) {
    console.error('Portal token verification error:', err);
    res.status(500).json({ error: 'Failed to verify portal link' });
  }
}

/**
 * GET /api/public/portal
 * Complete MilkBasket-inspired Customer Self-Service Portal payload (strictly token-scoped).
 */
router.get('/portal', requirePortalToken, async (req, res) => {
  try {
    const customer = req.portalCustomer;
    const billNumber = req.query.inv;
    let targetMonth = req.query.m || req.query.month;
    const calMonth = req.query.calMonth;

    let bill = null;
    if (billNumber) {
      bill = await db.prepare(`
        SELECT * FROM bills WHERE bill_number = ? AND customer_id = ? AND status != 'CANCELLED'
      `).get(String(billNumber), customer.id);
      if (bill && !targetMonth) {
        targetMonth = bill.billing_month;
      }
    }

    const payload = await computeStatementPayload({
      customer,
      bill,
      targetMonth,
      isTokenVerified: true
    });

    const portalSettings = await getPortalSettings();
    const cutoff = getCutoffDateInfo(portalSettings.cutoffHour);
    const todayStr = payload.todayStr || cutoff.todayStr;

    const activeSubsRaw = await db.prepare(`
      SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
             p.selling_price, p.fixed_delivery_charge, p.delivery_charge_type
      FROM subscriptions s
      JOIN products p ON s.product_id = p.id
      WHERE s.customer_id = ? AND s.is_active = 1
      ORDER BY p.name ASC
    `).all(customer.id);

    const subscriptionEstimate = estimateSubscriptionMonthlySummary(customer, activeSubsRaw);

    const activeVacations = await db.prepare(`
      SELECT id, start_date, end_date, resume_date, reason, status, created_at
      FROM customer_vacations
      WHERE customer_id = ? AND status = 'ACTIVE' AND end_date >= ?
      ORDER BY start_date ASC
    `).all(customer.id, todayStr);

    const recentRequestsRaw = await db.prepare(`
      SELECT r.*
      FROM customer_portal_requests r
      WHERE r.customer_id = ?
      ORDER BY r.id DESC
      LIMIT 20
    `).all(customer.id);

    const recentRequests = (recentRequestsRaw || []).map(r => {
      let parsedPayload = {};
      try {
        parsedPayload = r.payload_json ? JSON.parse(r.payload_json) : {};
      } catch (e) {}
      return {
        id: r.id,
        requestType: r.request_type,
        status: r.status,
        productId: parsedPayload.productId || null,
        productName: parsedPayload.productName || '',
        variantLabel: parsedPayload.variantLabel || '',
        effectiveDate: r.effective_date,
        endDate: r.end_date,
        reason: r.customer_note || parsedPayload.reason || '',
        adminNote: r.admin_note || '',
        payload: parsedPayload,
        createdAt: r.created_at,
        reviewedAt: r.reviewed_at
      };
    });

    const availableProducts = await getPortalAvailableDeliveryProducts(customer.agent_id || 1);

    const targetCalYm = (calMonth && /^\d{4}-\d{2}$/.test(calMonth))
      ? calMonth
      : (payload.month && /^\d{4}-\d{2}$/.test(payload.month) ? payload.month : todayStr.slice(0, 7));
    const [cy, cm] = targetCalYm.split('-').map(Number);
    const calMonthDays = new Date(cy, cm, 0).getDate();
    const calStart = `${targetCalYm}-01`;
    const calEnd = `${targetCalYm}-${String(calMonthDays).padStart(2, '0')}`;

    const currentYm = todayStr.slice(0, 7);
    const [curY, curM] = currentYm.split('-').map(Number);
    const currentMonthDays = new Date(curY, curM, 0).getDate();
    const upcomingEnd = `${currentYm}-${String(currentMonthDays).padStart(2, '0')}`;

    const calendarDays = await buildCalendarScheduleRange({
      customer,
      rangeStart: calStart,
      rangeEnd: calEnd,
      todayStr
    });

    const upcomingDays = (calEnd >= upcomingEnd && calStart <= todayStr)
      ? calendarDays.filter(d => d.date >= todayStr && d.date <= upcomingEnd && d.status !== 'NONE')
      : (await buildCalendarScheduleRange({
          customer,
          rangeStart: todayStr,
          rangeEnd: upcomingEnd,
          todayStr
        })).filter(d => d.status !== 'NONE');

    const sanitizedCustomer = { ...payload.customer };
    delete sanitizedCustomer.id;

    const sanitizedBill = payload.bill ? { ...payload.bill } : null;
    if (sanitizedBill) delete sanitizedBill.id;

    const sanitizedAvailableBills = (payload.availableBills || []).map(b => {
      const copy = { ...b };
      delete copy.id;
      return copy;
    });

    const sanitizedSubs = (activeSubsRaw || []).map(s => ({
      id: s.id,
      productId: s.product_id,
      productName: s.product_name,
      category: s.category,
      variantLabel: s.variant_label,
      quantity: Number(s.quantity || 0),
      unitPrice: Number(s.selling_price || 0),
      frequency: s.frequency || 'DAILY',
      customDays: s.custom_days,
      startDate: s.start_date || null,
      endDate: s.end_date || null
    }));

    const startDates = sanitizedSubs.map(s => s.startDate).filter(Boolean).sort();
    sanitizedCustomer.subscriptionStartDate = startDates[0] || sanitizedCustomer.createdAt || null;

    const basePendingForWallet = Number(payload?.summary?.totalAmountToPay ?? payload?.customer?.pendingBalance ?? 0);
    const walletSummary = await computeLivePortalWalletSummary(customer, basePendingForWallet, todayStr);

    res.json({
      ...payload,
      customer: sanitizedCustomer,
      bill: sanitizedBill,
      availableBills: sanitizedAvailableBills,
      subscriptions: sanitizedSubs,
      portal: {
        calendarMonth: targetCalYm,
        calendarDays,
        upcomingDays,
        activeVacations,
        recentRequests,
        availableProducts,
        subscriptionEstimate,
        walletBalance: walletSummary.walletBalance,
        walletPendingDue: walletSummary.walletPendingDue,
        walletSummary,
        lastPayment: (payload.payments && payload.payments[0]) || null,
        cutoff,
        permissions: {
          allowDirectPause: portalSettings.allowDirectPause,
          allowDirectResume: portalSettings.allowDirectResume,
          allowDirectQtyChange: portalSettings.allowDirectQtyChange,
          allowDirectProductChange: portalSettings.allowDirectProductChange,
          cutoffHour: portalSettings.cutoffHour
        }
      }
    });
  } catch (err) {
    console.error('Public portal endpoint error:', err);
    res.status(500).json({ error: 'Failed to load customer portal: ' + err.message });
  }
});

router.post('/portal/pause', requirePortalToken, async (req, res) => {
  try {
    const result = await handlePortalPause(req.portalCustomer, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to pause deliveries' });
  }
});

router.post('/portal/resume', requirePortalToken, async (req, res) => {
  try {
    const result = await handlePortalResume(req.portalCustomer, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to resume deliveries' });
  }
});

router.post('/portal/subscription-change', requirePortalToken, async (req, res) => {
  try {
    const result = await handlePortalSubscriptionChange(req.portalCustomer, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to update subscription' });
  }
});

router.delete('/portal/requests/:id', requirePortalToken, async (req, res) => {
  try {
    const requestId = Number(req.params.id);
    if (!requestId) {
      return res.status(400).json({ error: 'Invalid request id' });
    }
    const existing = await db.prepare(`
      SELECT * FROM customer_portal_requests WHERE id = ? AND customer_id = ?
    `).get(requestId, req.portalCustomer.id);

    if (!existing) {
      return res.status(404).json({ error: 'Request not found' });
    }
    if (existing.status !== 'PENDING') {
      return res.status(400).json({ error: 'Only pending requests can be cancelled' });
    }

    await db.prepare(`
      UPDATE customer_portal_requests
      SET status = 'CANCELLED', updated_at = datetime('now', 'localtime')
      WHERE id = ? AND customer_id = ?
    `).run(requestId, req.portalCustomer.id);

    await writePortalAuditLog({
      action: 'PORTAL_REQUEST_CANCELLED',
      customerId: req.portalCustomer.id,
      details: { requestId, requestType: existing.request_type }
    });

    res.json({ success: true, message: 'Pending request cancelled.' });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to cancel request' });
  }
});

module.exports = router;
