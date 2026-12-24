const db = require('../config/db');
const { getLocalDateString } = require('../utils/dateUtils');
const { calculateDeliveryChargesForCustomerDay } = require('./deliveryChargeService');
const { parseCustomDays } = require('./billingService');

function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function getCurrentIstHour() {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const h = parts.find(p => p.type === 'hour')?.value;
    const parsed = parseInt(h, 10);
    return isNaN(parsed) ? new Date().getHours() : parsed;
  } catch (e) {
    return new Date().getHours();
  }
}

async function getPortalSettings() {
  const defaults = {
    portal_allow_direct_pause: 'true',
    portal_allow_direct_resume: 'true',
    portal_allow_direct_qty_change: 'false',
    portal_allow_direct_product_add_remove: 'false',
    portal_change_cutoff_hour: '21',
    portal_allow_legacy_id_links: 'true'
  };

  try {
    const rows = await db.prepare(`
      SELECT key, value FROM app_settings WHERE key LIKE 'portal_%'
    `).all();
    for (const r of (rows || [])) {
      if (r.key && r.value !== undefined && r.value !== null) {
        defaults[r.key] = String(r.value);
      }
    }
  } catch (e) {}

  const cutoffHourNum = parseInt(defaults.portal_change_cutoff_hour, 10);
  return {
    allowDirectPause: defaults.portal_allow_direct_pause === 'true',
    allowDirectResume: defaults.portal_allow_direct_resume === 'true',
    allowDirectQtyChange: defaults.portal_allow_direct_qty_change === 'true',
    allowDirectProductChange: defaults.portal_allow_direct_product_add_remove === 'true',
    allowLegacyIdLinks: defaults.portal_allow_legacy_id_links === 'true',
    cutoffHour: !isNaN(cutoffHourNum) && cutoffHourNum >= 0 && cutoffHourNum <= 23 ? cutoffHourNum : 21,
    raw: defaults
  };
}

function getCutoffDateInfo(cutoffHour = 21) {
  const todayStr = getLocalDateString();
  const currentHour = getCurrentIstHour();
  const cutoffPassed = currentHour >= cutoffHour;
  const leadDays = cutoffPassed ? 2 : 1;
  const earliestEffectiveDate = addDays(todayStr, leadDays);
  return {
    todayStr,
    currentHour,
    cutoffHour,
    cutoffPassed,
    leadDays,
    earliestEffectiveDate
  };
}

