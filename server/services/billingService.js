const db = require('../config/db');
const { calculateDeliveryChargesForCustomerDay } = require('./deliveryChargeService');
const { getLocalDateString } = require('../utils/dateUtils');

/**
 * Returns number of days in a given YYYY-MM month
 */
function getDaysInMonth(yearMonthStr) {
  const [year, month] = yearMonthStr.split('-').map(Number);
  return new Date(year, month, 0).getDate();
}

/**
 * Checks whether a payment note explicitly references a specific bill number without prefix/suffix collisions
 * (e.g., prevents 'NB-202612-0730' from matching 'NB-202612-0730-2').
 */
function doesNoteMatchBillNumber(notes, billNumber) {
  if (!notes || !billNumber) return false;
  const escaped = String(billNumber).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[^0-9A-Za-z-])${escaped}(?![0-9A-Za-z-])`, 'i');
  return re.test(String(notes));
}

/**
 * Identifies merged multi-month consolidated invoices (e.g. billing_month = '2026-11 to 2026-12')
 * so single-month reconciliation or duplicate generation never overwrites or re-bills them.
 */
function isMergedMultiMonthBill(bill) {
  if (!bill) return false;
  const bm = String(bill.billing_month || '').trim();
  if (/^\d{4}-\d{2}\s+to\s+\d{4}-\d{2}$/.test(bm)) return true;
  if (String(bill.notes || '').includes('Merged Consolidated Invoice')) return true;
  if (bill.billing_type !== 'WEEKLY' && bill.start_date && bill.end_date) {
    return String(bill.start_date).slice(0, 7) < String(bill.end_date).slice(0, 7);
  }
  return false;
}

/**
 * Returns true if a non-cancelled bill already covers targetMonth ('YYYY-MM'),
 * including merged multi-month bills such as '2026-11 to 2026-12'.
 */
function billCoversMonth(bill, targetMonth) {
  if (!bill || !targetMonth || bill.status === 'CANCELLED') return false;
  const bm = String(bill.billing_month || '').trim();
  if (bm === targetMonth) return true;
  const rangeMatch = bm.match(/^(\d{4}-\d{2})\s+to\s+(\d{4}-\d{2})$/);
  if (rangeMatch && rangeMatch[1] <= targetMonth && targetMonth <= rangeMatch[2]) {
    return true;
  }
  if (bill.billing_type !== 'WEEKLY' && isMergedMultiMonthBill(bill) && bill.start_date && bill.end_date) {
    return String(bill.start_date).slice(0, 7) <= targetMonth && String(bill.end_date).slice(0, 7) >= targetMonth;
  }
  return false;
}

/**
 * Looks up an active primary bill covering billingMonth (exact match or merged range).
 */
async function findPrimaryBillForMonth(customerId, billingMonth, preferredType = null) {
  const exactRows = await db.prepare(`
    SELECT * FROM bills
    WHERE customer_id = ? AND billing_month = ? AND billing_type != 'PREPAID_ADDON' AND status != 'CANCELLED'
    ORDER BY id DESC
  `).all(customerId, billingMonth);
  if (exactRows && exactRows.length > 0) {
    if (preferredType) {
      const match = exactRows.find(b => b.billing_type === preferredType);
      if (match) return match;
    }
    return exactRows[0];
  }

  const daysInMonth = getDaysInMonth(billingMonth);
  const monthStart = `${billingMonth}-01`;
  const monthEnd = `${billingMonth}-${String(daysInMonth).padStart(2, '0')}`;
  const candidateMerged = await db.prepare(`
    SELECT * FROM bills
    WHERE customer_id = ? AND billing_type != 'PREPAID_ADDON' AND billing_type != 'WEEKLY' AND status != 'CANCELLED'
      AND (billing_month LIKE '% to %' OR (start_date IS NOT NULL AND end_date IS NOT NULL AND start_date <= ? AND end_date >= ?))
    ORDER BY id DESC
  `).all(customerId, monthEnd, monthStart);
  return (candidateMerged || []).find(b => billCoversMonth(b, billingMonth)) || null;
}

/**
 * Summarizes extra products / extra quantities delivered to a customer in the calendar month
 * immediately preceding billingMonth ('YYYY-MM') so monthly advance invoices explain prior-month extras clearly.
 */
async function getPreviousMonthExtraSummary(customerId, billingMonth) {
  if (!customerId || !billingMonth || !/^\d{4}-\d{2}$/.test(String(billingMonth).trim())) {
    return { previousMonth: null, items: [], totalExtraAmount: 0 };
  }
  const [y, m] = String(billingMonth).trim().split('-').map(Number);
  const prevYear = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const prevMonth = `${prevYear}-${String(prevM).padStart(2, '0')}`;
  const prevDays = getDaysInMonth(prevMonth);
  const prevStart = `${prevMonth}-01`;
  const prevEnd = `${prevMonth}-${String(prevDays).padStart(2, '0')}`;

  const deliveries = await db.prepare(`
    SELECT delivery_date, product_id, product_name_snapshot, variant_snapshot,
           quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount, notes
    FROM deliveries
    WHERE customer_id = ? AND delivery_date LIKE ? AND status = 'DELIVERED' AND quantity > 0
    ORDER BY delivery_date ASC, id ASC
  `).all(customerId, `${prevMonth}%`);

  if (!deliveries || deliveries.length === 0) {
    return { previousMonth: prevMonth, items: [], totalExtraAmount: 0 };
  }

  const prevSubs = await db.prepare(`
    SELECT product_id, quantity
    FROM subscriptions
    WHERE customer_id = ? AND is_active = 1
      AND start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
  `).all(customerId, prevEnd, prevStart);

  const subQtyMap = new Map();
  for (const s of (prevSubs || [])) {
    const pid = Number(s.product_id);
    subQtyMap.set(pid, (subQtyMap.get(pid) || 0) + Number(s.quantity || 0));
  }

  const groupMap = new Map();
  for (const d of deliveries) {
    const pid = Number(d.product_id);
    const subQty = subQtyMap.get(pid) || 0;
    const delQty = Number(d.quantity || 0);
    const noteLower = String(d.notes || '').toLowerCase();
    let extraQty = 0;

    if (subQty === 0) {
      extraQty = delQty;
    } else if (delQty > subQty) {
      extraQty = delQty - subQty;
    } else if (noteLower.includes('ad-hoc')) {
      extraQty = delQty;
    }

    if (extraQty <= 0) continue;

    const unitPrice = Number(d.unit_price_snapshot || 0);
    const rowTotal = Number(d.total_amount || 0);
    const extraAmt = subQty === 0
      ? parseFloat(rowTotal.toFixed(2))
      : parseFloat(((delQty > 0 ? (rowTotal / delQty) : unitPrice) * extraQty).toFixed(2));
    const extraDelCharge = subQty === 0
      ? Number(d.delivery_charge_snapshot || 0)
      : parseFloat(((delQty > 0 ? (Number(d.delivery_charge_snapshot || 0) / delQty) : 0) * extraQty).toFixed(2));

    const pName = d.product_name_snapshot || 'Extra Product';
    const vLabel = d.variant_snapshot || 'Pkt';
    const key = `${pid}_${pName}_${vLabel}`;
    if (!groupMap.has(key)) {
      groupMap.set(key, {
        product_id: pid,
        product_name: pName,
        variant_label: vLabel,
        extra_quantity: 0,
        unit_price: unitPrice,
        delivery_charges: 0,
        extra_amount: 0,
        dates: []
      });
    }
    const g = groupMap.get(key);
    g.extra_quantity += extraQty;
    g.delivery_charges = parseFloat((g.delivery_charges + extraDelCharge).toFixed(2));
    g.extra_amount = parseFloat((g.extra_amount + extraAmt).toFixed(2));
    if (d.delivery_date && !g.dates.includes(d.delivery_date)) {
      g.dates.push(d.delivery_date);
    }
  }

  const items = Array.from(groupMap.values());
  const totalExtraAmount = parseFloat(items.reduce((s, it) => s + Number(it.extra_amount || 0), 0).toFixed(2));

  return {
    previousMonth: prevMonth,
    items,
    totalExtraAmount
  };
}

/**
 * Sums non-deleted settling payments for a bill by explicit bill_id, exact bill_number reference in notes,
 * or (when includeUpToDate is provided) payment_date <= includeUpToDate.
 */
async function sumBillPayments(customerId, bill, { includeUpToDate = null } = {}) {
  const rows = await db.prepare(`
    SELECT id, bill_id, amount, payment_date, notes
    FROM payments
    WHERE customer_id = ? AND (is_deleted = 0 OR is_deleted IS NULL)
      AND (notes IS NULL OR LOWER(notes) NOT LIKE '%coupon book%')
  `).all(customerId);

  let total = 0;
  for (const p of (rows || [])) {
    const matchesBillId = p.bill_id && Number(p.bill_id) === Number(bill.id);
    const belongsToOtherBillId = p.bill_id && Number(p.bill_id) !== Number(bill.id);
    const matchesNote = !p.bill_id && bill.bill_number && doesNoteMatchBillNumber(p.notes, bill.bill_number);
    const noteRefMatch = String(p.notes || '').match(/Settling Bill\s+([A-Z0-9-]+)/i);
    const belongsToOtherBillNote = Boolean(
      !p.bill_id && noteRefMatch && bill.bill_number &&
      noteRefMatch[1].toUpperCase() !== String(bill.bill_number).toUpperCase()
    );
    const matchesDate = Boolean(
      includeUpToDate &&
      !belongsToOtherBillId &&
      !belongsToOtherBillNote &&
      p.payment_date &&
      p.payment_date <= includeUpToDate
    );
    if (matchesBillId || matchesNote || matchesDate) {
      total += Number(p.amount || 0);
    }
  }
  return parseFloat(total.toFixed(2));
}

/**
 * Extracts distinct product IDs from a bill's items_json payload.
 */
function extractProductIdsFromBill(bill) {
  const ids = new Set();
  if (!bill || !bill.items_json) return ids;
  try {
    const parsed = typeof bill.items_json === 'string' ? JSON.parse(bill.items_json) : bill.items_json;
    if (Array.isArray(parsed)) {
      for (const it of parsed) {
        const pid = Number(it.product_id || it.productId);
        if (pid) ids.add(pid);
      }
    }
  } catch (e) {}
  return ids;
}

/**
 * Computes and persists the customer's exact pending_balance across all non-cancelled bills.
 */
async function syncCustomerTotalPendingBalance(customerId) {
  const rows = await db.prepare(`
    SELECT net_payable, paid_amount
    FROM bills
    WHERE customer_id = ? AND status != 'CANCELLED'
  `).all(customerId);
  let totalPending = 0;
  for (const r of (rows || [])) {
    totalPending += Math.max(0, Number(r.net_payable || 0) - Number(r.paid_amount || 0));
  }
  totalPending = parseFloat(totalPending.toFixed(2));
  await db.prepare(`
    UPDATE customers
    SET pending_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(totalPending, customerId);
  return totalPending;
}

/**
 * Cancels an unpaid/removed bill, restores any advance_adjusted to customer wallet, and purges its ledger entry.
 */
async function cancelObsoleteBillAndRestoreBalances(customerId, bill) {
  if (!bill) return;
  if (Number(bill.advance_adjusted || 0) > 0) {
    await db.prepare(`
      UPDATE customers
      SET advance_balance = advance_balance + ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(bill.advance_adjusted, customerId);
  }
  await db.prepare(`
    UPDATE bills
    SET status = 'CANCELLED', gross_amount = 0, product_subtotal = 0, delivery_charges_total = 0,
        advance_adjusted = 0, net_payable = 0, paid_amount = 0, total_deliveries_count = 0,
        notes = 'Auto-cancelled: Subscription removed with 0 deliveries',
        updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(bill.id);
  await db.prepare(`
    DELETE FROM customer_ledger
    WHERE customer_id = ? AND reference_id = ?
  `).run(customerId, `BILL-${bill.id}`);
  await syncCustomerTotalPendingBalance(customerId);
}

/**
 * Helper to generate unique bill numbers: NB-YYYYMM-XXXX (or <parent>-2, -3 for add-on bills).
 * If preferredCustomerId is provided and free, prefers NB-YYYYMM-<paddedId> so manual schedules align cleanly;
 * otherwise picks the next unused sequential number for that month.
 */
async function generateBillNumber(billingMonth, preferredCustomerId = null, addonParentBillNumber = null) {
  if (addonParentBillNumber) {
    let suffix = 2;
    let candidate = `${addonParentBillNumber}-${suffix}`;
    while (await db.prepare('SELECT id FROM bills WHERE bill_number = ?').get(candidate)) {
      suffix++;
      candidate = `${addonParentBillNumber}-${suffix}`;
    }
    return candidate;
  }

  const cleanMonth = billingMonth.replace('-', '');
  const prefix = `NB-${cleanMonth}-`;

  if (preferredCustomerId !== null && preferredCustomerId !== undefined) {
    const preferred = `${prefix}${String(preferredCustomerId).padStart(4, '0')}`;
    const taken = await db.prepare('SELECT id FROM bills WHERE bill_number = ?').get(preferred);
    if (!taken) {
      return preferred;
    }
  }

  const existingRows = await db.prepare(`SELECT bill_number FROM bills WHERE bill_number LIKE ?`).all(`${prefix}%`);
  const existingSet = new Set();
  let maxSeq = 0;
  for (const row of existingRows) {
    if (!row.bill_number) continue;
    existingSet.add(row.bill_number);
    const parts = row.bill_number.split('-');
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num) && num > maxSeq) {
      maxSeq = num;
    }
  }

  let nextSeq = Math.max(1, maxSeq + 1);
  let billNum = `${prefix}${nextSeq.toString().padStart(4, '0')}`;
  while (existingSet.has(billNum) || await db.prepare('SELECT id FROM bills WHERE bill_number = ?').get(billNum)) {
    nextSeq++;
    billNum = `${prefix}${nextSeq.toString().padStart(4, '0')}`;
  }
  return billNum;
}

/**
 * Inserts a bill row while safely handling both bill_number collisions (regenerates & retries)
 * and concurrent (customer_id, billing_month, billing_type) duplicates (updates existing row).
 */
async function insertBillWithConflictHandling({
  runInsert,
  initialBillNumber,
  nextBillNumberFn,
  findConflictBill,
  updateConflictBill
}) {
  let currentBillNumber = initialBillNumber;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const info = await runInsert(currentBillNumber);
      return { billId: info.lastInsertRowid, billNumber: currentBillNumber };
    } catch (insertErr) {
      const msg = (insertErr?.message || '').toLowerCase();
      const isUniqueErr =
        msg.includes('bills.customer_id, bills.billing_month, bills.billing_type') ||
        msg.includes('unique constraint') ||
        msg.includes('duplicate key');

      if (!isUniqueErr) {
        throw insertErr;
      }

      const isBillNumberCollision =
        msg.includes('bills_bill_number_key') ||
        msg.includes('bills.bill_number') ||
        msg.includes('bill_number');

      if (isBillNumberCollision) {
        if (attempt < 5 && typeof nextBillNumberFn === 'function') {
          currentBillNumber = await nextBillNumberFn();
          continue;
        }
        throw insertErr;
      }

      const fallbackBill = findConflictBill ? await findConflictBill() : null;
      if (fallbackBill) {
        await updateConflictBill(fallbackBill.id);
        return { billId: fallbackBill.id, billNumber: fallbackBill.bill_number || currentBillNumber };
      }

      // Defensive fallback if constraint message did not name the constraint explicitly
      if (attempt < 5 && typeof nextBillNumberFn === 'function') {
        currentBillNumber = await nextBillNumberFn();
        continue;
      }
      throw insertErr;
    }
  }
}

/**
 * Idempotently records or updates a bill in customer_ledger.
 * Prevents duplicate ledger entries when a bill is recalculated or regenerated.
 */
