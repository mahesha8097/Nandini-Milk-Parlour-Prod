const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { calculateDeliveryChargesForCustomerDay } = require('../services/deliveryChargeService');
const { parseCustomDays } = require('../services/billingService');
const { getLocalDateString } = require('../utils/dateUtils');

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

/**
 * GET /api/public/statement
 * Public endpoint for customers to view and download their monthly delivery statement & invoice.
 * - PREPAID Customers: Bill and statement generated according to SCHEDULED DAYS (Advance monthly subscription).
 * - POSTPAID Customers: Bill and statement generated according to ACTUAL MILK DELIVERED with exact delivery times.
 */
router.get('/statement', async (req, res) => {
  try {
    const customerId = req.query.c || req.query.customer_id;
    const billId = req.query.b || req.query.bill_id;
    let targetMonth = req.query.m || req.query.month;

    let customer = null;
    let bill = null;

    if (billId) {
      bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
      if (bill) {
        if (!customerId) {
          customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id);
        }
        if (!targetMonth) {
          targetMonth = bill.billing_month;
        } else if (targetMonth !== bill.billing_month && !targetMonth.includes(bill.billing_month)) {
          // Explicit month requested differs from this bill; reset bill so the right bill for targetMonth is found!
          bill = null;
        }
      }
    }

    if (!customer && customerId) {
      customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    }

    if (!customer) {
      return res.status(404).json({ error: 'Customer not found or invalid link' });
    }

    if (!targetMonth && !billId) {
      targetMonth = new Date().toISOString().slice(0, 7);
    }

    // If bill was not provided by ID, find the appropriate bill for this customer:
    if (!bill) {
      // 0. For WEEKLY customers: prioritize their weekly invoices
      if (customer.billing_type === 'WEEKLY') {
        if (targetMonth && targetMonth.includes(' to ')) {
          bill = await db.prepare(`
            SELECT * FROM bills 
            WHERE customer_id = ? AND billing_type = 'WEEKLY' AND (billing_month = ? OR (start_date <= ? AND end_date >= ?))
            ORDER BY id DESC LIMIT 1
          `).get(customer.id, targetMonth, targetMonth.split(' to ')[1]?.trim() || '', targetMonth.split(' to ')[0]?.trim() || '');
        }
        if (!bill && targetMonth && typeof targetMonth === 'string' && targetMonth.length === 7) {
          bill = await db.prepare(`
            SELECT * FROM bills 
            WHERE customer_id = ? AND billing_type = 'WEEKLY'
              AND (billing_month LIKE ? OR start_date LIKE ? OR end_date LIKE ?)
            ORDER BY id DESC LIMIT 1
          `).get(customer.id, `%${targetMonth}%`, `${targetMonth}%`, `${targetMonth}%`);
        }
        if (!bill) {
          bill = await db.prepare(`
            SELECT * FROM bills 
            WHERE customer_id = ? AND billing_type = 'WEEKLY'
            ORDER BY id DESC LIMIT 1
          `).get(customer.id);
        }
      }

      // 1. Try exact match on billing_month (prioritize pending/partially-paid bills, including add-on invoices)
      if (!bill && targetMonth) {
        bill = await db.prepare(`
          SELECT * FROM bills 
          WHERE customer_id = ? AND billing_month = ? AND status != 'CANCELLED'
          ORDER BY CASE WHEN status IN ('PENDING', 'PARTIALLY_PAID') THEN 0 ELSE 1 END, id DESC LIMIT 1
        `).get(customer.id, targetMonth);
      }

      // 2. If targetMonth is YYYY-MM, check for bills overlapping this month
      if (!bill && targetMonth && typeof targetMonth === 'string' && targetMonth.length === 7) {
        const [ymYear, ymMonth] = targetMonth.split('-').map(Number);
        const ymDays = new Date(ymYear, ymMonth, 0).getDate();
        const mStart = `${targetMonth}-01`;
        const mEnd = `${targetMonth}-${String(ymDays).padStart(2, '0')}`;
        bill = await db.prepare(`
          SELECT * FROM bills
          WHERE customer_id = ?
            AND (
              billing_month = ?
              OR (start_date <= ? AND end_date >= ?)
            )
          ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END, id DESC LIMIT 1
        `).get(customer.id, targetMonth, mEnd, mStart);
      }

      // 3. If customer has pending balance or is on WEEKLY billing, resolve latest pending bill
      if (!bill && (customer.billing_type === 'WEEKLY' || Number(customer.pending_balance || 0) > 0)) {
        bill = await db.prepare(`
          SELECT * FROM bills
          WHERE customer_id = ? AND status = 'PENDING'
          ORDER BY id DESC LIMIT 1
        `).get(customer.id);
      }

      // 4. Fallback to latest bill for customer
      if (!bill) {
        bill = await db.prepare(`
          SELECT * FROM bills
          WHERE customer_id = ?
          ORDER BY id DESC LIMIT 1
        `).get(customer.id);
      }
    }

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
      ORDER BY id DESC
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
      periodLabel = bill.billing_month || `${startDate} to ${endDate}`;
      displayMonth = (bill.end_date || bill.start_date || '').slice(0, 7);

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
      customDays: s.custom_days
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

      // Resolve Month Bill Gross: use actual bill if prepaid, else projected advance gross
      const finalGross = (bill && bill.billing_type === 'PREPAID') ? Number(bill.gross_amount) : parseFloat(projectedGross.toFixed(2));
      const currentAdvance = customer.advance_balance || 0;
      const finalAdvanceAdjusted = (bill && bill.billing_type === 'PREPAID') ? Number(bill.advance_adjusted) : Math.min(currentAdvance, finalGross);
      const billPaidAmount = bill ? Number(bill.paid_amount || 0) : 0;
      const thisMonthNet = Math.max(0, parseFloat((finalGross - finalAdvanceAdjusted - billPaidAmount).toFixed(2)));

      const previousDue = Number(
        bill?.previous_due !== undefined && Number(bill.previous_due) > 0
          ? bill.previous_due
          : Math.max(0, parseFloat((Number(customer.pending_balance || 0) - thisMonthNet).toFixed(2)))
      );
      const billUnpaidBase = bill?.net_payable !== undefined ? Math.max(0, parseFloat((Number(bill.net_payable) - billPaidAmount).toFixed(2))) : thisMonthNet;
      const totalAmountToPay = (billUnpaidBase > thisMonthNet)
        ? billUnpaidBase
        : parseFloat((thisMonthNet + previousDue).toFixed(2));
      const finalNetPayable = totalAmountToPay;

      res.json({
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
          phone: maskPhone(customer.phone),
          category: customer.customer_category,
          billingType: customer.billing_type,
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
          grossAmount: bill.gross_amount,
          advanceAdjusted: bill.advance_adjusted,
          previousDue: previousDue,
          netPayable: finalNetPayable,
          totalAmountToPay: totalAmountToPay,
          paidAmount: bill.paid_amount,
          status: bill.status,
          createdAt: bill.created_at,
          totalDeliveriesCount: bill.total_deliveries_count,
          items: bill.items_json ? (typeof bill.items_json === 'string' ? JSON.parse(bill.items_json) : bill.items_json) : []
        } : null,
        summary: {
          todayStr,
          billingType: 'PREPAID',
          totalScheduledDays: (bill && bill.total_deliveries_count) ? bill.total_deliveries_count : scheduledDaysCount,
          totalScheduledItems: scheduledItemsCount,
          totalDeliveredDays,
          totalDeliveredItems,
          totalItemsCount: scheduledItemsCount,
          productSubtotal: (bill && bill.billing_type === 'PREPAID') ? bill.product_subtotal : parseFloat(projectedProductSubtotal.toFixed(2)),
          deliveryChargesTotal: (bill && bill.billing_type === 'PREPAID') ? bill.delivery_charges_total : parseFloat(projectedDeliveryCharges.toFixed(2)),
          monthBillGross: finalGross,
          advanceAdjusted: finalAdvanceAdjusted,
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
      });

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
      const thisMonthNet = Math.max(0, parseFloat((finalGross - finalAdvanceAdjusted - billPaidAmount).toFixed(2)));

      const previousDue = Number(
        bill?.previous_due !== undefined && Number(bill.previous_due) > 0
          ? bill.previous_due
          : Math.max(0, parseFloat((Number(customer.pending_balance || 0) - thisMonthNet).toFixed(2)))
      );
      const billUnpaidBase = bill?.net_payable !== undefined ? Math.max(0, parseFloat((Number(bill.net_payable) - billPaidAmount).toFixed(2))) : thisMonthNet;
      const totalAmountToPay = (billUnpaidBase > thisMonthNet)
        ? billUnpaidBase
        : parseFloat((thisMonthNet + previousDue).toFixed(2));
      const finalNetPayable = totalAmountToPay;

      res.json({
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
          phone: maskPhone(customer.phone),
          category: customer.customer_category,
          billingType: customer.billing_type,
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
          netPayable: finalNetPayable,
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
      });
    }
  } catch (err) {
    console.error('Public statement endpoint error:', err);
    res.status(500).json({ error: 'Failed to generate delivery statement: ' + err.message });
  }
});

module.exports = router;
