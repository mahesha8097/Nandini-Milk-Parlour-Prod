const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { requireAdmin } = require('../middleware/auth');

// Get bills (Admin only - filtered by month, customer_id, status, billing_type)
router.get('/', requireAdmin, async (req, res) => {
  try {
    const { month, customer_id, status, billing_type } = req.query;

    const agentId = req.agentId || 1;
    let query = `
      SELECT b.*, c.name as customer_name, c.phone as customer_phone,
             c.address as customer_address, c.flat_no as customer_flat_no, c.customer_category, c.route,
             c.advance_balance as customer_advance_balance, c.pending_balance as customer_pending_balance,
             c.coupon_balance as customer_coupon_balance, c.billing_type as customer_billing_type
      FROM bills b
      JOIN customers c ON b.customer_id = c.id
      WHERE (b.agent_id = ? OR c.agent_id = ?)
    `;
    const params = [agentId, agentId];

    if (month) {
      query += ` AND b.billing_month = ?`;
      params.push(month);
    }

    if (customer_id) {
      query += ` AND b.customer_id = ?`;
      params.push(customer_id);
    }

    if (status) {
      query += ` AND b.status = ?`;
      params.push(status);
    }

    if (billing_type) {
      query += ` AND b.billing_type = ?`;
      params.push(billing_type);
    }

    query += ` ORDER BY b.billing_month DESC, b.id DESC`;

    const bills = await db.prepare(query).all(...params);
    res.json(bills);
  } catch (err) {
    console.error('Fetch bills error:', err);
    res.status(500).json({ error: 'Failed to fetch bills' });
  }
});

// Advance Monthly Bill Calculation Preview (Admin only - pre-calculates without saving)
router.get('/advance-preview', requireAdmin, async (req, res) => {
  try {
    const { month } = req.query;
    const targetMonth = month || new Date().toISOString().slice(0, 7);
    const { calculateAdvanceProjectionForMonth } = require('../services/billingService');
    const result = await calculateAdvanceProjectionForMonth(targetMonth, req.agentId || 1);
    res.json(result);
  } catch (err) {
    console.error('Advance preview error:', err);
    res.status(500).json({ error: err.message || 'Failed to calculate advance preview' });
  }
});

// Generate advance monthly bills for all PREPAID customers in one shot (Admin only)
router.post('/generate-advance-monthly', requireAdmin, async (req, res) => {
  try {
    const { month, forceRegenerate, prepaidOnly } = req.body;
    const targetMonth = month || new Date().toISOString().slice(0, 7);
    const { runMonthlyBillGeneration } = require('../services/billingService');
    const result = await runMonthlyBillGeneration(targetMonth, {
      forceRegenerate: Boolean(forceRegenerate),
      billingBasis: 'SUBSCRIPTION',
      prepaidOnly: prepaidOnly !== undefined ? Boolean(prepaidOnly) : true,
      agentId: req.agentId || 1
    });

    // Automatic complete Excel report generation (non-blocking)
    try {
      const completeExcelService = require('../services/completeMonthlyBillingExcelService');
      completeExcelService.generateAndSaveMonthlyReport(targetMonth, {
        agentId: req.agentId || 1,
        triggerType: 'BILLING_COMPLETION',
        userId: req.user?.id || null
      }).catch(e => console.warn('[Excel Hook] Background generation note:', e.message));
    } catch (excelErr) {
      console.warn('[Excel Hook] Non-blocking report trigger note:', excelErr.message);
    }

    res.json({
      message: `Prepaid advance bills for ${targetMonth}: ${result.prepaidBillsGenerated} generated, ${result.existingPreserved || 0} already existed, ${result.skipped} skipped (no active subscription).`,
      summary: result
    });
  } catch (err) {
    console.error('Generate advance monthly bills error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate advance monthly bills' });
  }
});