async function upsertBillLedgerEntry({
  customerId,
  billId,
  transactionDate,
  grossAmount,
  advanceToAdjust,
  advanceBalanceAfter,
  pendingBalanceAfter,
  description
}) {
  const ledgerRef = `BILL-${billId}`;
  const existingRows = await db.prepare(`
    SELECT id FROM customer_ledger 
    WHERE customer_id = ? AND reference_id = ? AND transaction_type = 'BILL_GENERATED'
    ORDER BY id ASC
  `).all(customerId, ledgerRef);

  if (existingRows && existingRows.length > 0) {
    const keepId = existingRows[0].id;
    await db.prepare(`
      UPDATE customer_ledger
      SET transaction_date = ?, debit = ?, credit = ?,
          advance_balance_after = ?, pending_balance_after = ?,
          description = ?, created_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      transactionDate,
      grossAmount,
      advanceToAdjust,
      advanceBalanceAfter,
      pendingBalanceAfter,
      description,
      keepId
    );

    // Clean up any extra duplicate rows for this bill
    if (existingRows.length > 1) {
      for (let i = 1; i < existingRows.length; i++) {
        await db.prepare('DELETE FROM customer_ledger WHERE id = ?').run(existingRows[i].id);
      }
    }
  } else {
    await db.prepare(`
      INSERT INTO customer_ledger (
        customer_id, transaction_date, transaction_type, reference_id, debit, credit,
        advance_balance_after, pending_balance_after, description, created_at
      ) VALUES (?, ?, 'BILL_GENERATED', ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
    `).run(
      customerId,
      transactionDate,
      ledgerRef,
      grossAmount,
      advanceToAdjust,
      advanceBalanceAfter,
      pendingBalanceAfter,
      description
    );
  }
}

/**
 * Computes net customer balance (surplusAdvance or remainingUnpaidDues) across a list of bills
 * and payments without double-counting advance adjustments or unlinked settlement/advance payments.
 */
function computePeriodBalance(billsList, paymentsList, initAdvance = 0) {
  const billIds = new Set(billsList.map(b => b.id));
  const recordedBillIds = new Set();
  let totalPayments = 0;
  let unlinkedPayments = 0;

  for (const p of paymentsList) {
    const amt = Number(p.amount || 0);
    totalPayments += amt;
    let matched = false;
    if (p.bill_id && billIds.has(p.bill_id)) {
      recordedBillIds.add(p.bill_id);
      matched = true;
    }
        if (p.notes) {
          for (const b of billsList) {
            if (b.bill_number && doesNoteMatchBillNumber(p.notes, b.bill_number)) {
              recordedBillIds.add(b.id);
              matched = true;
            }
          }
        }
    if (!matched) {
      unlinkedPayments += amt;
    }
  }

  let unrecordedCashClaimed = 0;
  let totalGrossBilled = 0;
  for (const b of billsList) {
    totalGrossBilled += Number(b.gross_amount || 0);
    if (!recordedBillIds.has(b.id)) {
      if (b.status === 'PAID') {
        unrecordedCashClaimed += Math.max(0, Number(b.gross_amount || 0) - Number(b.advance_adjusted || 0));
      } else if (Number(b.paid_amount || 0) > 0) {
        unrecordedCashClaimed += Number(b.paid_amount || 0);
      }
    }
  }

  const extraOfflinePaid = Math.max(0, parseFloat((unrecordedCashClaimed - unlinkedPayments).toFixed(2)));
  const totalFunds = parseFloat((totalPayments + Number(initAdvance || 0) + extraOfflinePaid).toFixed(2));
  const netBalance = parseFloat((totalFunds - totalGrossBilled).toFixed(2));

  return {
    surplusAdvance: netBalance > 0 ? netBalance : 0,
    remainingUnpaidDues: netBalance < 0 ? Math.abs(netBalance) : 0
  };
}

/**
 * Resolves available advance balance for a bill without double-counting pre-month surplus
 * on top of an already-applied advance_adjusted during forceRegenerate.
 */
async function resolveAvailableAdvanceForBill(customerId, duesInfo, existing, forceRegenerate, billingMonth = null) {
  const freshCustomer = await db.prepare('SELECT advance_balance FROM customers WHERE id = ?').get(customerId);
  const walletAdvance = Number(freshCustomer?.advance_balance || 0);
  const restoredFromExisting = (existing && forceRegenerate) ? Number(existing.advance_adjusted || 0) : 0;
  const walletPlusExisting = parseFloat((walletAdvance + restoredFromExisting).toFixed(2));

  let surplusForBill = Number(duesInfo?.surplusAdvance || 0);
  if (billingMonth && surplusForBill > 0) {
    const monthStart = `${billingMonth}-01`;
    const excludeId = existing ? Number(existing.id) : -1;
    const allocatedRow = await db.prepare(`
      SELECT COALESCE(SUM(advance_adjusted), 0) as used_adv
      FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED'
        AND bill_date >= ? AND id != ?
    `).get(customerId, monthStart, excludeId);
    const alreadyUsedInPeriod = Number(allocatedRow?.used_adv || 0);
    surplusForBill = Math.max(0, parseFloat((surplusForBill - alreadyUsedInPeriod).toFixed(2)));
  }

  return Math.max(surplusForBill, walletPlusExisting);
}

/**
 * Automatically reconciles all past concluded months for a customer.
 * - Reconciles any past advance bills to the actual delivered milk of that past month.
 * - Calculates total historical payments vs total delivered cost across all concluded months.
 * - If payments > delivered cost: credits the exact surplus to customer.advance_balance (carried forward & minused in the next bill)!
 * - If payments < delivered cost: sets remaining unpaid past dues.
 * - Sets previous bills' net_payable and status cleanly.
 */
async function reconcileCustomerPastMonths(customerId, targetMonth, options = {}) {
  if (!customerId || !targetMonth) return { surplusAdvance: 0, remainingUnpaidPastDues: 0 };

  const monthCutoff = targetMonth.length === 7 ? targetMonth : targetMonth.slice(0, 7);
  const dateCutoff = `${monthCutoff}-01`;

  // 1. Find all past bills for periods strictly concluded before targetMonth
  const allBills = await db.prepare(`
    SELECT * FROM bills
    WHERE customer_id = ? AND status != 'CANCELLED'
    ORDER BY bill_date ASC, id ASC
  `).all(customerId);

  const pastBills = allBills.filter(b => {
    if (isMergedMultiMonthBill(b)) {
      const endYm = b.end_date
        ? String(b.end_date).slice(0, 7)
        : (String(b.billing_month || '').match(/to\s+(\d{4}-\d{2})$/)?.[1] || (b.bill_date ? b.bill_date.slice(0, 7) : ''));
      return Boolean(endYm && endYm < monthCutoff);
    }
    if (b.end_date && b.end_date < dateCutoff) return true;
    if (b.bill_date && b.bill_date < dateCutoff) return true;
    if (b.billing_month && b.billing_month.length === 7 && b.billing_month < monthCutoff) return true;
    return false;
  });

  if (pastBills.length === 0) {
    return { surplusAdvance: 0, remainingUnpaidPastDues: 0 };
  }

  const customer = await db.prepare('SELECT id, customer_category, billing_type, advance_balance, pending_balance FROM customers WHERE id = ?').get(customerId);
  const isHouse = !customer || customer.customer_category === 'HOUSE';

  for (const b of pastBills) {
    // Merged multi-month invoices cover multiple billing periods and must never be shrunk to a single month's deliveries
    if (isMergedMultiMonthBill(b)) {
      continue;
    }
    // If the bill was an advance bill or had scheduled days
    if (b.billing_type === 'PREPAID' || b.billing_type === 'PREPAID_ADDON' || b.notes?.includes('Advance Bill')) {
      // Check actual deliveries recorded for this past month
      const billMonth = (b.billing_month && b.billing_month.length === 7) ? b.billing_month : (b.bill_date ? b.bill_date.slice(0, 7) : monthCutoff);
      const billsInSameMonth = pastBills.filter(pb => {
        const pbMonth = (pb.billing_month && pb.billing_month.length === 7) ? pb.billing_month : (pb.bill_date ? pb.bill_date.slice(0, 7) : monthCutoff);
        return pbMonth === billMonth;
      });
      const isMultiBillMonth = billsInSameMonth.length > 1;
      const billProdIds = isMultiBillMonth ? extractProductIdsFromBill(b) : new Set();

      let pastDels = await db.prepare(`
        SELECT * FROM deliveries
        WHERE customer_id = ? AND delivery_date LIKE ?
        ORDER BY delivery_date ASC
      `).all(customerId, `${billMonth}%`);

      if (isMultiBillMonth && billProdIds.size > 0) {
        pastDels = (pastDels || []).filter(d => billProdIds.has(Number(d.product_id)));
      }

      if (pastDels && pastDels.length > 0) {
        const deliveredOnly = pastDels.filter(d => d.status === 'DELIVERED' && Number(d.quantity) > 0);
        let actualGross = 0;
        let actualProdTotal = 0;
        let actualDelCharge = 0;
        for (const d of deliveredOnly) {
          const itemProdAmt = Number(d.total_product_amount !== undefined && d.total_product_amount !== null
            ? d.total_product_amount
            : (Number(d.unit_price_snapshot || 0) * Number(d.quantity || 0)));
          let itemDelCharge = Number(d.delivery_charge_snapshot || 0);

          const isMilk = Boolean(
            (d.category_snapshot && d.category_snapshot.toLowerCase() === 'milk') ||
            (d.product_name_snapshot && d.product_name_snapshot.toLowerCase().includes('milk'))
          );
          if (isHouse && isMilk && itemDelCharge === 0 && Number(d.quantity || 0) > 0) {
            const vol = Number(d.unit_volume_litres_snapshot || 0.5);
            const totalLitres = vol * Number(d.quantity);
            itemDelCharge = totalLitres <= 0.5 ? 2.0 : parseFloat((totalLitres * 3.0).toFixed(2));
          }

          actualProdTotal += itemProdAmt;
          actualDelCharge += itemDelCharge;
          actualGross += parseFloat((itemProdAmt + itemDelCharge).toFixed(2));
        }
        actualGross = parseFloat(actualGross.toFixed(2));
        actualProdTotal = parseFloat(actualProdTotal.toFixed(2));
        actualDelCharge = parseFloat(actualDelCharge.toFixed(2));

        // Reconcile if actual deliveries differ from bill gross or bill is still an un-reconciled Advance Bill
        const isStillAdvanceBill = Boolean(b.notes?.includes('Advance Bill'));
        if (Math.abs(actualGross - Number(b.gross_amount)) > 0.01 || isStillAdvanceBill) {
          const matchedPaymentsTotal = await sumBillPayments(customerId, b, {
            includeUpToDate: isMultiBillMonth ? null : `${billMonth}-31`
          });
          const availablePaid = Math.max(Number(b.paid_amount || 0), matchedPaymentsTotal) + Number(b.advance_adjusted || 0);
          const newAdvAdj = Math.min(actualGross, availablePaid);
          const newNet = Math.max(0, parseFloat((actualGross - newAdvAdj).toFixed(2)));
          const newStatus = newNet === 0 ? 'PAID' : (newAdvAdj > 0 ? 'PARTIALLY_PAID' : 'PENDING');

          await db.prepare(`
            UPDATE bills
            SET gross_amount = ?, product_subtotal = ?, delivery_charges_total = ?,
                total_deliveries_count = ?, advance_adjusted = ?, net_payable = ?,
                paid_amount = 0, status = ?,
                notes = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            actualGross, actualProdTotal, actualDelCharge,
            deliveredOnly.length, newAdvAdj, newNet,
            newStatus, `Reconciled Delivered Milk Bill for ${billMonth} (${deliveredOnly.length} deliveries taken)`,
            b.id
          );
          b.gross_amount = actualGross;
          b.advance_adjusted = newAdvAdj;
          b.net_payable = newNet;
          b.paid_amount = 0;
          b.status = newStatus;
        }
      }
    }
  }

  // For COUPON, WEEKLY, and DAILY customers: keep active bill unpaid balances intact
  // and never invent surplus advance from historical offline settlement or coupon book payments.
  if (customer && (customer.billing_type === 'COUPON' || customer.billing_type === 'WEEKLY' || customer.billing_type === 'DAILY')) {
    const unpaidPast = pastBills.reduce((sum, b) => {
      return sum + Math.max(0, parseFloat((Number(b.net_payable || 0) - Number(b.paid_amount || 0)).toFixed(2)));
    }, 0);
    return {
      surplusAdvance: customer.billing_type === 'COUPON' ? 0 : Number(customer.advance_balance || 0),
      remainingUnpaidPastDues: parseFloat(unpaidPast.toFixed(2))
    };
  }

  // 2. Compute historical payments strictly for these concluded past periods vs total gross billed
  const allPaymentsRaw = await db.prepare(`
    SELECT id, bill_id, amount, payment_date, payment_type, notes
    FROM payments
    WHERE customer_id = ? AND (is_deleted = 0 OR is_deleted IS NULL)
  `).all(customerId);
  const allPayments = allPaymentsRaw.filter(p => !(p.notes || '').toLowerCase().includes('coupon book'));

  const pastBillIds = new Set(pastBills.map(b => b.id));
  const pastBillNumbers = new Set(pastBills.map(b => b.bill_number).filter(Boolean));
  const pastPayments = allPayments.filter(p => {
    if (p.payment_date && p.payment_date < dateCutoff) return true;
    if (p.bill_id && pastBillIds.has(p.bill_id)) return true;
    if (p.notes && Array.from(pastBillNumbers).some(bn => doesNoteMatchBillNumber(p.notes, bn))) return true;
    return false;
  });

  const initLedger = await db.prepare(`
    SELECT COALESCE(SUM(credit), 0) as init_adv
    FROM customer_ledger
    WHERE customer_id = ? AND reference_id = 'INIT'
  `).get(customerId);
  const initAdvance = Number(initLedger?.init_adv || 0);

  const { surplusAdvance, remainingUnpaidDues: remainingUnpaidPastDues } = computePeriodBalance(pastBills, pastPayments, initAdvance);

  // Update customer's advance_balance and pending_balance unless explicitly disabled
  if (options.updateCustomerRow !== false) {
    const hasLaterActivity = allBills.some(b => !pastBillIds.has(b.id)) || allPayments.some(p => !pastPayments.includes(p));
    let dbAdv = surplusAdvance;
    let dbPend = remainingUnpaidPastDues;

    // Never clobber current-month bills or payments with a stale pre-cutoff snapshot
    if (hasLaterActivity) {
      const fullTimeline = computePeriodBalance(allBills, allPayments, initAdvance);
      dbAdv = fullTimeline.surplusAdvance;
      dbPend = fullTimeline.remainingUnpaidDues;
    }

    await db.prepare(`
      UPDATE customers
      SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(dbAdv, dbPend, customerId);
  }

  return {
    surplusAdvance,
    remainingUnpaidPastDues
  };
}

/**
 * Calculates the exact remaining unpaid dues from prior bills for a customer.
 * - If prior bills are fully paid (paid_amount >= net_payable), remaining dues = 0.
 * - If no pending dues exist, returns 0 so new bills calculate freshly without carryover!
 * - If pending dues exist, returns the exact remaining unpaid balance to carry forward.
 */
async function calculateCustomerPendingDues(customerId, { excludeBillId = null, upToBillDate = null } = {}) {
  const targetMonth = upToBillDate ? upToBillDate.slice(0, 7) : new Date().toISOString().slice(0, 7);
  const { surplusAdvance, remainingUnpaidPastDues } = await reconcileCustomerPastMonths(customerId, targetMonth, { updateCustomerRow: true });

  let query = `
    SELECT id, bill_number, billing_month, bill_date, start_date, end_date, gross_amount,
           advance_adjusted, net_payable, paid_amount, status
    FROM bills
    WHERE customer_id = ? AND status != 'CANCELLED'
  `;
  const params = [customerId];

  if (excludeBillId) {
    query += ` AND id != ?`;
    params.push(excludeBillId);
  }

  if (upToBillDate) {
    if (excludeBillId) {
      query += ` AND (bill_date < ? OR (bill_date = ? AND id < ?))`;
      params.push(upToBillDate, upToBillDate, Number(excludeBillId));
    } else {
      query += ` AND bill_date < ?`;
      params.push(upToBillDate);
    }
  }

  query += ` ORDER BY bill_date ASC, id ASC`;

  const priorBills = await db.prepare(query).all(...params);

  let totalUnpaid = 0;
  const unpaidBillsList = [];

  for (const b of priorBills) {
    const net = Number(b.net_payable || 0);
    const paid = Number(b.paid_amount || 0);
    const unpaid = Math.max(0, parseFloat((net - paid).toFixed(2)));
    if (unpaid > 0) {
      totalUnpaid += unpaid;
      unpaidBillsList.push({
        ...b,
        unpaid_amount: unpaid
      });
    }
  }

  if (priorBills.length === 0 && remainingUnpaidPastDues > totalUnpaid) {
    totalUnpaid = remainingUnpaidPastDues;
  } else if (totalUnpaid > 0 && remainingUnpaidPastDues > totalUnpaid) {
    // Only consider period shortfall when there is at least one genuinely unpaid prior bill;
    // never resurrect a prior bill that is already marked PAID / ADVANCE_PAID with ₹0 net_payable.
    totalUnpaid = remainingUnpaidPastDues;
  }

  totalUnpaid = parseFloat(totalUnpaid.toFixed(2));
  return {
    totalUnpaid,
    surplusAdvance,
    unpaidBillsList,
    allPriorBills: priorBills
  };
}

function parseCustomDays(customDays) {
  if (!customDays) return null;
  if (Array.isArray(customDays)) {
    return customDays.map(Number).filter(n => !isNaN(n));
  }
  if (typeof customDays === 'string') {
    try {
      const parsed = JSON.parse(customDays);
      if (Array.isArray(parsed)) return parsed.map(Number).filter(n => !isNaN(n));
    } catch (e) {}

    const parts = customDays.split(',').map(s => s.trim().toUpperCase());
    const dayMap = {
      'SUN': 0, 'SUNDAY': 0, '0': 0,
      'MON': 1, 'MONDAY': 1, '1': 1,
      'TUE': 2, 'TUESDAY': 2, '2': 2,
      'WED': 3, 'WEDNESDAY': 3, '3': 3,
      'THU': 4, 'THURSDAY': 4, '4': 4,
      'FRI': 5, 'FRIDAY': 5, '5': 5,
      'SAT': 6, 'SATURDAY': 6, '6': 6
    };
    const indices = [];
    parts.forEach(p => {
      if (dayMap[p] !== undefined) indices.push(dayMap[p]);
    });
    return indices.length > 0 ? indices : null;
  }
  return null;
}

function formatCustomDaysSummary(customDays, frequency = 'DAILY') {
  if (frequency === 'DAILY' && !customDays) return 'Daily';
  if (frequency === 'ALTERNATE_DAYS') return 'Alternate Days';
  const parsed = parseCustomDays(customDays);
  if (!parsed || parsed.length === 0) return frequency || 'Daily';
  const nameMap = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };
  return parsed.map(idx => nameMap[idx] || idx).join(', ');
}

/**
 * Synchronizes customer bills and pending balance after a subscription is added, modified, or deleted:
 * - If customer has NO active subscriptions for targetMonth:
 *   - If DELIVERED deliveries exist:
 *     Automatically generates/regenerates a Delivered Milk Bill reflecting ONLY the delivered milk,
 *     and sets customer.pending_balance to ONLY the delivered milk pending amount.
 *   - If NO DELIVERED deliveries exist (0 deliveries):
 *     Cancels/zeros any bill for targetMonth, restores advance if adjusted,
 *     and resets customer.pending_balance to ₹0.00 (or strictly past unpaid dues from prior months).
 * - If customer STILL has active subscriptions for targetMonth:
 *   - Regenerates the advance bill reflecting the remaining active subscriptions.
 */
async function syncCustomerBillingAfterSubscriptionChange(customerId, targetMonth = null) {
  const currentMonthStr = targetMonth || new Date().toISOString().slice(0, 7);
  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return null;

  if (customer.billing_type === 'COUPON' || customer.billing_type === 'WEEKLY') {
    return null; // Coupons and Weekly customers handle their own billing cycles
  }

  const daysInMonth = getDaysInMonth(currentMonthStr);
  const monthStart = `${currentMonthStr}-01`;
  const monthEnd = `${currentMonthStr}-${daysInMonth.toString().padStart(2, '0')}`;

  // Check remaining active subscriptions for this month
  const activeSubs = await db.prepare(`
    SELECT s.* FROM subscriptions s
    WHERE s.customer_id = ? AND s.is_active = 1
      AND s.start_date <= ?
      AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
  `).all(customerId, monthEnd, monthStart);

  // Check if any delivered records exist for this customer in targetMonth
  const deliveredCountRow = await db.prepare(`
    SELECT COUNT(*) as count FROM deliveries
    WHERE customer_id = ? AND delivery_date LIKE ? AND status = 'DELIVERED'
  `).get(customerId, `${currentMonthStr}%`);
  const hasDelivered = deliveredCountRow && Number(deliveredCountRow.count) > 0;

  // Find existing bills for targetMonth (if any)
  const existingBills = await db.prepare(`
    SELECT * FROM bills
    WHERE customer_id = ? AND (billing_month = ? OR (start_date <= ? AND end_date >= ?))
      AND status != 'CANCELLED'
    ORDER BY id ASC
  `).all(customerId, currentMonthStr, monthEnd, monthStart);

  const primaryBill = existingBills.find(b => b.billing_type === 'PREPAID' || b.billing_type === 'POSTPAID') || null;
  const addonBills = existingBills.filter(b => b.billing_type === 'PREPAID_ADDON');
  const isSettledPrimary = Boolean(
    primaryBill && (
      Number(primaryBill.paid_amount || 0) > 0 ||
      Number(primaryBill.advance_adjusted || 0) > 0 ||
      primaryBill.status === 'PAID' ||
      primaryBill.status === 'ADVANCE_PAID' ||
      primaryBill.status === 'PARTIALLY_PAID'
    )
  );

  // Separate Add-on Flow: When a PREPAID customer already has a settled/paid primary bill (or existing add-on bills),
  // keep the primary bill scoped to its existing products and place any brand-new uncovered subscriptions in a separate PREPAID_ADDON bill.
  if (customer.billing_type === 'PREPAID' && primaryBill && (isSettledPrimary || addonBills.length > 0)) {
    const primaryProdIds = extractProductIdsFromBill(primaryBill);
    const addonProdSets = new Map();
    const allAddonProdIds = new Set();
    for (const ab of addonBills) {
      const s = extractProductIdsFromBill(ab);
      addonProdSets.set(ab.id, s);
      for (const pid of s) allAddonProdIds.add(pid);
    }

    const activeSubProdIds = new Set(activeSubs.map(s => Number(s.product_id)));
    const primaryActiveProdIds = Array.from(primaryProdIds).filter(pid => activeSubProdIds.has(pid));

    // Check delivered rows for any primary products whose subscription may have been removed
    const deliveredRows = await db.prepare(`
      SELECT DISTINCT product_id FROM deliveries
      WHERE customer_id = ? AND delivery_date LIKE ? AND status = 'DELIVERED'
    `).all(customerId, `${currentMonthStr}%`);
    const deliveredProdIds = new Set((deliveredRows || []).map(r => Number(r.product_id)));

    if (primaryActiveProdIds.length > 0) {
      await generateAdvanceBillForPrepaidCustomer(customer, currentMonthStr, true, {
        billingType: 'PREPAID',
        targetBill: primaryBill,
        includeProductIds: primaryProdIds.size > 0 ? Array.from(primaryProdIds) : null
      });
    } else if (Array.from(primaryProdIds).some(pid => deliveredProdIds.has(pid))) {
      await generateAdvanceBillForPrepaidCustomer(customer, currentMonthStr, true, {
        billingType: 'PREPAID',
        targetBill: primaryBill,
        includeProductIds: Array.from(primaryProdIds)
      });
    } else if (primaryProdIds.size > 0 && Number(primaryBill.paid_amount || 0) === 0) {
      await cancelObsoleteBillAndRestoreBalances(customerId, primaryBill);
    }

    for (const ab of addonBills) {
      const abProdIds = addonProdSets.get(ab.id) || new Set();
      const hasRemaining = Array.from(abProdIds).some(pid => activeSubProdIds.has(pid) || deliveredProdIds.has(pid));
      if (hasRemaining) {
        await generateAdvanceBillForPrepaidCustomer(customer, currentMonthStr, true, {
          billingType: 'PREPAID_ADDON',
          targetBill: ab,
          includeProductIds: Array.from(abProdIds)
        });
      } else if (Number(ab.paid_amount || 0) === 0) {
        await cancelObsoleteBillAndRestoreBalances(customerId, ab);
      }
    }

    const uncoveredSubs = activeSubs.filter(s => {
      const pid = Number(s.product_id);
      return !primaryProdIds.has(pid) && !allAddonProdIds.has(pid);
    });

    if (uncoveredSubs.length > 0) {
      const uncoveredProdIds = Array.from(new Set(uncoveredSubs.map(s => Number(s.product_id))));
      const createdAddon = await generateAdvanceBillForPrepaidCustomer(customer, currentMonthStr, true, {
        billingType: 'PREPAID_ADDON',
        targetBill: null,
        includeProductIds: uncoveredProdIds,
        parentBillNumber: primaryBill.bill_number
      });
      await syncCustomerTotalPendingBalance(customerId);
      return createdAddon;
    }

    await syncCustomerTotalPendingBalance(customerId);
    return await db.prepare('SELECT * FROM bills WHERE id = ?').get(primaryBill.id);
  }

  if (activeSubs.length > 0) {
    // Active subscriptions still exist -> Regenerate bill for remaining subscriptions
    return await generateBillForCustomer(customer, currentMonthStr, { billingBasis: 'AUTO', forceRegenerate: true });
  }

  // NO active subscriptions remain for this month:
  if (hasDelivered) {
    // Deliveries have been marked DELIVERED -> Show ONLY delivered milk pending!
    return await generateDeliveredMilkBill(customer, currentMonthStr, true);
  } else {
    // NO deliveries marked DELIVERED (0 deliveries) -> Pending amount must be shown ZERO!
    for (const b of existingBills) {
      if (b.net_payable > 0) {
        const unpaid = Math.max(0, b.net_payable - (b.paid_amount || 0));
        const freshCust = await db.prepare('SELECT pending_balance FROM customers WHERE id = ?').get(customerId);
        const curBal = Number(freshCust?.pending_balance || 0);
        const newBal = Math.max(0, parseFloat((curBal - unpaid).toFixed(2)));
        await db.prepare(`
          UPDATE customers
          SET pending_balance = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(newBal, customerId);
      }

      if (b.advance_adjusted > 0) {
        await db.prepare(`
          UPDATE customers
          SET advance_balance = advance_balance + ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(b.advance_adjusted, customerId);
      }

      await db.prepare(`
        UPDATE bills
        SET status = 'CANCELLED', gross_amount = 0, product_subtotal = 0, delivery_charges_total = 0,
            advance_adjusted = 0, net_payable = 0, paid_amount = 0, total_deliveries_count = 0,
            notes = 'Auto-cancelled: All subscriptions deleted with 0 deliveries',
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(b.id);

      await db.prepare(`
        DELETE FROM customer_ledger
        WHERE customer_id = ? AND reference_id = ?
      `).run(customerId, `BILL-${b.id}`);
    }

    // Re-verify exact customer pending dues from remaining non-cancelled bills
    const freshDues = await calculateCustomerPendingDues(customerId);
    const finalPending = freshDues.totalUnpaid || 0;

    await db.prepare(`
      UPDATE customers
      SET pending_balance = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(finalPending, customerId);

    return null;
  }
}

/**
 * Generates an Advance / Expected bill for a Prepaid Customer for a specified month (YYYY-MM).
 * Supports both primary monthly 'PREPAID' bills and supplemental 'PREPAID_ADDON' bills.
 * Based on customer's active subscriptions in that month, strictly respecting start_date, end_date, frequency, and custom_days.
 */
async function generateAdvanceBillForPrepaidCustomer(customer, billingMonth, forceRegenerate = false, options = {}) {
  if (customer.billing_type === 'COUPON') {
    return null; // Coupon customers pay via coupon books
  }

  // Ensure fresh customer data (including delivery_charge_type and custom_delivery_charges)
  const freshCustRow = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
  if (freshCustRow) {
    customer = freshCustRow;
  }

  const billingType = options.billingType === 'PREPAID_ADDON' ? 'PREPAID_ADDON' : 'PREPAID';
  const isAddon = billingType === 'PREPAID_ADDON';

  let existing = options.targetBill || null;
  if (!existing && !isAddon) {
    existing = await findPrimaryBillForMonth(customer.id, billingMonth, 'PREPAID');
    if (!existing) {
      existing = await db.prepare(`
        SELECT * FROM bills WHERE customer_id = ? AND billing_month = ? AND billing_type = 'PREPAID'
        ORDER BY id DESC LIMIT 1
      `).get(customer.id, billingMonth);
    }
    if (!existing) {
      existing = await db.prepare(`
        SELECT * FROM bills WHERE customer_id = ? AND billing_month = ? AND billing_type != 'PREPAID_ADDON'
        ORDER BY id DESC LIMIT 1
      `).get(customer.id, billingMonth);
    }
  }

  if (existing && existing.status !== 'CANCELLED' && (isMergedMultiMonthBill(existing) || !forceRegenerate)) {
    return existing;
  }

  const daysInMonth = getDaysInMonth(billingMonth);
  const [bYear, bMonth] = billingMonth.split('-').map(Number);
  const monthStart = `${billingMonth}-01`;
  const monthEnd = `${billingMonth}-${daysInMonth.toString().padStart(2, '0')}`;

  const includeSet = (options.includeProductIds && options.includeProductIds.length > 0)
    ? new Set(options.includeProductIds.map(Number))
    : null;
  const excludeSet = (options.excludeProductIds && options.excludeProductIds.length > 0)
    ? new Set(options.excludeProductIds.map(Number))
    : new Set();

  // Primary PREPAID bills automatically exclude products already tracked on active PREPAID_ADDON bills for the same month
  if (!isAddon && !includeSet) {
    const existingAddonBills = await db.prepare(`
      SELECT items_json FROM bills
      WHERE customer_id = ? AND billing_month = ? AND billing_type = 'PREPAID_ADDON' AND status != 'CANCELLED'
    `).all(customer.id, billingMonth);
    for (const ab of (existingAddonBills || [])) {
      for (const pid of extractProductIdsFromBill(ab)) {
        excludeSet.add(pid);
      }
    }
  }

  // Get active subscriptions that overlap with this billing month
  const allSubs = await db.prepare(`
    SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
           p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge
    FROM subscriptions s
    JOIN products p ON s.product_id = p.id
    WHERE s.customer_id = ? AND s.is_active = 1
      AND s.start_date <= ?
      AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
  `).all(customer.id, monthEnd, monthStart);

  const subs = (allSubs || []).filter(s => {
    const pid = Number(s.product_id);
    if (includeSet && !includeSet.has(pid)) return false;
    if (excludeSet.has(pid)) return false;
    return true;
  });

  // Fetch actual delivery records for this customer in billingMonth (both DELIVERED and SKIPPED)
  const allMonthDeliveries = await db.prepare(`
    SELECT d.*, 
           COALESCE(d.product_name_snapshot, p.name) as product_name,
           COALESCE(d.category_snapshot, p.category) as category,
           COALESCE(d.variant_snapshot, p.variant_label) as variant_label,
           COALESCE(d.unit_volume_litres_snapshot, p.unit_volume_litres, 0.5) as unit_volume_litres,
           COALESCE(d.unit_price_snapshot, p.selling_price) as selling_price,
           p.delivery_charge_type, p.fixed_delivery_charge
    FROM deliveries d
    LEFT JOIN products p ON d.product_id = p.id
    WHERE d.customer_id = ?
      AND d.delivery_date >= ? AND d.delivery_date <= ?
    ORDER BY d.delivery_date ASC, d.id ASC
  `).all(customer.id, monthStart, monthEnd);

  const monthDeliveries = (allMonthDeliveries || []).filter(d => {
    const pid = Number(d.product_id);
    if (includeSet && !includeSet.has(pid)) return false;
    if (excludeSet.has(pid)) return false;
    return true;
  });

  const deliveredDeliveries = monthDeliveries.filter(d => d.status === 'DELIVERED');
  const skippedProductDatesSet = new Set(
    monthDeliveries.filter(d => d.status === 'SKIPPED' || d.status === 'MISSED' || (Number(d.quantity) === 0 && d.status !== 'DELIVERED'))
                   .map(d => `${d.product_id}_${d.delivery_date}`)
  );

  if ((!subs || subs.length === 0) && (!deliveredDeliveries || deliveredDeliveries.length === 0)) {
    if (existing && forceRegenerate && !isAddon) {
      return await syncCustomerBillingAfterSubscriptionChange(customer.id, billingMonth);
    }
    return null; // No active subscription or deliveries for this scope
  }

  // If no active subscriptions remain but customer had completed deliveries in this month:
  if (!subs || subs.length === 0) {
    if (isAddon) {
      return null;
    }
    return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
  }

  // Track breakdowns per subscription
  const subBreakdown = {};
  for (const s of subs) {
    const customDows = (s.frequency === 'CUSTOM' || s.custom_days) ? parseCustomDays(s.custom_days) : null;
    const customSummary = formatCustomDaysSummary(s.custom_days, s.frequency);

    subBreakdown[s.id] = {
      subscriptionId: s.id,
      productId: s.product_id,
      productName: s.product_name,
      category: s.category,
      variantLabel: s.variant_label,
      unitVolumeLitres: s.unit_volume_litres,
      deliveryChargeType: s.delivery_charge_type || 'MILK_RULE',
      fixedDeliveryCharge: Number(s.fixed_delivery_charge) || 0,
      quantityPerDay: s.quantity,
      unitPrice: s.selling_price,
      startDate: s.start_date,
      endDate: s.end_date || null,
      frequency: s.frequency || 'DAILY',
      customDows,
      customDaysSummary: customSummary,
      activeDaysCount: 0,
      totalQuantity: 0,
      productSubtotal: 0,
      deliveryChargesTotal: 0,
      activeDates: [],
      isDelivered: false
    };
  }

  // Track breakdowns for delivered deliveries not covered by active subscriptions
  const delBreakdown = {};

  // Group delivered deliveries by date
  const delByDate = new Map();
  for (const del of deliveredDeliveries) {
    if (!delByDate.has(del.delivery_date)) {
      delByDate.set(del.delivery_date, []);
    }
    delByDate.get(del.delivery_date).push(del);
  }

  let totalProductSubtotal = 0;
  let totalDeliveryCharges = 0;

  // Check for active vacations or custom requirements for this customer in this month
  const activeVacations = await db.prepare(`
    SELECT start_date, end_date FROM customer_vacations
    WHERE customer_id = ? AND status = 'ACTIVE'
      AND start_date <= ? AND end_date >= ?
  `).all(customer.id, monthEnd, monthStart);

  const customReqs = await db.prepare(`
    SELECT * FROM daily_delivery_requirements
    WHERE customer_id = ? AND delivery_date >= ? AND delivery_date <= ? AND status = 'ACTIVE'
  `).all(customer.id, monthStart, monthEnd);

  const reqMap = new Map();
  for (const r of customReqs) {
    reqMap.set(`${r.delivery_date}_${r.product_id}`, r);
  }

  let savedSelectedDays = null;
  let savedOffDays = null;
  const savedScheduleByProduct = new Map();
  if (existing && existing.items_json) {
    try {
      const parsed = typeof existing.items_json === 'string' ? JSON.parse(existing.items_json) : existing.items_json;
      if (parsed) {
        if (!Array.isArray(parsed) && !parsed.is_delivered && parsed.frequency !== 'DELIVERED') {
          if (parsed.selected_days && Array.isArray(parsed.selected_days)) {
            savedSelectedDays = new Set(parsed.selected_days.map(Number));
          }
          if (parsed.off_days && Array.isArray(parsed.off_days)) {
            savedOffDays = new Set(parsed.off_days.map(Number));
          }
        }
        if (Array.isArray(parsed) && parsed.length > 0) {
          // IMPORTANT: Extract per-product calendar schedules strictly from non-delivered lines
          for (const item of parsed) {
            if (item.is_delivered || item.frequency === 'DELIVERED') continue;
            const pId = Number(item.product_id || item.productId);
            if (!pId) continue;
            savedScheduleByProduct.set(pId, {
              selectedDays: (item.selected_days && Array.isArray(item.selected_days)) ? new Set(item.selected_days.map(Number)) : null,
              offDays: (item.off_days && Array.isArray(item.off_days)) ? new Set(item.off_days.map(Number)) : null
            });
          }
        }
      }
    } catch (e) {}
  }

  // Calculate highest day number that has already been DELIVERED
  const lastDeliveredDay = deliveredDeliveries.reduce((max, del) => {
    const dayNum = parseInt(del.delivery_date.split('-')[2], 10);
    return Math.max(max, isNaN(dayNum) ? 0 : dayNum);
  }, 0);

  // Safety: If a saved schedule only contains past days (<= lastDeliveredDay) and no future days,
  // it is simply past delivery history, NOT an active future schedule. Invalidate it so future active subscriptions project cleanly!
  if (savedSelectedDays && savedSelectedDays.size > 0 && lastDeliveredDay > 0) {
    const hasFutureDays = Array.from(savedSelectedDays).some(dayNum => dayNum > lastDeliveredDay);
    if (!hasFutureDays) {
      savedSelectedDays = null;
    }
  }
  for (const [pId, sched] of savedScheduleByProduct.entries()) {
    if (sched.selectedDays && sched.selectedDays.size > 0 && lastDeliveredDay > 0) {
      const hasFutureDays = Array.from(sched.selectedDays).some(dayNum => dayNum > lastDeliveredDay);
      if (!hasFutureDays) {
        sched.selectedDays = null;
      }
    }
  }

  // Day-by-day calculation across the billing month
  for (let d = 1; d <= daysInMonth; d++) {
    const dayDate = `${billingMonth}-${d.toString().padStart(2, '0')}`;
    const dow = new Date(bYear, bMonth - 1, d).getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat

    const dayDels = delByDate.get(dayDate) || [];

    if (dayDels.length > 0) {
      // 1. Deliveries were ALREADY DELIVERED to customer on this day!
      let dayDelCharges = null;
      if (customer.delivery_charge_type === 'CUSTOM' || customer.customer_category === 'BULK_HOTEL') {
        const itemsForCalc = dayDels.map(del => ({
          subscriptionId: del.subscription_id || del.product_id,
          productId: del.product_id,
          productName: del.product_name,
          category: del.category,
          variantLabel: del.variant_label,
          unitVolumeLitres: del.unit_volume_litres,
          quantity: Number(del.quantity),
          sellingPrice: Number(del.selling_price),
          deliveryChargeType: del.delivery_charge_type,
          fixedDeliveryCharge: del.fixed_delivery_charge
        }));
        dayDelCharges = calculateDeliveryChargesForCustomerDay(customer, itemsForCalc);
      }

      for (const del of dayDels) {
        const itemProductAmt = Number(del.total_product_amount != null ? del.total_product_amount : (del.selling_price * del.quantity));
        const matchCalc = dayDelCharges ? dayDelCharges.find(it => it.productId === del.product_id) : null;
        const itemDelCharge = matchCalc ? (matchCalc.deliveryCharge || 0) : Number(del.delivery_charge_snapshot != null ? del.delivery_charge_snapshot : (del.total_amount - itemProductAmt));
        totalProductSubtotal += itemProductAmt;
        totalDeliveryCharges += itemDelCharge;

        // If this delivered record has outdated delivery_charge_snapshot, sync it
        if (matchCalc && del.id && Number(del.delivery_charge_snapshot) !== itemDelCharge) {
          const updatedTotal = parseFloat((itemProductAmt + itemDelCharge).toFixed(2));
          try {
            await db.prepare(`
              UPDATE deliveries
              SET delivery_charge_snapshot = ?, total_amount = ?, updated_at = datetime('now', 'localtime')
              WHERE id = ?
            `).run(itemDelCharge, updatedTotal, del.id);
          } catch (syncErr) {}
        }

        // Check if there is an active subscription on this date matching this delivery
        const matchingSub = subs.find(s =>
          s.product_id === del.product_id &&
          Number(s.quantity) === Number(del.quantity) &&
          s.start_date <= dayDate &&
          (!s.end_date || s.end_date === '' || s.end_date >= dayDate)
        );

        if (matchingSub && subBreakdown[matchingSub.id]) {
          const b = subBreakdown[matchingSub.id];
          b.activeDaysCount += 1;
          b.totalQuantity += Number(del.quantity);
          b.productSubtotal += itemProductAmt;
          b.deliveryChargesTotal += itemDelCharge;
          b.activeDates.push(dayDate);
        } else {
          // Delivered delivery on a day not covered by matching subscription (e.g. before start_date or different qty/price)
          const delKey = `${del.product_id}_${del.quantity}_${del.selling_price}`;
          if (!delBreakdown[delKey]) {
            delBreakdown[delKey] = {
              productId: del.product_id,
              productName: del.product_name,
              category: del.category,
              variantLabel: del.variant_label,
              unitVolumeLitres: del.unit_volume_litres,
              deliveryChargeType: del.delivery_charge_type || 'MILK_RULE',
              fixedDeliveryCharge: Number(del.fixed_delivery_charge) || 0,
              quantityPerDay: Number(del.quantity),
              unitPrice: Number(del.selling_price),
              startDate: dayDate,
              endDate: dayDate,
              frequency: 'DELIVERED',
              customDaysSummary: 'Delivered',
              activeDaysCount: 0,
              totalQuantity: 0,
              productSubtotal: 0,
              deliveryChargesTotal: 0,
              activeDates: [],
              isDelivered: true
            };
          }
          const b = delBreakdown[delKey];
          b.activeDaysCount += 1;
          b.totalQuantity += Number(del.quantity);
          b.productSubtotal += itemProductAmt;
          b.deliveryChargesTotal += itemDelCharge;
          b.activeDates.push(dayDate);
          b.endDate = dayDate;
        }
      }
    } else {
      // 2. No deliveries recorded for this day yet -> Check vacation and per-subscription schedule
      const isVacation = activeVacations.some(v => v.start_date <= dayDate && v.end_date >= dayDate);
      const isGlobalSavedOff = (savedOffDays && savedOffDays.has(d)) || (savedSelectedDays && !savedSelectedDays.has(d));
      if (isVacation || isGlobalSavedOff) {
        continue;
      }

      // Filter subscriptions active on this specific calendar day
      const daySubs = subs.filter(s => {
        // 1. Date range check
        if (s.start_date > dayDate) return false;
        if (s.end_date && s.end_date.trim() !== '' && s.end_date < dayDate) return false;

        // 2. Skip if this product had an explicit SKIPPED/MISSED delivery on this day
        if (skippedProductDatesSet.has(`${s.product_id}_${dayDate}`)) {
          return false;
        }

        // 3. Per-product saved calendar schedule check (only if that product has a saved schedule)
        const prodSched = savedScheduleByProduct.get(Number(s.product_id));
        if (prodSched) {
          if ((prodSched.offDays && prodSched.offDays.has(d)) || (prodSched.selectedDays && !prodSched.selectedDays.has(d))) {
            return false;
          }
        }

        // 4. Daily delivery requirement check (skip if quantity is 0 or SKIP_DELIVERY)
        const r = reqMap.get(`${dayDate}_${s.product_id}`);
        if (r && (r.requirement_type === 'SKIP_DELIVERY' || Number(r.required_quantity) === 0 || Number(r.effective_quantity) === 0)) {
          return false;
        }

        // 3. Frequency & custom days check
        const b = subBreakdown[s.id];
        if (b && b.customDows && b.customDows.length > 0) {
          return b.customDows.includes(dow);
        }
        if (s.frequency === 'ALTERNATE_DAYS') {
          const startDayNum = parseInt(s.start_date.split('-')[2], 10) || 1;
          return (d - startDayNum) % 2 === 0;
        }
        return true; // DAILY
      });

      if (daySubs.length === 0) continue;

      const dailyItems = daySubs.map(s => ({
        subscriptionId: s.id,
        productId: s.product_id,
        productName: s.product_name,
        category: s.category,
        variantLabel: s.variant_label,
        unitVolumeLitres: s.unit_volume_litres,
        quantity: s.quantity,
        sellingPrice: s.selling_price,
        deliveryChargeType: s.delivery_charge_type,
        fixedDeliveryCharge: s.fixed_delivery_charge
      }));

      const calculatedDaily = calculateDeliveryChargesForCustomerDay(customer, dailyItems);

      for (const item of calculatedDaily) {
        const itemProductAmt = item.sellingPrice * item.quantity;
        const itemDelCharge = item.deliveryCharge || 0;
        totalProductSubtotal += itemProductAmt;
        totalDeliveryCharges += itemDelCharge;

        const b = subBreakdown[item.subscriptionId];
        if (b) {
          b.activeDaysCount += 1;
          b.totalQuantity += item.quantity;
          b.productSubtotal += itemProductAmt;
          b.deliveryChargesTotal += itemDelCharge;
          b.activeDates.push(dayDate);
        }
      }
    }
  }

  // Combine delivered breakdowns and subscription breakdowns
  const deliveredList = Object.values(delBreakdown)
    .filter(b => b.activeDaysCount > 0)
    .map(b => ({
      product_id: b.productId,
      product_name: b.productName,
      category: b.category,
      variant_label: b.variantLabel,
      unit_volume_litres: b.unitVolumeLitres,
      delivery_charge_type: b.deliveryChargeType,
      fixed_delivery_charge: b.fixedDeliveryCharge,
      quantity_per_day: b.quantityPerDay,
      unit_price: b.unitPrice,
      days_active_in_month: b.activeDaysCount,
      delivered_days_count: b.activeDaysCount,
      days_in_month: daysInMonth,
      effective_start: b.startDate,
      effective_end: b.endDate || b.startDate,
      frequency: 'DELIVERED',
      custom_days: `Delivered (${b.startDate.slice(5)} to ${b.endDate.slice(5)})`,
      total_quantity: b.totalQuantity,
      product_subtotal: parseFloat(b.productSubtotal.toFixed(2)),
      delivery_charges_total: parseFloat(b.deliveryChargesTotal.toFixed(2)),
      total_line_amount: parseFloat((b.productSubtotal + b.deliveryChargesTotal).toFixed(2)),
      is_delivered: true,
      selected_days: b.activeDates.map(dt => parseInt(dt.split('-')[2], 10)).sort((a, b) => a - b),
      activeDates: b.activeDates
    }));

  const subList = Object.values(subBreakdown)
    .filter(b => b.activeDaysCount > 0)
    .map(b => ({
      product_id: b.productId,
      product_name: b.productName,
      category: b.category,
      variant_label: b.variantLabel,
      unit_volume_litres: b.unitVolumeLitres,
      delivery_charge_type: b.deliveryChargeType,
      fixed_delivery_charge: b.fixedDeliveryCharge,
      quantity_per_day: b.quantityPerDay,
      unit_price: b.unitPrice,
      days_active_in_month: b.activeDaysCount,
      days_in_month: daysInMonth,
      effective_start: b.startDate,
      effective_end: b.endDate || 'Ongoing',
      frequency: b.frequency,
      custom_days: b.customDaysSummary,
      total_quantity: b.totalQuantity,
      product_subtotal: parseFloat(b.productSubtotal.toFixed(2)),
      delivery_charges_total: parseFloat(b.deliveryChargesTotal.toFixed(2)),
      total_line_amount: parseFloat((b.productSubtotal + b.deliveryChargesTotal).toFixed(2)),
      is_delivered: false,
      selected_days: savedSelectedDays ? Array.from(savedSelectedDays).sort((a, b) => a - b) : null,
      activeDates: b.activeDates
    }));

  const activeBreakdowns = [...deliveredList, ...subList];

  if (activeBreakdowns.length === 0) {
    if (existing && forceRegenerate) {
      return await syncCustomerBillingAfterSubscriptionChange(customer.id, billingMonth);
    }
    return null;
  }

  totalProductSubtotal = parseFloat(totalProductSubtotal.toFixed(2));
  totalDeliveryCharges = parseFloat(totalDeliveryCharges.toFixed(2));
  const grossAmount = parseFloat((totalProductSubtotal + totalDeliveryCharges).toFixed(2));

  // Reconcile past months and retrieve fresh surplus advance or previous dues
  const todayStr = getLocalDateString();
  const defaultAddonDate = (todayStr >= monthStart && todayStr <= monthEnd) ? todayStr : monthStart;
  const billDate = existing ? existing.bill_date : (isAddon ? defaultAddonDate : `${billingMonth}-01`);
  const duesInfo = await calculateCustomerPendingDues(customer.id, {
    excludeBillId: existing ? existing.id : null,
    upToBillDate: monthStart
  });
  const previousDue = duesInfo.totalUnpaid;
  const currentAdvance = await resolveAvailableAdvanceForBill(customer.id, duesInfo, existing, forceRegenerate, billingMonth);

  const paidAmount = (existing && forceRegenerate) ? Number(existing.paid_amount || 0) : 0;
  const remainingGrossToCover = Math.max(0, parseFloat((grossAmount - paidAmount).toFixed(2)));

  let advanceToAdjust = 0;
  if (remainingGrossToCover > 0) {
    advanceToAdjust = Math.min(currentAdvance, remainingGrossToCover);
  }

  const netPayable = parseFloat(Math.max(0, grossAmount - advanceToAdjust - paidAmount).toFixed(2));
  
  let billStatus = 'GENERATED';
  if (netPayable === 0) {
    billStatus = (paidAmount >= grossAmount) ? 'PAID' : (advanceToAdjust > 0 ? 'ADVANCE_PAID' : 'PAID');
  } else if (advanceToAdjust > 0 || paidAmount > 0) {
    billStatus = 'PARTIALLY_PAID';
  } else {
    billStatus = 'PENDING';
  }

  const defaultParentBn = options.parentBillNumber || `NB-${billingMonth.replace('-', '')}-${String(customer.id).padStart(4, '0')}`;
  const billNumber = existing
    ? existing.bill_number
    : (isAddon
        ? await generateBillNumber(billingMonth, null, defaultParentBn)
        : await generateBillNumber(billingMonth));
  const dueDate = existing?.due_date || (isAddon ? billDate : `${billingMonth}-05`);

  let billId = existing ? existing.id : null;

  const allActiveDatesSet = new Set();
  activeBreakdowns.forEach(b => {
    (b.activeDates || []).forEach(d => allActiveDatesSet.add(d));
  });
  const scheduledDaysCount = allActiveDatesSet.size || activeBreakdowns.reduce((max, b) => Math.max(max, b.days_active_in_month), 0);
  const totalDeliveriesCount = (savedSelectedDays && savedSelectedDays.size > 0 || isAddon) ? scheduledDaysCount : daysInMonth;

  const delDaysCount = deliveredList.reduce((sum, b) => sum + (b.days_active_in_month || 0), 0);
  const subDaysCount = subList.reduce((sum, b) => sum + (b.days_active_in_month || 0), 0);
  let notesText = isAddon
    ? `Add-on Advance Bill (${billingMonth}, ${scheduledDaysCount} days): ${activeBreakdowns.map(b => b.product_name).join(', ')}`
    : `Monthly Advance Bill (${billingMonth}, ${scheduledDaysCount} days)`;
  if (!isAddon) {
    if (delDaysCount > 0 && subDaysCount > 0) {
      notesText = `Monthly Advance Bill (${billingMonth}, ${scheduledDaysCount} days: ${delDaysCount} days delivered + ${subDaysCount} days scheduled)`;
    } else if (activeBreakdowns[0]?.custom_days) {
      notesText += `: ${activeBreakdowns[0].custom_days}`;
    }
  }

  const billStartDate = activeBreakdowns.reduce((min, b) => (!min || (b.effective_start && b.effective_start < min)) ? b.effective_start : min, isAddon ? (activeBreakdowns[0]?.effective_start || monthStart) : monthStart);
  const billEndDate = monthEnd;

  // Ensure items_json is an Array so existing consumers and tests (items[0]) stay 100% compatible
  activeBreakdowns.forEach(b => {
    b.selected_days = savedSelectedDays ? Array.from(savedSelectedDays).sort((a, b) => a - b) : (b.selected_days || null);
    b.off_days = savedOffDays ? Array.from(savedOffDays).sort((a, b) => a - b) : null;
    b.scheduled_days_count = b.days_active_in_month || scheduledDaysCount;
  });
  const itemsJsonPayload = JSON.stringify(activeBreakdowns);

  if (existing) {
    await db.prepare(`
      UPDATE bills
      SET billing_type = ?, total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
          gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
          paid_amount = ?, status = ?, items_json = ?, notes = ?, start_date = ?, end_date = ?,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      billingType, totalDeliveriesCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
      previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
      itemsJsonPayload, notesText, billStartDate, billEndDate,
      existing.id
    );
    billId = existing.id;
  } else {
    // Conflict safeguard: check if a primary bill already exists for (customer_id, billing_month, 'PREPAID')
    const conflictBill = !isAddon ? await db.prepare(`
      SELECT id FROM bills
      WHERE customer_id = ? AND billing_month = ? AND billing_type = 'PREPAID'
      ORDER BY id DESC LIMIT 1
    `).get(customer.id, billingMonth) : null;

    if (conflictBill) {
      await db.prepare(`
        UPDATE bills
        SET billing_type = 'PREPAID', total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
            gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
            paid_amount = ?, status = ?, items_json = ?, notes = ?, start_date = ?, end_date = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        totalDeliveriesCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
        previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
        itemsJsonPayload, notesText, billStartDate, billEndDate,
        conflictBill.id
      );
      billId = conflictBill.id;
    } else {
      const insertStmt = db.prepare(`
        INSERT INTO bills (
          bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
          total_deliveries_count, product_subtotal, delivery_charges_total, gross_amount,
          previous_due, advance_adjusted, net_payable, paid_amount, status, lifecycle_stage,
          items_json, notes, start_date, end_date, agent_id, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?, 'FINALIZED',
          ?, ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
        )
      `);

      const insertRes = await insertBillWithConflictHandling({
        initialBillNumber: billNumber,
        nextBillNumberFn: () => isAddon
          ? generateBillNumber(billingMonth, null, defaultParentBn)
          : generateBillNumber(billingMonth),
        runInsert: (bn) => insertStmt.run(
          bn, customer.id, billingMonth, billingType, billDate, dueDate,
          totalDeliveriesCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
          previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
          itemsJsonPayload, notesText, billStartDate, billEndDate,
          customer.agent_id || 1
        ),
        findConflictBill: !isAddon ? () => db.prepare(`
          SELECT id, bill_number FROM bills
          WHERE customer_id = ? AND billing_month = ? AND billing_type = 'PREPAID'
          ORDER BY id DESC LIMIT 1
        `).get(customer.id, billingMonth) : null,
        updateConflictBill: !isAddon ? (fallbackId) => db.prepare(`
          UPDATE bills
          SET billing_type = 'PREPAID', total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
              gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
              paid_amount = ?, status = ?, items_json = ?, notes = ?, start_date = ?, end_date = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(
          totalDeliveriesCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
          previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
          itemsJsonPayload, notesText, billStartDate, billEndDate,
          fallbackId
        ) : null
      });
      billId = insertRes.billId;
    }
  }

  // Update Customer Advance & Pending Balances across all active bills
  const newAdvance = Math.max(0, parseFloat((currentAdvance - advanceToAdjust).toFixed(2)));
  await db.prepare(`
    UPDATE customers
    SET advance_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(newAdvance, customer.id);
  const newPending = await syncCustomerTotalPendingBalance(customer.id);

  // Record or update in Customer Ledger (idempotent - no duplicate entries)
  await upsertBillLedgerEntry({
    customerId: customer.id,
    billId,
    transactionDate: billDate,
    grossAmount,
    advanceToAdjust,
    advanceBalanceAfter: newAdvance,
    pendingBalanceAfter: newPending,
    description: `${isAddon ? 'Add-on' : (existing && forceRegenerate ? 'Recalculated' : 'Monthly')} Advance Bill for ${billingMonth} (Gross: ₹${grossAmount}, Advance Used: ₹${advanceToAdjust}, Payable: ₹${netPayable})`
  });

  return await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
}

/**
 * Generates Monthly Bill based on actual deliveries recorded for that month.
 * Automatically subtracts/minuses the delivered milk amount from the customer's paid advance balance!
 */
async function generateDeliveredMilkBill(customer, billingMonth, forceRegenerate = false) {
  if (customer.billing_type === 'COUPON') {
    return null; // Coupon customers pay via coupon books
  }

  // Ensure fresh customer data (including delivery_charge_type and custom_delivery_charges)
  const freshCustRow = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
  if (freshCustRow) {
    customer = freshCustRow;
  }

  // Check if bill already exists (exact month OR merged consolidated invoice covering this month)
  const billingType = customer.billing_type || 'POSTPAID';
  let existing = await findPrimaryBillForMonth(customer.id, billingMonth, billingType);

  if (!existing) {
    existing = await db.prepare(`
      SELECT * FROM bills WHERE customer_id = ? AND billing_month = ? AND billing_type = ?
      ORDER BY id DESC LIMIT 1
    `).get(customer.id, billingMonth, billingType);
  }

  if (!existing) {
    existing = await db.prepare(`
      SELECT * FROM bills WHERE customer_id = ? AND billing_month = ?
      ORDER BY id DESC LIMIT 1
    `).get(customer.id, billingMonth);
  }

  if (existing && existing.status !== 'CANCELLED' && (isMergedMultiMonthBill(existing) || !forceRegenerate)) {
    return existing;
  }

  // Fetch actual delivered records for this customer in billingMonth,
  // excluding any dates that are already billed in other active bills
  const existingBillId = existing ? existing.id : null;
  const excludeExistingClause = existingBillId ? 'AND b.id != ?' : '';
  const deliveryParams = [customer.id, `${billingMonth}%`];
  if (existingBillId) {
    deliveryParams.push(existingBillId);
  }

  const deliveries = await db.prepare(`
    SELECT d.* FROM deliveries d
    WHERE d.customer_id = ? 
      AND d.delivery_date LIKE ? 
      AND d.status = 'DELIVERED'
      AND NOT EXISTS (
        SELECT 1 FROM bills b
        WHERE b.customer_id = d.customer_id
          AND b.status != 'CANCELLED'
          ${excludeExistingClause}
          AND b.start_date IS NOT NULL 
          AND b.end_date IS NOT NULL
          AND d.delivery_date >= b.start_date 
          AND d.delivery_date <= b.end_date
      )
    ORDER BY d.delivery_date ASC
  `).all(...deliveryParams);

  if (!deliveries || deliveries.length === 0) {
    return null; // No deliveries to bill
  }

  let totalProductSubtotal = 0;
  let totalDeliveryCharges = 0;

  // Group delivered items by product variant for clean presentation on invoice
  const productGroupMap = new Map();

  // Group delivered items by date first to accurately calculate combined milk delivery charges
  const delsByDate = new Map();
  for (const del of deliveries) {
    if (!delsByDate.has(del.delivery_date)) {
      delsByDate.set(del.delivery_date, []);
    }
    delsByDate.get(del.delivery_date).push(del);
  }

  for (const [dDate, dayDels] of delsByDate.entries()) {
    let dayDelCharges = null;
    if (customer.delivery_charge_type === 'CUSTOM' || customer.customer_category === 'BULK_HOTEL') {
      const itemsForCalc = dayDels.map(del => ({
        productId: del.product_id,
        productName: del.product_name_snapshot,
        category: del.category_snapshot,
        variantLabel: del.variant_snapshot,
        unitVolumeLitres: del.unit_volume_litres_snapshot,
        quantity: Number(del.quantity),
        sellingPrice: Number(del.unit_price_snapshot),
        deliveryChargeType: del.delivery_charge_type,
        fixedDeliveryCharge: del.fixed_delivery_charge
      }));
      dayDelCharges = calculateDeliveryChargesForCustomerDay(customer, itemsForCalc);
    }

    for (const del of dayDels) {
      const itemProdAmt = Number(del.total_product_amount != null ? del.total_product_amount : (del.unit_price_snapshot * del.quantity));
      const matchCalc = dayDelCharges ? dayDelCharges.find(it => it.productId === del.product_id) : null;
      const itemDelCharge = matchCalc ? (matchCalc.deliveryCharge || 0) : Number(del.delivery_charge_snapshot != null ? del.delivery_charge_snapshot : (del.total_amount - itemProdAmt));
      const itemTotalAmt = parseFloat((itemProdAmt + itemDelCharge).toFixed(2));

      totalProductSubtotal += itemProdAmt;
      totalDeliveryCharges += itemDelCharge;

      // Update snapshot in DB if outdated
      if (matchCalc && del.id && Number(del.delivery_charge_snapshot) !== itemDelCharge) {
        try {
          await db.prepare(`
            UPDATE deliveries
            SET delivery_charge_snapshot = ?, total_amount = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(itemDelCharge, itemTotalAmt, del.id);
        } catch (syncErr) {}
      }

      const key = `${del.product_id}_${del.variant_snapshot || ''}_${del.unit_price_snapshot}`;
      if (!productGroupMap.has(key)) {
        productGroupMap.set(key, {
          product_id: del.product_id,
          product_name: del.product_name_snapshot,
          category: del.category_snapshot,
          variant_label: del.variant_snapshot,
          quantity: 0,
          total_quantity: 0,
          unit_price: del.unit_price_snapshot,
          product_subtotal: 0,
          delivery_charges_total: 0,
          total_line_amount: 0,
          delivered_days_count: 0
        });
      }
      const g = productGroupMap.get(key);
      g.quantity += del.quantity;
      g.total_quantity += del.quantity;
      g.product_subtotal += itemProdAmt;
      g.delivery_charges_total += itemDelCharge;
      g.total_line_amount += itemTotalAmt;
      g.delivered_days_count += 1;
    }
  }

  const groupedItems = Array.from(productGroupMap.values()).map(g => ({
    ...g,
    product_subtotal: parseFloat(g.product_subtotal.toFixed(2)),
    delivery_charges_total: parseFloat(g.delivery_charges_total.toFixed(2)),
    total_line_amount: parseFloat(g.total_line_amount.toFixed(2))
  }));

  totalProductSubtotal = parseFloat(totalProductSubtotal.toFixed(2));
  totalDeliveryCharges = parseFloat(totalDeliveryCharges.toFixed(2));
  const grossAmount = parseFloat((totalProductSubtotal + totalDeliveryCharges).toFixed(2));

  const daysInMonth = getDaysInMonth(billingMonth);
  const todayStr = getLocalDateString();
  const isCurrentMonth = todayStr.startsWith(billingMonth);
  const billDate = isCurrentMonth ? todayStr : `${billingMonth}-${daysInMonth.toString().padStart(2, '0')}`;
  const dueDate = billDate;

  // Reconcile prior months and determine advance & previous dues
  const duesInfo = await calculateCustomerPendingDues(customer.id, {
    excludeBillId: existing ? existing.id : null,
    upToBillDate: `${billingMonth}-01`
  });
  const previousDue = duesInfo.totalUnpaid;
  const freshCustomer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
  const currentAdvance = await resolveAvailableAdvanceForBill(customer.id, duesInfo, existing, forceRegenerate, billingMonth);

  // Preserve any recorded payment on the existing bill instead of wiping paid_amount to 0
  let paidAmount = 0;
  if (existing && forceRegenerate) {
    const linkedPayTotal = await sumBillPayments(customer.id, existing);
    paidAmount = parseFloat(Math.max(Number(existing.paid_amount || 0), linkedPayTotal).toFixed(2));
  }

  const remainingToCover = Math.max(0, parseFloat((grossAmount - paidAmount).toFixed(2)));
  let advanceToAdjust = Math.min(currentAdvance, remainingToCover);

  const netPayable = parseFloat((grossAmount - advanceToAdjust).toFixed(2));
  const unpaidAfterPaid = Math.max(0, parseFloat((netPayable - paidAmount).toFixed(2)));

  let billStatus = 'GENERATED';
  if (unpaidAfterPaid === 0) {
    billStatus = paidAmount > 0 ? 'PAID' : (advanceToAdjust > 0 ? 'ADVANCE_PAID' : 'PAID');
  } else if (advanceToAdjust > 0 || paidAmount > 0) {
    billStatus = 'PARTIALLY_PAID';
  } else {
    billStatus = 'PENDING';
  }

  const billNumber = existing ? existing.bill_number : await generateBillNumber(billingMonth);

  const delStartDate = deliveries.length > 0 ? deliveries[0].delivery_date : `${billingMonth}-01`;
  const delEndDate = deliveries.length > 0 ? deliveries[deliveries.length - 1].delivery_date : billDate;

  let billId = existing ? existing.id : null;

  if (existing) {
    await db.prepare(`
      UPDATE bills
      SET billing_type = ?, total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
          gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
          paid_amount = ?, status = ?, items_json = ?, notes = ?,
          bill_date = ?, due_date = ?, start_date = ?, end_date = ?,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      billingType, deliveries.length, totalProductSubtotal, totalDeliveryCharges, grossAmount,
      previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
      JSON.stringify(groupedItems), `Delivered Milk Bill (${delStartDate} to ${delEndDate}, ${deliveries.length} items, Deducted from Advance: ₹${advanceToAdjust})`,
      billDate, dueDate, delStartDate, delEndDate,
      existing.id
    );
    billId = existing.id;
  } else {
    // Conflict safeguard: check if a bill already exists for (customer_id, billing_month, billingType)
    const conflictBill = await db.prepare(`
      SELECT id FROM bills
      WHERE customer_id = ? AND billing_month = ? AND billing_type = ?
      ORDER BY id DESC LIMIT 1
    `).get(customer.id, billingMonth, billingType);

    if (conflictBill) {
      await db.prepare(`
        UPDATE bills
        SET billing_type = ?, total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
            gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
            paid_amount = ?, status = ?, items_json = ?, notes = ?,
            bill_date = ?, due_date = ?, start_date = ?, end_date = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        billingType, deliveries.length, totalProductSubtotal, totalDeliveryCharges, grossAmount,
        previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
        JSON.stringify(groupedItems), `Delivered Milk Bill (${delStartDate} to ${delEndDate}, ${deliveries.length} items, Deducted from Advance: ₹${advanceToAdjust})`,
        billDate, dueDate, delStartDate, delEndDate,
        conflictBill.id
      );
      billId = conflictBill.id;
    } else {
      const insertRes = await insertBillWithConflictHandling({
        initialBillNumber: billNumber,
        nextBillNumberFn: () => generateBillNumber(billingMonth),
        runInsert: (bn) => db.prepare(`
          INSERT INTO bills (
            bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
            start_date, end_date,
            total_deliveries_count, product_subtotal, delivery_charges_total, gross_amount,
            previous_due, advance_adjusted, net_payable, paid_amount, status, lifecycle_stage,
            items_json, notes, agent_id, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?,
            ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?, 'FINALIZED',
            ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(
          bn, customer.id, billingMonth, billingType, billDate, dueDate,
          delStartDate, delEndDate,
          deliveries.length, totalProductSubtotal, totalDeliveryCharges, grossAmount,
          previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
          JSON.stringify(groupedItems), `Delivered Milk Bill (${delStartDate} to ${delEndDate}, ${deliveries.length} items, Deducted from Advance: ₹${advanceToAdjust})`,
          customer.agent_id || 1
        ),
        findConflictBill: () => db.prepare(`
          SELECT id, bill_number FROM bills
          WHERE customer_id = ? AND billing_month = ? AND billing_type = ?
          ORDER BY id DESC LIMIT 1
        `).get(customer.id, billingMonth, billingType),
        updateConflictBill: (fallbackId) => db.prepare(`
          UPDATE bills
          SET billing_type = ?, total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
              gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
              paid_amount = ?, status = ?, items_json = ?, notes = ?,
              bill_date = ?, due_date = ?, start_date = ?, end_date = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(
          billingType, deliveries.length, totalProductSubtotal, totalDeliveryCharges, grossAmount,
          previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
          JSON.stringify(groupedItems), `Delivered Milk Bill (${delStartDate} to ${delEndDate}, ${deliveries.length} items, Deducted from Advance: ₹${advanceToAdjust})`,
          billDate, dueDate, delStartDate, delEndDate,
          fallbackId
        )
      });
      billId = insertRes.billId;
    }
  }

  // Update customer balances: Advance is MINUSED by delivered amount & pending synced across all active bills!
  const newAdvance = Math.max(0, parseFloat((currentAdvance - advanceToAdjust).toFixed(2)));

  await db.prepare(`
    UPDATE customers
    SET advance_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(newAdvance, customer.id);
  const newPending = await syncCustomerTotalPendingBalance(customer.id);

  // Record or update in Customer Ledger (idempotent - no duplicate entries)
  await upsertBillLedgerEntry({
    customerId: customer.id,
    billId,
    transactionDate: billDate,
    grossAmount,
    advanceToAdjust,
    advanceBalanceAfter: newAdvance,
    pendingBalanceAfter: newPending,
    description: `Delivered Milk Bill for ${billingMonth} (${deliveries.length} deliveries, Gross: ₹${grossAmount}, Advance Deducted: ₹${advanceToAdjust}, Remaining Advance: ₹${newAdvance}, Payable: ₹${netPayable})`
  });

  return await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
}

// Alias for backwards compatibility
async function generatePostpaidBill(customer, billingMonth, forceRegenerate = false) {
  return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
}

/**
 * Helper to generate sequential weekly bill numbers: WB-YYYYMMDD-XXXX
 */
async function generateWeeklyBillNumber(startDateStr) {
  const cleanDate = (startDateStr || '').replace(/-/g, '');
  const prefix = `WB-${cleanDate}-`;
  const existingRows = await db.prepare(`SELECT bill_number FROM bills WHERE bill_number LIKE ?`).all(`${prefix}%`);
  const existingSet = new Set();
  let maxSeq = 0;
  for (const row of existingRows) {
    if (!row.bill_number) continue;
    existingSet.add(row.bill_number);
    const parts = row.bill_number.split('-');
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num) && num > maxSeq) {
      maxSeq = num;
    }
  }
  let nextSeq = Math.max(1, maxSeq + 1);
  let billNum = `${prefix}${nextSeq.toString().padStart(4, '0')}`;
  while (existingSet.has(billNum) || await db.prepare('SELECT id FROM bills WHERE bill_number = ?').get(billNum)) {
    nextSeq++;
    billNum = `${prefix}${nextSeq.toString().padStart(4, '0')}`;
  }
  return billNum;
}

/**
 * Generates Weekly Bill based on actual deliveries recorded for that customer between startDate and endDate.
 */
async function generateWeeklyBillForCustomer(customer, startDate, endDate, optionsOrForce = false) {
  if (customer.billing_type === 'COUPON') {
    return null; // Coupon customers pay via coupon books
  }

  // Ensure fresh customer data (including delivery_charge_type and custom_delivery_charges)
  const freshCustRow = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
  if (freshCustRow) {
    customer = freshCustRow;
  }

  const forceRegenerate = typeof optionsOrForce === 'object' ? Boolean(optionsOrForce.forceRegenerate) : Boolean(optionsOrForce);
  const billingBasis = typeof optionsOrForce === 'object' ? (optionsOrForce.billingBasis || 'AUTO') : 'AUTO';

  const billingMonthStr = `${startDate} to ${endDate}`;

  // Check if weekly bill already exists for this exact period
  const existing = await db.prepare(`
    SELECT * FROM bills 
    WHERE customer_id = ? AND billing_type = 'WEEKLY' 
      AND ((start_date = ? AND end_date = ?) OR billing_month = ?)
    ORDER BY id DESC LIMIT 1
  `).get(customer.id, startDate, endDate, billingMonthStr);

  if (existing && existing.status !== 'CANCELLED' && !forceRegenerate) {
    return existing;
  }

  // Fetch actual delivered records between startDate and endDate.
  // When forceRegenerate is true, any existing active bills for this customer that overlap [startDate, endDate]
  // have their deliveries included in the new bill, and those old split bills will be merged/superseded!
  const existingBillId = existing ? existing.id : null;
  let excludeExistingClause = '';
  const deliveryParams = [customer.id, startDate, endDate];

  let overlappingBills = [];
  if (forceRegenerate) {
    overlappingBills = await db.prepare(`
      SELECT * FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED'
        AND start_date IS NOT NULL AND end_date IS NOT NULL
        AND start_date <= ? AND end_date >= ?
    `).all(customer.id, endDate, startDate);

    const excludeIds = new Set(overlappingBills.map(b => b.id));
    if (existingBillId) excludeIds.add(existingBillId);

    if (excludeIds.size > 0) {
      const idList = Array.from(excludeIds);
      excludeExistingClause = `AND b.id NOT IN (${idList.map(() => '?').join(',')})`;
      deliveryParams.push(...idList);
    }
  } else if (existingBillId) {
    excludeExistingClause = 'AND b.id != ?';
    deliveryParams.push(existingBillId);
  }

  let deliveries = [];
  if (billingBasis !== 'SUBSCRIPTION') {
    deliveries = await db.prepare(`
      SELECT d.* FROM deliveries d
      WHERE d.customer_id = ? 
        AND d.delivery_date >= ? AND d.delivery_date <= ? 
        AND d.status = 'DELIVERED'
        AND NOT EXISTS (
          SELECT 1 FROM bills b
          WHERE b.customer_id = d.customer_id
            AND b.status != 'CANCELLED'
            ${excludeExistingClause}
            AND b.start_date IS NOT NULL 
            AND b.end_date IS NOT NULL
            AND d.delivery_date >= b.start_date 
            AND d.delivery_date <= b.end_date
        )
      ORDER BY d.delivery_date ASC
    `).all(...deliveryParams);
  }

  let totalProductSubtotal = 0;
  let totalDeliveryCharges = 0;
  const productGroupMap = new Map();
  let billNote = '';
  let totalItemsCount = 0;

  if (deliveries && deliveries.length > 0) {
    totalItemsCount = deliveries.length;
    billNote = `Weekly Delivered Milk Bill (${startDate} to ${endDate}, ${deliveries.length} deliveries taken)`;

    const delsByDate = new Map();
    for (const del of deliveries) {
      if (!delsByDate.has(del.delivery_date)) {
        delsByDate.set(del.delivery_date, []);
      }
      delsByDate.get(del.delivery_date).push(del);
    }

    for (const [dDate, dayDels] of delsByDate.entries()) {
      let dayDelCharges = null;
      if (customer.delivery_charge_type === 'CUSTOM' || customer.customer_category === 'BULK_HOTEL') {
        const itemsForCalc = dayDels.map(del => ({
          productId: del.product_id,
          productName: del.product_name_snapshot,
          category: del.category_snapshot,
          variantLabel: del.variant_snapshot,
          unitVolumeLitres: del.unit_volume_litres_snapshot,
          quantity: Number(del.quantity),
          sellingPrice: Number(del.unit_price_snapshot),
          deliveryChargeType: del.delivery_charge_type,
          fixedDeliveryCharge: del.fixed_delivery_charge
        }));
        dayDelCharges = calculateDeliveryChargesForCustomerDay(customer, itemsForCalc);
      }

      for (const del of dayDels) {
        const itemProdAmt = Number(del.total_product_amount != null ? del.total_product_amount : (del.unit_price_snapshot * del.quantity));
        const matchCalc = dayDelCharges ? dayDelCharges.find(it => it.productId === del.product_id) : null;
        const itemDelCharge = matchCalc ? (matchCalc.deliveryCharge || 0) : Number(del.delivery_charge_snapshot != null ? del.delivery_charge_snapshot : (del.total_amount - itemProdAmt));
        const itemTotalAmt = parseFloat((itemProdAmt + itemDelCharge).toFixed(2));

        totalProductSubtotal += itemProdAmt;
        totalDeliveryCharges += itemDelCharge;

        // Update snapshot in DB if outdated
        if (matchCalc && del.id && Number(del.delivery_charge_snapshot) !== itemDelCharge) {
          try {
            await db.prepare(`
              UPDATE deliveries
              SET delivery_charge_snapshot = ?, total_amount = ?, updated_at = datetime('now', 'localtime')
              WHERE id = ?
            `).run(itemDelCharge, itemTotalAmt, del.id);
          } catch (syncErr) {}
        }

        const key = `${del.product_id}_${del.variant_snapshot || ''}_${del.unit_price_snapshot}`;
        if (!productGroupMap.has(key)) {
          productGroupMap.set(key, {
            product_id: del.product_id,
            product_name: del.product_name_snapshot,
            category: del.category_snapshot,
            variant_label: del.variant_snapshot,
            quantity: 0,
            total_quantity: 0,
            unit_price: del.unit_price_snapshot,
            product_subtotal: 0,
            delivery_charges_total: 0,
            total_line_amount: 0,
            delivered_days_count: 0
          });
        }
        const g = productGroupMap.get(key);
        g.quantity += del.quantity;
        g.total_quantity += del.quantity;
        g.product_subtotal += itemProdAmt;
        g.delivery_charges_total += itemDelCharge;
        g.total_line_amount += itemTotalAmt;
        g.delivered_days_count += 1;
      }
    }
  } else {
    // If no deliveries found or SUBSCRIPTION basis requested, check active subscriptions
    const subs = await db.prepare(`
      SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
             p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge
      FROM subscriptions s
      JOIN products p ON s.product_id = p.id
      WHERE s.customer_id = ? AND s.is_active = 1
        AND s.start_date <= ?
        AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
    `).all(customer.id, endDate, startDate);

    if (!subs || subs.length === 0) {
      return null; // Neither deliveries nor active subscriptions
    }

    const activeVacations = await db.prepare(`
      SELECT start_date, end_date FROM customer_vacations
      WHERE customer_id = ? AND status = 'ACTIVE'
        AND start_date <= ? AND end_date >= ?
    `).all(customer.id, endDate, startDate);

    let currD = new Date(startDate);
    const endD = new Date(endDate);
    let scheduledDaysCount = 0;

    while (currD <= endD) {
      const dayDate = currD.toISOString().slice(0, 10);
      const dow = currD.getDay();
      const isVacation = activeVacations.some(v => v.start_date <= dayDate && v.end_date >= dayDate);

      if (!isVacation) {
        const daySubs = subs.filter(s => {
          if (s.start_date > dayDate) return false;
          if (s.end_date && s.end_date.trim() !== '' && s.end_date < dayDate) return false;
          const customDows = (s.frequency === 'CUSTOM' || s.custom_days) ? parseCustomDays(s.custom_days) : null;
          if (customDows && customDows.length > 0) return customDows.includes(dow);
          if (s.frequency === 'ALTERNATE_DAYS') {
            const startDayNum = parseInt(s.start_date.split('-')[2], 10) || 1;
            const curDayNum = parseInt(dayDate.split('-')[2], 10) || 1;
            return (curDayNum - startDayNum) % 2 === 0;
          }
          return true;
        });

        if (daySubs.length > 0) {
          scheduledDaysCount++;
          const dailyItems = daySubs.map(s => ({
            productId: s.product_id,
            productName: s.product_name,
            category: s.category,
            variantLabel: s.variant_label,
            unitVolumeLitres: s.unit_volume_litres,
            quantity: s.quantity,
            sellingPrice: s.selling_price,
            deliveryChargeType: s.delivery_charge_type,
            fixedDeliveryCharge: s.fixed_delivery_charge
          }));

          const dayDelCharges = calculateDeliveryChargesForCustomerDay(customer, dailyItems);

          for (const s of daySubs) {
            const itemProdAmt = s.selling_price * s.quantity;
            const matchDel = Array.isArray(dayDelCharges) ? dayDelCharges.find(it => it.productId === s.product_id) : null;
            const itemDelCharge = matchDel ? (matchDel.deliveryCharge || 0) : (dayDelCharges[s.product_id] || 0);
            totalProductSubtotal += itemProdAmt;
            totalDeliveryCharges += itemDelCharge;

            const key = `${s.product_id}_${s.variant_label || ''}`;
            if (!productGroupMap.has(key)) {
              productGroupMap.set(key, {
                product_id: s.product_id,
                product_name: s.product_name,
                category: s.category,
                variant_label: s.variant_label,
                quantity: 0,
                total_quantity: 0,
                unit_price: s.selling_price,
                product_subtotal: 0,
                delivery_charges_total: 0,
                total_line_amount: 0,
                delivered_days_count: 0
              });
            }
            const g = productGroupMap.get(key);
            g.quantity += s.quantity;
            g.total_quantity += s.quantity;
            g.product_subtotal += itemProdAmt;
            g.delivery_charges_total += itemDelCharge;
            g.total_line_amount += (itemProdAmt + itemDelCharge);
            g.delivered_days_count += 1;
          }
        }
      }
      currD.setDate(currD.getDate() + 1);
    }

    if (scheduledDaysCount === 0) {
      return null;
    }

    totalItemsCount = scheduledDaysCount;
    billNote = `Weekly Advance Bill (${startDate} to ${endDate}, ${scheduledDaysCount} days scheduled)`;
  }

  const groupedItems = Array.from(productGroupMap.values()).map(g => ({
    ...g,
    product_subtotal: parseFloat(g.product_subtotal.toFixed(2)),
    delivery_charges_total: parseFloat(g.delivery_charges_total.toFixed(2)),
    total_line_amount: parseFloat(g.total_line_amount.toFixed(2))
  }));

  totalProductSubtotal = parseFloat(totalProductSubtotal.toFixed(2));
  totalDeliveryCharges = parseFloat(totalDeliveryCharges.toFixed(2));
  const grossAmount = parseFloat((totalProductSubtotal + totalDeliveryCharges).toFixed(2));

  // Reconcile prior months and determine advance & previous dues
  const duesInfo = await calculateCustomerPendingDues(customer.id, {
    excludeBillId: existing ? existing.id : null,
    upToBillDate: startDate
  });
  const previousDue = duesInfo.totalUnpaid;
  const freshCustomer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
  const currentAdvance = await resolveAvailableAdvanceForBill(customer.id, duesInfo, existing, forceRegenerate, startDate ? startDate.slice(0, 7) : null);

  // Preserve any recorded payment on the existing bill instead of wiping paid_amount to 0
  let paidAmount = 0;
  if (existing && forceRegenerate) {
    const linkedPayTotal = await sumBillPayments(customer.id, existing);
    paidAmount = parseFloat(Math.max(Number(existing.paid_amount || 0), linkedPayTotal).toFixed(2));
  }

  const remainingToCover = Math.max(0, parseFloat((grossAmount - paidAmount).toFixed(2)));
  let advanceToAdjust = Math.min(currentAdvance, remainingToCover);

  const netPayable = parseFloat((grossAmount - advanceToAdjust).toFixed(2));
  const unpaidAfterPaid = Math.max(0, parseFloat((netPayable - paidAmount).toFixed(2)));

  let billStatus = 'GENERATED';
  if (unpaidAfterPaid === 0) {
    billStatus = paidAmount > 0 ? 'PAID' : (advanceToAdjust > 0 ? 'ADVANCE_PAID' : 'PAID');
  } else if (advanceToAdjust > 0 || paidAmount > 0) {
    billStatus = 'PARTIALLY_PAID';
  } else {
    billStatus = 'PENDING';
  }

  const billNumber = existing ? existing.bill_number : await generateWeeklyBillNumber(startDate);
  const billDate = endDate;
  const dueDate = endDate;

  let billId = existing ? existing.id : null;

  if (existing) {
    await db.prepare(`
      UPDATE bills
      SET total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
          gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
          paid_amount = ?, status = ?, items_json = ?, notes = ?, start_date = ?, end_date = ?,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      totalItemsCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
      previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
      JSON.stringify(groupedItems), billNote || `Weekly Bill (${startDate} to ${endDate})`,
      startDate, endDate,
      existing.id
    );
    billId = existing.id;
  } else {
    // Conflict safeguard: check if a bill already exists for (customer_id, billingMonthStr, 'WEEKLY')
    const conflictBill = await db.prepare(`
      SELECT id FROM bills
      WHERE customer_id = ? AND billing_month = ? AND billing_type = 'WEEKLY'
      ORDER BY id DESC LIMIT 1
    `).get(customer.id, billingMonthStr);

    if (conflictBill) {
      await db.prepare(`
        UPDATE bills
        SET total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
            gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
            paid_amount = ?, status = ?, items_json = ?, notes = ?, start_date = ?, end_date = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        totalItemsCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
        previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
        JSON.stringify(groupedItems), billNote || `Weekly Bill (${startDate} to ${endDate})`,
        startDate, endDate,
        conflictBill.id
      );
      billId = conflictBill.id;
    } else {
      const insertRes = await insertBillWithConflictHandling({
        initialBillNumber: billNumber,
        nextBillNumberFn: () => generateWeeklyBillNumber(startDate),
        runInsert: (bn) => db.prepare(`
          INSERT INTO bills (
            bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
            start_date, end_date,
            total_deliveries_count, product_subtotal, delivery_charges_total, gross_amount,
            previous_due, advance_adjusted, net_payable, paid_amount, status, lifecycle_stage,
            items_json, notes, agent_id, created_at, updated_at
          ) VALUES (
            ?, ?, ?, 'WEEKLY', ?, ?,
            ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?, 'FINALIZED',
            ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(
          bn, customer.id, billingMonthStr, billDate, dueDate,
          startDate, endDate,
          totalItemsCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
          previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
          JSON.stringify(groupedItems), billNote || `Weekly Bill (${startDate} to ${endDate})`,
          customer.agent_id || 1
        ),
        findConflictBill: () => db.prepare(`
          SELECT id, bill_number FROM bills
          WHERE customer_id = ? AND billing_month = ? AND billing_type = 'WEEKLY'
          ORDER BY id DESC LIMIT 1
        `).get(customer.id, billingMonthStr),
        updateConflictBill: (fallbackId) => db.prepare(`
          UPDATE bills
          SET total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
              gross_amount = ?, previous_due = ?, advance_adjusted = ?, net_payable = ?,
              paid_amount = ?, status = ?, items_json = ?, notes = ?, start_date = ?, end_date = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(
          totalItemsCount, totalProductSubtotal, totalDeliveryCharges, grossAmount,
          previousDue, advanceToAdjust, netPayable, paidAmount, billStatus,
          JSON.stringify(groupedItems), billNote || `Weekly Bill (${startDate} to ${endDate})`,
          startDate, endDate,
          fallbackId
        )
      });
      billId = insertRes.billId;
    }
  }

  // If forceRegenerate superseded prior partial bills inside this date range, clean them up
  if (overlappingBills && overlappingBills.length > 0) {
    for (const ob of overlappingBills) {
      if (ob.id !== billId) {
        await db.prepare('DELETE FROM bills WHERE id = ?').run(ob.id);
        await db.prepare('DELETE FROM customer_ledger WHERE customer_id = ? AND reference_id = ?').run(customer.id, `BILL-${ob.id}`);
      }
    }
  }

  // Update customer balances: Advance is minused and pending updated
  const newAdvance = parseFloat((currentAdvance - advanceToAdjust).toFixed(2));
  const newPending = parseFloat((previousDue + netPayable).toFixed(2));

  await db.prepare(`
    UPDATE customers
    SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?

  `).run(newAdvance, newPending, customer.id);

  // Record in Customer Ledger
  await upsertBillLedgerEntry({
    customerId: customer.id,
    billId,
    transactionDate: billDate,
    grossAmount,
    advanceToAdjust,
    advanceBalanceAfter: newAdvance,
    pendingBalanceAfter: newPending,
    description: `Weekly Delivered Milk Bill (${startDate} to ${endDate}, ${deliveries.length} deliveries, Gross: ₹${grossAmount}, Advance Deducted: ₹${advanceToAdjust}, Payable: ₹${netPayable})`
  });

  return await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
}

/**
 * Generate weekly bills for all weekly customers or customers with deliveries in period
 */
async function generateWeeklyBillsForPeriod(startDate, endDate, options = {}) {
  const forceRegenerate = Boolean(options.forceRegenerate);
  const agentId = options.agentId || null;
  const targetCustomerId = options.customerId || null;

  let custQuery = `SELECT * FROM customers WHERE status = 'ACTIVE'`;
  const custParams = [];

  if (targetCustomerId) {
    custQuery += ` AND id = ?`;
    custParams.push(targetCustomerId);
  } else {
    // Generate for all customers whose billing_type is 'WEEKLY'
    custQuery += ` AND billing_type = 'WEEKLY'`;
  }

  if (agentId) {
    custQuery += ` AND agent_id = ?`;
    custParams.push(agentId);
  }

  const customers = await db.prepare(custQuery).all(...custParams);
  const results = {
    period: `${startDate} to ${endDate}`,
    startDate,
    endDate,
    weeklyBillsGenerated: 0,
    skipped: 0,
    totalGrossAmount: 0
  };

  for (const cust of customers) {
    const bill = await generateWeeklyBillForCustomer(cust, startDate, endDate, forceRegenerate);
    if (bill) {
      results.weeklyBillsGenerated++;
      results.totalGrossAmount += (bill.gross_amount || 0);
    } else {
      results.skipped++;
    }
  }

  results.totalGrossAmount = parseFloat(results.totalGrossAmount.toFixed(2));
  return results;
}

/**
 * Merges multiple pending bills for a customer into 1 single consolidated payment invoice.
 */
async function mergePendingBillsForCustomer(customerId, billIds = null) {
  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) {
    throw new Error('Customer not found');
  }

  let billsToMerge = [];
  if (billIds && Array.isArray(billIds) && billIds.length > 0) {
    const placeholders = billIds.map(() => '?').join(',');
    billsToMerge = await db.prepare(`
      SELECT * FROM bills
      WHERE customer_id = ? AND status IN ('PENDING', 'PARTIALLY_PAID') AND id IN (${placeholders})
      ORDER BY start_date ASC, bill_date ASC, id ASC
    `).all(customerId, ...billIds);
  } else {
    billsToMerge = await db.prepare(`
      SELECT * FROM bills
      WHERE customer_id = ? AND status IN ('PENDING', 'PARTIALLY_PAID')
      ORDER BY start_date ASC, bill_date ASC, id ASC
    `).all(customerId);
  }

  if (billsToMerge.length < 2) {
    return {
      message: 'Customer has fewer than 2 pending bills to merge.',
      merged: false,
      bill: billsToMerge[0] || null,
      mergedBill: billsToMerge[0] || null
    };
  }

  let earliestStart = null;
  let latestEnd = null;
  let totalGross = 0;
  let totalProdSubtotal = 0;
  let totalDelCharges = 0;
  let totalAdvAdjusted = 0;
  let totalPaidAmount = 0;
  let totalDeliveriesCount = 0;

  const itemGroupMap = new Map();

  for (const b of billsToMerge) {
    totalGross += Number(b.gross_amount || 0);
    totalProdSubtotal += Number(b.product_subtotal || 0);
    totalDelCharges += Number(b.delivery_charges_total || 0);
    totalAdvAdjusted += Number(b.advance_adjusted || 0);
    totalPaidAmount += Number(b.paid_amount || 0);
    totalDeliveriesCount += Number(b.total_deliveries_count || 0);

    const bStart = b.start_date || (b.billing_month?.length === 7 ? `${b.billing_month}-01` : b.bill_date);
    const bEnd = b.end_date || (b.billing_month?.length === 7 ? `${b.billing_month}-31` : b.bill_date);

    if (!earliestStart || (bStart && bStart < earliestStart)) earliestStart = bStart;
    if (!latestEnd || (bEnd && bEnd > latestEnd)) latestEnd = bEnd;

    let parsedItems = [];
    try {
      parsedItems = typeof b.items_json === 'string' ? JSON.parse(b.items_json) : (b.items_json || []);
    } catch (e) {
      parsedItems = [];
    }

    if (Array.isArray(parsedItems)) {
      for (const it of parsedItems) {
        const pId = it.product_id || it.productId || 0;
        const pName = it.product_name || it.productName || 'Milk Product';
        const vLabel = it.variant_label || it.variantLabel || it.variant_snapshot || 'Pkt';
        const uPrice = Number(it.unit_price ?? it.unitPrice ?? it.selling_price ?? 0);
        const key = `${pId}_${vLabel}_${uPrice}`;
        if (!itemGroupMap.has(key)) {
          itemGroupMap.set(key, {
            ...it,
            product_id: pId,
            productId: pId,
            product_name: pName,
            productName: pName,
            variant_label: vLabel,
            variantLabel: vLabel,
            unit_price: uPrice,
            unitPrice: uPrice,
            quantity: Number(it.quantity || it.quantity_per_day || 1),
            total_quantity: Number(it.total_quantity || it.totalQty || it.quantity || 1),
            product_subtotal: Number(it.product_subtotal || it.milkSubtotal || 0),
            delivery_charges_total: Number(it.delivery_charges_total || it.deliveryChargeTotal || 0),
            total_line_amount: Number(it.total_line_amount || it.lineTotal || 0),
            delivered_days_count: Number(it.delivered_days_count || 0),
            days_active_in_month: Number(it.days_active_in_month || it.itemDays || it.days || 0)
          });
        } else {
          const existing = itemGroupMap.get(key);
          existing.quantity = Number(existing.quantity || 0) + Number(it.quantity || it.quantity_per_day || 0);
          existing.total_quantity = Number(existing.total_quantity || 0) + Number(it.total_quantity || it.totalQty || it.quantity || 0);
          existing.product_subtotal = parseFloat((Number(existing.product_subtotal || 0) + Number(it.product_subtotal || it.milkSubtotal || 0)).toFixed(2));
          existing.delivery_charges_total = parseFloat((Number(existing.delivery_charges_total || 0) + Number(it.delivery_charges_total || it.deliveryChargeTotal || 0)).toFixed(2));
          existing.total_line_amount = parseFloat((Number(existing.total_line_amount || 0) + Number(it.total_line_amount || it.lineTotal || 0)).toFixed(2));
          existing.delivered_days_count = Number(existing.delivered_days_count || 0) + Number(it.delivered_days_count || 0);
          existing.days_active_in_month = Number(existing.days_active_in_month || 0) + Number(it.days_active_in_month || it.itemDays || it.days || 0);
        }
      }
    }
  }

  totalGross = parseFloat(totalGross.toFixed(2));
  totalProdSubtotal = parseFloat(totalProdSubtotal.toFixed(2));
  totalDelCharges = parseFloat(totalDelCharges.toFixed(2));
  totalAdvAdjusted = parseFloat(totalAdvAdjusted.toFixed(2));
  totalPaidAmount = parseFloat(totalPaidAmount.toFixed(2));
  
  // Total net payable strictly combines all outstanding balances
  const totalNetPayable = Math.max(0, parseFloat(billsToMerge.reduce((sum, b) => sum + Number(b.net_payable || 0), 0).toFixed(2)));

  const mergedItems = Array.from(itemGroupMap.values());
  const billDate = latestEnd || getLocalDateString();
  const dueDate = billDate;

  // Use the most recent bill as the primary surviving invoice
  const primaryBill = billsToMerge[billsToMerge.length - 1];
  const customerBillingType = customer.billing_type || primaryBill.billing_type || 'PREPAID';
  const isWeekly = customerBillingType === 'WEEKLY';
  const billingType = isWeekly ? 'WEEKLY' : customerBillingType;

  let newBillNumber = primaryBill.bill_number;
  if (isWeekly) {
    newBillNumber = primaryBill.bill_number.startsWith('WB-')
      ? primaryBill.bill_number
      : await generateWeeklyBillNumber(earliestStart);
  } else {
    if (!newBillNumber || !newBillNumber.startsWith('NB-')) {
      const ym = (latestEnd || billDate).slice(0, 7).replace('-', '');
      newBillNumber = `NB-${ym}-${String(customerId).padStart(4, '0')}`;
    }
  }

  const allMonths = Array.from(new Set(billsToMerge.map(b => b.billing_month).filter(Boolean))).sort();
  const billingMonthStr = allMonths.length > 1
    ? `${allMonths[0]} to ${allMonths[allMonths.length - 1]}`
    : (primaryBill.billing_month || (earliestStart && latestEnd ? `${earliestStart} to ${latestEnd}` : 'Monthly'));

  await db.prepare(`
    UPDATE bills
    SET bill_number = ?, billing_month = ?, billing_type = ?,
        bill_date = ?, due_date = ?, start_date = ?, end_date = ?,
        total_deliveries_count = ?, product_subtotal = ?, delivery_charges_total = ?,
        gross_amount = ?, previous_due = 0, advance_adjusted = ?, net_payable = ?,
        paid_amount = ?, status = 'PENDING', items_json = ?,
        notes = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(
    newBillNumber, billingMonthStr, billingType,
    billDate, dueDate, earliestStart, latestEnd,
    totalDeliveriesCount, totalProdSubtotal, totalDelCharges,
    totalGross, totalAdvAdjusted, totalNetPayable,
    totalPaidAmount,
    JSON.stringify(mergedItems),
    `Merged Consolidated Invoice (${billingMonthStr}, ${billsToMerge.length} bills combined, ${totalDeliveriesCount} deliveries)`,
    primaryBill.id
  );

  const otherBillIds = billsToMerge.filter(b => b.id !== primaryBill.id).map(b => b.id);
  for (const id of otherBillIds) {
    await db.prepare('DELETE FROM bills WHERE id = ?').run(id);
    await db.prepare('DELETE FROM customer_ledger WHERE customer_id = ? AND reference_id = ?').run(customerId, `BILL-${id}`);
  }

  await db.prepare(`
    UPDATE customers
    SET pending_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(totalNetPayable, customerId);

  await upsertBillLedgerEntry({
    customerId,
    billId: primaryBill.id,
    transactionDate: billDate,
    grossAmount: totalGross,
    advanceToAdjust: totalAdvAdjusted,
    advanceBalanceAfter: Number(customer.advance_balance || 0),
    pendingBalanceAfter: totalNetPayable,
    description: `Merged Consolidated Invoice (${billingMonthStr}, ${billsToMerge.length} bills combined, Net: ₹${totalNetPayable})`
  });

  const finalBill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(primaryBill.id);
  return {
    message: `Successfully merged ${billsToMerge.length} pending bills into single invoice #${finalBill.bill_number} (₹${finalBill.net_payable})`,
    merged: true,
    bill: finalBill,
    mergedBill: finalBill
  };
}

/**
 * Intelligent single customer bill generator:
 * - PREPAID Customers: Bill is strictly generated according to SCHEDULED DAYS (Advance Monthly Subscription Bill).
 * - POSTPAID Customers: Bill is strictly generated according to ACTUAL MILK DELIVERED in that month.
 * - BULK / Hotel: Always generated according to actual milk delivered.
 * - COUPON Customers: Never receive monthly bills (they pay via coupon books).
 */
async function generateBillForCustomer(customer, billingMonth, { billingBasis = 'AUTO', forceRegenerate = false } = {}) {
  // Coupon customers pay strictly through coupon book purchases.
  // Legacy / existing coupon customers have already paid offline, and payment calculation
  // starts strictly when their next coupon book is purchased in the system.
  // They must NEVER receive monthly or delivered milk bills.
  if (customer.billing_type === 'COUPON') {
    return null;
  }

  // Weekly billing customers are strictly billed on a weekly cycle (Mon-Sun), never on monthly bills
  if (customer.billing_type === 'WEEKLY') {
    return null;
  }

  // 1. Bulk / Hotel customers strictly use delivered milk billing
  if (customer.customer_category === 'BULK_HOTEL') {
    return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
  }

  // Check if actual deliveries exist for this customer in billingMonth
  const delCountRow = await db.prepare(`
    SELECT COUNT(*) as count FROM deliveries
    WHERE customer_id = ? AND delivery_date LIKE ? AND status = 'DELIVERED'
  `).get(customer.id, `${billingMonth}%`);
  const hasDeliveries = delCountRow && Number(delCountRow.count) > 0;

  // 2. Explicit billingBasis choices:
  if (billingBasis === 'DELIVERIES') {
    if (!hasDeliveries) {
      return null;
    }
    return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
  }

  if (billingBasis === 'SUBSCRIPTION') {
    return await generateAdvanceBillForPrepaidCustomer(customer, billingMonth, forceRegenerate);
  }

  // 3. POSTPAID Customers:
  if (customer.billing_type === 'POSTPAID') {
    return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
  }

  // 4. PREPAID Customers:
  if (customer.billing_type === 'PREPAID') {
    // If the customer already has recorded deliveries marked DELIVERED in this month,
    // only generate delivered milk bill if the month has ENDED (billingMonth < currentMonthStr)
    // or if explicitly requested via billingBasis === 'DELIVERIES'.
    const currentMonthStr = new Date().toISOString().slice(0, 7);
    if (billingBasis === 'DELIVERIES' || (billingBasis === 'AUTO' && hasDeliveries && billingMonth < currentMonthStr)) {
      return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
    }

    // Check if customer has active subscriptions for this month
    const daysInMonth = getDaysInMonth(billingMonth);
    const monthStart = `${billingMonth}-01`;
    const monthEnd = `${billingMonth}-${daysInMonth.toString().padStart(2, '0')}`;
    const activeSubRow = await db.prepare(`
      SELECT COUNT(*) as count FROM subscriptions
      WHERE customer_id = ? AND is_active = 1
        AND start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
    `).get(customer.id, monthEnd, monthStart);
    const hasActiveSubs = activeSubRow && Number(activeSubRow.count) > 0;

    if (!hasActiveSubs) {
      return await syncCustomerBillingAfterSubscriptionChange(customer.id, billingMonth);
    }

    // For ongoing or future months with active subscriptions:
    return await generateAdvanceBillForPrepaidCustomer(customer, billingMonth, forceRegenerate);
  }

  // 5. DAILY customers:
  if (customer.billing_type === 'DAILY') {
    if (hasDeliveries) {
      return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
    }
    return null;
  }

  // 6. Fallback for unclassified customers:
  if (hasDeliveries) {
    return await generateDeliveredMilkBill(customer, billingMonth, forceRegenerate);
  }
  return await generateAdvanceBillForPrepaidCustomer(customer, billingMonth, forceRegenerate);
}

/**
 * Automatically runs monthly bill generation for all active customers for a given month.
 * Safe to call repeatedly (idempotent, or forces regeneration if forceRegenerate=true).
 */
async function runMonthlyBillGeneration(targetMonth, options = {}) {
  const forceRegenerate = typeof options === 'boolean' ? options : Boolean(options.forceRegenerate);
  const billingBasis = typeof options === 'object' && options.billingBasis ? options.billingBasis : 'AUTO';
  const agentId = typeof options === 'object' && options.agentId ? options.agentId : null;
  const prepaidOnly = typeof options === 'object' && Boolean(options.prepaidOnly);
  const currentMonthStr = targetMonth || new Date().toISOString().slice(0, 7); // YYYY-MM

  let custQuery = prepaidOnly
    ? `SELECT * FROM customers WHERE status = 'ACTIVE' AND billing_type = 'PREPAID'`
    : `SELECT * FROM customers WHERE status = 'ACTIVE' AND (billing_type IS NULL OR (billing_type != 'COUPON' AND billing_type != 'WEEKLY'))`;
  const custParams = [];
  if (agentId) {
    custQuery += ` AND agent_id = ?`;
    custParams.push(agentId);
  }
  const customers = await db.prepare(custQuery).all(...custParams);

  // Batch-check customers who already have a primary active bill this month (including merged multi-month bills)
  const existingCustomerIdSet = new Set();
  if (!forceRegenerate && customers.length > 0) {
    const mDays = getDaysInMonth(currentMonthStr);
    const mStart = `${currentMonthStr}-01`;
    const mEnd = `${currentMonthStr}-${String(mDays).padStart(2, '0')}`;
    const existingBills = await db.prepare(`
      SELECT customer_id, billing_month, billing_type, notes, start_date, end_date, status
      FROM bills
      WHERE billing_type != 'PREPAID_ADDON' AND billing_type != 'WEEKLY' AND status != 'CANCELLED'
        AND (billing_month = ? OR billing_month LIKE '% to %' OR (start_date IS NOT NULL AND end_date IS NOT NULL AND start_date <= ? AND end_date >= ?))
    `).all(currentMonthStr, mEnd, mStart);
    for (const eb of (existingBills || [])) {
      if (billCoversMonth(eb, currentMonthStr)) {
        existingCustomerIdSet.add(Number(eb.customer_id));
      }
    }
  }

  const results = {
    billingMonth: currentMonthStr,
    prepaidOnly,
    totalCustomers: customers.length,
    prepaidBillsGenerated: 0,
    postpaidBillsGenerated: 0,
    deliveredBillsGenerated: 0,
    existingPreserved: 0,
    skipped: 0,
    errors: []
  };

  for (const cust of customers) {
    if (!forceRegenerate && existingCustomerIdSet.has(Number(cust.id))) {
      results.existingPreserved++;
      continue;
    }
    try {
      const bill = await generateBillForCustomer(cust, currentMonthStr, { billingBasis, forceRegenerate });
      if (bill) {
        if (bill.total_deliveries_count > 0 && bill.notes?.includes('Delivered Milk')) {
          results.deliveredBillsGenerated++;
        }
        if (bill.billing_type === 'PREPAID') results.prepaidBillsGenerated++;
        else results.postpaidBillsGenerated++;
      } else {
        results.skipped++;
      }
    } catch (custErr) {
      results.errors.push({
        customer_id: cust.id,
        customer_name: cust.name,
        error: custErr.message || 'Failed to generate bill'
      });
    }
  }

  return results;
}

/**
 * Recalculates an existing single bill by ID according to the latest subscriptions/deliveries.
 */
async function recalculateSingleBill(billId, billingBasis = 'AUTO') {
  const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
  if (!bill) {
    throw new Error('Bill not found');
  }

  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id);
  if (!customer) {
    throw new Error('Customer not found');
  }

  if (bill.billing_type === 'WEEKLY' && bill.start_date && bill.end_date) {
    return await generateWeeklyBillForCustomer(customer, bill.start_date, bill.end_date, true);
  }

  if (bill.billing_type === 'PREPAID_ADDON') {
    const addonProdIds = Array.from(extractProductIdsFromBill(bill));
    const result = await generateAdvanceBillForPrepaidCustomer(customer, bill.billing_month, true, {
      billingType: 'PREPAID_ADDON',
      targetBill: bill,
      includeProductIds: addonProdIds.length > 0 ? addonProdIds : null
    });
    return result || await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
  }

  let effBasis = billingBasis;
  if (effBasis === 'AUTO') {
    if (customer.billing_type === 'PREPAID') {
      effBasis = 'SUBSCRIPTION';
    } else if (bill.notes?.includes('Delivered Milk') || (bill.total_deliveries_count > 0 && bill.total_deliveries_count < 28)) {
      effBasis = 'DELIVERIES';
    }
  }

  const result = await generateBillForCustomer(customer, bill.billing_month, { billingBasis: effBasis, forceRegenerate: true });
  if (!result) {
    return await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
  }
  return result;
}

/**
 * Records a payment against customer and optionally a bill.
 * Runs inside an atomic database transaction with row locking and idempotency support.
 * Only explicit ADVANCE_PAYMENT transactions may credit customer.advance_balance.
 */
async function recordPaymentTransaction({
  customerId,
  billId = null,
  amount,
  paymentDate,
  paymentType,
  paymentMethod,
  referenceNumber = '',
  notes = '',
  recordedByUserId = null,
  idempotencyKey = null
}) {
  const cleanIdempotencyKey = (idempotencyKey !== null && idempotencyKey !== undefined && String(idempotencyKey).trim() !== '')
    ? String(idempotencyKey).trim()
    : null;

  return await db.runInTransaction(async () => {
    const customerSql = db.isPostgres
      ? 'SELECT * FROM customers WHERE id = ? FOR UPDATE'
      : 'SELECT * FROM customers WHERE id = ?';
    const customer = await db.prepare(customerSql).get(customerId);
    if (!customer) {
      throw new Error('Customer not found');
    }

    const agentId = customer.agent_id || 1;

    // 0. Idempotency check: if this submission key was already processed, return the existing payment without mutating state
    if (cleanIdempotencyKey) {
      const existingByKey = await db.prepare(`
        SELECT * FROM payments
        WHERE agent_id = ? AND idempotency_key = ? AND (is_deleted = 0 OR is_deleted IS NULL)
        ORDER BY id DESC LIMIT 1
      `).get(agentId, cleanIdempotencyKey);
      if (existingByKey) {
        return { ...existingByKey, duplicate: true };
      }
    }

    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      throw new Error('Invalid payment amount');
    }

    const isExplicitAdvance = paymentType === 'ADVANCE_PAYMENT';
    const isSpotDirect = paymentType === 'DIRECT_PAYMENT';

    // Load all non-cancelled bills for validation and deterministic settlement
    const openBills = await db.prepare(`
      SELECT * FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED' AND (net_payable - COALESCE(paid_amount, 0)) > 0
      ORDER BY bill_date ASC, id ASC
    `).all(customerId);

    const totalOpenBillsDue = parseFloat(
      openBills.reduce((s, b) => s + Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0)), 0).toFixed(2)
    );
    const effectiveOpenDue = parseFloat(
      Math.max(totalOpenBillsDue, Number(customer.pending_balance || 0)).toFixed(2)
    );

    let effectiveBillId = billId ? parseInt(billId, 10) : null;

    if (effectiveBillId) {
      const targetBillSql = db.isPostgres
        ? 'SELECT * FROM bills WHERE id = ? AND customer_id = ? FOR UPDATE'
        : 'SELECT * FROM bills WHERE id = ? AND customer_id = ?';
      const targetBill = await db.prepare(targetBillSql).get(effectiveBillId, customerId);
      if (!targetBill || targetBill.status === 'CANCELLED') {
        throw new Error('Selected bill not found or cancelled');
      }
      const billUnpaid = Math.max(0, parseFloat((Number(targetBill.net_payable || 0) - Number(targetBill.paid_amount || 0)).toFixed(2)));
      if (billUnpaid <= 0 || targetBill.status === 'PAID') {
        throw new Error(`Bill ${targetBill.bill_number} is already fully PAID. Cannot record another bill payment against a settled bill.`);
      }
      if (!isExplicitAdvance && numAmount > effectiveOpenDue + 0.01) {
        throw new Error(`Payment amount (₹${numAmount.toFixed(2)}) exceeds unpaid bill balance (₹${effectiveOpenDue.toFixed(2)}). To record an advance deposit, choose "Advance Deposit (Prepaid)".`);
      }
    } else if (!isExplicitAdvance && !isSpotDirect) {
      // POSTPAID_BILL_PAYMENT without explicit billId: never silently convert excess/no-due payment into advance
      if (effectiveOpenDue <= 0) {
        throw new Error('Customer has no unpaid bills or pending dues. Choose "Advance Deposit (Prepaid)" to record an advance payment.');
      }
      if (numAmount > effectiveOpenDue + 0.01) {
        throw new Error(`Payment amount (₹${numAmount.toFixed(2)}) exceeds unpaid balance (₹${effectiveOpenDue.toFixed(2)}). Choose "Advance Deposit (Prepaid)" to record an advance deposit.`);
      }
      // If there is exactly one open bill (or the payment settles the oldest bill cleanly), associate it directly
      if (openBills.length === 1) {
        effectiveBillId = openBills[0].id;
      }
    }

    // Generate sequential unique Receipt Number (atomic inside transaction)
    const currentYear = new Date().getFullYear();
    const prefix = `RCT-${currentYear}-`;
    const maxRow = await db.prepare(`SELECT receipt_number FROM payments WHERE receipt_number LIKE ? ORDER BY id DESC LIMIT 1`).get(`${prefix}%`);
    let nextSeq = 1;
    if (maxRow && maxRow.receipt_number) {
      const parts = maxRow.receipt_number.split('-');
      const lastNum = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastNum)) {
        nextSeq = lastNum + 1;
      }
    }
    let receiptNumber = `${prefix}${nextSeq.toString().padStart(5, '0')}`;
    let exists = await db.prepare('SELECT id FROM payments WHERE receipt_number = ?').get(receiptNumber);
    while (exists) {
      nextSeq++;
      receiptNumber = `${prefix}${nextSeq.toString().padStart(5, '0')}`;
      exists = await db.prepare('SELECT id FROM payments WHERE receipt_number = ?').get(receiptNumber);
    }

    let paymentId;
    try {
      const pResult = await db.prepare(`
        INSERT INTO payments (
          receipt_number, customer_id, bill_id, payment_type, amount, payment_date,
          payment_method, reference_number, notes, agent_id, created_at, recorded_by_user_id, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), ?, ?)
      `).run(
        receiptNumber, customerId, effectiveBillId, paymentType, numAmount, paymentDate,
        paymentMethod, referenceNumber, notes, agentId, recordedByUserId, cleanIdempotencyKey
      );
      paymentId = pResult.lastInsertRowid;
    } catch (insertErr) {
      // Handle race on idempotency_key unique index
      const msg = String(insertErr?.message || '');
      if (cleanIdempotencyKey && (insertErr?.code === '23505' || msg.includes('UNIQUE constraint') || msg.includes('idx_payments_idempotency_unique'))) {
        const existingByKey = await db.prepare(`
          SELECT * FROM payments
          WHERE agent_id = ? AND idempotency_key = ? AND (is_deleted = 0 OR is_deleted IS NULL)
          ORDER BY id DESC LIMIT 1
        `).get(agentId, cleanIdempotencyKey);
        if (existingByKey) {
          return { ...existingByKey, duplicate: true };
        }
      }
      throw insertErr;
    }

    let remainingPayment = numAmount;
    let currentAdvance = Number(customer.advance_balance || 0);

    // 1. If a specific bill was selected/matched, settle it first
    if (effectiveBillId) {
      const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(effectiveBillId);
      if (bill) {
        const billUnpaid = Math.max(0, Number(bill.net_payable || 0) - Number(bill.paid_amount || 0));
        const settleAmount = Math.min(billUnpaid, remainingPayment);
        const newBillPaid = parseFloat((Number(bill.paid_amount || 0) + settleAmount).toFixed(2));
        const newBillStatus = newBillPaid >= Number(bill.net_payable || 0) ? 'PAID' : 'PARTIALLY_PAID';

        await db.prepare(`
          UPDATE bills
          SET paid_amount = ?, status = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(newBillPaid, newBillStatus, effectiveBillId);

        remainingPayment = parseFloat((remainingPayment - settleAmount).toFixed(2));
      }
    }

    // 2. Settle any remaining open unpaid bills in chronological order (oldest first)
    if (remainingPayment > 0) {
      const pendingBills = await db.prepare(`
        SELECT * FROM bills 
        WHERE customer_id = ? AND status != 'CANCELLED' AND (net_payable - COALESCE(paid_amount, 0)) > 0
        ORDER BY bill_date ASC, id ASC
      `).all(customerId);

      for (const b of pendingBills) {
        if (remainingPayment <= 0) break;
        if (effectiveBillId && Number(b.id) === Number(effectiveBillId)) continue;

        const bUnpaid = Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0));
        const applyToB = Math.min(bUnpaid, remainingPayment);
        const bNewPaid = parseFloat((Number(b.paid_amount || 0) + applyToB).toFixed(2));
        const bNewStatus = bNewPaid >= Number(b.net_payable || 0) ? 'PAID' : 'PARTIALLY_PAID';

        await db.prepare(`
          UPDATE bills
          SET paid_amount = ?, status = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(bNewPaid, bNewStatus, b.id);

        remainingPayment = parseFloat((remainingPayment - applyToB).toFixed(2));
      }
    }

    // 3. ONLY explicitly recorded ADVANCE_PAYMENT transactions may credit remaining surplus to advance_balance
    if (remainingPayment > 0 && isExplicitAdvance) {
      currentAdvance = parseFloat((currentAdvance + remainingPayment).toFixed(2));
    }

    // 4. Synchronize subsequent bills' previous_due to reflect reduced or cleared dues
    const allCustomerBills = await db.prepare(`
      SELECT id, bill_date, net_payable, paid_amount
      FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED'
      ORDER BY bill_date ASC, id ASC
    `).all(customerId);

    for (let i = 0; i < allCustomerBills.length; i++) {
      const currentB = allCustomerBills[i];
      let earlierUnpaidSum = 0;
      for (let j = 0; j < i; j++) {
        const priorB = allCustomerBills[j];
        const unpaid = Math.max(0, Number(priorB.net_payable || 0) - Number(priorB.paid_amount || 0));
        earlierUnpaidSum += unpaid;
      }
      earlierUnpaidSum = parseFloat(earlierUnpaidSum.toFixed(2));

      await db.prepare(`
        UPDATE bills SET previous_due = ? WHERE id = ?
      `).run(earlierUnpaidSum, currentB.id);
    }

    // 5. Total customer pending balance is the exact sum of remaining unpaid amounts across all active bills
    //    (or reduced from manual pending_balance if customer had pending dues without bill rows)
    let totalPendingNow = 0;
    for (const b of allCustomerBills) {
      totalPendingNow += Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0));
    }
    if (allCustomerBills.length === 0 && Number(customer.pending_balance || 0) > 0 && !isExplicitAdvance) {
      totalPendingNow = Math.max(0, Number(customer.pending_balance || 0) - numAmount);
    }
    totalPendingNow = parseFloat(totalPendingNow.toFixed(2));

    // Update customer balances
    await db.prepare(`
      UPDATE customers
      SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(currentAdvance, totalPendingNow, customerId);

    // Ledger Entry
    await db.prepare(`
      INSERT INTO customer_ledger (
        customer_id, transaction_date, transaction_type, reference_id, debit, credit,
        advance_balance_after, pending_balance_after, description, created_at
      ) VALUES (?, ?, 'PAYMENT_RECEIVED', ?, 0, ?, ?, ?, ?, datetime('now', 'localtime'))
    `).run(
      customerId,
      paymentDate,
      `PAY-${paymentId}`,
      numAmount,
      currentAdvance,
      totalPendingNow,
      `Payment received via ${paymentMethod} (Receipt: ${receiptNumber}, Ref: ${referenceNumber || 'N/A'})`
    );

    const created = await db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    return { ...created, duplicate: false };
  });
}

/**
 * Calculates advance monthly billing projections for customers who pay in advance.
 * Does not write to DB - used for interactive calculation and preview before generating bills.
 * Keeps calculation rules 100% identical.
 */
async function calculateAdvanceProjectionForMonth(billingMonth, agentId = null) {
  const daysInMonth = getDaysInMonth(billingMonth);
  const monthStart = `${billingMonth}-01`;
  const monthEnd = `${billingMonth}-${daysInMonth.toString().padStart(2, '0')}`;

  let custQuery = `SELECT * FROM customers WHERE status = 'ACTIVE'`;
  const custParams = [];
  if (agentId) {
    custQuery += ` AND agent_id = ?`;
    custParams.push(agentId);
  }
  custQuery += ` ORDER BY name ASC`;

  const customers = await db.prepare(custQuery).all(...custParams);

  const projections = [];
  let totalProjectedGross = 0;
  let totalAvailableAdvance = 0;
  let totalProjectedPayable = 0;

  for (const customer of customers) {
    if (customer.billing_type === 'COUPON') continue;

    const subs = await db.prepare(`
      SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
             p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge
      FROM subscriptions s
      JOIN products p ON s.product_id = p.id
      WHERE s.customer_id = ? AND s.is_active = 1
        AND s.start_date <= ?
        AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
    `).all(customer.id, monthEnd, monthStart);

    // Also fetch completed deliveries in this billingMonth for this customer
    const deliveredDeliveries = await db.prepare(`
      SELECT d.*, 
             COALESCE(d.product_name_snapshot, p.name) as product_name,
             COALESCE(d.category_snapshot, p.category) as category,
             COALESCE(d.variant_snapshot, p.variant_label) as variant_label,
             COALESCE(d.unit_volume_litres_snapshot, p.unit_volume_litres, 0.5) as unit_volume_litres,
             COALESCE(d.unit_price_snapshot, p.selling_price) as selling_price,
             p.delivery_charge_type, p.fixed_delivery_charge
      FROM deliveries d
      LEFT JOIN products p ON d.product_id = p.id
      WHERE d.customer_id = ?
        AND d.delivery_date >= ? AND d.delivery_date <= ?
        AND d.status = 'DELIVERED'
      ORDER BY d.delivery_date ASC, d.id ASC
    `).all(customer.id, monthStart, monthEnd);

    if ((!subs || subs.length === 0) && (!deliveredDeliveries || deliveredDeliveries.length === 0)) continue;

    const delByDate = new Map();
    for (const del of deliveredDeliveries) {
      if (!delByDate.has(del.delivery_date)) delByDate.set(del.delivery_date, []);
      delByDate.get(del.delivery_date).push(del);
    }

    const subBreakdown = {};
    for (const s of (subs || [])) {
      subBreakdown[s.id] = {
        subscriptionId: s.id,
        productId: s.product_id,
        productName: s.product_name,
        category: s.category,
        variantLabel: s.variant_label,
        quantityPerDay: s.quantity,
        unitPrice: s.selling_price,
        startDate: s.start_date,
        endDate: s.end_date || null,
        activeDaysCount: 0,
        totalQuantity: 0,
        productSubtotal: 0,
        deliveryChargesTotal: 0
      };
    }

    let totalProductSubtotal = 0;
    let totalDeliveryCharges = 0;

    for (let d = 1; d <= daysInMonth; d++) {
      const dayDate = `${billingMonth}-${d.toString().padStart(2, '0')}`;
      const dayDels = delByDate.get(dayDate) || [];

      if (dayDels.length > 0) {
        for (const del of dayDels) {
          const itemProdAmt = Number(del.total_product_amount != null ? del.total_product_amount : (del.selling_price * del.quantity));
          const itemDelCharge = Number(del.delivery_charge_snapshot != null ? del.delivery_charge_snapshot : (del.total_amount - itemProdAmt));
          totalProductSubtotal += itemProdAmt;
          totalDeliveryCharges += itemDelCharge;

          const matchingSub = (subs || []).find(s =>
            s.product_id === del.product_id &&
            Number(s.quantity) === Number(del.quantity) &&
            s.start_date <= dayDate &&
            (!s.end_date || s.end_date === '' || s.end_date >= dayDate)
          );
          if (matchingSub && subBreakdown[matchingSub.id]) {
            const b = subBreakdown[matchingSub.id];
            b.activeDaysCount += 1;
            b.totalQuantity += Number(del.quantity);
            b.productSubtotal += itemProdAmt;
            b.deliveryChargesTotal += itemDelCharge;
          }
        }
      } else {
        const daySubs = (subs || []).filter(s => s.start_date <= dayDate && (!s.end_date || s.end_date === '' || s.end_date >= dayDate));
        if (daySubs.length === 0) continue;

        const dailyItems = daySubs.map(s => ({
          subscriptionId: s.id,
          productId: s.product_id,
          productName: s.product_name,
          category: s.category,
          variantLabel: s.variant_label,
          unitVolumeLitres: s.unit_volume_litres,
          quantity: s.quantity,
          sellingPrice: s.selling_price,
          deliveryChargeType: s.delivery_charge_type,
          fixedDeliveryCharge: s.fixed_delivery_charge
        }));

        const calculatedDaily = calculateDeliveryChargesForCustomerDay(customer, dailyItems);

        for (const item of calculatedDaily) {
          const itemProductAmt = item.sellingPrice * item.quantity;
          const itemDelCharge = item.deliveryCharge || 0;
          totalProductSubtotal += itemProductAmt;
          totalDeliveryCharges += itemDelCharge;

          const b = subBreakdown[item.subscriptionId];
          if (b) {
            b.activeDaysCount += 1;
            b.totalQuantity += item.quantity;
            b.productSubtotal += itemProductAmt;
            b.deliveryChargesTotal += itemDelCharge;
          }
        }
      }
    }

    const activeBreakdowns = Object.values(subBreakdown).filter(b => b.activeDaysCount > 0);
    if (activeBreakdowns.length === 0 && deliveredDeliveries.length === 0) continue;

    totalProductSubtotal = parseFloat(totalProductSubtotal.toFixed(2));
    totalDeliveryCharges = parseFloat(totalDeliveryCharges.toFixed(2));
    const grossAmount = parseFloat((totalProductSubtotal + totalDeliveryCharges).toFixed(2));
    const currentAdvance = customer.advance_balance || 0;
    const advanceToAdjust = Math.min(currentAdvance, grossAmount);
    const netPayable = parseFloat((grossAmount - advanceToAdjust).toFixed(2));
    const remainingAdvanceAfter = parseFloat((currentAdvance - advanceToAdjust).toFixed(2));

    // Check existing bill
    const existingBill = await db.prepare(`
      SELECT * FROM bills WHERE customer_id = ? AND billing_month = ?
    `).get(customer.id, billingMonth);

    totalProjectedGross += grossAmount;
    totalAvailableAdvance += currentAdvance;
    totalProjectedPayable += netPayable;

    projections.push({
      customer,
      items: activeBreakdowns,
      daysInMonth,
      productSubtotal: totalProductSubtotal,
      deliveryChargesTotal: totalDeliveryCharges,
      grossAmount,
      currentAdvance,
      advanceToAdjust,
      remainingAdvanceAfter,
      netPayable,
      hasExistingBill: Boolean(existingBill),
      existingBill
    });
  }

  return {
    billingMonth,
    daysInMonth,
    summary: {
      totalCustomers: projections.length,
      totalProjectedGross: parseFloat(totalProjectedGross.toFixed(2)),
      totalAvailableAdvance: parseFloat(totalAvailableAdvance.toFixed(2)),
      totalProjectedPayable: parseFloat(totalProjectedPayable.toFixed(2))
    },
    projections
  };
}

/**
 * Updates an existing payment transaction with corrected amounts/fields and adjusts customer balances.
 */
async function updatePaymentTransaction(paymentId, {
  amount,
  paymentDate,
  paymentMethod,
  referenceNumber = '',
  notes = '',
  agentId = null
}) {
  return await db.runInTransaction(async () => {
    const payment = await db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!payment) {
      throw new Error('Payment not found');
    }

    const customerSql = db.isPostgres
      ? 'SELECT * FROM customers WHERE id = ? FOR UPDATE'
      : 'SELECT * FROM customers WHERE id = ?';
    const customer = await db.prepare(customerSql).get(payment.customer_id);
    if (!customer) {
      throw new Error('Customer associated with payment not found');
    }

    const oldAmount = parseFloat(payment.amount) || 0;
    const newAmount = parseFloat(amount);
    if (isNaN(newAmount) || newAmount <= 0) {
      throw new Error('Invalid payment amount');
    }

    const diff = parseFloat((newAmount - oldAmount).toFixed(2));
    let currentAdvance = Number(customer.advance_balance || 0);
    let currentPending = Number(customer.pending_balance || 0);

    if (diff !== 0) {
      if (payment.bill_id && payment.payment_type !== 'ADVANCE_PAYMENT') {
        const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(payment.bill_id);
        if (bill && bill.status !== 'CANCELLED') {
          const newBillPaid = Math.max(0, Math.min(Number(bill.net_payable || 0), parseFloat((Number(bill.paid_amount || 0) + diff).toFixed(2))));
          const newStatus = newBillPaid >= Number(bill.net_payable || 0) ? 'PAID' : (newBillPaid > 0 ? 'PARTIALLY_PAID' : 'PENDING');
          await db.prepare(`
            UPDATE bills SET paid_amount = ?, status = ?, updated_at = datetime('now', 'localtime') WHERE id = ?
          `).run(newBillPaid, newStatus, bill.id);
        }
      }

      if (payment.payment_type === 'ADVANCE_PAYMENT') {
        currentAdvance = Math.max(0, parseFloat((currentAdvance + diff).toFixed(2)));
      } else {
        const allCustomerBills = await db.prepare(`
          SELECT id, bill_date, net_payable, paid_amount
          FROM bills WHERE customer_id = ? AND status != 'CANCELLED'
          ORDER BY bill_date ASC, id ASC
        `).all(customer.id);
        if (allCustomerBills.length > 0 && payment.bill_id) {
          for (let i = 0; i < allCustomerBills.length; i++) {
            let earlierUnpaidSum = 0;
            for (let j = 0; j < i; j++) {
              earlierUnpaidSum += Math.max(0, Number(allCustomerBills[j].net_payable || 0) - Number(allCustomerBills[j].paid_amount || 0));
            }
            await db.prepare('UPDATE bills SET previous_due = ? WHERE id = ?').run(parseFloat(earlierUnpaidSum.toFixed(2)), allCustomerBills[i].id);
          }
          currentPending = parseFloat(allCustomerBills.reduce((s, b) => s + Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0)), 0).toFixed(2));
        } else {
          currentPending = Math.max(0, parseFloat((currentPending - diff).toFixed(2)));
        }
      }

      await db.prepare(`
        UPDATE customers 
        SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(currentAdvance, currentPending, customer.id);
    }

    // Update payment record
    await db.prepare(`
      UPDATE payments 
      SET amount = ?, payment_date = ?, payment_method = ?, reference_number = ?, notes = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      newAmount,
      paymentDate || payment.payment_date,
      paymentMethod || payment.payment_method,
      referenceNumber !== undefined ? referenceNumber : payment.reference_number,
      notes !== undefined ? notes : payment.notes,
      paymentId
    );

    // Update corresponding ledger entry
    const ledgerRef = `PAY-${paymentId}`;
    const ledgerRow = await db.prepare(`
      SELECT id FROM customer_ledger 
      WHERE customer_id = ? AND reference_id = ?
      LIMIT 1
    `).get(customer.id, ledgerRef);

    if (ledgerRow) {
      await db.prepare(`
        UPDATE customer_ledger 
        SET transaction_date = ?, credit = ?, advance_balance_after = ?, pending_balance_after = ?,
            description = ?, created_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        paymentDate || payment.payment_date,
        newAmount,
        currentAdvance,
        currentPending,
        `Payment corrected via ${paymentMethod || payment.payment_method} (Receipt: ${payment.receipt_number}, Ref: ${referenceNumber || 'N/A'})`,
        ledgerRow.id
      );
    }

    return await db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  });
}