async function writePortalAuditLog({ userId = null, action, customerId, details }) {
  try {
    await db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity, entity_id, details, created_at)
      VALUES (?, ?, 'CUSTOMER_PORTAL', ?, ?, datetime('now', 'localtime'))
    `).run(userId, action, customerId, typeof details === 'string' ? details : JSON.stringify(details || {}));
  } catch (e) {
    console.warn('Portal audit log warning:', e.message);
  }
}

/**
 * Estimates 30-day monthly subtotal & delivery charges for a given list of product subscriptions.
 */
function estimateSubscriptionMonthlySummary(customer, subsList) {
  const activeList = (subsList || []).filter(s => Number(s.quantity || 0) > 0);
  if (activeList.length === 0) {
    return { dailyProductAmount: 0, dailyDeliveryCharge: 0, dailyTotal: 0, estimatedMonthlyAmount: 0 };
  }

  const dailyItems = activeList.map(s => ({
    subscriptionId: s.id || s.product_id,
    productId: s.product_id,
    productName: s.product_name || s.name || 'Milk Product',
    category: s.category || 'Milk',
    variantLabel: s.variant_label || '500 ml',
    unitVolumeLitres: Number(s.unit_volume_litres) || 0.5,
    quantity: Number(s.quantity || 1),
    sellingPrice: Number(s.selling_price || 0),
    deliveryChargeType: s.delivery_charge_type || 'MILK_RULE',
    fixedDeliveryCharge: Number(s.fixed_delivery_charge || 0)
  }));

  const calculatedDaily = calculateDeliveryChargesForCustomerDay(customer, dailyItems);
  let dailyProductAmount = 0;
  let dailyDeliveryCharge = 0;

  for (const item of calculatedDaily) {
    dailyProductAmount += Number(item.sellingPrice || 0) * Number(item.quantity || 0);
    dailyDeliveryCharge += Number(item.deliveryCharge || 0);
  }

  dailyProductAmount = parseFloat(dailyProductAmount.toFixed(2));
  dailyDeliveryCharge = parseFloat(dailyDeliveryCharge.toFixed(2));
  const dailyTotal = parseFloat((dailyProductAmount + dailyDeliveryCharge).toFixed(2));

  // Estimate weighted monthly total over next 30 days accounting for frequency
  let estimatedMonthlyAmount = 0;
  const todayStr = getLocalDateString();
  for (let i = 0; i < 30; i++) {
    const dStr = addDays(todayStr, i);
    const dow = new Date(`${dStr}T12:00:00Z`).getUTCDay();
    const dayMatching = activeList.filter(s => {
      if (s.end_date && s.end_date.trim() !== '' && s.end_date < dStr) return false;
      const customDows = (s.frequency === 'CUSTOM' || s.custom_days) ? parseCustomDays(s.custom_days) : null;
      if (customDows && customDows.length > 0) return customDows.includes(dow);
      if (s.frequency === 'ALTERNATE_DAYS' || s.frequency === 'ALTERNATE') return i % 2 === 0;
      if (s.frequency === 'WEEKDAYS') return dow >= 1 && dow <= 5;
      if (s.frequency === 'WEEKENDS') return dow === 0 || dow === 6;
      return true;
    });
    if (dayMatching.length === 0) continue;
    const dayCalc = calculateDeliveryChargesForCustomerDay(
      customer,
      dayMatching.map(s => ({
        subscriptionId: s.id || s.product_id,
        productId: s.product_id,
        productName: s.product_name || s.name,
        category: s.category,
        variantLabel: s.variant_label,
        unitVolumeLitres: Number(s.unit_volume_litres) || 0.5,
        quantity: Number(s.quantity || 1),
        sellingPrice: Number(s.selling_price || 0),
        deliveryChargeType: s.delivery_charge_type || 'MILK_RULE',
        fixedDeliveryCharge: Number(s.fixed_delivery_charge || 0)
      }))
    );
    for (const c of dayCalc) {
      estimatedMonthlyAmount += (Number(c.sellingPrice || 0) * Number(c.quantity || 0)) + Number(c.deliveryCharge || 0);
    }
  }

  return {
    dailyProductAmount,
    dailyDeliveryCharge,
    dailyTotal,
    estimatedMonthlyAmount: parseFloat(estimatedMonthlyAmount.toFixed(2))
  };
}

/**
 * Applies a future-only pause cleanly without touching completed DELIVERED rows or historical invoices.
 */
async function applyPauseAction(customer, { targetDates, reason = 'Customer Portal Pause', userId = null }) {
  const subs = await db.prepare(`
    SELECT s.*, p.name as product_name
    FROM subscriptions s
    JOIN products p ON s.product_id = p.id
    WHERE s.customer_id = ? AND s.is_active = 1
  `).all(customer.id);

  // Build contiguous segments
  const sortedDates = [...new Set(targetDates)].sort();
  const segments = [];
  let segStart = sortedDates[0];
  let segPrev = sortedDates[0];
  for (let i = 1; i < sortedDates.length; i++) {
    const d = sortedDates[i];
    if (addDays(segPrev, 1) === d) {
      segPrev = d;
    } else {
      segments.push({ start_date: segStart, end_date: segPrev });
      segStart = d;
      segPrev = d;
    }
  }
  segments.push({ start_date: segStart, end_date: segPrev });

  // Cancel overlapping future-only active vacations so no duplicates accumulate
  for (const d of sortedDates) {
    const overlapping = await db.prepare(`
      SELECT * FROM customer_vacations
      WHERE customer_id = ? AND status = 'ACTIVE' AND start_date <= ? AND end_date >= ?
    `).all(customer.id, d, d);

    for (const ov of (overlapping || [])) {
      if (ov.start_date < d) {
        // Keep historical portion before d, trim end_date
        const trimmedEnd = addDays(d, -1);
        await db.prepare(`
          UPDATE customer_vacations
          SET end_date = ?, resume_date = ?, notify_agent_date = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(trimmedEnd, d, trimmedEnd, ov.id);
      } else {
        await db.prepare(`
          UPDATE customer_vacations
          SET status = 'CANCELLED', updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(ov.id);
      }
    }
  }

  const createdVacations = [];
  for (const seg of segments) {
    const resumeDate = addDays(seg.end_date, 1);
    const notifyDate = seg.end_date;
    const vRes = await db.prepare(`
      INSERT INTO customer_vacations (
        customer_id, start_date, end_date, resume_date, reason, status,
        notify_agent_date, agent_id, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(
      customer.id,
      seg.start_date,
      seg.end_date,
      resumeDate,
      reason,
      notifyDate,
      customer.agent_id || 1,
      userId
    );
    createdVacations.push({
      id: vRes.lastInsertRowid,
      start_date: seg.start_date,
      end_date: seg.end_date,
      resume_date: resumeDate
    });
  }

  // Record SKIP_DELIVERY per product on eligible future dates — NEVER modify DELIVERED rows
  for (const d of sortedDates) {
    for (const s of (subs || [])) {
      const deliveredRow = await db.prepare(`
        SELECT id FROM deliveries
        WHERE customer_id = ? AND product_id = ? AND delivery_date = ? AND status = 'DELIVERED'
      `).get(customer.id, s.product_id, d);
      if (deliveredRow) continue;

      const existingReq = await db.prepare(`
        SELECT id FROM daily_delivery_requirements
        WHERE customer_id = ? AND product_id = ? AND delivery_date = ?
      `).get(customer.id, s.product_id, d);

      if (existingReq) {
        await db.prepare(`
          UPDATE daily_delivery_requirements
          SET requirement_type = 'SKIP_DELIVERY',
              normal_quantity = ?,
              required_quantity = 0,
              effective_quantity = 0,
              reason = ?,
              status = 'ACTIVE',
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(s.quantity, `Customer Portal Pause (${d}): ${reason}`, existingReq.id);
      } else {
        await db.prepare(`
          INSERT INTO daily_delivery_requirements (
            customer_id, product_id, subscription_id, delivery_date, requirement_type,
            normal_quantity, required_quantity, additional_quantity, effective_quantity,
            reason, status, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'SKIP_DELIVERY', ?, 0, 0, 0, ?, 'ACTIVE', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
        `).run(customer.id, s.product_id, s.id, d, s.quantity, `Customer Portal Pause (${d}): ${reason}`, userId);
      }

      await db.prepare(`
        UPDATE deliveries
        SET status = 'SKIPPED', total_product_amount = 0, delivery_charge_snapshot = 0, total_amount = 0,
            notes = ?, updated_at = datetime('now', 'localtime')
        WHERE customer_id = ? AND product_id = ? AND delivery_date = ? AND status != 'DELIVERED'
      `).run(`Paused by Customer Portal (${d})`, customer.id, s.product_id, d);
    }
  }

  return {
    segments,
    createdVacations,
    datesCount: sortedDates.length,
    effectiveStartDate: sortedDates[0],
    effectiveEndDate: sortedDates[sortedDates.length - 1],
    effectiveResumeDate: addDays(sortedDates[sortedDates.length - 1], 1)
  };
}

/**
 * Resumes future paused deliveries cleanly from resumeDate onwards without altering historical or completed rows.
 */
async function applyResumeAction(customer, { resumeDate, vacationId = null }) {
  const subs = await db.prepare(`
    SELECT s.*, p.name as product_name, p.selling_price
    FROM subscriptions s
    JOIN products p ON s.product_id = p.id
    WHERE s.customer_id = ? AND s.is_active = 1
  `).all(customer.id);

  let vacationsToUpdate = [];
  if (vacationId) {
    const v = await db.prepare(`
      SELECT * FROM customer_vacations WHERE id = ? AND customer_id = ? AND status = 'ACTIVE'
    `).get(vacationId, customer.id);
    if (v) vacationsToUpdate = [v];
  } else {
    vacationsToUpdate = await db.prepare(`
      SELECT * FROM customer_vacations
      WHERE customer_id = ? AND status = 'ACTIVE' AND end_date >= ?
      ORDER BY start_date ASC
    `).all(customer.id, resumeDate);
  }

  let maxEndCleared = resumeDate;
  for (const v of vacationsToUpdate) {
    if (v.end_date > maxEndCleared) maxEndCleared = v.end_date;

    if (v.start_date < resumeDate) {
      const trimmedEnd = addDays(resumeDate, -1);
      await db.prepare(`
        UPDATE customer_vacations
        SET end_date = ?, resume_date = ?, notify_agent_date = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(trimmedEnd, resumeDate, trimmedEnd, v.id);
    } else {
      await db.prepare(`
        UPDATE customer_vacations
        SET status = 'CANCELLED', updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(v.id);
    }
  }

  // Cancel future SKIP_DELIVERY requirements from resumeDate onwards
  await db.prepare(`
    UPDATE daily_delivery_requirements
    SET status = 'CANCELLED', updated_at = datetime('now', 'localtime')
    WHERE customer_id = ? AND delivery_date >= ? AND delivery_date <= ?
      AND requirement_type = 'SKIP_DELIVERY' AND status = 'ACTIVE'
  `).run(customer.id, resumeDate, maxEndCleared);

  // Restore any non-DELIVERED future SKIPPED delivery rows back to PENDING
  for (const s of (subs || [])) {
    const prodPrice = Number(s.selling_price || 0);
    const totalProd = parseFloat((prodPrice * Number(s.quantity || 1)).toFixed(2));
    await db.prepare(`
      UPDATE deliveries
      SET status = 'PENDING', quantity = ?, unit_price_snapshot = ?,
          total_product_amount = ?, total_amount = ?,
          notes = 'Resumed via Customer Portal',
          updated_at = datetime('now', 'localtime')
      WHERE customer_id = ? AND product_id = ?
        AND delivery_date >= ? AND delivery_date <= ?
        AND status = 'SKIPPED'
    `).run(s.quantity, prodPrice, totalProd, totalProd, customer.id, s.product_id, resumeDate, maxEndCleared);
  }

  return {
    effectiveResumeDate: resumeDate,
    resumedVacationsCount: vacationsToUpdate.length
  };
}

/**
 * Applies a future subscription modification safely without altering historical deliveries or settled bills.
 */
async function applySubscriptionChangeAction(customer, payload) {
  const { actionType, subscriptionId, productId, quantity, frequency, effectiveDate } = payload;

  if (actionType === 'CHANGE_QUANTITY') {
    const qty = parseInt(quantity, 10);
    if (isNaN(qty) || qty <= 0) throw new Error('Quantity must be at least 1');

    const existing = await db.prepare(`
      SELECT * FROM subscriptions WHERE id = ? AND customer_id = ? AND is_active = 1
    `).get(subscriptionId, customer.id);
    if (!existing) throw new Error('Subscription not found');

    if (effectiveDate > getLocalDateString() && existing.start_date < effectiveDate) {
      // Split subscription safely: close existing end_date = day before effectiveDate, create new starting effectiveDate
      const endPrev = addDays(effectiveDate, -1);
      await db.prepare(`
        UPDATE subscriptions SET end_date = ?, updated_at = datetime('now', 'localtime') WHERE id = ?
      `).run(endPrev, existing.id);

      await db.prepare(`
        INSERT INTO subscriptions (
          customer_id, product_id, quantity, frequency, custom_days,
          start_date, end_date, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(
        customer.id,
        existing.product_id,
        qty,
        frequency || existing.frequency || 'DAILY',
        existing.custom_days || null,
        effectiveDate,
        existing.end_date || null
      );
    } else {
      await db.prepare(`
        UPDATE subscriptions
        SET quantity = ?, frequency = COALESCE(?, frequency), updated_at = datetime('now', 'localtime')
        WHERE id = ? AND customer_id = ?
      `).run(qty, frequency || null, existing.id, customer.id);
    }
  } else if (actionType === 'ADD_PRODUCT') {
    const qty = parseInt(quantity, 10) || 1;
    const prod = await db.prepare('SELECT id FROM products WHERE id = ? AND is_active = 1').get(productId);
    if (!prod) throw new Error('Selected product is not available');

    if (frequency === 'ONE_DAY' || payload.oneDayOnly) {
      const existingSub = await db.prepare(`
        SELECT id, quantity FROM subscriptions
        WHERE customer_id = ? AND product_id = ? AND is_active = 1
        ORDER BY id DESC LIMIT 1
      `).get(customer.id, productId);
      const normalQty = existingSub ? Number(existingSub.quantity || 0) : 0;
      const effQty = normalQty + qty;
      const reqReason = (payload.note || 'One-Day Extra Delivery via Customer Portal').trim().slice(0, 200);

      const existingReq = await db.prepare(`
        SELECT id FROM daily_delivery_requirements
        WHERE customer_id = ? AND product_id = ? AND delivery_date = ?
      `).get(customer.id, productId, effectiveDate);

      if (existingReq) {
        await db.prepare(`
          UPDATE daily_delivery_requirements
          SET requirement_type = 'ADD_EXTRA_QUANTITY',
              normal_quantity = ?,
              required_quantity = ?,
              additional_quantity = ?,
              effective_quantity = ?,
              subscription_id = ?,
              reason = ?,
              status = 'ACTIVE',
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(normalQty, effQty, qty, effQty, existingSub?.id || null, reqReason, existingReq.id);
      } else {
        await db.prepare(`
          INSERT INTO daily_delivery_requirements (
            customer_id, product_id, subscription_id, delivery_date, requirement_type,
            normal_quantity, required_quantity, additional_quantity, effective_quantity,
            reason, status, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, 'ADD_EXTRA_QUANTITY',
            ?, ?, ?, ?,
            ?, 'ACTIVE', datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(customer.id, productId, existingSub?.id || null, effectiveDate, normalQty, effQty, qty, effQty, reqReason);
      }

      // Clear any un-delivered PENDING rows for this customer on effectiveDate so combined Milk-rule charges regenerate cleanly
      await db.prepare(`
        DELETE FROM deliveries
        WHERE customer_id = ? AND delivery_date = ? AND status = 'PENDING'
      `).run(customer.id, effectiveDate);
    } else {
      await db.prepare(`
        INSERT INTO subscriptions (
          customer_id, product_id, quantity, frequency, custom_days,
          start_date, end_date, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, NULL, ?, NULL, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(customer.id, productId, qty, frequency || 'DAILY', effectiveDate);
    }
  } else if (actionType === 'REMOVE_PRODUCT') {
    const existing = await db.prepare(`
      SELECT * FROM subscriptions WHERE id = ? AND customer_id = ? AND is_active = 1
    `).get(subscriptionId, customer.id);
    if (!existing) throw new Error('Subscription not found');

    if (effectiveDate <= existing.start_date) {
      await db.prepare(`
        UPDATE subscriptions SET is_active = 0, updated_at = datetime('now', 'localtime') WHERE id = ? AND customer_id = ?
      `).run(existing.id, customer.id);
    } else {
      const endPrev = addDays(effectiveDate, -1);
      await db.prepare(`
        UPDATE subscriptions SET end_date = ?, updated_at = datetime('now', 'localtime') WHERE id = ? AND customer_id = ?
      `).run(endPrev, existing.id, customer.id);
    }
  }

  return { applied: true, effectiveDate };
}

/**
 * Customer Portal: Pause upcoming deliveries.
 */
async function handlePortalPause(customer, { startDate, endDate, dates, reason }) {
  const settings = await getPortalSettings();
  const cutoff = getCutoffDateInfo(settings.cutoffHour);

  let targetDates = [];
  if (Array.isArray(dates) && dates.length > 0) {
    targetDates = [...new Set(dates.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  } else if (startDate && endDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      throw new Error('Valid pause start and end dates (YYYY-MM-DD) are required');
    }
    if (startDate > endDate) {
      throw new Error('Pause start date cannot be after end date');
    }
    let cur = startDate;
    let guard = 0;
    while (cur <= endDate && guard < 90) {
      targetDates.push(cur);
      cur = addDays(cur, 1);
      guard++;
    }
  } else {
    throw new Error('Please choose valid pause dates');
  }

  if (targetDates.length === 0) {
    throw new Error('Please choose at least one valid future date');
  }
  if (targetDates[0] < cutoff.earliestEffectiveDate) {
    throw new Error(`Changes can only be scheduled from ${cutoff.earliestEffectiveDate} onwards (cutoff ${cutoff.cutoffHour}:00). Completed or today's deliveries cannot be changed.`);
  }

  const cleanReason = (reason || 'Customer Vacation / Pause').trim().slice(0, 200);
  const payload = {
    start_date: targetDates[0],
    end_date: targetDates[targetDates.length - 1],
    dates: targetDates,
    dates_count: targetDates.length,
    reason: cleanReason
  };

  if (settings.allowDirectPause) {
    const applied = await applyPauseAction(customer, { targetDates, reason: cleanReason, userId: null });
    const reqRes = await db.prepare(`
      INSERT INTO customer_portal_requests (
        customer_id, request_type, status, effective_date, end_date, payload_json, customer_note, created_at, updated_at
      ) VALUES (?, 'PAUSE', 'APPLIED', ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(customer.id, applied.effectiveStartDate, applied.effectiveEndDate, JSON.stringify(payload), cleanReason);

    await writePortalAuditLog({
      action: 'PORTAL_PAUSE_DIRECT',
      customerId: customer.id,
      details: { request_id: reqRes.lastInsertRowid, ...payload, effective_resume_date: applied.effectiveResumeDate }
    });

    return {
      appliedDirectly: true,
      requestId: reqRes.lastInsertRowid,
      status: 'APPLIED',
      effectiveDate: applied.effectiveStartDate,
      endDate: applied.effectiveEndDate,
      resumeDate: applied.effectiveResumeDate,
      datesCount: applied.datesCount,
      message: `Milk paused from ${applied.effectiveStartDate} to ${applied.effectiveEndDate}. Deliveries will resume on ${applied.effectiveResumeDate}.`
    };
  }

  const reqRes = await db.prepare(`
    INSERT INTO customer_portal_requests (
      customer_id, request_type, status, effective_date, end_date, payload_json, customer_note, created_at, updated_at
    ) VALUES (?, 'PAUSE', 'PENDING', ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
  `).run(customer.id, targetDates[0], targetDates[targetDates.length - 1], JSON.stringify(payload), cleanReason);

  await writePortalAuditLog({
    action: 'PORTAL_PAUSE_REQUESTED',
    customerId: customer.id,
    details: { request_id: reqRes.lastInsertRowid, ...payload }
  });

  return {
    appliedDirectly: false,
    requestId: reqRes.lastInsertRowid,
    status: 'PENDING',
    effectiveDate: targetDates[0],
    endDate: targetDates[targetDates.length - 1],
    resumeDate: addDays(targetDates[targetDates.length - 1], 1),
    datesCount: targetDates.length,
    message: `Pause request submitted for ${targetDates[0]} to ${targetDates[targetDates.length - 1]}. Pending parlour confirmation.`
  };
}

/**
 * Customer Portal: Resume paused upcoming deliveries.
 */
async function handlePortalResume(customer, { resumeDate, vacationId = null, reason = '' }) {
  const settings = await getPortalSettings();
  const cutoff = getCutoffDateInfo(settings.cutoffHour);
  const effectiveResume = (resumeDate && /^\d{4}-\d{2}-\d{2}$/.test(resumeDate))
    ? resumeDate
    : cutoff.earliestEffectiveDate;

  if (effectiveResume < cutoff.earliestEffectiveDate) {
    throw new Error(`Deliveries can only be resumed from ${cutoff.earliestEffectiveDate} onwards.`);
  }

  const activePause = await db.prepare(`
    SELECT * FROM customer_vacations
    WHERE customer_id = ? AND status = 'ACTIVE' AND end_date >= ?
    ORDER BY start_date ASC LIMIT 1
  `).get(customer.id, effectiveResume);

  if (!activePause && !vacationId) {
    throw new Error('No active pause found for upcoming dates.');
  }

  const targetVacId = vacationId || activePause?.id || null;
  const payload = {
    resume_date: effectiveResume,
    vacation_id: targetVacId,
    reason: (reason || 'Customer Portal Resume').trim().slice(0, 200)
  };

  if (settings.allowDirectResume) {
    const applied = await applyResumeAction(customer, { resumeDate: effectiveResume, vacationId: targetVacId });
    const reqRes = await db.prepare(`
      INSERT INTO customer_portal_requests (
        customer_id, request_type, status, effective_date, payload_json, customer_note, created_at, updated_at
      ) VALUES (?, 'RESUME', 'APPLIED', ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(customer.id, applied.effectiveResumeDate, JSON.stringify(payload), payload.reason);

    await writePortalAuditLog({
      action: 'PORTAL_RESUME_DIRECT',
      customerId: customer.id,
      details: { request_id: reqRes.lastInsertRowid, ...payload }
    });

    return {
      appliedDirectly: true,
      requestId: reqRes.lastInsertRowid,
      status: 'APPLIED',
      effectiveDate: applied.effectiveResumeDate,
      message: `Deliveries resumed! Your scheduled milk deliveries will resume from ${applied.effectiveResumeDate}.`
    };
  }

  const reqRes = await db.prepare(`
    INSERT INTO customer_portal_requests (
      customer_id, request_type, status, effective_date, payload_json, customer_note, created_at, updated_at
    ) VALUES (?, 'RESUME', 'PENDING', ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
  `).run(customer.id, effectiveResume, JSON.stringify(payload), payload.reason);

  await writePortalAuditLog({
    action: 'PORTAL_RESUME_REQUESTED',
    customerId: customer.id,
    details: { request_id: reqRes.lastInsertRowid, ...payload }
  });

  return {
    appliedDirectly: false,
    requestId: reqRes.lastInsertRowid,
    status: 'PENDING',
    effectiveDate: effectiveResume,
    message: `Resume request submitted (effective ${effectiveResume}). Pending parlour confirmation.`
  };
}

/**
 * Customer Portal: Change quantity, add product, or remove product according to admin permissions.
 */
async function handlePortalSubscriptionChange(customer, {
  actionType,
  subscriptionId = null,
  productId = null,
  quantity = 1,
  frequency = 'DAILY',
  effectiveDate = null,
  note = ''
}) {
  const settings = await getPortalSettings();
  const cutoff = getCutoffDateInfo(settings.cutoffHour);
  const effDate = (effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate))
    ? effectiveDate
    : cutoff.earliestEffectiveDate;

  if (effDate < cutoff.earliestEffectiveDate) {
    throw new Error(`Subscription changes can take effect from ${cutoff.earliestEffectiveDate} onwards.`);
  }

  const validTypes = ['CHANGE_QUANTITY', 'ADD_PRODUCT', 'REMOVE_PRODUCT'];
  if (!validTypes.includes(actionType)) {
    throw new Error('Unsupported subscription action');
  }

  const currentSubs = await db.prepare(`
    SELECT s.*, p.name as product_name, p.category, p.variant_label,
           p.unit_volume_litres, p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge
    FROM subscriptions s
    JOIN products p ON s.product_id = p.id
    WHERE s.customer_id = ? AND s.is_active = 1
  `).all(customer.id);

  let targetProduct = null;
  let targetSub = null;

  if (actionType === 'CHANGE_QUANTITY' || actionType === 'REMOVE_PRODUCT') {
    targetSub = currentSubs.find(s => Number(s.id) === Number(subscriptionId));
    if (!targetSub) {
      throw new Error('Subscription not found for your account');
    }
    targetProduct = targetSub;
  } else if (actionType === 'ADD_PRODUCT') {
    const custAgentId = Number(customer.agent_id || 1);
    targetProduct = await db.prepare(`
      SELECT * FROM products
      WHERE id = ? AND is_active = 1 AND COALESCE(is_delivery_available, 1) = 1
        AND (agent_id = ? OR (? = 1 AND agent_id IS NULL))
    `).get(productId, custAgentId, custAgentId);
    if (!targetProduct || !isPortalDeliveryMilkOrCurdProduct(targetProduct)) {
      throw new Error('Selected product is unavailable for Milk/Curd delivery');
    }
  }

  const parsedQty = actionType === 'REMOVE_PRODUCT' ? 0 : Math.max(1, parseInt(quantity, 10) || 1);
  const isOneDayExtra = actionType === 'ADD_PRODUCT' && String(frequency || '').toUpperCase() === 'ONE_DAY';
  const oneDayCost = isOneDayExtra
    ? parseFloat((parsedQty * Number(targetProduct?.selling_price || 0)).toFixed(2))
    : 0;

  // Build simulated after-state to calculate updated monthly estimate (recurring changes only)
  const beforeEstimate = estimateSubscriptionMonthlySummary(customer, currentSubs);
  let simulatedSubs = currentSubs.map(s => ({ ...s }));
  if (actionType === 'CHANGE_QUANTITY') {
    simulatedSubs = simulatedSubs.map(s => Number(s.id) === Number(targetSub.id)
      ? { ...s, quantity: parsedQty, frequency: frequency || s.frequency }
      : s);
  } else if (actionType === 'ADD_PRODUCT' && !isOneDayExtra) {
    simulatedSubs.push({
      id: `new_${targetProduct.id}`,
      product_id: targetProduct.id,
      product_name: targetProduct.name,
      category: targetProduct.category,
      variant_label: targetProduct.variant_label,
      unit_volume_litres: targetProduct.unit_volume_litres,
      selling_price: targetProduct.selling_price,
      delivery_charge_type: targetProduct.delivery_charge_type,
      fixed_delivery_charge: targetProduct.fixed_delivery_charge,
      quantity: parsedQty,
      frequency: frequency || 'DAILY'
    });
  } else if (actionType === 'REMOVE_PRODUCT') {
    simulatedSubs = simulatedSubs.filter(s => Number(s.id) !== Number(targetSub.id));
  }
  const afterEstimate = isOneDayExtra
    ? beforeEstimate
    : estimateSubscriptionMonthlySummary(customer, simulatedSubs);

  const isDirectAllowed = actionType === 'CHANGE_QUANTITY'
    ? settings.allowDirectQtyChange
    : settings.allowDirectProductChange;

  const payload = {
    actionType,
    subscriptionId: targetSub?.id || null,
    productId: targetSub?.product_id || targetProduct?.id,
    productName: targetSub?.product_name || targetProduct?.name,
    variantLabel: targetSub?.variant_label || targetProduct?.variant_label,
    previousQuantity: targetSub ? Number(targetSub.quantity) : 0,
    quantity: parsedQty,
    frequency: isOneDayExtra ? 'ONE_DAY' : (frequency || targetSub?.frequency || 'DAILY'),
    oneDayOnly: isOneDayExtra,
    oneDayCost,
    effectiveDate: effDate,
    note: (note || '').trim().slice(0, 250),
    beforeEstimate,
    afterEstimate
  };

  if (isDirectAllowed) {
    await applySubscriptionChangeAction(customer, payload);
    const reqRes = await db.prepare(`
      INSERT INTO customer_portal_requests (
        customer_id, request_type, status, effective_date, payload_json, estimated_monthly_amount, customer_note, created_at, updated_at
      ) VALUES (?, ?, 'APPLIED', ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(customer.id, actionType, effDate, JSON.stringify(payload), afterEstimate.estimatedMonthlyAmount, (note || '').trim().slice(0, 250));

    await writePortalAuditLog({
      action: 'PORTAL_SUB_CHANGE_DIRECT',
      customerId: customer.id,
      details: { request_id: reqRes.lastInsertRowid, ...payload }
    });

    return {
      appliedDirectly: true,
      requestId: reqRes.lastInsertRowid,
      status: 'APPLIED',
      effectiveDate: effDate,
      beforeEstimate,
      afterEstimate,
      message: isOneDayExtra
        ? `One-day extra delivery added: ${parsedQty}x ${payload.productName} for ${effDate} (₹${oneDayCost.toFixed(2)} — 1 day only, not a subscription).`
        : `Subscription updated (${payload.productName}) effective ${effDate}. Estimated monthly bill: ₹${afterEstimate.estimatedMonthlyAmount.toFixed(2)}.`
    };
  }

  const reqRes = await db.prepare(`
    INSERT INTO customer_portal_requests (
      customer_id, request_type, status, effective_date, payload_json, estimated_monthly_amount, customer_note, created_at, updated_at
    ) VALUES (?, ?, 'PENDING', ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
  `).run(customer.id, actionType, effDate, JSON.stringify(payload), afterEstimate.estimatedMonthlyAmount, (note || '').trim().slice(0, 250));

  await writePortalAuditLog({
    action: 'PORTAL_SUB_CHANGE_REQUESTED',
    customerId: customer.id,
    details: { request_id: reqRes.lastInsertRowid, ...payload }
  });

  return {
    appliedDirectly: false,
    requestId: reqRes.lastInsertRowid,
    status: 'PENDING',
    effectiveDate: effDate,
    beforeEstimate,
    afterEstimate,
    message: isOneDayExtra
      ? `One-day extra delivery request submitted: ${parsedQty}x ${payload.productName} for ${effDate} (1 day only). Pending parlour admin approval.`
      : `Subscription change request submitted for ${payload.productName} (effective ${effDate}). Pending parlour admin approval.`
  };
}

/**
 * Admin: Approve or Reject a customer's PENDING portal request.
 */
async function reviewPortalRequest(requestId, { action, adminUserId, adminNote = '' }) {
  const reqRow = await db.prepare('SELECT * FROM customer_portal_requests WHERE id = ?').get(requestId);
  if (!reqRow) throw new Error('Portal request not found');
  if (reqRow.status !== 'PENDING') {
    throw new Error(`Request is already ${reqRow.status}`);
  }

  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(reqRow.customer_id);
  if (!customer) throw new Error('Customer not found');

  const parsedPayload = reqRow.payload_json ? JSON.parse(reqRow.payload_json) : {};
  const cleanNote = (adminNote || '').trim().slice(0, 250);

  if (action === 'APPROVE') {
    if (reqRow.request_type === 'PAUSE') {
      const targetDates = Array.isArray(parsedPayload.dates) && parsedPayload.dates.length > 0
        ? parsedPayload.dates
        : (() => {
            const list = [];
            let c = reqRow.effective_date;
            while (c && reqRow.end_date && c <= reqRow.end_date) {
              list.push(c);
              c = addDays(c, 1);
            }
            return list;
          })();
      await applyPauseAction(customer, {
        targetDates,
        reason: parsedPayload.reason || reqRow.customer_note || 'Approved Customer Portal Pause',
        userId: adminUserId
      });
    } else if (reqRow.request_type === 'RESUME') {
      await applyResumeAction(customer, {
        resumeDate: reqRow.effective_date,
        vacationId: parsedPayload.vacation_id || null
      });
    } else {
      await applySubscriptionChangeAction(customer, {
        ...parsedPayload,
        actionType: reqRow.request_type,
        effectiveDate: reqRow.effective_date || parsedPayload.effectiveDate
      });
    }

    await db.prepare(`
      UPDATE customer_portal_requests
      SET status = 'APPROVED', admin_note = ?, reviewed_by = ?,
          reviewed_at = datetime('now', 'localtime'), updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(cleanNote || 'Approved by Admin', adminUserId, reqRow.id);

    await writePortalAuditLog({
      userId: adminUserId,
      action: 'PORTAL_REQUEST_APPROVED',
      customerId: customer.id,
      details: { request_id: reqRow.id, request_type: reqRow.request_type, effective_date: reqRow.effective_date, admin_note: cleanNote }
    });
  } else if (action === 'REJECT') {
    await db.prepare(`
      UPDATE customer_portal_requests
      SET status = 'REJECTED', admin_note = ?, reviewed_by = ?,
          reviewed_at = datetime('now', 'localtime'), updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(cleanNote || 'Rejected by Admin', adminUserId, reqRow.id);

    await writePortalAuditLog({
      userId: adminUserId,
      action: 'PORTAL_REQUEST_REJECTED',
      customerId: customer.id,
      details: { request_id: reqRow.id, request_type: reqRow.request_type, effective_date: reqRow.effective_date, admin_note: cleanNote }
    });
  } else {
    throw new Error('Invalid review action');
  }

  return await db.prepare('SELECT * FROM customer_portal_requests WHERE id = ?').get(reqRow.id);
}

/**
 * Returns true only when a product is marked available for delivery and belongs to Milk or Curd
 * (excluding non-delivery beverages like buttermilk or lassi even if stored under Curd).
 */
function isPortalDeliveryMilkOrCurdProduct(product) {
  if (!product) return false;
  if (product.is_active === 0 || product.is_active === false || product.is_active === '0') return false;
  if (product.is_delivery_available === 0 || product.is_delivery_available === false || product.is_delivery_available === '0') return false;

  const category = String(product.category || '').trim().toLowerCase();
  if (category !== 'milk' && category !== 'curd') return false;

  const lname = String(product.name || '').trim().toLowerCase();
  if (lname.includes('butter milk') || lname.includes('buttermilk') || lname.includes('lassi')) {
    return false;
  }
  return true;
}

/**
 * Fetches active delivery-enabled Milk & Curd products for a customer's agent, deduplicated cleanly.
 */
async function getPortalAvailableDeliveryProducts(agentId = 1) {
  const custAgentId = Number(agentId || 1);
  const rows = await db.prepare(`
    SELECT id, name, category, variant_label, unit_volume_litres, selling_price,
           fixed_delivery_charge, delivery_charge_type, is_active, is_delivery_available
    FROM products
    WHERE is_active = 1
      AND COALESCE(is_delivery_available, 1) = 1
      AND (agent_id = ? OR (? = 1 AND agent_id IS NULL))
    ORDER BY category ASC, name ASC, id ASC
  `).all(custAgentId, custAgentId);

  const seen = new Set();
  const deduped = [];
  for (const row of (rows || [])) {
    if (!isPortalDeliveryMilkOrCurdProduct(row)) continue;
    const key = `${String(row.name || '').trim().toLowerCase()}__${String(row.variant_label || '').trim().toLowerCase()}__${Number(row.selling_price || 0).toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      id: row.id,
      name: row.name,
      category: row.category,
      variant_label: row.variant_label,
      unit_volume_litres: row.unit_volume_litres,
      selling_price: row.selling_price,
      fixed_delivery_charge: row.fixed_delivery_charge,
      delivery_charge_type: row.delivery_charge_type
    });
  }
  return deduped;
}

/**
 * Computes real-time Prepaid Demo Wallet balance and exhausted pending due:
 * - Starts from all recorded customer payments (plus any unrecorded bill settlements or manual opening advance).
 * - Deducts consumed milk: actual DELIVERED rows for current/logged months (reducing daily as deliveries happen)
 *   and gross_amount for any concluded historical months lacking daily delivery logs.
 * - If total consumed exceeds total paid, wallet floors at ₹0 and the overage shows in pending due.
 */
async function computeLivePortalWalletSummary(customer, basePendingDue = 0, todayStr = getLocalDateString()) {
  const defaultAdvance = Math.max(0, Number(customer?.advance_balance || 0));
  const defaultPending = Math.max(0, Number(basePendingDue || 0));

  if (!customer || customer.billing_type !== 'PREPAID') {
    return {
      isLivePrepaidWallet: false,
      walletBalance: defaultAdvance,
      walletPendingDue: defaultPending,
      totalPaid: 0,
      totalDelivered: 0
    };
  }

  const currentYm = String(todayStr || getLocalDateString()).slice(0, 7);
  const currentMonthStart = `${currentYm}-01`;

  const [billsRows, paymentRows, deliveredRows] = await Promise.all([
    db.prepare(`
      SELECT id, bill_number, billing_month, billing_type, start_date, end_date, bill_date,
             gross_amount, advance_adjusted, net_payable, paid_amount, status
      FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED'
      ORDER BY COALESCE(end_date, bill_date) ASC, id ASC
    `).all(customer.id),
    db.prepare(`
      SELECT id, bill_id, payment_type, amount, payment_date, payment_method, receipt_number, notes
      FROM payments
      WHERE customer_id = ? AND (is_deleted = 0 OR is_deleted IS NULL)
      ORDER BY payment_date ASC, id ASC
    `).all(customer.id),
    db.prepare(`
      SELECT id, delivery_date, product_name_snapshot, variant_snapshot, quantity,
             total_amount, total_product_amount, delivery_charge_snapshot, status
      FROM deliveries
      WHERE customer_id = ? AND (
        (status = 'DELIVERED' AND quantity > 0)
        OR status = 'SKIPPED'
      )
      ORDER BY delivery_date ASC, id ASC
    `).all(customer.id)
  ]);

  const bills = billsRows || [];
  const payments = paymentRows || [];
  const deliveries = deliveredRows || [];

  // Match payments to bills cleanly (same matching rule as billingService.computePeriodBalance)
  const billIds = new Set(bills.map(b => b.id));
  const recordedBillIds = new Set();
  let totalPayments = 0;
  let unlinkedPayments = 0;

  for (const p of payments) {
    const amt = Number(p.amount || 0);
    totalPayments += amt;
    let matched = false;
    if (p.bill_id && billIds.has(p.bill_id)) {
      recordedBillIds.add(p.bill_id);
      matched = true;
    } else if (p.notes) {
      for (const b of bills) {
        if (b.bill_number && String(p.notes).toUpperCase().includes(String(b.bill_number).toUpperCase())) {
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
  for (const b of bills) {
    if (!recordedBillIds.has(b.id)) {
      if (b.status === 'PAID') {
        unrecordedCashClaimed += Math.max(0, Number(b.gross_amount || 0) - Number(b.advance_adjusted || 0));
      } else if (Number(b.paid_amount || 0) > 0) {
        unrecordedCashClaimed += Number(b.paid_amount || 0);
      }
    }
  }

  const extraOfflinePaid = Math.max(0, parseFloat((unrecordedCashClaimed - unlinkedPayments).toFixed(2)));
  let totalFunds = parseFloat((totalPayments + extraOfflinePaid).toFixed(2));
  const usedOpeningAdvanceFallback = (totalPayments === 0 && extraOfflinePaid === 0 && defaultAdvance > 0);
  if (usedOpeningAdvanceFallback) {
    totalFunds = defaultAdvance;
  }

  // Group delivered amounts & daily item details by delivery_date (YYYY-MM-DD) and month (YYYY-MM)
  const deliveredByMonth = new Map();
  const dailyMap = new Map();
  let totalDeliveredAllMonths = 0;

  for (const d of deliveries) {
    const dDate = String(d.delivery_date || '').slice(0, 10);
    if (!dDate) continue;
    if (!dailyMap.has(dDate)) {
      dailyMap.set(dDate, { date: dDate, deliveredAmt: 0, deliveredItems: [], skippedItems: [] });
    }
    const dayEntry = dailyMap.get(dDate);

    if (d.status === 'DELIVERED' && Number(d.quantity || 0) > 0) {
      const amt = Number(
        d.total_amount !== undefined && d.total_amount !== null
          ? d.total_amount
          : (Number(d.total_product_amount || 0) + Number(d.delivery_charge_snapshot || 0))
      );
      totalDeliveredAllMonths += amt;
      dayEntry.deliveredAmt += amt;
      const label = `${d.product_name_snapshot || 'Milk'}${d.variant_snapshot ? ` (${d.variant_snapshot})` : ''} × ${Number(d.quantity)}`;
      dayEntry.deliveredItems.push(label);
      const ym = dDate.slice(0, 7);
      if (ym) {
        deliveredByMonth.set(ym, (deliveredByMonth.get(ym) || 0) + amt);
      }
    } else if (d.status === 'SKIPPED') {
      const label = `${d.product_name_snapshot || 'Milk'}${d.variant_snapshot ? ` (${d.variant_snapshot})` : ''}`;
      dayEntry.skippedItems.push(label);
    }
  }

  // Build chronological wallet passbook events
  const passbookEvents = [];

  for (const p of payments) {
    const amt = parseFloat(Number(p.amount || 0).toFixed(2));
    if (amt <= 0) continue;
    passbookEvents.push({
      date: String(p.payment_date || todayStr).slice(0, 10),
      priority: 0,
      seq: Number(p.id || 0),
      type: 'CREDIT',
      title: `Payment Received (${p.payment_method || 'UPI'})`,
      subtitle: p.receipt_number ? `Receipt: ${p.receipt_number}` : (p.payment_type || 'Prepaid Deposit'),
      amount: amt,
      delta: amt
    });
  }

  if (extraOfflinePaid > 0) {
    passbookEvents.push({
      date: bills[0]?.bill_date || currentMonthStart,
      priority: 0,
      seq: 0,
      type: 'CREDIT',
      title: 'Advance / Bill Credit',
      subtitle: 'Recorded bill settlement',
      amount: extraOfflinePaid,
      delta: extraOfflinePaid
    });
  } else if (usedOpeningAdvanceFallback) {
    passbookEvents.push({
      date: bills[0]?.bill_date || currentMonthStart,
      priority: 0,
      seq: 0,
      type: 'CREDIT',
      title: 'Opening Wallet Balance',
      subtitle: 'Verified advance credit',
      amount: defaultAdvance,
      delta: defaultAdvance
    });
  }

  // For concluded past months with NO logged daily DELIVERED rows, treat the past bill gross as consumed
  let unloggedPastMonthsGross = 0;
  for (const b of bills) {
    const isConcludedPast = Boolean(
      (b.end_date && b.end_date < currentMonthStart) ||
      (b.billing_month && b.billing_month.length === 7 && b.billing_month < currentYm)
    );
    if (!isConcludedPast) continue;
    const billYm = (b.billing_month && b.billing_month.length === 7)
      ? b.billing_month
      : String(b.end_date || b.bill_date || '').slice(0, 7);
    const hasLoggedDelsInMonth = billYm && (deliveredByMonth.get(billYm) || 0) > 0;
    if (!hasLoggedDelsInMonth) {
      const grossAmt = parseFloat(Number(b.gross_amount || 0).toFixed(2));
      unloggedPastMonthsGross += grossAmt;
      if (grossAmt > 0) {
        passbookEvents.push({
          date: String(b.end_date || b.bill_date || `${billYm}-28`).slice(0, 10),
          priority: 1,
          seq: Number(b.id || 0),
          type: 'BILL',
          title: `Monthly Bill (${b.billing_month || billYm})`,
          subtitle: b.bill_number ? `Invoice ${b.bill_number}` : 'Concluded month bill',
          amount: grossAmt,
          delta: -grossAmt
        });
      }
    }
  }

  for (const dayEntry of dailyMap.values()) {
    const dayAmt = parseFloat(dayEntry.deliveredAmt.toFixed(2));
    if (dayEntry.deliveredItems.length > 0 && dayAmt > 0) {
      passbookEvents.push({
        date: dayEntry.date,
        priority: 2,
        seq: 0,
        type: 'DEDUCTION',
        title: dayEntry.deliveredItems.join(', '),
        subtitle: 'Daily delivery deducted from wallet',
        amount: dayAmt,
        delta: -dayAmt
      });
    } else if (dayEntry.skippedItems.length > 0) {
      passbookEvents.push({
        date: dayEntry.date,
        priority: 2,
        seq: 0,
        type: 'SKIPPED',
        title: `${dayEntry.skippedItems.join(', ')} (Paused / Skipped)`,
        subtitle: 'No deduction for skipped day',
        amount: 0,
        delta: 0
      });
    }
  }

  passbookEvents.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.seq - b.seq;
  });

  let openingCarryover = 0;
  let currentMonthPaid = 0;
  const currentMonthEvents = [];

  for (const ev of passbookEvents) {
    if (ev.date < currentMonthStart) {
      openingCarryover = parseFloat((openingCarryover + ev.delta).toFixed(2));
    } else {
      if (ev.type === 'CREDIT') {
        currentMonthPaid = parseFloat((currentMonthPaid + ev.amount).toFixed(2));
      }
      currentMonthEvents.push(ev);
    }
  }

  // Build current-month-only passbook rows starting with Last Month Advance Leftover / Prev Due (if non-zero)
  const scopedPassbookEvents = [];
  if (Math.abs(openingCarryover) > 0.009) {
    scopedPassbookEvents.push({
      id: `${currentMonthStart}-CARRYOVER`,
      date: currentMonthStart,
      type: openingCarryover > 0 ? 'CREDIT' : 'BILL',
      title: openingCarryover > 0 ? 'Last Month Advance Leftover' : 'Previous Month Due',
      subtitle: openingCarryover > 0 ? 'Carried forward from last month' : 'Pending balance carried from last month',
      amount: Math.abs(openingCarryover),
      delta: openingCarryover
    });
  }
  for (let i = 0; i < currentMonthEvents.length; i++) {
    scopedPassbookEvents.push({
      id: `${currentMonthEvents[i].date}-${currentMonthEvents[i].type}-${i}`,
      ...currentMonthEvents[i]
    });
  }

  let runningBalance = 0;
  const historyWithBalance = scopedPassbookEvents.map((ev) => {
    runningBalance = parseFloat((runningBalance + ev.delta).toFixed(2));
    return {
      id: ev.id,
      date: ev.date,
      type: ev.type,
      title: ev.title,
      subtitle: ev.subtitle,
      amount: ev.amount,
      delta: ev.delta,
      balanceAfter: runningBalance
    };
  });

  const lastMonthLeftover = openingCarryover > 0 ? openingCarryover : 0;
  const currentMonthDelivered = parseFloat((deliveredByMonth.get(currentYm) || 0).toFixed(2));
  const totalConsumed = parseFloat((totalDeliveredAllMonths + unloggedPastMonthsGross).toFixed(2));
  const netWallet = parseFloat((totalFunds - totalConsumed).toFixed(2));

  const walletBalance = netWallet > 0 ? netWallet : 0;
  const exhaustedOverdue = netWallet < 0 ? Math.abs(netWallet) : 0;
  const walletPendingDue = parseFloat(Math.max(defaultPending, exhaustedOverdue).toFixed(2));

  let monthLabel = currentYm;
  try {
    const [cy, cm] = currentYm.split('-').map(Number);
    monthLabel = new Date(cy, cm - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  } catch (e) {}

  return {
    isLivePrepaidWallet: true,
    walletBalance,
    walletPendingDue,
    currentMonth: currentYm,
    currentMonthLabel: monthLabel,
    lastMonthLeftover,
    openingCarryover,
    totalPaid: currentMonthPaid,
    currentMonthPaid,
    totalConsumed: currentMonthDelivered,
    currentMonthDelivered,
    history: historyWithBalance.slice().reverse()
  };
}

module.exports = {
  addDays,
  getPortalSettings,
  getCutoffDateInfo,
  estimateSubscriptionMonthlySummary,
  computeLivePortalWalletSummary,
  isPortalDeliveryMilkOrCurdProduct,
  getPortalAvailableDeliveryProducts,
  handlePortalPause,
  handlePortalResume,
  handlePortalSubscriptionChange,
  reviewPortalRequest,
  writePortalAuditLog
};