// Save Monthly Advance Bill & Delivery Schedule (Admin only - custom calendar days & off-days)
router.post('/save-advance-schedule', requireAdmin, async (req, res) => {
  try {
    const {
      bill_id,
      billing_type,
      customer_id,
      billing_month,
      selected_days,
      off_days,
      items,
      gross_amount,
      product_subtotal,
      delivery_charges_total,
      advance_adjusted,
      net_payable,
      previous_due,
      notes
    } = req.body;

    if (!customer_id || !billing_month) {
      return res.status(400).json({ error: 'Customer ID and billing month are required' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const [yearStr, monthStr] = billing_month.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    const daysInMonth = new Date(year, month, 0).getDate();
    const pad = (n) => String(n).padStart(2, '0');

    const scheduledCount = Array.isArray(selected_days) ? selected_days.length : daysInMonth;
    let finalGross = parseFloat(Number(gross_amount || 0).toFixed(2));
    let finalProdSubtotal = parseFloat(Number(product_subtotal || 0).toFixed(2));
    let finalDelCharges = parseFloat(Number(delivery_charges_total || 0).toFixed(2));
    let finalAdvAdj = parseFloat(Number(advance_adjusted || 0).toFixed(2));
    let finalNet = parseFloat(Number(net_payable !== undefined ? net_payable : (finalGross - finalAdvAdj)).toFixed(2));

    const requestedBillId = bill_id ? parseInt(bill_id, 10) : null;
    let existingBill = null;
    if (requestedBillId) {
      existingBill = await db.prepare(`
        SELECT * FROM bills
        WHERE id = ? AND customer_id = ? AND status != 'CANCELLED'
      `).get(requestedBillId, customer.id);
    } else if (billing_type !== 'PREPAID_ADDON') {
      existingBill = await db.prepare(`
        SELECT * FROM bills
        WHERE customer_id = ? AND billing_month = ? AND billing_type != 'PREPAID_ADDON' AND status != 'CANCELLED'
        ORDER BY id DESC LIMIT 1
      `).get(customer.id, billing_month);
    }

    const isAddon = billing_type === 'PREPAID_ADDON' || existingBill?.billing_type === 'PREPAID_ADDON';
    const customerBillingType = isAddon ? 'PREPAID_ADDON' : (customer.billing_type || 'PREPAID');

    const { getLocalDateString } = require('../utils/dateUtils');
    const todayStr = getLocalDateString();
    const monthStartStr = `${billing_month}-01`;
    const monthEndStr = `${billing_month}-${pad(daysInMonth)}`;
    const billDate = existingBill?.bill_date
      || (isAddon ? ((todayStr >= monthStartStr && todayStr <= monthEndStr) ? todayStr : monthStartStr) : monthStartStr);
    const dueDate = existingBill?.due_date || (isAddon ? billDate : `${billing_month}-05`);

    const finalPrevDue = previous_due !== undefined
      ? parseFloat(Number(previous_due).toFixed(2))
      : (existingBill && existingBill.previous_due !== undefined && Number(existingBill.previous_due) > 0
        ? parseFloat(Number(existingBill.previous_due).toFixed(2))
        : Math.max(0, parseFloat((Number(customer.pending_balance || 0) - (existingBill ? Number(existingBill.net_payable || 0) : 0)).toFixed(2))));

    let itemsArray = Array.isArray(items) && items.length > 0 ? [...items] : [];
    if (itemsArray.length === 0) {
      itemsArray = [{
        customer_id: customer.id,
        billing_month,
        gross_amount: finalGross,
        product_subtotal: finalProdSubtotal,
        delivery_charges_total: finalDelCharges
      }];
    }
    itemsArray = itemsArray.map(it => {
      const pName = it.product_name || it.product_name_snapshot || it.productName || it.name || 'Milk';
      const uPrice = Number(it.unit_price ?? it.unitPrice ?? it.selling_price ?? it.sellingPrice ?? it.price ?? 0);
      const itemSelectedDays = Array.isArray(it.selected_days)
        ? it.selected_days
        : (Array.isArray(it.selectedDays) ? it.selectedDays : (Array.isArray(selected_days) ? selected_days : []));
      const selectedSet = new Set(itemSelectedDays.map(Number));
      const derivedOffDays = [];
      for (let d = 1; d <= daysInMonth; d++) {
        if (!selectedSet.has(d)) derivedOffDays.push(d);
      }
      const itemOffDays = Array.isArray(it.off_days)
        ? it.off_days
        : (Array.isArray(it.offDays)
          ? it.offDays
          : (itemSelectedDays.length > 0 ? derivedOffDays : (Array.isArray(off_days) ? off_days : [])));
      const daysCount = Number(it.days_active_in_month || it.scheduled_days_count || it.itemDays || it.days || itemSelectedDays.length || scheduledCount);
      const perDayQty = Number(it.quantity_per_day || it.quantity || 1);
      const tQty = Number(it.total_quantity || it.totalQty || (perDayQty * daysCount) || 1);
      const vLabel = it.variant_label || it.variant_snapshot || it.variantLabel || 'Pkt';
      const subtotal = Number(it.product_subtotal ?? it.milkSubtotal ?? (uPrice * tQty)) || 0;
      const delCharge = Number(it.delivery_charges_total ?? it.deliveryChargeTotal ?? 0) || 0;
      const lTotal = Number(it.total_line_amount ?? it.lineTotal ?? (subtotal + delCharge)) || 0;
      const dChargeType = it.delivery_charge_type || it.deliveryChargeType || 'MILK_RULE';
      const fDelCharge = Number(it.fixed_delivery_charge ?? it.fixedDeliveryCharge ?? 0) || 0;
      const uVol = Number(it.unit_volume_litres ?? it.unitVolumeLitres) || 0.5;

      return {
        ...it,
        product_id: it.product_id || it.productId,
        productId: it.productId || it.product_id,
        product_name: pName,
        productName: pName,
        unit_price: uPrice,
        unitPrice: uPrice,
        variant_label: vLabel,
        variantLabel: vLabel,
        unit_volume_litres: uVol,
        unitVolumeLitres: uVol,
        delivery_charge_type: dChargeType,
        deliveryChargeType: dChargeType,
        fixed_delivery_charge: fDelCharge,
        fixedDeliveryCharge: fDelCharge,
        days_active_in_month: daysCount,
        itemDays: daysCount,
        days: daysCount,
        quantity_per_day: perDayQty,
        quantity: perDayQty,
        total_quantity: tQty,
        totalQty: tQty,
        product_subtotal: subtotal,
        milkSubtotal: subtotal,
        delivery_charges_total: delCharge,
        deliveryChargeTotal: delCharge,
        total_line_amount: lTotal,
        lineTotal: lTotal,
        selected_days: itemSelectedDays,
        off_days: itemOffDays,
        scheduled_days_count: itemSelectedDays.length || daysCount || scheduledCount
      };
    });

    // Authoritative server-side enforcement for CUSTOM discounted and BULK_HOTEL delivery charges
    if (
      (customer.delivery_charge_type === 'CUSTOM' || customer.customer_category === 'BULK_HOTEL') &&
      Array.isArray(req.body.items) && req.body.items.length > 0
    ) {
      const { calculateDeliveryChargesForCustomerDay } = require('../services/deliveryChargeService');
      const prodIds = [...new Set(itemsArray.map(it => Number(it.product_id || it.productId)).filter(Boolean))];
      const prodMetaMap = new Map();
      if (prodIds.length > 0) {
        const placeholders = prodIds.map(() => '?').join(',');
        const prodRows = await db.prepare(`
          SELECT id, name, category, variant_label, unit_volume_litres, delivery_charge_type, fixed_delivery_charge
          FROM products WHERE id IN (${placeholders})
        `).all(...prodIds);
        for (const p of (prodRows || [])) {
          prodMetaMap.set(Number(p.id), p);
        }
      }

      const perItemChargeTotals = itemsArray.map(() => 0);
      const perItemProdTotals = itemsArray.map(() => 0);

      for (let d = 1; d <= daysInMonth; d++) {
        const dayInputs = [];
        itemsArray.forEach((it, idx) => {
          const dayQtyRaw = (it.dayQuantities && it.dayQuantities[d] !== undefined)
            ? Number(it.dayQuantities[d])
            : ((it.selected_days || []).map(Number).includes(d) ? Number(it.quantity_per_day || it.quantity || 0) : 0);
          const qty = Math.max(0, isNaN(dayQtyRaw) ? 0 : dayQtyRaw);
          if (qty <= 0) return;

          const pMeta = prodMetaMap.get(Number(it.product_id || it.productId));
          const unitVol = Number(pMeta?.unit_volume_litres ?? it.unit_volume_litres) || 0.5;
          const delType = pMeta?.delivery_charge_type || it.delivery_charge_type || 'MILK_RULE';
          const fixedDel = Number(pMeta?.fixed_delivery_charge ?? it.fixed_delivery_charge) || 0;

          dayInputs.push({
            _idx: idx,
            productId: Number(it.product_id || it.productId) || (idx + 1),
            productName: pMeta?.name || it.product_name,
            category: pMeta?.category || it.category || 'Milk',
            variantLabel: pMeta?.variant_label || it.variant_label,
            unitVolumeLitres: unitVol,
            quantity: qty,
            deliveryChargeType: delType,
            fixedDeliveryCharge: fixedDel
          });
          perItemProdTotals[idx] += (Number(it.unit_price || 0) * qty);
        });

        if (dayInputs.length === 0) continue;

        const dayCalc = calculateDeliveryChargesForCustomerDay(customer, dayInputs, customer.billing_type);
        if (dayCalc.validationError) {
          return res.status(400).json({ error: dayCalc.validationError });
        }

        dayCalc.forEach((resItem) => {
          perItemChargeTotals[resItem._idx] += Number(resItem.deliveryCharge || 0);
        });
      }

      let recomputedProdSubtotal = 0;
      let recomputedDelTotal = 0;
      itemsArray = itemsArray.map((it, idx) => {
        const hasPerDayQtys = Array.isArray(it.selected_days) && it.selected_days.length > 0;
        const itemSub = parseFloat((hasPerDayQtys ? perItemProdTotals[idx] : Number(it.product_subtotal || 0)).toFixed(2));
        const itemDel = parseFloat((customer.customer_category === 'BULK_HOTEL' ? 0 : perItemChargeTotals[idx]).toFixed(2));
        const itemTotal = parseFloat((itemSub + itemDel).toFixed(2));
        recomputedProdSubtotal += itemSub;
        recomputedDelTotal += itemDel;
        return {
          ...it,
          product_subtotal: itemSub,
          milkSubtotal: itemSub,
          delivery_charges_total: itemDel,
          deliveryChargeTotal: itemDel,
          total_line_amount: itemTotal,
          lineTotal: itemTotal
        };
      });

      finalProdSubtotal = parseFloat(recomputedProdSubtotal.toFixed(2));
      finalDelCharges = parseFloat(recomputedDelTotal.toFixed(2));
      finalGross = parseFloat((finalProdSubtotal + finalDelCharges).toFixed(2));
      finalAdvAdj = parseFloat(Math.min(Math.max(0, finalAdvAdj), finalGross).toFixed(2));
      finalNet = parseFloat(Math.max(0, finalGross - finalAdvAdj).toFixed(2));
    }

    const existingPaid = existingBill ? Number(existingBill.paid_amount || 0) : 0;
    const remainingBillUnpaid = Math.max(0, parseFloat((finalNet - existingPaid).toFixed(2)));

    let billStatus = 'PENDING';
    if (remainingBillUnpaid === 0) {
      billStatus = existingPaid > 0 ? 'PAID' : (finalAdvAdj > 0 ? 'ADVANCE_PAID' : 'PAID');
    } else if (finalAdvAdj > 0 || existingPaid > 0) {
      billStatus = 'PARTIALLY_PAID';
    } else {
      billStatus = 'PENDING';
    }

    const itemsJsonPayload = JSON.stringify(itemsArray);

    const billNotes = notes || `${isAddon ? 'Add-on Advance Bill' : (customerBillingType === 'PREPAID' ? 'Monthly Advance Bill' : 'Monthly Bill')} (${billing_month}, ${scheduledCount} active days, ${(off_days || []).length} off days)`;

    const billStartDate = `${billing_month}-01`;
    const billEndDate = `${billing_month}-${pad(daysInMonth)}`;

    let savedBillId = null;

    const monthStart = `${billing_month}-01`;
    const monthEnd = `${billing_month}-${pad(daysInMonth)}`;

    // Run schedule & balance persistence in a single atomic transaction with batched queries
    const { savedBill, freshCustomer } = await db.runInTransaction(async () => {
      if (existingBill) {
        await db.prepare(`
          UPDATE bills
          SET total_deliveries_count = ?,
              product_subtotal = ?,
              delivery_charges_total = ?,
              gross_amount = ?,
              previous_due = ?,
              advance_adjusted = ?,
              net_payable = ?,
              status = ?,
              items_json = ?,
              notes = ?,
              start_date = ?,
              end_date = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(
          scheduledCount,
          finalProdSubtotal,
          finalDelCharges,
          finalGross,
          finalPrevDue,
          finalAdvAdj,
          finalNet,
          billStatus,
          itemsJsonPayload,
          billNotes,
          billStartDate,
          billEndDate,
          existingBill.id
        );
        savedBillId = existingBill.id;

        const { syncCustomerTotalPendingBalance } = require('../services/billingService');
        await syncCustomerTotalPendingBalance(customer.id);

        // Reconcile customer's advance balance (wallet) if advance adjusted changed
        const oldAdv = parseFloat(existingBill.advance_adjusted) || 0;
        const advDiff = parseFloat((finalAdvAdj - oldAdv).toFixed(2));
        if (advDiff !== 0) {
          const freshCustAdv = await db.prepare('SELECT advance_balance FROM customers WHERE id = ?').get(customer.id);
          const curAdv = Number(freshCustAdv?.advance_balance || 0);
          const newAdv = Math.max(0, parseFloat((curAdv - advDiff).toFixed(2)));
          await db.prepare(`
            UPDATE customers
            SET advance_balance = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(newAdv, customer.id);
        }
      } else {
        const { generateBillNumber, insertBillWithConflictHandling, syncCustomerTotalPendingBalance } = require('../services/billingService');
        let parentBillNum = null;
        if (isAddon) {
          const primaryForParent = await db.prepare(`
            SELECT bill_number FROM bills
            WHERE customer_id = ? AND billing_month = ? AND billing_type IN ('PREPAID', 'POSTPAID') AND status != 'CANCELLED'
            ORDER BY id ASC LIMIT 1
          `).get(customer.id, billing_month);
          parentBillNum = primaryForParent?.bill_number || `NB-${billing_month.replace('-', '')}-${String(customer.id).padStart(4, '0')}`;
        }
        const billNumber = isAddon
          ? await generateBillNumber(billing_month, null, parentBillNum)
          : await generateBillNumber(billing_month, customer.id);

        // Conflict safeguard for primary bills only (PREPAID_ADDON allows multiple per month)
        const existingMatch = !isAddon ? await db.prepare(`
          SELECT id, advance_adjusted, status, paid_amount FROM bills
          WHERE customer_id = ? AND billing_month = ? AND billing_type = ? AND status != 'CANCELLED'
        `).get(customer.id, billing_month, customerBillingType) : null;

        if (existingMatch) {
          await db.prepare(`
            UPDATE bills
            SET total_deliveries_count = ?,
                product_subtotal = ?,
                delivery_charges_total = ?,
                gross_amount = ?,
                previous_due = ?,
                advance_adjusted = ?,
                net_payable = ?,
                status = ?,
                items_json = ?,
                notes = ?,
                start_date = ?,
                end_date = ?,
                lifecycle_stage = 'FINALIZED',
                updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            scheduledCount,
            finalProdSubtotal,
            finalDelCharges,
            finalGross,
            finalPrevDue,
            finalAdvAdj,
            finalNet,
            billStatus,
            itemsJsonPayload,
            billNotes,
            billStartDate,
            billEndDate,
            existingMatch.id
          );
          savedBillId = existingMatch.id;
        } else {
          const insertRes = await insertBillWithConflictHandling({
            initialBillNumber: billNumber,
            nextBillNumberFn: () => isAddon
              ? generateBillNumber(billing_month, null, parentBillNum)
              : generateBillNumber(billing_month),
            runInsert: (bn) => db.prepare(`
              INSERT INTO bills (
                bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
                total_deliveries_count, product_subtotal, delivery_charges_total, gross_amount,
                previous_due, advance_adjusted, net_payable, paid_amount, status, lifecycle_stage,
                items_json, notes, start_date, end_date, agent_id, created_at, updated_at
              ) VALUES (
                ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, 0, ?, 'FINALIZED',
                ?, ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
              )
            `).run(
              bn,
              customer.id,
              billing_month,
              customerBillingType,
              billDate,
              dueDate,
              scheduledCount,
              finalProdSubtotal,
              finalDelCharges,
              finalGross,
              finalPrevDue,
              finalAdvAdj,
              finalNet,
              billStatus,
              itemsJsonPayload,
              billNotes,
              billStartDate,
              billEndDate,
              customer.agent_id || req.agentId || 1
            ),
            findConflictBill: !isAddon ? () => db.prepare(`
              SELECT id, bill_number FROM bills
              WHERE customer_id = ? AND billing_month = ? AND billing_type = ?
              ORDER BY id DESC LIMIT 1
            `).get(customer.id, billing_month, customerBillingType) : null,
            updateConflictBill: !isAddon ? (fallbackId) => db.prepare(`
              UPDATE bills
              SET total_deliveries_count = ?,
                  product_subtotal = ?,
                  delivery_charges_total = ?,
                  gross_amount = ?,
                  previous_due = ?,
                  advance_adjusted = ?,
                  net_payable = ?,
                  status = ?,
                  items_json = ?,
                  notes = ?,
                  start_date = ?,
                  end_date = ?,
                  lifecycle_stage = 'FINALIZED',
                  updated_at = datetime('now', 'localtime')
              WHERE id = ?
            `).run(
              scheduledCount,
              finalProdSubtotal,
              finalDelCharges,
              finalGross,
              finalPrevDue,
              finalAdvAdj,
              finalNet,
              billStatus,
              itemsJsonPayload,
              billNotes,
              billStartDate,
              billEndDate,
              fallbackId
            ) : null
          });
          savedBillId = insertRes.billId;
        }

        await syncCustomerTotalPendingBalance(customer.id);

        if (finalAdvAdj > 0) {
          const freshCustAdv = await db.prepare('SELECT advance_balance FROM customers WHERE id = ?').get(customer.id);
          const curAdv = Number(freshCustAdv?.advance_balance || 0);
          const newAdv = Math.max(0, parseFloat((curAdv - finalAdvAdj).toFixed(2)));
          await db.prepare(`
            UPDATE customers
            SET advance_balance = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(newAdv, customer.id);
        }
      }

      // Pre-load subscriptions, already-delivered dates, and existing monthly requirements in 3 queries
      const subs = await db.prepare(`
        SELECT * FROM subscriptions WHERE customer_id = ? AND is_active = 1
      `).all(customer.id);

      const existingDeliveredRows = await db.prepare(`
        SELECT DISTINCT delivery_date, product_id FROM deliveries
        WHERE customer_id = ? AND status = 'DELIVERED' AND delivery_date >= ? AND delivery_date <= ?
      `).all(customer.id, monthStart, monthEnd);

      const existingMonthReqs = await db.prepare(`
        SELECT id, product_id, delivery_date, requirement_type, reason
        FROM daily_delivery_requirements
        WHERE customer_id = ? AND delivery_date >= ? AND delivery_date <= ?
      `).all(customer.id, monthStart, monthEnd);

      const subByProductId = new Map();
      subs.forEach(s => subByProductId.set(Number(s.product_id), s));

      const deliveredDatesSet = new Set();
      const deliveredKeySet = new Set();
      existingDeliveredRows.forEach(r => {
        deliveredDatesSet.add(r.delivery_date);
        deliveredKeySet.add(`${r.product_id}_${r.delivery_date}`);
      });

      const reqByProdDate = new Map();
      existingMonthReqs.forEach(r => {
        reqByProdDate.set(`${r.product_id}_${r.delivery_date}`, r);
      });

      const hasExplicitItems = Array.isArray(req.body.items) && req.body.items.length > 0;
      const productSchedules = [];
      if (hasExplicitItems) {
        itemsArray.forEach(it => {
          const pId = Number(it.product_id || it.productId);
          if (!pId) return;
          const matchingSub = subByProductId.get(pId);
          productSchedules.push({
            product_id: pId,
            quantity: Number(it.quantity_per_day || it.quantity || matchingSub?.quantity || 1),
            sub_id: matchingSub?.id || null,
            selectedDays: (it.selected_days || []).map(Number),
            offDays: (it.off_days || []).map(Number)
          });
        });
      } else {
        subs.forEach(s => {
          productSchedules.push({
            product_id: Number(s.product_id),
            quantity: s.quantity,
            sub_id: s.id,
            selectedDays: Array.isArray(selected_days) ? selected_days.map(Number) : [],
            offDays: Array.isArray(off_days) ? off_days.map(Number) : []
          });
        });
      }

      const staleReqIdsToDelete = [];
      const reqsToUpdate = [];
      const reqsToInsert = [];
      const deliveriesToSkipByProd = new Map();

      for (const sched of productSchedules) {
        for (const d of sched.selectedDays) {
          const dateStr = `${billing_month}-${pad(d)}`;
          const existingReq = reqByProdDate.get(`${sched.product_id}_${dateStr}`);
          if (
            existingReq &&
            existingReq.requirement_type === 'SKIP_DELIVERY' &&
            String(existingReq.reason || '').includes('Monthly Advance Calendar')
          ) {
            staleReqIdsToDelete.push(existingReq.id);
          }
        }

        const offDatesForProd = [];
        for (const d of sched.offDays) {
          const dateStr = `${billing_month}-${pad(d)}`;
          const key = `${sched.product_id}_${dateStr}`;
          const existingReq = reqByProdDate.get(key);

          if (deliveredKeySet.has(key)) {
            if (
              existingReq &&
              existingReq.requirement_type === 'SKIP_DELIVERY' &&
              String(existingReq.reason || '').includes('Monthly Advance Calendar')
            ) {
              staleReqIdsToDelete.push(existingReq.id);
            }
            continue;
          }

          if (existingReq) {
            reqsToUpdate.push({ id: existingReq.id, quantity: sched.quantity });
          } else {
            reqsToInsert.push({
              product_id: sched.product_id,
              sub_id: sched.sub_id,
              dateStr,
              quantity: sched.quantity
            });
          }
          offDatesForProd.push(dateStr);
        }
        if (offDatesForProd.length > 0) {
          deliveriesToSkipByProd.set(sched.product_id, offDatesForProd);
        }
      }

      // 1 batch DELETE for any stale calendar skips (0 queries when none exist!)
      if (staleReqIdsToDelete.length > 0) {
        const uniqueDeleteIds = [...new Set(staleReqIdsToDelete)];
        const delPlaceholders = uniqueDeleteIds.map(() => '?').join(',');
        await db.prepare(`DELETE FROM daily_delivery_requirements WHERE id IN (${delPlaceholders})`).run(...uniqueDeleteIds);
      }

      // Update any pre-existing requirements on off-days
      for (const upd of reqsToUpdate) {
        await db.prepare(`
          UPDATE daily_delivery_requirements
          SET requirement_type = 'SKIP_DELIVERY',
              normal_quantity = ?,
              required_quantity = 0,
              effective_quantity = 0,
              reason = 'No Milk Required (Monthly Advance Calendar)',
              status = 'ACTIVE',
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(upd.quantity, upd.id);
      }

      // Single multi-row INSERT for new calendar off-day requirements (0 queries when none!)
      if (reqsToInsert.length > 0) {
        const valueClauses = reqsToInsert.map(
          () => `(?, ?, ?, ?, 'SKIP_DELIVERY', ?, 0, 0, 0, 'No Milk Required (Monthly Advance Calendar)', 'ACTIVE', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))`
        ).join(', ');
        const flatParams = [];
        const createdByUser = req.user?.id || null;
        for (const r of reqsToInsert) {
          flatParams.push(customer.id, r.product_id, r.sub_id, r.dateStr, r.quantity, createdByUser);
        }
        await db.prepare(`
          INSERT INTO daily_delivery_requirements (
            customer_id, product_id, subscription_id, delivery_date, requirement_type,
            normal_quantity, required_quantity, additional_quantity, effective_quantity,
            reason, status, created_by, created_at, updated_at
          ) VALUES ${valueClauses}
        `).run(...flatParams);
      }

      // Batch UPDATE non-DELIVERED deliveries per product (1 query per product instead of per day)
      for (const [prodId, dateList] of deliveriesToSkipByProd.entries()) {
        const uniqueDates = [...new Set(dateList)];
        const dPlaceholders = uniqueDates.map(() => '?').join(',');
        await db.prepare(`
          UPDATE deliveries
          SET status = 'SKIPPED', total_product_amount = 0, delivery_charge_snapshot = 0, total_amount = 0,
              notes = 'No Milk Required (Monthly Advance Calendar)', updated_at = datetime('now', 'localtime')
          WHERE customer_id = ? AND product_id = ? AND delivery_date IN (${dPlaceholders})
            AND status != 'DELIVERED'
        `).run(customer.id, prodId, ...uniqueDates);
      }

      // Only manage whole-customer calendar vacations when ALL active subscriptions are covered by this bill
      const scheduledProductIds = new Set(productSchedules.map(ps => ps.product_id));
      const allActiveSubsAccountedFor = subs.every(s => scheduledProductIds.has(Number(s.product_id)));

      if (allActiveSubsAccountedFor && productSchedules.length > 0) {
        await db.prepare(`
          UPDATE customer_vacations
          SET status = 'CANCELLED', updated_at = datetime('now', 'localtime')
          WHERE customer_id = ? AND status = 'ACTIVE'
            AND start_date >= ? AND end_date <= ?
            AND reason LIKE '%Monthly Advance Calendar%'
        `).run(customer.id, monthStart, monthEnd);
      }

      // Only create global customer_vacations on days where EVERY active subscription is off and NO item was delivered
      if (off_days && Array.isArray(off_days) && off_days.length > 0 && allActiveSubsAccountedFor && productSchedules.length > 0) {
        const eligibleOffDays = [...new Set(off_days.map(Number))]
          .filter(d => {
            const dateStr = `${billing_month}-${pad(d)}`;
            if (deliveredDatesSet.has(dateStr)) return false;
            return productSchedules.every(ps => ps.offDays.includes(d));
          })
          .sort((a, b) => a - b);

        if (eligibleOffDays.length > 0) {
          const segments = [];
          let sStart = eligibleOffDays[0];
          let sEnd = eligibleOffDays[0];
          for (let i = 1; i < eligibleOffDays.length; i++) {
            if (eligibleOffDays[i] === sEnd + 1) {
              sEnd = eligibleOffDays[i];
            } else {
              segments.push({ start: sStart, end: sEnd });
              sStart = eligibleOffDays[i];
              sEnd = eligibleOffDays[i];
            }
          }
          segments.push({ start: sStart, end: sEnd });

          const vacClauses = segments.map(
            () => `(?, ?, ?, ?, 'No Milk Required (Monthly Advance Calendar)', 'ACTIVE', ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))`
          ).join(', ');
          const vacParams = [];
          for (const seg of segments) {
            const segStartDate = `${billing_month}-${pad(seg.start)}`;
            const segEndDate = `${billing_month}-${pad(seg.end)}`;
            const resumeDateObj = new Date(year, month - 1, seg.end + 1);
            const resumeDate = `${resumeDateObj.getFullYear()}-${pad(resumeDateObj.getMonth() + 1)}-${pad(resumeDateObj.getDate())}`;
            vacParams.push(customer.id, segStartDate, segEndDate, resumeDate, customer.agent_id || 1, req.user?.id || null);
          }
          await db.prepare(`
            INSERT INTO customer_vacations (
              customer_id, start_date, end_date, resume_date, reason, status,
              agent_id, created_by, created_at, updated_at
            ) VALUES ${vacClauses}
          `).run(...vacParams);
        }
      }

      const bRow = await db.prepare('SELECT * FROM bills WHERE id = ?').get(savedBillId);
      const cRow = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
      return { savedBill: bRow, freshCustomer: cRow };
    });

    res.json({
      success: true,
      message: `Advance bill and ${scheduledCount}-day schedule saved successfully for ${customer.name}`,
      bill: savedBill,
      customer: freshCustomer
    });
  } catch (err) {
    console.error('Save advance schedule error:', err);
    res.status(500).json({ error: err.message || 'Failed to save advance schedule and bill' });
  }
});

// Generate Weekly Bill (Admin only - accepts startDate, endDate, customer_id, forceRegenerate)
router.post('/generate-weekly', requireAdmin, async (req, res) => {
  try {
    const { startDate, endDate, customer_id, customerId, forceRegenerate, billingBasis } = req.body;
    if (!startDate || !endDate) {
      return res.status(400).json({ error: 'Start date and end date are required for weekly billing' });
    }

    const { generateWeeklyBillForCustomer, generateWeeklyBillsForPeriod } = require('../services/billingService');

    const targetCustomerId = customer_id || customerId;

    if (targetCustomerId) {
      const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(targetCustomerId);
      if (!customer) {
        return res.status(404).json({ error: 'Customer not found' });
      }

      const bill = await generateWeeklyBillForCustomer(customer, startDate, endDate, {
        forceRegenerate: Boolean(forceRegenerate),
        billingBasis: billingBasis || 'AUTO'
      });
      if (!bill) {
        return res.status(400).json({ error: `No active subscriptions or delivered records found for ${customer.name} between ${startDate} and ${endDate}` });
      }

      return res.json({
        message: `Weekly bill #${bill.bill_number} generated successfully for ${customer.name}`,
        bill
      });
    }

    // Generate for all weekly customers
    const result = await generateWeeklyBillsForPeriod(startDate, endDate, {
      forceRegenerate: Boolean(forceRegenerate),
      agentId: req.agentId || 1
    });

    res.json({
      message: `Weekly bills generated for period ${startDate} to ${endDate}`,
      summary: result
    });
  } catch (err) {
    console.error('Generate weekly bill error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate weekly bill' });
  }
});

// Merge multiple pending bills into a single consolidated payment invoice (Admin only)
router.post('/merge-pending', requireAdmin, async (req, res) => {
  try {
    const { customerId, customer_id, billIds } = req.body;
    const targetId = customerId || customer_id;
    if (!targetId) {
      return res.status(400).json({ error: 'Customer ID is required to merge pending bills' });
    }
    const { mergePendingBillsForCustomer } = require('../services/billingService');
    const result = await mergePendingBillsForCustomer(targetId, billIds);
    res.json(result);
  } catch (err) {
    console.error('Merge bills error:', err);
    res.status(500).json({ error: err.message || 'Failed to merge pending bills' });
  }
});

// Get single bill with invoice details and business profile (Admin only)
router.get('/:id', requireAdmin, async (req, res) => {
  try {
    const bill = await db.prepare(`
      SELECT b.*, c.name as customer_name, c.phone as customer_phone,
             c.address as customer_address, c.flat_no as customer_flat_no, c.customer_category, c.route,
             c.advance_balance as customer_advance_balance, c.pending_balance as customer_pending_balance,
             c.coupon_balance as customer_coupon_balance, c.billing_type as customer_billing_type
      FROM bills b
      JOIN customers c ON b.customer_id = c.id
      WHERE b.id = ?
    `).get(req.params.id);

    if (!bill) {
      return res.status(404).json({ error: 'Bill not found' });
    }

    const agentId = bill.agent_id || req.agentId || 1;
    let businessProfile = await db.prepare('SELECT * FROM business_profile WHERE agent_id = ?').get(agentId);
    if (!businessProfile) {
      businessProfile = await db.prepare('SELECT * FROM business_profile WHERE id = 1').get();
    }
    let parsedItems = [];
    try {
      parsedItems = JSON.parse(bill.items_json || '[]');
    } catch (e) {
      parsedItems = [];
    }

    // Normalize item fields across snake_case and camelCase
    parsedItems = parsedItems.map(it => {
      const pName = it.product_name || it.product_name_snapshot || it.productName || it.name || 'Milk';
      const uPrice = Number(it.unit_price ?? it.unitPrice ?? it.selling_price ?? it.sellingPrice ?? it.price ?? 0);
      const daysCount = Number(it.days_active_in_month || it.scheduled_days_count || it.itemDays || it.days || (it.selected_days || it.selectedDays || []).length || bill.total_deliveries_count || 1);
      const perDayQty = Number(it.quantity_per_day || it.quantity || 1);
      const tQty = Number(it.total_quantity || it.totalQty || (perDayQty * daysCount) || 1);
      const vLabel = it.variant_label || it.variant_snapshot || it.variantLabel || 'Pkt';
      const subtotal = Number(it.product_subtotal ?? it.milkSubtotal ?? (uPrice * tQty)) || 0;
      const delCharge = Number(it.delivery_charges_total ?? it.deliveryChargeTotal ?? 0) || 0;
      const lTotal = Number(it.total_line_amount ?? it.lineTotal ?? (subtotal + delCharge)) || 0;
      const dChargeType = it.delivery_charge_type || it.deliveryChargeType || 'MILK_RULE';
      const fDelCharge = Number(it.fixed_delivery_charge ?? it.fixedDeliveryCharge ?? 0) || 0;
      const uVol = Number(it.unit_volume_litres ?? it.unitVolumeLitres) || 0.5;

      return {
        ...it,
        product_id: it.product_id || it.productId,
        productId: it.productId || it.product_id,
        product_name: pName,
        productName: pName,
        unit_price: uPrice,
        unitPrice: uPrice,
        variant_label: vLabel,
        variantLabel: vLabel,
        unit_volume_litres: uVol,
        unitVolumeLitres: uVol,
        delivery_charge_type: dChargeType,
        deliveryChargeType: dChargeType,
        fixed_delivery_charge: fDelCharge,
        fixedDeliveryCharge: fDelCharge,
        days_active_in_month: daysCount,
        itemDays: daysCount,
        days: daysCount,
        quantity_per_day: perDayQty,
        quantity: perDayQty,
        total_quantity: tQty,
        totalQty: tQty,
        product_subtotal: subtotal,
        milkSubtotal: subtotal,
        delivery_charges_total: delCharge,
        deliveryChargeTotal: delCharge,
        total_line_amount: lTotal,
        lineTotal: lTotal
      };
    });

    try {
      const { getOrCreatePortalToken } = require('../services/portalTokenService');
      bill.portal_token = await getOrCreatePortalToken(bill.customer_id, req.user?.id || null);
    } catch (ptErr) { }

    let previousMonthExtras = null;
    if (
      (bill.billing_type === 'PREPAID' || bill.billing_type === 'PREPAID_ADDON') &&
      /^\d{4}-\d{2}$/.test(String(bill.billing_month || '').trim())
    ) {
      try {
        const { getPreviousMonthExtraSummary } = require('../services/billingService');
        previousMonthExtras = await getPreviousMonthExtraSummary(bill.customer_id, bill.billing_month);
      } catch (exErr) {
        console.warn('Previous month extras lookup note:', exErr.message);
      }
    }

    res.json({
      bill,
      items: parsedItems,
      businessProfile,
      previousMonthExtras
    });
  } catch (err) {
    console.error('Fetch bill error:', err);
    res.status(500).json({ error: 'Failed to fetch bill' });
  }
});

// Trigger automated monthly bill generation (Admin only)
router.post('/generate-monthly', requireAdmin, async (req, res) => {
  try {
    const { month, forceRegenerate, billingBasis } = req.body; // e.g. "2026-10", billingBasis: 'DELIVERIES' | 'SUBSCRIPTION' | 'AUTO'
    const targetMonth = month || new Date().toISOString().slice(0, 7);

    const { runMonthlyBillGeneration } = require('../services/billingService');
    const result = await runMonthlyBillGeneration(targetMonth, {
      forceRegenerate: Boolean(forceRegenerate),
      billingBasis: billingBasis || 'AUTO',
      agentId: req.agentId || 1
    });

    // Automatic complete Excel report generation (non-blocking)
    try {
      const completeExcelService = require('../services/completeMonthlyBillingExcelService');
      completeExcelService.generateAndSaveMonthlyReport(targetMonth, {
        agentId: req.agentId || 1,
        triggerType: 'BILLING_COMPLETION',
        userId: req.user?.id || null
      }).catch(e => console.warn('[Excel Hook] Background generation note:', e.message));
    } catch (excelErr) {
      console.warn('[Excel Hook] Non-blocking report trigger note:', excelErr.message);
    }

    res.json({
      message: `Monthly bill generation completed for ${targetMonth}`,
      summary: result
    });
  } catch (err) {
    console.error('Generate monthly bills error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate monthly bills' });
  }
});

// Generate bill for a single customer (Admin only)
router.post('/generate-single', requireAdmin, async (req, res) => {
  try {
    const { customer_id, month, forceRegenerate, billingBasis } = req.body;
    if (!customer_id) {
      return res.status(400).json({ error: 'Customer ID is required' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    if (customer.billing_type === 'COUPON') {
      return res.status(400).json({
        error: 'This customer is on the Coupon system. Payments are collected when coupon books are purchased; monthly bills are not generated for coupon customers.'
      });
    }

    let targetMonth = month || new Date().toISOString().slice(0, 7);
    const { generateBillForCustomer } = require('../services/billingService');

    let bill = await generateBillForCustomer(customer, targetMonth, {
      billingBasis: billingBasis || 'AUTO',
      forceRegenerate: Boolean(forceRegenerate)
    });

    // If no bill was generated and customer is PREPAID or requested SUBSCRIPTION basis,
    // automatically check if the customer has an active upcoming subscription (e.g. starting next month)
    if (!bill && (billingBasis === 'SUBSCRIPTION' || customer.billing_type === 'PREPAID')) {
      const activeSub = await db.prepare(`
        SELECT start_date FROM subscriptions
        WHERE customer_id = ? AND is_active = 1
        ORDER BY start_date ASC
        LIMIT 1
      `).get(customer.id);
      if (activeSub && activeSub.start_date) {
        const subMonth = activeSub.start_date.slice(0, 7);
        if (subMonth !== targetMonth) {
          bill = await generateBillForCustomer(customer, subMonth, {
            billingBasis: billingBasis || 'AUTO',
            forceRegenerate: Boolean(forceRegenerate)
          });
        }
      }
    }

    if (!bill) {
      return res.status(400).json({ error: 'No active subscriptions or delivered records found to generate bill' });
    }

    res.json(bill);
  } catch (err) {
    console.error('Single bill generation error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate bill' });
  }
});

// Recalculate / Regenerate an existing bill with latest subscriptions/deliveries (Admin only)
const handleBillRegenerate = async (req, res) => {
  try {
    const billId = req.params.id;
    const { billingBasis } = req.body || {};
    const { recalculateSingleBill } = require('../services/billingService');
    const updatedBill = await recalculateSingleBill(billId, billingBasis || 'AUTO');
    res.json({
      message: 'Bill successfully recalculated and updated against customer advance balance',
      bill: updatedBill
    });
  } catch (err) {
    console.error('Regenerate bill error:', err);
    res.status(500).json({ error: err.message || 'Failed to regenerate bill' });
  }
};
router.post('/:id/regenerate', requireAdmin, handleBillRegenerate);
router.put('/:id/regenerate', requireAdmin, handleBillRegenerate);

// Cancel a bill (Admin only)
router.post('/:id/cancel', requireAdmin, async (req, res) => {
  try {
    const billId = req.params.id;
    const { reason } = req.body;

    const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
    if (!bill) {
      return res.status(404).json({ error: 'Bill not found' });
    }

    if (bill.status === 'CANCELLED') {
      return res.status(400).json({ error: 'Bill is already cancelled' });
    }

    // Revert customer pending balance if applicable
    if (bill.net_payable > 0) {
      const unpaid = Math.max(0, bill.net_payable - bill.paid_amount);
      const freshCust = await db.prepare('SELECT pending_balance FROM customers WHERE id = ?').get(bill.customer_id);
      const curBal = Number(freshCust?.pending_balance || 0);
      const newBal = Math.max(0, parseFloat((curBal - unpaid).toFixed(2)));
      await db.prepare(`
        UPDATE customers
        SET pending_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(newBal, bill.customer_id);
    }

    await db.prepare(`
      UPDATE bills
      SET status = 'CANCELLED', notes = notes || ' [Cancelled: ' || ? || ']', updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(reason || 'Cancelled by Admin', billId);

    // Ledger log
    await db.prepare(`
      INSERT INTO customer_ledger (
        customer_id, transaction_date, transaction_type, reference_id, debit, credit,
        advance_balance_after, pending_balance_after, description, created_at
      )
      SELECT id, date('now', 'localtime'), 'ADJUSTMENT', ?, 0, 0, advance_balance, pending_balance, ?, datetime('now', 'localtime')
      FROM customers WHERE id = ?
    `).run(`CANCEL-${billId}`, `Cancelled Bill #${bill.bill_number}`, bill.customer_id);

    res.json({ message: 'Bill cancelled successfully' });
  } catch (err) {
    console.error('Cancel bill error:', err);
    res.status(500).json({ error: 'Failed to cancel bill' });
  }
});

// Edit / Modify Bill (Admin only)
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const billId = req.params.id;
    const { gross_amount, delivery_charges_total, product_subtotal, net_payable, notes, status, due_date } = req.body;

    const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
    if (!bill) {
      return res.status(404).json({ error: 'Bill not found' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const oldNet = parseFloat(bill.net_payable) || 0;
    const newNet = net_payable !== undefined ? parseFloat(net_payable) : oldNet;
    const netDiff = parseFloat((newNet - oldNet).toFixed(2));

    // If net payable changed and bill is unpaid or partially paid, adjust customer's pending_balance
    if (netDiff !== 0 && bill.status !== 'PAID' && bill.status !== 'ADVANCE_PAID') {
      const newPending = Math.max(0, parseFloat(((customer.pending_balance || 0) + netDiff).toFixed(2)));
      await db.prepare(`
        UPDATE customers 
        SET pending_balance = ?, updated_at = datetime('now', 'localtime') 
        WHERE id = ?
      `).run(newPending, customer.id);
    }

    await db.prepare(`
      UPDATE bills
      SET gross_amount = COALESCE(?, gross_amount),
          delivery_charges_total = COALESCE(?, delivery_charges_total),
          product_subtotal = COALESCE(?, product_subtotal),
          net_payable = COALESCE(?, net_payable),
          status = COALESCE(?, status),
          due_date = COALESCE(?, due_date),
          notes = COALESCE(?, notes),
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      gross_amount !== undefined ? parseFloat(gross_amount) : null,
      delivery_charges_total !== undefined ? parseFloat(delivery_charges_total) : null,
      product_subtotal !== undefined ? parseFloat(product_subtotal) : null,
      net_payable !== undefined ? parseFloat(net_payable) : null,
      status || null,
      due_date || null,
      notes !== undefined ? notes : null,
      billId
    );

    const updatedBill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
    res.json({
      message: 'Bill updated successfully',
      bill: updatedBill
    });
  } catch (err) {
    console.error('Update bill error:', err);
    res.status(400).json({ error: err.message || 'Failed to update bill' });
  }
});

// Delete / Remove Bill (Admin only)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const billId = req.params.id;
    const result = await db.runInTransaction(async () => {
      const bill = await db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
      if (!bill) {
        return { notFound: true };
      }

      // Protect historical payment-to-bill integrity: do not delete bills that have active recorded payments
      const linkedPayment = await db.prepare(`
        SELECT id, receipt_number, amount FROM payments
        WHERE bill_id = ? AND (is_deleted = 0 OR is_deleted IS NULL)
        LIMIT 1
      `).get(billId);
      if (linkedPayment || Number(bill.paid_amount || 0) > 0) {
        throw new Error(`Cannot delete Bill #${bill.bill_number} because payments have already been recorded against it. Void/remove the payment first or cancel the bill instead.`);
      }

      const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id);
      if (customer) {
        // Revert pending balance if net_payable was added
        if (bill.net_payable > 0 && bill.status !== 'CANCELLED') {
          const unpaid = Math.max(0, bill.net_payable - (bill.paid_amount || 0));
          const freshCust = await db.prepare('SELECT pending_balance FROM customers WHERE id = ?').get(customer.id);
          const curBal = Number(freshCust?.pending_balance || 0);
          const newBal = Math.max(0, parseFloat((curBal - unpaid).toFixed(2)));
          await db.prepare(`
            UPDATE customers 
            SET pending_balance = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(newBal, customer.id);
        }

        // Restore advance balance if advance was deducted by this bill
        if (bill.advance_adjusted > 0) {
          await db.prepare(`
            UPDATE customers 
            SET advance_balance = advance_balance + ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(bill.advance_adjusted, customer.id);
        }

        // Remove ledger entries associated with this bill
        await db.prepare(`
          DELETE FROM customer_ledger 
          WHERE customer_id = ? AND reference_id = ?
        `).run(customer.id, `BILL-${billId}`);
      }

      // Delete bill
      await db.prepare('DELETE FROM bills WHERE id = ?').run(billId);
      return { success: true, billNumber: bill.bill_number };
    });

    if (result?.notFound) {
      return res.status(404).json({ error: 'Bill not found' });
    }

    res.json({ success: true, message: `Bill #${result.billNumber} deleted successfully` });
  } catch (err) {
    console.error('Delete bill error:', err);
    res.status(400).json({ error: err.message || 'Failed to delete bill' });
  }
});

const multer = require('multer');
const storageService = require('../services/storageService');
const invoiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

// Upload invoice image for WhatsApp sharing & cloud link preview (Admin only)
router.post('/upload-invoice-image', requireAdmin, invoiceUpload.single('invoice'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No invoice image file provided' });
    }
    const result = await storageService.uploadFile(req.file, 'invoices');
    res.json({
      success: true,
      fileUrl: result.fileUrl,
      filename: result.filename
    });
  } catch (err) {
    console.error('Invoice image upload error:', err);
    res.status(500).json({ error: 'Failed to upload invoice image' });
  }
});

module.exports = router;