/**
 * Soft-deletes / voids an existing payment transaction and reverts bill & customer balances atomically.
 * The payment record is marked as deleted but NOT physically removed so it can be restored.
 */
async function deletePaymentTransaction(paymentId, agentId = null) {
  return await db.runInTransaction(async () => {
    const payment = await db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!payment) {
      throw new Error('Payment not found');
    }
    if (Number(payment.is_deleted) === 1) {
      return { success: true, message: `Payment ${payment.receipt_number} already voided`, paymentId: payment.id };
    }

    const customerSql = db.isPostgres
      ? 'SELECT * FROM customers WHERE id = ? FOR UPDATE'
      : 'SELECT * FROM customers WHERE id = ?';
    const customer = await db.prepare(customerSql).get(payment.customer_id);
    if (customer) {
      const pAmt = parseFloat(payment.amount) || 0;
      let currentAdvance = Number(customer.advance_balance || 0);
      let revertedFromBills = 0;

      // 1. Revert linked bill's paid_amount and status
      if (payment.bill_id) {
        const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(payment.bill_id);
        if (bill && bill.status !== 'CANCELLED') {
          const prevPaid = Number(bill.paid_amount || 0);
          const revertAmt = Math.min(prevPaid, pAmt);
          const newPaid = Math.max(0, parseFloat((prevPaid - revertAmt).toFixed(2)));
          let newStatus = 'PENDING';
          if (newPaid >= Number(bill.net_payable || 0)) {
            newStatus = 'PAID';
          } else if (newPaid > 0) {
            newStatus = 'PARTIALLY_PAID';
          }
          await db.prepare(`
            UPDATE bills
            SET paid_amount = ?, status = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(newPaid, newStatus, bill.id);
          revertedFromBills += revertAmt;
        }
      } else if (payment.payment_type === 'POSTPAID_BILL_PAYMENT') {
        // Fallback: if payment had no bill_id, try matching by receipt/bill number note or revert most recent settled bills
        const paidBills = await db.prepare(`
          SELECT * FROM bills
          WHERE customer_id = ? AND status != 'CANCELLED' AND COALESCE(paid_amount, 0) > 0
          ORDER BY bill_date DESC, id DESC
        `).all(customer.id);

        let toRevert = pAmt;
        // Prefer bills explicitly referenced in notes
        const prioritized = [
          ...paidBills.filter(b => b.bill_number && doesNoteMatchBillNumber(payment.notes, b.bill_number)),
          ...paidBills.filter(b => !(b.bill_number && doesNoteMatchBillNumber(payment.notes, b.bill_number)))
        ];
        for (const b of prioritized) {
          if (toRevert <= 0) break;
          const prevPaid = Number(b.paid_amount || 0);
          const revertAmt = Math.min(prevPaid, toRevert);
          if (revertAmt <= 0) continue;
          const newPaid = Math.max(0, parseFloat((prevPaid - revertAmt).toFixed(2)));
          const newStatus = newPaid >= Number(b.net_payable || 0) ? 'PAID' : (newPaid > 0 ? 'PARTIALLY_PAID' : 'PENDING');
          await db.prepare(`
            UPDATE bills
            SET paid_amount = ?, status = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(newPaid, newStatus, b.id);
          toRevert = parseFloat((toRevert - revertAmt).toFixed(2));
          revertedFromBills += revertAmt;
        }
      }

      // 2. If ADVANCE_PAYMENT, subtract whatever was not applied to a bill from advance_balance
      if (payment.payment_type === 'ADVANCE_PAYMENT') {
        const advDelta = Math.max(0, parseFloat((pAmt - revertedFromBills).toFixed(2)));
        currentAdvance = Math.max(0, parseFloat((currentAdvance - advDelta).toFixed(2)));
      }

      // 3. Synchronize subsequent bills' previous_due and recompute exact pending_balance from bills
      const allCustomerBills = await db.prepare(`
        SELECT id, bill_date, net_payable, paid_amount
        FROM bills
        WHERE customer_id = ? AND status != 'CANCELLED'
        ORDER BY bill_date ASC, id ASC
      `).all(customer.id);

      for (let i = 0; i < allCustomerBills.length; i++) {
        let earlierUnpaidSum = 0;
        for (let j = 0; j < i; j++) {
          earlierUnpaidSum += Math.max(0, Number(allCustomerBills[j].net_payable || 0) - Number(allCustomerBills[j].paid_amount || 0));
        }
        await db.prepare('UPDATE bills SET previous_due = ? WHERE id = ?').run(parseFloat(earlierUnpaidSum.toFixed(2)), allCustomerBills[i].id);
      }

      let totalPendingNow = 0;
      for (const b of allCustomerBills) {
        totalPendingNow += Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0));
      }
      if (allCustomerBills.length === 0 && payment.payment_type === 'POSTPAID_BILL_PAYMENT') {
        totalPendingNow = parseFloat((Number(customer.pending_balance || 0) + pAmt).toFixed(2));
      }
      totalPendingNow = parseFloat(totalPendingNow.toFixed(2));

      await db.prepare(`
        UPDATE customers 
        SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(currentAdvance, totalPendingNow, customer.id);

      // Remove ledger entry for this payment
      await db.prepare(`
        DELETE FROM customer_ledger 
        WHERE customer_id = ? AND reference_id = ?
      `).run(customer.id, `PAY-${paymentId}`);
    }

    // Soft-delete: mark payment as deleted but keep the record for potential undo
    await db.prepare(`
      UPDATE payments SET is_deleted = 1, deleted_at = datetime('now', 'localtime') WHERE id = ?
    `).run(paymentId);

    return { success: true, message: `Payment ${payment.receipt_number} voided successfully`, paymentId };
  });
}

/**
 * Restores a previously soft-deleted payment and re-applies bill & customer balance changes atomically.
 */
async function restorePaymentTransaction(paymentId) {
  return await db.runInTransaction(async () => {
    const payment = await db.prepare('SELECT * FROM payments WHERE id = ? AND is_deleted = 1').get(paymentId);
    if (!payment) {
      throw new Error('Payment not found or not deleted');
    }

    const customerSql = db.isPostgres
      ? 'SELECT * FROM customers WHERE id = ? FOR UPDATE'
      : 'SELECT * FROM customers WHERE id = ?';
    const customer = await db.prepare(customerSql).get(payment.customer_id);
    if (customer) {
      const pAmt = parseFloat(payment.amount) || 0;
      let remaining = pAmt;
      let currentAdvance = Number(customer.advance_balance || 0);

      // Restore linked bill first
      if (payment.bill_id) {
        const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(payment.bill_id);
        if (bill && bill.status !== 'CANCELLED') {
          const unpaid = Math.max(0, Number(bill.net_payable || 0) - Number(bill.paid_amount || 0));
          const settleAmt = Math.min(unpaid, remaining);
          const newPaid = parseFloat((Number(bill.paid_amount || 0) + settleAmt).toFixed(2));
          const newStatus = newPaid >= Number(bill.net_payable || 0) ? 'PAID' : (newPaid > 0 ? 'PARTIALLY_PAID' : 'PENDING');
          await db.prepare(`
            UPDATE bills SET paid_amount = ?, status = ?, updated_at = datetime('now', 'localtime') WHERE id = ?
          `).run(newPaid, newStatus, bill.id);
          remaining = parseFloat((remaining - settleAmt).toFixed(2));
        }
      }

      if (remaining > 0 && payment.payment_type === 'ADVANCE_PAYMENT') {
        currentAdvance = parseFloat((currentAdvance + remaining).toFixed(2));
      }

      const allCustomerBills = await db.prepare(`
        SELECT id, bill_date, net_payable, paid_amount
        FROM bills WHERE customer_id = ? AND status != 'CANCELLED'
        ORDER BY bill_date ASC, id ASC
      `).all(customer.id);

      for (let i = 0; i < allCustomerBills.length; i++) {
        let earlierUnpaidSum = 0;
        for (let j = 0; j < i; j++) {
          earlierUnpaidSum += Math.max(0, Number(allCustomerBills[j].net_payable || 0) - Number(allCustomerBills[j].paid_amount || 0));
        }
        await db.prepare('UPDATE bills SET previous_due = ? WHERE id = ?').run(parseFloat(earlierUnpaidSum.toFixed(2)), allCustomerBills[i].id);
      }

      let currentPending = allCustomerBills.reduce((s, b) => s + Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0)), 0);
      if (allCustomerBills.length === 0 && payment.payment_type !== 'ADVANCE_PAYMENT') {
        currentPending = Math.max(0, Number(customer.pending_balance || 0) - pAmt);
      }
      currentPending = parseFloat(currentPending.toFixed(2));

      await db.prepare(`
        UPDATE customers 
        SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(currentAdvance, currentPending, customer.id);

      // Re-insert ledger entry
      await db.prepare(`
        INSERT INTO customer_ledger (
          customer_id, transaction_date, transaction_type, reference_id,
          debit, credit, advance_balance_after, pending_balance_after, description, created_at
        ) VALUES (?, ?, 'PAYMENT_RECEIVED', ?, 0, ?, ?, ?, ?, datetime('now', 'localtime'))
      `).run(
        customer.id,
        payment.payment_date,
        `PAY-${paymentId}`,
        pAmt,
        currentAdvance,
        currentPending,
        `Payment restored: ${payment.receipt_number} via ${payment.payment_method}`
      );
    }

    // Restore payment record
    await db.prepare(`
      UPDATE payments SET is_deleted = 0, deleted_at = NULL WHERE id = ?
    `).run(paymentId);

    return { success: true, message: `Payment ${payment.receipt_number} restored successfully` };
  });
}

/**
 * Permanently hard-deletes a soft-deleted payment record (called after undo window expires).
 */
async function permanentlyDeletePayment(paymentId) {
  await db.prepare('DELETE FROM payments WHERE id = ? AND is_deleted = 1').run(paymentId);
  return { success: true };
}

/**
 * Universally reconciles all customer balances across the database to ground truth.
 * - pending_balance = SUM(max(0, net_payable - paid_amount)) for all non-cancelled bills.
 * - COUPON customers: advance_balance = 0, pending_balance = 0.
 * - POSTPAID/WEEKLY/DAILY customers: advance_balance = 0, pending_balance = sum of unpaid bills.
 * - PREPAID customers: advance_balance = recorded advance payment, pending_balance = sum of unpaid bills.
 */
async function reconcileAllCustomerBalances() {
  const custs = await db.prepare('SELECT * FROM customers ORDER BY id ASC').all();
  const pmts = await db.prepare('SELECT * FROM payments WHERE (is_deleted = 0 OR is_deleted IS NULL) ORDER BY id ASC').all();
  const bills = await db.prepare("SELECT * FROM bills WHERE status != 'CANCELLED' ORDER BY id ASC").all();
  const ledger = await db.prepare("SELECT * FROM customer_ledger ORDER BY customer_id ASC, id ASC").all();

  const pmtsByCust = {};
  for (const p of pmts || []) {
    if (!pmtsByCust[p.customer_id]) pmtsByCust[p.customer_id] = [];
    pmtsByCust[p.customer_id].push(p);
  }

  const billsByCust = {};
  for (const b of bills || []) {
    if (!billsByCust[b.customer_id]) billsByCust[b.customer_id] = [];
    billsByCust[b.customer_id].push(b);
  }

  const ledgerByCust = {};
  for (const l of ledger || []) {
    if (!ledgerByCust[l.customer_id]) ledgerByCust[l.customer_id] = [];
    ledgerByCust[l.customer_id].push(l);
  }

  let updatedCount = 0;
  for (const c of custs || []) {
    const cPmts = pmtsByCust[c.id] || [];
    const cBills = billsByCust[c.id] || [];
    const cLedger = ledgerByCust[c.id] || [];

    let correctAdv = 0;
    let correctPend = 0;

    let unpaidBillsSum = 0;
    for (const b of cBills) {
      const net = Number(b.net_payable || 0);
      const paid = Number(b.paid_amount || 0);
      if (net > paid) {
        unpaidBillsSum += (net - paid);
      }
    }
    unpaidBillsSum = parseFloat(unpaidBillsSum.toFixed(2));
    correctPend = unpaidBillsSum;

    if (c.billing_type === 'COUPON') {
      correctAdv = 0;
    } else if (c.billing_type === 'POSTPAID' || c.billing_type === 'WEEKLY' || c.billing_type === 'DAILY') {
      let advanceDeposit = 0;
      for (const p of cPmts) {
        if (p.payment_type === 'ADVANCE_PAYMENT' && !p.bill_id && !p.notes?.toLowerCase().includes('settling bill') && !p.notes?.toLowerCase().includes('coupon book')) {
          advanceDeposit += Number(p.amount);
        }
      }
      correctAdv = advanceDeposit;
    } else {
      // PREPAID: compute net ground truth across all valid payments, opening advance, and non-cancelled bills
      const validPmts = cPmts.filter(p => !(p.notes || '').toLowerCase().includes('coupon book'));

      let initAdv = 0;
      const initL = cLedger.find(l => l.reference_id === 'INIT');
      if (initL) {
        initAdv = Number(initL.credit || initL.advance_balance_after || 0);
      } else if (c.id >= 419 && c.id <= 650 && validPmts.length === 0 && Number(c.advance_balance) === 500) {
        initAdv = 500;
      }

      const timeline = computePeriodBalance(cBills, validPmts, initAdv);
      correctAdv = timeline.surplusAdvance;
      correctPend = timeline.remainingUnpaidDues;
    }

    correctAdv = parseFloat(correctAdv.toFixed(2));
    correctPend = parseFloat(correctPend.toFixed(2));

    const oldAdv = Number(c.advance_balance || 0);
    const oldPend = Number(c.pending_balance || 0);

    if (oldAdv !== correctAdv || oldPend !== correctPend) {
      await db.prepare(`
        UPDATE customers
        SET advance_balance = ?, pending_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(correctAdv, correctPend, c.id);
      updatedCount++;
    }
  }

  return { success: true, updatedCount };
}

module.exports = {
  getDaysInMonth,
  generateBillNumber,
  generateWeeklyBillNumber,
  insertBillWithConflictHandling,
  generateAdvanceBillForPrepaidCustomer,
  generatePostpaidBill,
  generateDeliveredMilkBill,
  generateWeeklyBillForCustomer,
  generateWeeklyBillsForPeriod,
  generateBillForCustomer,
  calculateAdvanceProjectionForMonth,
  runMonthlyBillGeneration,
  recalculateSingleBill,
  calculateCustomerPendingDues,
  reconcileCustomerPastMonths,
  recordPaymentTransaction,
  updatePaymentTransaction,
  deletePaymentTransaction,
  restorePaymentTransaction,
  permanentlyDeletePayment,
  parseCustomDays,
  formatCustomDaysSummary,
  mergePendingBillsForCustomer,
  syncCustomerBillingAfterSubscriptionChange,
  reconcileAllCustomerBalances,
  extractProductIdsFromBill,
  syncCustomerTotalPendingBalance,
  isMergedMultiMonthBill,
  billCoversMonth,
  findPrimaryBillForMonth,
  getPreviousMonthExtraSummary
};

