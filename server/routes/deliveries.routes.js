const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { verifyToken } = require('../middleware/auth');
const { calculateDeliveryChargesForCustomerDay } = require('../services/deliveryChargeService');
const { getLocalDateString } = require('../utils/dateUtils');
const { compareCustomersByFlatAndBlock } = require('../utils/flatSort');
const {
  checkCorrectionFinancialSafety,
  correctDelivery,
  getDeliveryCorrectionHistory
} = require('../services/deliveryCorrectionService');
const {
  isCustomerAuthorized,
  isDeliveryAuthorized,
  getDeliveryBoyAuthorizedZoneIds,
  getDeliveryBoyAssignedRouteIds
} = require('../services/routeAuthService');
const {
  syncCouponsForDelivery,
  getDeliveryUnitVolumeLitres,
  withCustomerCouponTxLock
} = require('../services/couponService');

/**
 * Resolves the effective product price for a specific date.
 * If deliveryDate is in the past, looks up the historical unit_price_snapshot recorded on that date
 * or closest preceding date so price changes made later do not retroactively alter past delivery prices.
 */
async function getProductPriceForDate(productId, deliveryDate, fallbackPrice) {
  const today = getLocalDateString();
  if (!deliveryDate || deliveryDate >= today) {
    return Number(fallbackPrice || 0);
  }
  try {
    const sameDay = await db.prepare(`
      SELECT unit_price_snapshot FROM deliveries
      WHERE product_id = ? AND delivery_date = ? AND unit_price_snapshot > 0
      LIMIT 1
    `).get(productId, deliveryDate);
    if (sameDay && Number(sameDay.unit_price_snapshot) > 0) {
      return Number(sameDay.unit_price_snapshot);
    }

    const pastDay = await db.prepare(`
      SELECT unit_price_snapshot FROM deliveries
      WHERE product_id = ? AND delivery_date <= ? AND unit_price_snapshot > 0
      ORDER BY delivery_date DESC, id DESC
      LIMIT 1
    `).get(productId, deliveryDate);
    if (pastDay && Number(pastDay.unit_price_snapshot) > 0) {
      return Number(pastDay.unit_price_snapshot);
    }

    const nextDay = await db.prepare(`
      SELECT unit_price_snapshot FROM deliveries
      WHERE product_id = ? AND delivery_date > ? AND delivery_date < ? AND unit_price_snapshot > 0
      ORDER BY delivery_date ASC, id ASC
      LIMIT 1
    `).get(productId, deliveryDate, today);
    if (nextDay && Number(nextDay.unit_price_snapshot) > 0) {
      return Number(nextDay.unit_price_snapshot);
    }
  } catch (e) {
    console.warn('getProductPriceForDate lookup notice:', e.message);
  }
  return Number(fallbackPrice || 0);
}

/**
 * Ensures pending delivery items exist for a given date based on active customer subscriptions.
 * Works for both House and Bulk/Hotel customers who have active subscriptions.
 */
async function syncDeliveriesForDate(dateStr, deliveryBoyId = null, agentId = null) {
  let authorizedZoneIds = [];
  if (deliveryBoyId) {
    try {
      authorizedZoneIds = await getDeliveryBoyAuthorizedZoneIds(deliveryBoyId, agentId || 1);
    } catch (e) {
      console.warn('Sync route zone lookup warning:', e.message);
    }
  }

  // FAST-PATH: Check if any active subscription on this date is missing from deliveries table.
  // If all deliveries are already generated and up-to-date, return immediately in 1 quick query.
  let missingSql = `
    SELECT s.id 
    FROM subscriptions s
    JOIN customers c ON s.customer_id = c.id
    WHERE s.is_active = 1
      AND s.start_date <= ?
      AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
      AND c.status = 'ACTIVE'
  `;
  const missingParams = [dateStr, dateStr];

  if (agentId) {
    missingSql += ` AND (c.agent_id = ? OR c.agent_id IS NULL)`;
    missingParams.push(agentId);
  }
  if (deliveryBoyId) {
    if (authorizedZoneIds.length > 0) {
      const zPlaceholders = authorizedZoneIds.map(() => '?').join(', ');
      missingSql += ` AND (c.delivery_boy_id = ? OR c.zone_id IN (${zPlaceholders}))`;
      missingParams.push(deliveryBoyId, ...authorizedZoneIds);
    } else {
      missingSql += ` AND c.delivery_boy_id = ?`;
      missingParams.push(deliveryBoyId);
    }
  }

  missingSql += `
      AND NOT EXISTS (
        SELECT 1 FROM deliveries d
        WHERE d.customer_id = s.customer_id
          AND d.delivery_date = ?
          AND (d.product_id = s.product_id OR EXISTS (
            SELECT 1 FROM daily_delivery_requirements r
            WHERE r.customer_id = s.customer_id AND r.product_id = s.product_id
              AND r.delivery_date = ? AND r.status = 'ACTIVE' AND r.target_product_id = d.product_id
          ))
      )
    LIMIT 1
  `;
  missingParams.push(dateStr, dateStr);

  const missingCheck = await db.prepare(missingSql).get(...missingParams);

  let extraReqMissingCheck = null;
  if (!missingCheck) {
    extraReqMissingCheck = await db.prepare(`
      SELECT r.id
      FROM daily_delivery_requirements r
      JOIN customers c ON r.customer_id = c.id
      WHERE r.delivery_date = ? AND r.status = 'ACTIVE'
        AND r.requirement_type IN ('ADD_EXTRA_QUANTITY', 'CHANGE_QUANTITY')
        AND COALESCE(r.effective_quantity, r.required_quantity, 0) > 0
        AND c.status = 'ACTIVE'
        AND NOT EXISTS (
          SELECT 1 FROM deliveries d
          WHERE d.customer_id = r.customer_id
            AND d.delivery_date = ?
            AND d.product_id = COALESCE(r.target_product_id, r.product_id)
        )
      LIMIT 1
    `).get(dateStr, dateStr);
  }

  if (!missingCheck && !extraReqMissingCheck) {
    return;
  }

  // Fetch all active subscriptions and customer details in 1 high-performance batch query
  let subQuery = `
    SELECT s.*, 
           p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
           p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge,
           c.id as customer_id, c.customer_category, c.billing_type, c.delivery_boy_id, c.agent_id as cust_agent_id,
           c.delivery_charge_type as cust_delivery_charge_type, c.custom_delivery_charges as cust_custom_delivery_charges
    FROM subscriptions s
    JOIN customers c ON s.customer_id = c.id
    JOIN products p ON s.product_id = p.id
    WHERE s.is_active = 1
      AND s.start_date <= ?
      AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= ?)
      AND c.status = 'ACTIVE'
  `;
  const subParams = [dateStr, dateStr];

  if (agentId) {
    subQuery += ` AND (c.agent_id = ? OR c.agent_id IS NULL)`;
    subParams.push(agentId);
  }
  if (deliveryBoyId) {
    if (authorizedZoneIds.length > 0) {
      const zPlaceholders = authorizedZoneIds.map(() => '?').join(', ');
      subQuery += ` AND (c.delivery_boy_id = ? OR c.zone_id IN (${zPlaceholders}))`;
      subParams.push(deliveryBoyId, ...authorizedZoneIds);
    } else {
      subQuery += ` AND c.delivery_boy_id = ?`;
      subParams.push(deliveryBoyId);
    }
  }

  const allSubs = await db.prepare(subQuery).all(...subParams);

  // Batch fetch active requirements on this date (including standalone 1-day extra products)
  const allReqs = await db.prepare(`
    SELECT r.*, p.name as req_product_name, p.category as req_category, p.variant_label as req_variant_label,
           p.unit_volume_litres as req_unit_volume_litres, p.selling_price as req_selling_price,
           p.delivery_charge_type as req_delivery_charge_type, p.fixed_delivery_charge as req_fixed_delivery_charge,
           c.customer_category, c.billing_type, c.delivery_boy_id, c.agent_id as cust_agent_id,
           c.delivery_charge_type as cust_delivery_charge_type, c.custom_delivery_charges as cust_custom_delivery_charges
    FROM daily_delivery_requirements r
    JOIN customers c ON r.customer_id = c.id
    JOIN products p ON r.product_id = p.id
    WHERE r.delivery_date = ? AND r.status = 'ACTIVE' AND c.status = 'ACTIVE'
  `).all(dateStr);

  if ((!allSubs || allSubs.length === 0) && (!allReqs || allReqs.length === 0)) return;

  // Batch fetch all existing deliveries on this date
  const allExisting = await db.prepare(`
    SELECT id, customer_id, product_id, status FROM deliveries
    WHERE delivery_date = ?
  `).all(dateStr);

  // Map target products if any requirement swaps product
  const targetProdIds = [...new Set(allReqs.map(r => r.target_product_id).filter(Boolean))];
  const targetProdsMap = new Map();
  if (targetProdIds.length > 0) {
    const qPlaceholders = targetProdIds.map(() => '?').join(',');
    const prods = await db.prepare(`SELECT * FROM products WHERE id IN (${qPlaceholders})`).all(...targetProdIds);
    for (const p of prods) targetProdsMap.set(p.id, p);
  }

  const existingMap = new Map();
  for (const d of allExisting) {
    existingMap.set(`${d.customer_id}_${d.product_id}`, d);
  }

  const reqMap = new Map();
  for (const r of allReqs) {
    reqMap.set(`${r.customer_id}_${r.product_id}`, r);
    if (r.target_product_id) {
      reqMap.set(`${r.customer_id}_target_${r.target_product_id}`, r);
    }
  }

  const insertPending = db.prepare(`
    INSERT INTO deliveries (
      customer_id, delivery_boy_id, delivery_date, product_id,
      product_name_snapshot, category_snapshot, variant_snapshot,
      unit_volume_litres_snapshot, quantity, unit_price_snapshot,
      total_product_amount, delivery_charge_snapshot, total_amount,
      status, notes, agent_id, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
    )
  `);

  // Group subscriptions by customer
  const customerSubsMap = new Map();
  for (const s of (allSubs || [])) {
    if (!customerSubsMap.has(s.customer_id)) {
      customerSubsMap.set(s.customer_id, {
        customer_id: s.customer_id,
        customer_category: s.customer_category,
        delivery_charge_type: s.cust_delivery_charge_type || 'STANDARD',
        custom_delivery_charges: s.cust_custom_delivery_charges,
        billing_type: s.billing_type,
        delivery_boy_id: s.delivery_boy_id,
        agent_id: s.cust_agent_id,
        subs: []
      });
    }
    customerSubsMap.get(s.customer_id).subs.push(s);
  }

  // Ensure customers with standalone 1-day extra requirements (not in subs) are also included
  for (const r of (allReqs || [])) {
    if (!['ADD_EXTRA_QUANTITY', 'CHANGE_QUANTITY'].includes(r.requirement_type)) continue;
    const reqEffQty = Number(r.effective_quantity ?? r.required_quantity ?? r.additional_quantity ?? 0);
    if (reqEffQty <= 0) continue;
    if (agentId && r.cust_agent_id && Number(r.cust_agent_id) !== Number(agentId)) continue;
    if (!customerSubsMap.has(r.customer_id)) {
      customerSubsMap.set(r.customer_id, {
        customer_id: r.customer_id,
        customer_category: r.customer_category,
        delivery_charge_type: r.cust_delivery_charge_type || 'STANDARD',
        custom_delivery_charges: r.cust_custom_delivery_charges,
        billing_type: r.billing_type,
        delivery_boy_id: r.delivery_boy_id,
        agent_id: r.cust_agent_id,
        subs: []
      });
    }
  }

  for (const cust of customerSubsMap.values()) {
    const items = [];
    const subProductIds = new Set();
    for (const s of cust.subs) {
      subProductIds.add(Number(s.product_id));
      const reqRow = reqMap.get(`${cust.customer_id}_${s.product_id}`);
      let effQty = s.quantity;
      let isSkipped = false;
      let reqReason = '';
      let isCustomTarget = false;
      let targetProd = null;

      if (reqRow) {
        if (reqRow.target_product_id && reqRow.target_product_id !== s.product_id) {
          targetProd = targetProdsMap.get(reqRow.target_product_id);
          if (targetProd) isCustomTarget = true;
        }
        if (reqRow.requirement_type === 'SKIP_DELIVERY') {
          effQty = 0;
          isSkipped = true;
          reqReason = reqRow.reason ? `Customer Requirement: ${reqRow.reason}` : 'Customer Requirement: Skip Delivery';
        } else if (reqRow.requirement_type === 'CHANGE_QUANTITY') {
          effQty = reqRow.required_quantity || s.quantity;
          reqReason = reqRow.reason ? `Requirement: ${reqRow.reason}` : '';
        } else if (reqRow.requirement_type === 'ADD_EXTRA_QUANTITY') {
          effQty = s.quantity + (reqRow.additional_quantity || 0);
          reqReason = reqRow.reason ? `Requirement: ${reqRow.reason}` : '';
        }
      }

      const activeProduct = isCustomTarget ? targetProd : s;
      const resolvedProductId = isCustomTarget ? targetProd.id : s.product_id;
      const resolvedProductName = isCustomTarget ? targetProd.name : s.product_name;

      const effSellingPrice = dateStr < getLocalDateString()
        ? await getProductPriceForDate(resolvedProductId, dateStr, activeProduct.selling_price)
        : activeProduct.selling_price;

      items.push({
        subscriptionId: s.id,
        productId: resolvedProductId,
        productName: resolvedProductName,
        category: activeProduct.category,
        variantLabel: activeProduct.variant_label,
        unitVolumeLitres: activeProduct.unit_volume_litres || getDeliveryUnitVolumeLitres({ product_name_snapshot: resolvedProductName, variant_snapshot: activeProduct.variant_label }, activeProduct),
        quantity: effQty,
        normalQuantity: s.quantity,
        sellingPrice: effSellingPrice,
        deliveryChargeType: activeProduct.delivery_charge_type,
        fixedDeliveryCharge: activeProduct.fixed_delivery_charge,
        isSkipped,
        reqReason,
        baseSubscriptionProductId: s.product_id
      });
    }

    // Add standalone 1-day extra products from daily_delivery_requirements not covered by subscriptions
    for (const r of (allReqs || [])) {
      if (Number(r.customer_id) !== Number(cust.customer_id)) continue;
      if (!['ADD_EXTRA_QUANTITY', 'CHANGE_QUANTITY'].includes(r.requirement_type)) continue;
      const targetProd = (r.target_product_id && targetProdsMap.get(r.target_product_id)) || null;
      const resolvedProductId = targetProd ? Number(targetProd.id) : Number(r.product_id);
      if (subProductIds.has(Number(r.product_id)) || subProductIds.has(resolvedProductId)) continue;
      const effQty = Number(r.effective_quantity ?? r.required_quantity ?? r.additional_quantity ?? 0);
      if (effQty <= 0) continue;

      const prodName = targetProd ? targetProd.name : r.req_product_name;
      const prodCat = targetProd ? targetProd.category : r.req_category;
      const prodVar = targetProd ? targetProd.variant_label : r.req_variant_label;
      const prodVol = targetProd ? targetProd.unit_volume_litres : r.req_unit_volume_litres;
      const prodPriceRaw = targetProd ? targetProd.selling_price : r.req_selling_price;
      const prodDelType = targetProd ? targetProd.delivery_charge_type : r.req_delivery_charge_type;
      const prodFixedDel = targetProd ? targetProd.fixed_delivery_charge : r.req_fixed_delivery_charge;
      const effSellingPrice = dateStr < getLocalDateString()
        ? await getProductPriceForDate(resolvedProductId, dateStr, prodPriceRaw)
        : prodPriceRaw;

      items.push({
        subscriptionId: null,
        productId: resolvedProductId,
        productName: prodName,
        category: prodCat,
        variantLabel: prodVar,
        unitVolumeLitres: prodVol || getDeliveryUnitVolumeLitres({ product_name_snapshot: prodName, variant_snapshot: prodVar }, { variant_label: prodVar }),
        quantity: effQty,
        normalQuantity: 0,
        sellingPrice: effSellingPrice,
        deliveryChargeType: prodDelType,
        fixedDeliveryCharge: prodFixedDel,
        isSkipped: false,
        reqReason: r.reason || 'One-Day Extra Delivery',
        baseSubscriptionProductId: null
      });
    }

    // If all items already exist in deliveries table, skip customer completely
    const hasMissing = items.some((item) => !existingMap.has(`${cust.customer_id}_${item.productId}`));
    if (!hasMissing) continue;

    const calculated = calculateDeliveryChargesForCustomerDay(
      cust,
      items.filter(it => it.quantity > 0),
      cust.billing_type
    );

    for (const item of items) {
      if (item.baseSubscriptionProductId && item.productId !== item.baseSubscriptionProductId) {
        const oldKey = `${cust.customer_id}_${item.baseSubscriptionProductId}`;
        const oldBaseDel = existingMap.get(oldKey);
        if (oldBaseDel) {
          await db.prepare('DELETE FROM deliveries WHERE id = ?').run(oldBaseDel.id);
          existingMap.delete(oldKey);
        }
      }

      const itemKey = `${cust.customer_id}_${item.productId}`;
      const exist = existingMap.get(itemKey);
      if (!exist) {
        if (item.isSkipped) {
          const insertRes = await insertPending.run(
            cust.customer_id,
            cust.delivery_boy_id || null,
            dateStr,
            item.productId,
            item.productName,
            item.category,
            item.variantLabel,
            item.unitVolumeLitres,
            item.normalQuantity,
            item.sellingPrice,
            0,
            0,
            0,
            'SKIPPED',
            item.reqReason || 'Customer Requirement: Skip Delivery',
            cust.agent_id || agentId || 1
          );
          existingMap.set(itemKey, { id: insertRes.lastInsertRowid, status: 'SKIPPED' });
        } else {
          const calcItem = calculated.find(c => c.productId === item.productId);
          const qty = item.quantity;
          const totalProductAmount = parseFloat((item.sellingPrice * qty).toFixed(2));
          const deliveryCharge = calcItem ? (calcItem.deliveryCharge || 0) : 0;
          const totalAmount = parseFloat((totalProductAmount + deliveryCharge).toFixed(2));

          const insertRes = await insertPending.run(
            cust.customer_id,
            cust.delivery_boy_id || null,
            dateStr,
            item.productId,
            item.productName,
            item.category,
            item.variantLabel,
            item.unitVolumeLitres,
            qty,
            item.sellingPrice,
            totalProductAmount,
            deliveryCharge,
            totalAmount,
            'PENDING',
            item.reqReason || '',
            cust.agent_id || agentId || 1
          );
          existingMap.set(itemKey, { id: insertRes.lastInsertRowid, status: 'PENDING' });
        }
      }
    }
  }
}

// Get deliveries for a date with full filters (Includes active Bulk Customers starting with 0 products)
router.get('/', verifyToken, async (req, res) => {
  try {
    const { date, status, delivery_boy_id, customer_id, route, route_id } = req.query;
    const targetDate = date || getLocalDateString();
    const agentId = req.agentId || 1;

    let authorizedZoneIds = [];
    if (req.user.role === 'DELIVERY_BOY') {
      const assignedRouteIds = await getDeliveryBoyAssignedRouteIds(req.user.id, agentId);
      // If delivery boy has no routes assigned, return empty list []
      if (assignedRouteIds.length === 0) {
        return res.json([]);
      }
      authorizedZoneIds = await getDeliveryBoyAuthorizedZoneIds(req.user.id, agentId);
    }

    // Sync deliveries from active subscriptions for HOUSE customers
    const reqDboyId = req.user.role === 'DELIVERY_BOY' ? req.user.id : delivery_boy_id;
    await syncDeliveriesForDate(targetDate, reqDboyId, agentId);

    let query = `
      SELECT d.*, 
             c.name as customer_name, c.phone as customer_phone, c.address as customer_address,
             c.route as customer_route, c.customer_category, c.billing_type,
             c.delivery_charge_type, c.custom_delivery_charges,
             c.serial_no as customer_serial_no, c.serial_no,
             c.coupon_balance, c.advance_balance, c.pending_balance,
             c.zone_id, c.flat_no,
             z.name as zone_name, z.address as zone_address, z.route_order as zone_route_order, z.image_url as zone_image_url,
             z.route_id,
             u.name as delivery_boy_name,
             p.image_url as product_image_url,
             p.is_coupon_eligible,
             s.quantity as subscription_quantity,
             s.product_id as subscription_product_id,
             r.id as requirement_id,
             COALESCE(r.requirement_type, 'NORMAL') as requirement_type,
             r.product_id as req_base_product_id,
             r.target_product_id,
             r.normal_quantity as req_normal_quantity,
             r.required_quantity as req_required_quantity,
             r.additional_quantity as req_additional_quantity,
             r.reason as requirement_reason
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      LEFT JOIN zones z ON c.zone_id = z.id
      LEFT JOIN products p ON d.product_id = p.id
      LEFT JOIN users u ON d.delivery_boy_id = u.id
      LEFT JOIN daily_delivery_requirements r 
        ON r.customer_id = d.customer_id 
        AND (r.target_product_id = d.product_id OR r.product_id = d.product_id)
        AND r.delivery_date = d.delivery_date 
        AND r.status = 'ACTIVE'
      LEFT JOIN subscriptions s
        ON s.customer_id = d.customer_id
        AND (s.product_id = d.product_id OR (r.product_id IS NOT NULL AND s.product_id = r.product_id))
        AND s.is_active = 1
        AND s.start_date <= d.delivery_date
        AND (s.end_date IS NULL OR s.end_date = '' OR s.end_date >= d.delivery_date)
      WHERE d.delivery_date = ? AND (d.agent_id = ? OR c.agent_id = ?)
    `;
    const params = [targetDate, agentId, agentId];

    if (req.user.role === 'DELIVERY_BOY') {
      if (authorizedZoneIds.length > 0) {
        const zonePlaceholders = authorizedZoneIds.map(() => '?').join(', ');
        query += ` AND (d.delivery_boy_id = ? OR c.zone_id IN (${zonePlaceholders}))`;
        params.push(req.user.id, ...authorizedZoneIds);
      } else {
        query += ` AND d.delivery_boy_id = ?`;
        params.push(req.user.id);
      }
    } else if (delivery_boy_id) {
      query += ` AND d.delivery_boy_id = ?`;
      params.push(delivery_boy_id);
    }

    if (route_id) {
      query += ` AND z.route_id = ?`;
      params.push(route_id);
    }

    if (customer_id) {
      query += ` AND d.customer_id = ?`;
      params.push(customer_id);
    }

    if (status) {
      query += ` AND d.status = ?`;
      params.push(status);
    }

    if (route) {
      query += ` AND c.route LIKE ?`;
      params.push(`%${route}%`);
    }

    query += ` ORDER BY CASE WHEN c.serial_no IS NULL OR c.serial_no = 0 THEN 1 ELSE 0 END, c.serial_no ASC, c.route ASC, c.name ASC, d.id ASC`;

    // Also include active BULK_HOTEL customers who have 0 deliveries for targetDate yet
    // so the Delivery Boy / Admin can always see their Bulk Order Card ready for manual entry
    let bulkCustQuery = `
      SELECT c.id as customer_id, c.name as customer_name, c.phone as customer_phone,
              c.address as customer_address, c.route as customer_route,
              c.serial_no as customer_serial_no, c.serial_no,
              c.coupon_balance, c.advance_balance, c.pending_balance,
              c.zone_id, c.flat_no,
              z.name as zone_name, z.address as zone_address, z.route_order as zone_route_order,
              z.route_id,
              c.customer_category, c.billing_type, c.delivery_boy_id,
              u.name as delivery_boy_name
      FROM customers c
      LEFT JOIN zones z ON c.zone_id = z.id
      LEFT JOIN users u ON c.delivery_boy_id = u.id
      WHERE c.status = 'ACTIVE' AND c.customer_category = 'BULK_HOTEL' AND c.agent_id = ?
    `;
    const bulkParams = [agentId];

    if (req.user.role === 'DELIVERY_BOY') {
      if (authorizedZoneIds.length > 0) {
        const zonePlaceholders = authorizedZoneIds.map(() => '?').join(', ');
        bulkCustQuery += ` AND (c.delivery_boy_id = ? OR c.zone_id IN (${zonePlaceholders}))`;
        bulkParams.push(req.user.id, ...authorizedZoneIds);
      } else {
        bulkCustQuery += ` AND c.delivery_boy_id = ?`;
        bulkParams.push(req.user.id);
      }
    } else if (delivery_boy_id) {
      bulkCustQuery += ` AND c.delivery_boy_id = ?`;
      bulkParams.push(delivery_boy_id);
    }

    if (route_id) {
      bulkCustQuery += ` AND z.route_id = ?`;
      bulkParams.push(route_id);
    }

    if (customer_id) {
      bulkCustQuery += ` AND c.id = ?`;
      bulkParams.push(customer_id);
    }

    if (route) {
      bulkCustQuery += ` AND c.route LIKE ?`;
      bulkParams.push(`%${route}%`);
    }

    // Execute deliveries, bulk customers, and day payments queries in parallel
    const [deliveries, allBulkCusts, dayPayments] = await Promise.all([
      db.prepare(query).all(...params),
      db.prepare(bulkCustQuery).all(...bulkParams),
      db.prepare(`
        SELECT p.id, p.receipt_number, p.customer_id, p.payment_type, p.amount,
               p.payment_date, p.payment_method, p.reference_number, p.notes,
               p.created_at, p.recorded_by_user_id, u.name as recorded_by_name
        FROM payments p
        LEFT JOIN users u ON p.recorded_by_user_id = u.id
        WHERE p.payment_date = ? AND (p.agent_id = ? OR p.agent_id IS NULL) AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
        ORDER BY p.id DESC
      `).all(targetDate, agentId)
    ]);
    const existingDeliveryCustIds = new Set(deliveries.map(d => d.customer_id));

    // For bulk customers with no delivery rows today, append empty placeholder
    for (const bCust of allBulkCusts) {
      if (!existingDeliveryCustIds.has(bCust.customer_id)) {
        deliveries.push({
          id: `bulk_empty_${bCust.customer_id}`,
          customer_id: bCust.customer_id,
          delivery_boy_id: bCust.delivery_boy_id,
          delivery_date: targetDate,
          product_id: null,
          product_name_snapshot: null,
          category_snapshot: null,
          variant_snapshot: null,
          unit_volume_litres_snapshot: 0,
          quantity: 0,
          unit_price_snapshot: 0,
          total_product_amount: 0,
          delivery_charge_snapshot: 0,
          total_amount: 0,
          status: 'PENDING',
          notes: null,
          customer_name: bCust.customer_name,
          customer_phone: bCust.customer_phone,
          customer_address: bCust.customer_address,
          customer_route: bCust.customer_route,
          customer_serial_no: bCust.serial_no || bCust.customer_serial_no || 0,
          customer_category: 'BULK_HOTEL',
          billing_type: bCust.billing_type,
          delivery_boy_name: bCust.delivery_boy_name,
          requirement_type: 'NORMAL',
          zone_id: bCust.zone_id || null,
          zone_name: bCust.zone_name || 'Bulk & Hotel Orders',
          zone_address: bCust.zone_address || '',
          zone_route_order: bCust.zone_route_order || 0,
          flat_no: bCust.flat_no || ''
        });
      }
    }

    // Sort deliveries by Zone route order, then strictly by Block & Flat Number inside each zone
    deliveries.sort((a, b) => {
      const zOrderDiff = (Number(a.zone_route_order) || 999999) - (Number(b.zone_route_order) || 999999);
      if (zOrderDiff !== 0) return zOrderDiff;
      const zIdDiff = (Number(a.zone_id) || 999999) - (Number(b.zone_id) || 999999);
      if (zIdDiff !== 0) return zIdDiff;
      return compareCustomersByFlatAndBlock(a, b);
    });

    // Attach payments recorded for targetDate (already fetched in parallel above)
    try {
      const paymentsByCustomer = {};
      for (const p of (dayPayments || [])) {
        if (!paymentsByCustomer[p.customer_id]) {
          paymentsByCustomer[p.customer_id] = [];
        }
        paymentsByCustomer[p.customer_id].push(p);
      }

      for (const d of deliveries) {
        const custPayments = paymentsByCustomer[d.customer_id] || [];
        d.today_payments = custPayments;
        d.paid_today_amount = custPayments.reduce((sum, cp) => sum + (Number(cp.amount) || 0), 0);
      }
    } catch (payErr) {
      console.warn('Attach day payments for deliveries warning:', payErr.message);
    }

    // Fetch coupon breakdown by category (Milk, Curd) and product for coupon customers
    try {
      const distinctCustIds = [...new Set(deliveries.map(d => d.customer_id).filter(Boolean))];
      if (distinctCustIds.length > 0) {
        const placeholders = distinctCustIds.map(() => '?').join(', ');
        const activeBooks = await db.prepare(`
          SELECT cb.id, cb.customer_id, cb.product_id, cb.remaining_coupons, cb.total_coupons,
                 p.name as product_name, p.variant_label as product_variant,
                 COALESCE(p.category, 'Milk') as product_category
          FROM coupon_books cb
          LEFT JOIN products p ON cb.product_id = p.id
          WHERE cb.customer_id IN (${placeholders}) AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
          ORDER BY cb.issue_date ASC, cb.id ASC
        `).all(...distinctCustIds);

        const couponBreakdownByCustomer = {};
        for (const b of activeBooks) {
          const cid = b.customer_id;
          if (!couponBreakdownByCustomer[cid]) {
            couponBreakdownByCustomer[cid] = {
              total: 0,
              by_category: { Milk: 0, Curd: 0 },
              by_product: {},
              books: []
            };
          }
          const cData = couponBreakdownByCustomer[cid];
          const rem = parseInt(b.remaining_coupons, 10) || 0;
          cData.total += rem;

          // Categorize as Curd or Milk
          const isCurd = (b.product_category || '').toLowerCase().includes('curd') || 
                        (b.product_name || '').toLowerCase().includes('curd');
          const cat = isCurd ? 'Curd' : 'Milk';
          cData.by_category[cat] = (cData.by_category[cat] || 0) + rem;

          if (b.product_id) {
            cData.by_product[b.product_id] = (cData.by_product[b.product_id] || 0) + rem;
          }

          cData.books.push({
            id: b.id,
            product_id: b.product_id,
            product_name: b.product_name,
            product_variant: b.product_variant,
            category: cat,
            remaining_coupons: rem,
            total_coupons: b.total_coupons
          });
        }

        for (const d of deliveries) {
          const custBal = parseInt(d.coupon_balance, 10) || 0;
          let cBreakdown = couponBreakdownByCustomer[d.customer_id];
          if (!cBreakdown) {
            cBreakdown = {
              total: custBal,
              by_category: {
                Milk: custBal,
                Curd: 0
              },
              by_product: {},
              books: []
            };
          } else if (custBal > cBreakdown.total) {
            // Include any unbooked or leftover physical coupon balance in Milk category
            const excess = custBal - cBreakdown.total;
            cBreakdown.total = custBal;
            cBreakdown.by_category.Milk = (cBreakdown.by_category.Milk || 0) + excess;
          }
          d.customer_coupon_breakdown = cBreakdown;

          // Determine item coupon balance
          const isItemCurd = (d.category_snapshot || '').toLowerCase().includes('curd') || 
                            (d.product_name_snapshot || '').toLowerCase().includes('curd');
          const itemCat = isItemCurd ? 'Curd' : 'Milk';

          let itemBal = 0;
          if (d.product_id && cBreakdown.by_product[d.product_id] !== undefined) {
            itemBal = cBreakdown.by_product[d.product_id];
          } else {
            itemBal = cBreakdown.by_category[itemCat] || 0;
          }
          d.item_coupon_balance = itemBal;
          d.item_coupon_category = itemCat;
        }
      }
    } catch (cpnErr) {
      console.warn('Fetch coupon breakdown warning:', cpnErr.message);
    }

    res.json(deliveries);
  } catch (err) {
    console.error('Fetch deliveries error:', err);
    res.status(500).json({ error: 'Failed to fetch deliveries' });
  }
});

// Bulk Customer Manual Products Management (Add, Edit Quantity, Remove)
router.post('/bulk-manage', verifyToken, async (req, res) => {
  try {
    const { customer_id, delivery_date, items, notes } = req.body;

    if (!customer_id || !delivery_date || !Array.isArray(items)) {
      return res.status(400).json({ error: 'Customer, date, and items array are required.' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found.' });
    }

    // Authorization check for Delivery Boy
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customer_id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this customer.' });
      }
    }

    const deliveryBoyId = req.user.role === 'DELIVERY_BOY' ? req.user.id : (customer.delivery_boy_id || null);
    const targetDate = delivery_date;

    // 1. Revert any previously deducted coupons before deleting previous delivery rows for this customer on this date
    const existingToReplace = await db.prepare('SELECT id FROM deliveries WHERE customer_id = ? AND delivery_date = ?').all(customer.id, targetDate);
    for (const oldDel of existingToReplace) {
      await syncCouponsForDelivery(oldDel.id, {
        forceTarget: 0,
        reason: 'Delivery replaced via bulk product override',
        userId: req.user?.id,
        actorName: req.user?.name || req.user?.role
      });
    }
    await db.prepare('DELETE FROM deliveries WHERE customer_id = ? AND delivery_date = ?').run(customer.id, targetDate);

    // 2. Insert new items
    const insertStmt = db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_boy_id, delivery_date, product_id,
        product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount,
        status, notes, agent_id, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, 0, ?,
        'PENDING', ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `);

    for (const item of items) {
      const prodId = parseInt(item.product_id, 10);
      const qty = parseInt(item.quantity, 10);
      if (!prodId || isNaN(qty) || qty <= 0) continue;

      const product = await db.prepare('SELECT * FROM products WHERE id = ?').get(prodId);
      if (!product) continue;

      const totalProductAmount = parseFloat((product.selling_price * qty).toFixed(2));
      await insertStmt.run(
        customer.id,
        deliveryBoyId,
        targetDate,
        product.id,
        product.name,
        product.category,
        product.variant_label,
        product.unit_volume_litres || 0,
        qty,
        product.selling_price,
        totalProductAmount,
        totalProductAmount,
        notes ? `Bulk: ${notes}` : 'Bulk Daily Order',
        customer.agent_id || req.agentId || 1
      );
    }

    const updatedDeliveries = await db.prepare(`
      SELECT d.*, c.name as customer_name, c.phone as customer_phone, c.address as customer_address,
             c.route as customer_route, c.customer_category, c.billing_type, u.name as delivery_boy_name
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      LEFT JOIN users u ON d.delivery_boy_id = u.id
      WHERE d.customer_id = ? AND d.delivery_date = ?
    `).all(customer.id, targetDate);

    res.json({
      message: 'Bulk order products saved successfully.',
      deliveries: updatedDeliveries
    });
  } catch (err) {
    console.error('Bulk manage products error:', err);
    res.status(500).json({ error: err.message || 'Failed to save bulk products.' });
  }
});

// Bulk Customer Delivery Confirmation (Marks all products for this customer on this date as DELIVERED)
router.post('/bulk-deliver', verifyToken, async (req, res) => {
  try {
    const { customer_id, delivery_date } = req.body;

    if (!customer_id || !delivery_date) {
      return res.status(400).json({ error: 'Customer ID and delivery date are required.' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found.' });
    }

    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customer_id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this customer.' });
      }
    }

    const targetDate = delivery_date;
    const existing = await db.prepare('SELECT * FROM deliveries WHERE customer_id = ? AND delivery_date = ?').all(customer.id, targetDate);

    if (existing.length === 0) {
      return res.status(400).json({ error: 'No products added yet. Please add products before marking delivered.' });
    }

    await withCustomerCouponTxLock(customer.id, async () => {
      await db.prepare(`
        UPDATE deliveries
        SET status = 'DELIVERED', updated_at = datetime('now', 'localtime')
        WHERE customer_id = ? AND delivery_date = ?
      `).run(customer.id, targetDate);

      // Sync coupons atomically for all deliveries on this date (idempotent)
      for (const d of existing) {
        await syncCouponsForDelivery(d.id, {
          reason: 'Bulk customer delivery marked DELIVERED',
          userId: req.user?.id,
          actorName: req.user?.name || req.user?.role
        });
      }
    });

    // Refresh monthly bill if exists
    const billingMonth = targetDate.slice(0, 7);
    try {
      const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
      await syncCustomerBillingAfterSubscriptionChange(customer.id, billingMonth);
    } catch (e) {
      console.warn('Auto bill refresh on bulk deliver notice:', e.message);
    }

    res.json({
      message: `Bulk delivery for ${customer.name} marked as DELIVERED.`
    });
  } catch (err) {
    console.error('Bulk deliver error:', err);
    res.status(500).json({ error: err.message || 'Failed to mark bulk delivery as delivered.' });
  }
});

// Helper: Recalculates delivery charges and amounts for a single customer on a given day
async function recalculateCustomerDayDeliveries(customerId, deliveryDate) {
  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return;

  const dayDeliveries = await db.prepare(`
    SELECT d.*, p.delivery_charge_type, p.fixed_delivery_charge
    FROM deliveries d
    LEFT JOIN products p ON d.product_id = p.id
    WHERE d.customer_id = ? AND d.delivery_date = ?
  `).all(customerId, deliveryDate);

  const nonSkippedItems = [];
  for (const d of dayDeliveries) {
    if (d.status !== 'SKIPPED' && d.quantity > 0) {
      nonSkippedItems.push({
        deliveryId: d.id,
        productId: d.product_id,
        productName: d.product_name_snapshot,
        category: d.category_snapshot,
        variantLabel: d.variant_snapshot,
        unitVolumeLitres: d.unit_volume_litres_snapshot,
        quantity: d.quantity,
        sellingPrice: d.unit_price_snapshot,
        deliveryChargeType: d.delivery_charge_type || 'MILK_RULE',
        fixedDeliveryCharge: d.fixed_delivery_charge || 0
      });
    }
  }

  const calculated = calculateDeliveryChargesForCustomerDay(customer, nonSkippedItems, customer.billing_type);
  if (calculated.validationError) {
    return res.status(400).json({ error: calculated.validationError });
  }

  for (const d of dayDeliveries) {
    if (d.status === 'SKIPPED' || d.quantity === 0) {
      await db.prepare(`
        UPDATE deliveries
        SET total_product_amount = 0,
            delivery_charge_snapshot = 0,
            total_amount = 0,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(d.id);
    } else {
      const calc = calculated.find(c => c.deliveryId === d.id);
      const delCharge = calc ? (calc.deliveryCharge || 0) : 0;
      const productAmt = parseFloat((d.unit_price_snapshot * d.quantity).toFixed(2));
      const totAmt = parseFloat((productAmt + delCharge).toFixed(2));

      await db.prepare(`
        UPDATE deliveries
        SET total_product_amount = ?,
            delivery_charge_snapshot = ?,
            total_amount = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(productAmt, delCharge, totAmt, d.id);
    }
  }

  // Refresh monthly bill if exists and unpaid (except for PREPAID advance bills)
  const billingMonth = deliveryDate.slice(0, 7);
  const existingBill = await db.prepare(`
    SELECT id, billing_type, paid_amount FROM bills WHERE customer_id = ? AND billing_month = ?
  `).get(customerId, billingMonth);

  if (existingBill && !existingBill.paid_amount && existingBill.billing_type !== 'PREPAID' && existingBill.billing_type !== 'WEEKLY' && customer.billing_type !== 'WEEKLY' && customer.billing_type !== 'COUPON') {
    try {
      const { generateBillForCustomer } = require('../services/billingService');
      await generateBillForCustomer(customer, billingMonth, { billingBasis: 'AUTO', forceRegenerate: true });
    } catch (e) {
      console.warn('Auto bill refresh on day recalculation notice:', e.message);
    }
  }
}

// Mark / Update delivery status (DELIVERED, SKIPPED, PENDING)
router.put('/:id/status', verifyToken, async (req, res) => {
  try {
    const deliveryId = req.params.id;
    const { status, notes } = req.body;

    if (!['DELIVERED', 'SKIPPED', 'PENDING', 'MISSED'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const delivery = await db.prepare(`
      SELECT d.*, c.billing_type, c.customer_category, c.coupon_balance
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      WHERE d.id = ?
    `).get(deliveryId);
    if (!delivery) {
      return res.status(404).json({ error: 'Delivery record not found' });
    }

    // If Delivery Boy, ensure they are authorized for this delivery via route hierarchy
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isDeliveryAuthorized(deliveryId, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized to update this delivery' });
      }
    }

    // If delivery is currently DELIVERED and has a paid bill, protect financial history
    if (delivery.status === 'DELIVERED' && status !== 'DELIVERED') {
      const safety = await checkCorrectionFinancialSafety(deliveryId, req.user);
      if (!safety.isSafe && safety.isLocked) {
        return res.status(409).json({ error: safety.reason });
      }
    }

    await withCustomerCouponTxLock(delivery.customer_id, async () => {
      if (typeof db.query === 'function') {
        await db.prepare('SELECT id FROM deliveries WHERE id = ? FOR UPDATE').get(deliveryId);
      }

      await db.prepare(`
        UPDATE deliveries
        SET status = ?, notes = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(status, notes !== undefined ? notes : delivery.notes, deliveryId);

      // Handle coupon deduction or restoration atomically inside the same customer/delivery transaction lock
      await syncCouponsForDelivery(deliveryId, {
        reason: status === 'DELIVERED'
          ? `Marked DELIVERED (${req.user?.role || 'USER'})`
          : `Status updated from ${delivery.status} to ${status}`,
        userId: req.user?.id,
        actorName: req.user?.name || req.user?.role
      });
    });

    // If payment details provided (e.g. daily cash / spot payment collected at location)
    let recordedPayment = null;
    if (req.body.payment && parseFloat(req.body.payment.amount) > 0) {
      try {
        const { recordPaymentTransaction } = require('../services/billingService');
        const pAmt = parseFloat(req.body.payment.amount);
        const pMethod = req.body.payment.payment_method || 'CASH';
        const pNotes = req.body.payment.notes || `Collected on delivery by ${req.user.name || 'Delivery Boy'}`;
        recordedPayment = await recordPaymentTransaction({
          customerId: delivery.customer_id,
          billId: null,
          amount: pAmt,
          paymentDate: delivery.delivery_date,
          paymentType: 'DIRECT_PAYMENT',
          paymentMethod: ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'].includes(pMethod) ? pMethod : 'CASH',
          referenceNumber: req.body.payment.reference_number || '',
          notes: pNotes,
          recordedByUserId: req.user.id,
          idempotencyKey: req.body.payment.idempotency_key || req.headers['idempotency-key'] || null
        });
      } catch (payErr) {
        console.error('Payment recording on delivery status update error:', payErr);
      }
    }

    // Recalculate amounts/charges only when transitioning to/from SKIPPED or payment/zero-qty changes
    const needsDayRecalc = delivery.status === 'SKIPPED' || status === 'SKIPPED' || Number(delivery.quantity || 0) === 0 || Boolean(recordedPayment);
    if (needsDayRecalc) {
      await recalculateCustomerDayDeliveries(delivery.customer_id, delivery.delivery_date);
    }

    // If customer has no active subscriptions or already has a delivered bill, sync bill & pending balance
    if (delivery.billing_type !== 'WEEKLY' && delivery.billing_type !== 'COUPON') {
      try {
        const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
        const delMonth = delivery.delivery_date.slice(0, 7);
        const [hasActiveSub, existingDelBill] = await Promise.all([
          db.prepare(`
            SELECT COUNT(*) as count FROM subscriptions
            WHERE customer_id = ? AND is_active = 1
              AND start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
          `).get(delivery.customer_id, `${delMonth}-31`, `${delMonth}-01`),
          db.prepare(`
            SELECT id FROM bills WHERE customer_id = ? AND billing_month = ? AND (notes LIKE '%Delivered Milk%' OR total_deliveries_count < 28)
          `).get(delivery.customer_id, delMonth)
        ]);

        if (!hasActiveSub || Number(hasActiveSub.count) === 0 || existingDelBill) {
          await syncCustomerBillingAfterSubscriptionChange(delivery.customer_id, delMonth);
        }
      } catch (syncErr) {
        console.warn('Delivery status bill sync notice:', syncErr.message);
      }
    }

    const [updated, custPayments] = await Promise.all([
      db.prepare(`
        SELECT d.*, c.name as customer_name, c.phone as customer_phone, c.address as customer_address,
               c.route as customer_route, c.customer_category, c.billing_type,
               c.coupon_balance as customer_coupon_balance,
               c.serial_no as customer_serial_no, c.serial_no,
               p.image_url as product_image_url,
               u.name as delivery_boy_name
        FROM deliveries d
        JOIN customers c ON d.customer_id = c.id
        LEFT JOIN products p ON d.product_id = p.id
        LEFT JOIN users u ON d.delivery_boy_id = u.id
        WHERE d.id = ?
      `).get(deliveryId),
      Promise.resolve().then(() => db.prepare(`
        SELECT p.id, p.receipt_number, p.customer_id, p.payment_type, p.amount,
               p.payment_date, p.payment_method, p.reference_number, p.notes,
               p.created_at, p.recorded_by_user_id, u.name as recorded_by_name
        FROM payments p
        LEFT JOIN users u ON p.recorded_by_user_id = u.id
        WHERE p.customer_id = ? AND p.payment_date = ? AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
        ORDER BY p.id DESC
      `).all(delivery.customer_id, delivery.delivery_date)).catch(() => [])
    ]);

    if (updated) {
      updated.today_payments = custPayments || [];
      updated.paid_today_amount = (custPayments || []).reduce((sum, cp) => sum + (Number(cp.amount) || 0), 0);
      if (recordedPayment) {
        updated.recorded_payment = recordedPayment;
      }
    }

    res.json(updated);
  } catch (err) {
    console.error('Update delivery status error:', err);
    res.status(500).json({ error: err.message || 'Failed to update delivery status' });
  }
});

// Bulk mark deliveries (e.g. "Mark all as delivered")
router.post('/bulk-status', verifyToken, async (req, res) => {
  try {
    const { deliveryIds, status, notes, payment } = req.body;
    if (!Array.isArray(deliveryIds) || deliveryIds.length === 0) {
      return res.status(400).json({ error: 'deliveryIds array is required' });
    }

    if (!['DELIVERED', 'SKIPPED', 'PENDING', 'MISSED'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const placeholders = deliveryIds.map(() => '?').join(',');
    const allDels = await db.prepare(`
      SELECT d.id, d.customer_id, d.delivery_date, d.delivery_boy_id, d.status, d.quantity, c.billing_type
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      WHERE d.id IN (${placeholders})
    `).all(...deliveryIds);

    const authorizedDels = [];
    for (const d of allDels) {
      if (req.user.role === 'DELIVERY_BOY') {
        const authorized = await isDeliveryAuthorized(d.id, req.user, req.agentId || 1);
        if (!authorized) continue;
      }
      authorizedDels.push(d);
    }

    if (authorizedDels.length === 0) {
      return res.json({ message: 'No authorized deliveries to update' });
    }

    const authorizedIds = authorizedDels.map(d => d.id);
    const authPlaceholders = authorizedIds.map(() => '?').join(',');

    await db.prepare(`
      UPDATE deliveries
      SET status = ?, notes = COALESCE(?, notes), updated_at = datetime('now', 'localtime')
      WHERE id IN (${authPlaceholders})
    `).run(status, notes || null, ...authorizedIds);

    // If payment details provided in bulk status update
    let recordedPayment = null;
    if (payment && parseFloat(payment.amount) > 0 && authorizedDels.length > 0) {
      try {
        const targetCustomerId = authorizedDels[0].customer_id;
        const targetDate = authorizedDels[0].delivery_date;
        const { recordPaymentTransaction } = require('../services/billingService');
        const pAmt = parseFloat(payment.amount);
        const pMethod = payment.payment_method || 'CASH';
        const pNotes = payment.notes || `Collected on delivery by ${req.user.name || 'Delivery Boy'}`;
        recordedPayment = await recordPaymentTransaction({
          customerId: targetCustomerId,
          billId: null,
          amount: pAmt,
          paymentDate: targetDate,
          paymentType: 'DIRECT_PAYMENT',
          paymentMethod: ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'].includes(pMethod) ? pMethod : 'CASH',
          referenceNumber: payment.reference_number || '',
          notes: pNotes,
          recordedByUserId: req.user.id,
          idempotencyKey: payment.idempotency_key || req.headers['idempotency-key'] || null
        });
      } catch (payErr) {
        console.error('Payment recording on bulk delivery status update error:', payErr);
      }
    }

    // Sync coupons atomically per customer so bulk retries or concurrent edits never race
    for (const d of authorizedDels) {
      try {
        await withCustomerCouponTxLock(d.customer_id, async () => {
          await syncCouponsForDelivery(d.id, {
            reason: status === 'DELIVERED' ? `Bulk marked DELIVERED` : `Bulk status updated to ${status}`,
            userId: req.user?.id,
            actorName: req.user?.name || req.user?.role
          });
        });
      } catch (e) {
        console.warn('Coupon sync warning on bulk status for delivery', d.id, ':', e.message);
      }
    }

    const customerDaysToRecalc = new Map();
    const customerMonthsToSync = new Map();
    for (const d of authorizedDels) {
      const key = `${d.customer_id}_${d.delivery_date}`;
      const needsRecalc = d.status === 'SKIPPED' || status === 'SKIPPED' || Number(d.quantity || 0) === 0 || Boolean(recordedPayment);
      if (needsRecalc) {
        customerDaysToRecalc.set(key, { customerId: d.customer_id, deliveryDate: d.delivery_date });
      }
      if (d.billing_type !== 'WEEKLY' && d.billing_type !== 'COUPON') {
        customerMonthsToSync.set(`${d.customer_id}_${d.delivery_date.slice(0, 7)}`, {
          customerId: d.customer_id,
          month: d.delivery_date.slice(0, 7)
        });
      }
    }

    // Recalculate only affected customer days where totals changed
    for (const { customerId, deliveryDate } of customerDaysToRecalc.values()) {
      await recalculateCustomerDayDeliveries(customerId, deliveryDate);
    }

    // Sync billing & pending balance for affected non-weekly/non-coupon customers without active subscriptions
    if (customerMonthsToSync.size > 0) {
      try {
        const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
        for (const { customerId: cId, month: dMonth } of customerMonthsToSync.values()) {
          const [hasActiveSub, existingDelBill] = await Promise.all([
            db.prepare(`
              SELECT COUNT(*) as count FROM subscriptions
              WHERE customer_id = ? AND is_active = 1
                AND start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
            `).get(Number(cId), `${dMonth}-31`, `${dMonth}-01`),
            db.prepare(`
              SELECT id FROM bills WHERE customer_id = ? AND billing_month = ? AND (notes LIKE '%Delivered Milk%' OR total_deliveries_count < 28)
            `).get(Number(cId), dMonth)
          ]);

          if (!hasActiveSub || Number(hasActiveSub.count) === 0 || existingDelBill) {
            await syncCustomerBillingAfterSubscriptionChange(Number(cId), dMonth);
          }
        }
      } catch (bulkBillSyncErr) {
        console.warn('Bulk delivery bill sync notice:', bulkBillSyncErr.message);
      }
    }

    const updatedDeliveries = await Promise.resolve().then(() => db.prepare(`
      SELECT d.*, c.name as customer_name, c.phone as customer_phone, c.address as customer_address,
             c.route as customer_route, c.customer_category, c.billing_type,
             c.coupon_balance as customer_coupon_balance,
             c.serial_no as customer_serial_no, c.serial_no,
             p.image_url as product_image_url,
             u.name as delivery_boy_name
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      LEFT JOIN products p ON d.product_id = p.id
      LEFT JOIN users u ON d.delivery_boy_id = u.id
      WHERE d.id IN (${authPlaceholders})
    `).all(...authorizedIds)).catch(() => []);

    res.json({
      message: `Updated ${authorizedIds.length} deliveries to ${status}`,
      payment: recordedPayment,
      updatedDeliveries
    });
  } catch (err) {
    console.error('Bulk update delivery error:', err);
    res.status(500).json({ error: 'Failed to update deliveries in bulk' });
  }
});

// Dedicated Endpoint: Record Daily / Spot Payment at Delivery Location
router.post('/record-payment', verifyToken, async (req, res) => {
  try {
    const {
      customer_id,
      delivery_date,
      amount,
      payment_method = 'CASH',
      reference_number = '',
      notes = '',
      mark_delivered = false,
      delivery_id = null,
      idempotency_key = null
    } = req.body;

    if (!customer_id || !delivery_date || amount === undefined || amount === null || amount === '') {
      return res.status(400).json({ error: 'Customer ID, delivery date, and payment amount are required.' });
    }

    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'Payment amount must be a positive number.' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found.' });
    }

    // Route authorization check for Delivery Boy
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customer_id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this customer.' });
      }
    }

    const reqIdempotencyKey = idempotency_key || req.headers['idempotency-key'] || null;
    const { recordPaymentTransaction } = require('../services/billingService');

    // Check idempotency early before re-marking deliveries on a duplicate/retry call
    if (reqIdempotencyKey && String(reqIdempotencyKey).trim() !== '') {
      const existingPayment = await db.prepare(`
        SELECT * FROM payments
        WHERE agent_id = ? AND idempotency_key = ? AND (is_deleted = 0 OR is_deleted IS NULL)
        ORDER BY id DESC LIMIT 1
      `).get(customer.agent_id || 1, String(reqIdempotencyKey).trim());
      if (existingPayment) {
        return res.status(200).json({
          message: `Payment of ₹${Number(existingPayment.amount).toFixed(2)} already recorded (Receipt: ${existingPayment.receipt_number}).`,
          payment: { ...existingPayment, duplicate: true },
          duplicate: true
        });
      }
    }

    // 1. If mark_delivered is requested, mark deliveries as DELIVERED
    if (mark_delivered) {
      if (delivery_id) {
        await db.prepare(`
          UPDATE deliveries
          SET status = 'DELIVERED', updated_at = datetime('now', 'localtime')
          WHERE id = ? AND customer_id = ?
        `).run(delivery_id, customer_id);
        try {
          await syncCouponsForDelivery(delivery_id);
        } catch (e) {
          console.warn('Coupon sync on delivery payment:', e.message);
        }
      } else {
        await db.prepare(`
          UPDATE deliveries
          SET status = 'DELIVERED', updated_at = datetime('now', 'localtime')
          WHERE customer_id = ? AND delivery_date = ? AND status != 'SKIPPED'
        `).run(customer_id, delivery_date);

        const dayDels = await db.prepare('SELECT id FROM deliveries WHERE customer_id = ? AND delivery_date = ?').all(customer_id, delivery_date);
        for (const d of dayDels) {
          try {
            await syncCouponsForDelivery(d.id);
          } catch (e) {
            console.warn('Coupon sync on delivery payment:', e.message);
          }
        }
      }
      await recalculateCustomerDayDeliveries(customer_id, delivery_date);
    }

    // 2. Record payment transaction in payments table & ledger (with idempotency protection)
    const paymentRecord = await recordPaymentTransaction({
      customerId: parseInt(customer_id, 10),
      billId: null,
      amount: numAmount,
      paymentDate: delivery_date,
      paymentType: 'DIRECT_PAYMENT',
      paymentMethod: ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'].includes(payment_method) ? payment_method : 'CASH',
      referenceNumber: reference_number || '',
      notes: notes || `Collected on delivery by ${req.user.name || 'Delivery Boy'}`,
      recordedByUserId: req.user.id,
      idempotencyKey: reqIdempotencyKey
    });

    res.status(paymentRecord.duplicate ? 200 : 201).json({
      message: paymentRecord.duplicate
        ? `Payment of ₹${Number(paymentRecord.amount).toFixed(2)} already recorded (Receipt: ${paymentRecord.receipt_number}).`
        : `Payment of ₹${numAmount.toFixed(2)} recorded successfully in payment recorder!`,
      payment: paymentRecord,
      duplicate: Boolean(paymentRecord.duplicate)
    });
  } catch (err) {
    console.error('Record delivery payment error:', err);
    res.status(500).json({ error: err.message || 'Failed to record delivery payment.' });
  }
});

// Check financial safety before correcting a delivery
router.get('/:id/safety', verifyToken, async (req, res) => {
  try {
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isDeliveryAuthorized(req.params.id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this delivery' });
      }
    }
    const result = await checkCorrectionFinancialSafety(req.params.id, req.user);
    res.json(result);
  } catch (err) {
    console.error('Safety check error:', err);
    res.status(500).json({ error: err.message || 'Failed to verify financial safety' });
  }
});

// Correct an already completed delivery
router.post('/:id/correct', verifyToken, async (req, res) => {
  try {
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isDeliveryAuthorized(req.params.id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized to correct this delivery' });
      }
    }
    const { corrected_quantity, status, reason } = req.body;
    const result = await correctDelivery({
      deliveryId: req.params.id,
      correctedQuantity: corrected_quantity,
      status,
      reason,
      user: req.user
    });
    res.json({
      message: 'Delivery correction saved and verified successfully.',
      ...result
    });
  } catch (err) {
    console.error('Delivery correction error:', err);
    const code = err.statusCode || 500;
    res.status(code).json({
      error: err.message || 'Failed to save delivery correction',
      isLocked: Boolean(err.isLocked)
    });
  }
});

// Get correction history for a delivery
router.get('/:id/corrections', verifyToken, async (req, res) => {
  try {
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isDeliveryAuthorized(req.params.id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this delivery' });
      }
    }
    const history = await getDeliveryCorrectionHistory(req.params.id);
    res.json(history);
  } catch (err) {
    console.error('Correction history error:', err);
    res.status(500).json({ error: err.message || 'Failed to load correction history' });
  }
});

// Temporary Delivery Change / Edit Quantity for House Customer (Does NOT modify permanent subscription)
router.post('/temporary-change', verifyToken, async (req, res) => {
  try {
    const { delivery_id, customer_id, product_id, target_product_id, delivery_date, quantity, reason } = req.body;

    if (!customer_id || !product_id) {
      return res.status(400).json({ error: 'Customer ID and Product ID are required.' });
    }

    const qty = parseInt(quantity, 10);
    if (isNaN(qty) || qty < 0) {
      return res.status(400).json({ error: 'Quantity must be 0 (to skip) or a positive number.' });
    }

    const targetDate = delivery_date || getLocalDateString();
    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found.' });
    }

    // Authorization check for Delivery Boy
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customer_id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this customer.' });
      }
    }

    const baseProduct = await db.prepare('SELECT * FROM products WHERE id = ?').get(product_id);
    if (!baseProduct) {
      return res.status(404).json({ error: 'Base product not found.' });
    }

    const effTargetProdId = target_product_id ? parseInt(target_product_id, 10) : baseProduct.id;
    const targetProduct = effTargetProdId === baseProduct.id 
      ? baseProduct 
      : await db.prepare('SELECT * FROM products WHERE id = ?').get(effTargetProdId);

    if (!targetProduct) {
      return res.status(404).json({ error: 'Target product not found.' });
    }

    // Find permanent subscription for baseProduct if exists
    const sub = await db.prepare(`
      SELECT * FROM subscriptions 
      WHERE customer_id = ? AND product_id = ? AND is_active = 1
        AND start_date <= ? AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
    `).get(customer.id, baseProduct.id, targetDate, targetDate);

    const normalQuantity = sub ? sub.quantity : qty;
    const reasonText = (reason || '').trim();

    // 1. Update / Upsert / Delete in daily_delivery_requirements
    const existingReq = await db.prepare(`
      SELECT id FROM daily_delivery_requirements 
      WHERE customer_id = ? AND product_id = ? AND delivery_date = ?
    `).get(customer.id, baseProduct.id, targetDate);

    if (qty === 0) {
      // Temporary Skip
      const skipReason = reasonText ? `Temporary Skip: ${reasonText}` : 'Customer requested skip today';
      if (existingReq) {
        await db.prepare(`
          UPDATE daily_delivery_requirements
          SET target_product_id = ?,
              requirement_type = 'SKIP_DELIVERY',
              normal_quantity = ?,
              required_quantity = 0,
              additional_quantity = 0,
              effective_quantity = 0,
              reason = ?,
              status = 'ACTIVE',
              created_by = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(effTargetProdId, normalQuantity, skipReason, req.user.id, existingReq.id);
      } else {
        await db.prepare(`
          INSERT INTO daily_delivery_requirements (
            customer_id, product_id, target_product_id, subscription_id, delivery_date,
            requirement_type, normal_quantity, required_quantity,
            additional_quantity, effective_quantity, reason, status,
            created_by, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            'SKIP_DELIVERY', ?, 0,
            0, 0, ?, 'ACTIVE',
            ?, datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(
          customer.id, baseProduct.id, effTargetProdId, sub ? sub.id : null, targetDate,
          normalQuantity, skipReason, req.user.id
        );
      }
    } else if (effTargetProdId === baseProduct.id && sub && qty === sub.quantity && !reasonText) {
      // Reverted to normal subscription (same product, same normal qty, no special note)
      await db.prepare(`
        DELETE FROM daily_delivery_requirements 
        WHERE customer_id = ? AND product_id = ? AND delivery_date = ?
      `).run(customer.id, baseProduct.id, targetDate);
    } else {
      // Temporary Quantity Change or Product Swap
      let changeReason = reasonText;
      if (!changeReason) {
        if (effTargetProdId !== baseProduct.id) {
          changeReason = `Swapped to ${targetProduct.name} (${targetProduct.variant_label}) for today`;
        } else {
          changeReason = 'Customer requested quantity change';
        }
      }

      if (existingReq) {
        await db.prepare(`
          UPDATE daily_delivery_requirements
          SET target_product_id = ?,
              requirement_type = 'CHANGE_QUANTITY',
              normal_quantity = ?,
              required_quantity = ?,
              additional_quantity = 0,
              effective_quantity = ?,
              reason = ?,
              status = 'ACTIVE',
              created_by = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(effTargetProdId, normalQuantity, qty, qty, changeReason, req.user.id, existingReq.id);
      } else {
        await db.prepare(`
          INSERT INTO daily_delivery_requirements (
            customer_id, product_id, target_product_id, subscription_id, delivery_date,
            requirement_type, normal_quantity, required_quantity,
            additional_quantity, effective_quantity, reason, status,
            created_by, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            'CHANGE_QUANTITY', ?, ?,
            0, ?, ?, 'ACTIVE',
            ?, datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(
          customer.id, baseProduct.id, effTargetProdId, sub ? sub.id : null, targetDate,
          normalQuantity, qty, qty, changeReason, req.user.id
        );
      }
    }

    // 2. Manage Delivery Row(s) & Coupon Sync atomically under customer lock so concurrent status clicks never race
    let targetDel = null;
    await withCustomerCouponTxLock(customer.id, async () => {
      if (delivery_id) {
        targetDel = await db.prepare('SELECT * FROM deliveries WHERE id = ?').get(delivery_id);
      }
      if (!targetDel) {
        targetDel = await db.prepare(`
          SELECT * FROM deliveries 
          WHERE customer_id = ? AND (product_id = ? OR product_id = ?) AND delivery_date = ?
        `).get(customer.id, baseProduct.id, effTargetProdId, targetDate);
      }

      if (targetDel && typeof db.query === 'function') {
        await db.prepare('SELECT id FROM deliveries WHERE id = ? FOR UPDATE').get(targetDel.id);
        targetDel = await db.prepare('SELECT * FROM deliveries WHERE id = ?').get(targetDel.id);
      }

      if (targetDel && effTargetProdId !== targetDel.product_id) {
        // Swapping delivery to new product
        const existingForNewProd = await db.prepare(`
          SELECT * FROM deliveries 
          WHERE customer_id = ? AND product_id = ? AND delivery_date = ?
        `).get(customer.id, effTargetProdId, targetDate);

        const effectiveUnitPrice = (existingForNewProd && Number(existingForNewProd.unit_price_snapshot) > 0)
          ? Number(existingForNewProd.unit_price_snapshot)
          : await getProductPriceForDate(targetProduct.id, targetDate, targetProduct.selling_price);

        // Restore any coupons deducted on targetDel before replacing/deleting it
        await syncCouponsForDelivery(targetDel.id, {
          forceTarget: 0,
          reason: 'Delivery replaced/deleted during temporary product swap',
          userId: req.user?.id,
          actorName: req.user?.name || req.user?.role
        });

        if (existingForNewProd) {
          await db.prepare(`
            UPDATE deliveries
            SET quantity = ?,
                unit_price_snapshot = ?,
                status = ?,
                notes = ?,
                updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            qty === 0 ? normalQuantity : qty,
            effectiveUnitPrice,
            qty === 0 ? 'SKIPPED' : 'PENDING',
            reasonText || `Product swapped to ${targetProduct.name}`,
            existingForNewProd.id
          );
          await db.prepare('DELETE FROM deliveries WHERE id = ?').run(targetDel.id);
          targetDel = existingForNewProd;
        } else {
          await db.prepare(`
            UPDATE deliveries
            SET product_id = ?,
                product_name_snapshot = ?,
                category_snapshot = ?,
                variant_snapshot = ?,
                unit_volume_litres_snapshot = ?,
                quantity = ?,
                unit_price_snapshot = ?,
                status = ?,
                notes = ?,
                updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            targetProduct.id,
            targetProduct.name,
            targetProduct.category,
            targetProduct.variant_label,
            targetProduct.unit_volume_litres || getDeliveryUnitVolumeLitres(null, targetProduct),
            qty === 0 ? normalQuantity : qty,
            effectiveUnitPrice,
            qty === 0 ? 'SKIPPED' : 'PENDING',
            reasonText || `Product swapped to ${targetProduct.name}`,
            targetDel.id
          );
        }
      } else if (targetDel) {
        // Same product, update quantity and status (PRESERVE existing unit_price_snapshot so past price changes are protected)
        const effectiveUnitPrice = (targetDel && Number(targetDel.unit_price_snapshot) > 0)
          ? Number(targetDel.unit_price_snapshot)
          : await getProductPriceForDate(targetProduct.id, targetDate, targetProduct.selling_price);

        await db.prepare(`
          UPDATE deliveries
          SET quantity = ?,
              unit_price_snapshot = ?,
              status = ?,
              notes = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(
          qty === 0 ? normalQuantity : qty,
          effectiveUnitPrice,
          qty === 0 ? 'SKIPPED' : (targetDel.status === 'SKIPPED' ? 'PENDING' : targetDel.status),
          reasonText || (qty === 0 ? 'Temporary Skip: Customer requested skip today' : (qty !== normalQuantity ? 'Temporary quantity change' : '')),
          targetDel.id
        );
      } else {
        // Insert new delivery row if not present
        const effectiveUnitPrice = await getProductPriceForDate(targetProduct.id, targetDate, targetProduct.selling_price);

        const insertRes = await db.prepare(`
          INSERT INTO deliveries (
            customer_id, delivery_boy_id, delivery_date, product_id,
            product_name_snapshot, category_snapshot, variant_snapshot,
            unit_volume_litres_snapshot, quantity, unit_price_snapshot,
            total_product_amount, delivery_charge_snapshot, total_amount,
            status, notes, agent_id, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            0, 0, 0,
            ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(
          customer.id, customer.delivery_boy_id || null, targetDate, targetProduct.id,
          targetProduct.name, targetProduct.category, targetProduct.variant_label,
          targetProduct.unit_volume_litres || getDeliveryUnitVolumeLitres(null, targetProduct), qty === 0 ? normalQuantity : qty, effectiveUnitPrice,
          qty === 0 ? 'SKIPPED' : 'PENDING',
          reasonText || (qty === 0 ? 'Temporary Skip: Customer requested skip today' : ''),
          customer.agent_id || req.agentId || 1
        );
        targetDel = { id: insertRes.lastInsertRowid };
      }

      // Synchronize coupons inside the same lock after delivery row update
      if (targetDel) {
        await syncCouponsForDelivery(targetDel.id, {
          reason: qty === 0 ? 'Temporary skip delivery' : 'Temporary delivery quantity/product change',
          userId: req.user?.id,
          actorName: req.user?.name || req.user?.role
        });
      }
    });

    // 3. Recalculate delivery charges & totals for all deliveries of this customer on targetDate
    const dayDeliveries = await db.prepare(`
      SELECT d.*, p.category, p.unit_volume_litres, p.delivery_charge_type, p.fixed_delivery_charge
      FROM deliveries d
      JOIN products p ON d.product_id = p.id
      WHERE d.customer_id = ? AND d.delivery_date = ?
    `).all(customer.id, targetDate);

    const activeForCharges = dayDeliveries
      .filter((d) => d.status !== 'SKIPPED' && d.quantity > 0)
      .map((d) => ({
        deliveryId: d.id,
        productId: d.product_id,
        productName: d.product_name_snapshot,
        category: d.category,
        variantLabel: d.variant_snapshot,
        unitVolumeLitres: d.unit_volume_litres || 0,
        quantity: d.quantity,
        sellingPrice: d.unit_price_snapshot,
        deliveryChargeType: d.delivery_charge_type,
        fixedDeliveryCharge: d.fixed_delivery_charge
      }));

    const calculatedCharges = calculateDeliveryChargesForCustomerDay(
      customer,
      activeForCharges,
      customer.billing_type
    );

    if (calculatedCharges.validationError) {
      return res.status(400).json({ error: calculatedCharges.validationError });
    }

    for (const d of dayDeliveries) {
      if (d.status === 'SKIPPED' || d.quantity === 0) {
        await db.prepare(`
          UPDATE deliveries
          SET total_product_amount = 0,
              delivery_charge_snapshot = 0,
              total_amount = 0,
              status = 'SKIPPED',
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(d.id);
      } else {
        const cItem = calculatedCharges.find((c) => c.deliveryId === d.id || c.productId === d.product_id);
        const delCharge = cItem ? (cItem.deliveryCharge || 0) : 0;
        const totalProd = parseFloat((d.unit_price_snapshot * d.quantity).toFixed(2));
        const totalAmt = parseFloat((totalProd + delCharge).toFixed(2));
        await db.prepare(`
          UPDATE deliveries
          SET total_product_amount = ?,
              delivery_charge_snapshot = ?,
              total_amount = ?,
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(totalProd, delCharge, totalAmt, d.id);
      }
    }

    // 4. Refresh monthly bill if exists for this customer/month
    const billingMonth = targetDate.slice(0, 7);
    const existingBill = await db.prepare('SELECT id, billing_type FROM bills WHERE customer_id = ? AND billing_month = ? AND status != "CANCELLED"').get(customer.id, billingMonth);
    if (existingBill && existingBill.billing_type !== 'WEEKLY' && customer.billing_type !== 'WEEKLY' && customer.billing_type !== 'COUPON') {
      try {
        const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
        await syncCustomerBillingAfterSubscriptionChange(customer.id, billingMonth);
      } catch (e) {
        console.warn('Auto bill refresh on temporary change notice:', e.message);
      }
    }

    // Coupon sync already executed atomically above inside withCustomerCouponTxLock

    // Fetch and return the updated delivery row by Primary Key
    const updatedDelivery = await db.prepare(`
      SELECT d.*, 
             c.name as customer_name, c.phone as customer_phone, c.address as customer_address,
             c.route as customer_route, c.customer_category, c.billing_type,
             u.name as delivery_boy_name,
             s.quantity as subscription_quantity,
             s.product_id as subscription_product_id,
             r.id as requirement_id,
             COALESCE(r.requirement_type, 'NORMAL') as requirement_type,
             r.normal_quantity as req_normal_quantity,
             r.required_quantity as req_required_quantity,
             r.reason as requirement_reason
      FROM deliveries d
      JOIN customers c ON d.customer_id = c.id
      LEFT JOIN users u ON d.delivery_boy_id = u.id
      LEFT JOIN daily_delivery_requirements r 
        ON r.customer_id = d.customer_id 
        AND (r.target_product_id = d.product_id OR r.product_id = d.product_id)
        AND r.delivery_date = d.delivery_date 
        AND r.status = 'ACTIVE'
      LEFT JOIN subscriptions s 
        ON s.customer_id = d.customer_id 
        AND (s.product_id = d.product_id OR (r.product_id IS NOT NULL AND s.product_id = r.product_id))
        AND s.is_active = 1
      WHERE d.id = ?
    `).get(targetDel ? targetDel.id : delivery_id);

    const toastMsg = qty === 0 
      ? 'Delivery marked as skipped for today' 
      : (effTargetProdId !== baseProduct.id 
          ? `Product changed to ${targetProduct.name} (${qty} packet(s)) for today`
          : `Today's quantity updated to ${qty} packet(s)`);

    res.json({
      message: toastMsg,
      delivery: updatedDelivery
    });
  } catch (err) {
    console.error('Temporary change delivery error:', err);
    res.status(500).json({ error: err.message || 'Failed to update today\'s delivery quantity' });
  }
});

const EXTRA_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
const extraSubmissionIdempotencyCache = new Map();

function pruneExtraIdempotencyCache(now = Date.now()) {
  for (const [k, entry] of extraSubmissionIdempotencyCache.entries()) {
    if (!entry || entry.expiresAt <= now) {
      extraSubmissionIdempotencyCache.delete(k);
    }
  }
}

// Add Extra Product / On-spot customer request (Accessible to both Delivery Boys & Admins)
router.post('/extra', verifyToken, async (req, res) => {
  try {
    const { customer_id, product_id, quantity, items, delivery_date, status = 'DELIVERED', notes, idempotency_key } = req.body;
    const rawIdemKey = String(idempotency_key || req.headers['idempotency-key'] || '').trim();

    if (!customer_id) {
      return res.status(400).json({ error: 'Customer is required' });
    }

    // Support both multi-item array ({ items: [...] }) and single-item ({ product_id, quantity })
    let itemsToProcess = [];
    if (Array.isArray(items) && items.length > 0) {
      itemsToProcess = items.map((it) => ({
        product_id: parseInt(it.product_id, 10),
        quantity: parseInt(it.quantity || 1, 10)
      })).filter((it) => !isNaN(it.product_id) && it.product_id > 0 && !isNaN(it.quantity) && it.quantity > 0);
    } else if (product_id) {
      const q = parseInt(quantity || 1, 10);
      if (!isNaN(q) && q > 0) {
        itemsToProcess = [{ product_id: parseInt(product_id, 10), quantity: q }];
      }
    }

    if (itemsToProcess.length === 0) {
      return res.status(400).json({ error: 'At least one valid product and quantity is required' });
    }

    const targetDate = delivery_date || getLocalDateString();
    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // If Delivery Boy, ensure customer is authorized for them via route hierarchy
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customer_id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this customer' });
      }
    }

    const deliveryBoyId = req.user.role === 'DELIVERY_BOY' ? req.user.id : (customer.delivery_boy_id || null);

    // Pre-load requested products (read-only metadata)
    const uniqueProdIds = [...new Set(itemsToProcess.map(it => it.product_id))];
    const prodPlaceholders = uniqueProdIds.map(() => '?').join(',');
    const prodRows = await db.prepare(`SELECT * FROM products WHERE id IN (${prodPlaceholders})`).all(...uniqueProdIds);
    const productById = new Map((prodRows || []).map(p => [Number(p.id), p]));

    const idemCacheKey = rawIdemKey
      ? `${customer.agent_id || req.agentId || 1}:${req.user?.id || 0}:${customer.id}:${targetDate}:${rawIdemKey}`
      : null;

    let setCacheInTx = false;
    let txResult;
    try {
      txResult = await withCustomerCouponTxLock(customer.id, async () => {
        if (idemCacheKey) {
          const now = Date.now();
          pruneExtraIdempotencyCache(now);
          const cached = extraSubmissionIdempotencyCache.get(idemCacheKey);
          if (cached && cached.expiresAt > now) {
            return {
              deliveryIds: cached.deliveryIds,
              count: cached.count,
              idempotentReplay: true
            };
          }
        }

        const existingDayRows = await db.prepare(
          `SELECT * FROM deliveries WHERE customer_id = ? AND delivery_date = ?`
        ).all(customer.id, targetDate);
        const existingByProdId = new Map((existingDayRows || []).map(d => [Number(d.product_id), d]));
        const createdDeliveryIds = [];

        for (const item of itemsToProcess) {
          const product = productById.get(Number(item.product_id));
          if (!product) continue;

          const qty = item.quantity;
          const existing = existingByProdId.get(Number(item.product_id));
          let deliveryId = null;

          const effUnitPrice = (existing && Number(existing.unit_price_snapshot) > 0)
            ? Number(existing.unit_price_snapshot)
            : await getProductPriceForDate(product.id, targetDate, product.selling_price);

          if (existing) {
            const newQty = (existing.status === 'SKIPPED' && existing.quantity === 0) ? qty : (existing.quantity + qty);
            const totalProductAmount = parseFloat((effUnitPrice * newQty).toFixed(2));

            const calc = calculateDeliveryChargesForCustomerDay(customer, [{
              productId: product.id,
              productName: product.name,
              category: product.category,
              variantLabel: product.variant_label,
              unitVolumeLitres: product.unit_volume_litres,
              quantity: newQty,
              sellingPrice: effUnitPrice,
              deliveryChargeType: product.delivery_charge_type,
              fixedDeliveryCharge: product.fixed_delivery_charge
            }], customer.billing_type);

            const deliveryCharge = calc[0] ? (calc[0].deliveryCharge || 0) : 0;
            const totalAmount = parseFloat((totalProductAmount + deliveryCharge).toFixed(2));
            const extraNote = notes ? ` [Extra: ${notes}]` : ` [+${qty} extra added on delivery]`;
            const updatedNotes = existing.notes ? `${existing.notes} ${extraNote}` : extraNote.trim();

            await db.prepare(`
              UPDATE deliveries
              SET quantity = ?,
                  unit_price_snapshot = ?,
                  total_product_amount = ?,
                  delivery_charge_snapshot = ?,
                  total_amount = ?,
                  status = ?,
                  notes = ?,
                  updated_at = datetime('now', 'localtime')
              WHERE id = ?
            `).run(
              newQty,
              effUnitPrice,
              totalProductAmount,
              deliveryCharge,
              totalAmount,
              status || 'DELIVERED',
              updatedNotes,
              existing.id
            );
            deliveryId = existing.id;
          } else {
            const totalProductAmount = parseFloat((effUnitPrice * qty).toFixed(2));
            const calc = calculateDeliveryChargesForCustomerDay(customer, [{
              productId: product.id,
              productName: product.name,
              category: product.category,
              variantLabel: product.variant_label,
              unitVolumeLitres: product.unit_volume_litres,
              quantity: qty,
              sellingPrice: effUnitPrice,
              deliveryChargeType: product.delivery_charge_type,
              fixedDeliveryCharge: product.fixed_delivery_charge
            }], customer.billing_type);

            const deliveryCharge = calc[0] ? (calc[0].deliveryCharge || 0) : 0;
            const totalAmount = parseFloat((totalProductAmount + deliveryCharge).toFixed(2));

            const result = await db.prepare(`
              INSERT INTO deliveries (
                customer_id, delivery_boy_id, delivery_date, product_id,
                product_name_snapshot, category_snapshot, variant_snapshot,
                unit_volume_litres_snapshot, quantity, unit_price_snapshot,
                total_product_amount, delivery_charge_snapshot, total_amount,
                status, notes, agent_id, created_at, updated_at
              ) VALUES (
                ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
              )
            `).run(
              customer.id,
              deliveryBoyId,
              targetDate,
              product.id,
              product.name,
              product.category,
              product.variant_label,
              product.unit_volume_litres,
              qty,
              effUnitPrice,
              totalProductAmount,
              deliveryCharge,
              totalAmount,
              status || 'DELIVERED',
              notes ? `Extra product: ${notes}` : 'Extra product requested on delivery',
              customer.agent_id || req.agentId || 1
            );
            deliveryId = result.lastInsertRowid;
          }

          if (deliveryId) {
            createdDeliveryIds.push(deliveryId);
            if (customer.billing_type === 'COUPON') {
              try {
                await syncCouponsForDelivery(deliveryId);
              } catch (cpnErr) {
                console.warn('Coupon sync on extra product warning:', cpnErr.message);
              }
            }
          }
        }

        // Recalculate combined daily Milk-rule charges across all items for this customer on targetDate
        await recalculateCustomerDayDeliveries(customer.id, targetDate);

        if (idemCacheKey) {
          extraSubmissionIdempotencyCache.set(idemCacheKey, {
            deliveryIds: createdDeliveryIds,
            count: itemsToProcess.length,
            expiresAt: Date.now() + EXTRA_IDEMPOTENCY_TTL_MS
          });
          setCacheInTx = true;
        }

        return {
          deliveryIds: createdDeliveryIds,
          count: itemsToProcess.length,
          idempotentReplay: false
        };
      });
    } catch (txErr) {
      if (setCacheInTx && idemCacheKey) {
        extraSubmissionIdempotencyCache.delete(idemCacheKey);
      }
      throw txErr;
    }

    // Refresh monthly bill only when applicable (never for WEEKLY or COUPON)
    if (!txResult.idempotentReplay && customer.billing_type !== 'WEEKLY' && customer.billing_type !== 'COUPON') {
      const billingMonth = targetDate.slice(0, 7);
      const existingBill = await db.prepare(`
        SELECT id, billing_type FROM bills WHERE customer_id = ? AND billing_month = ? AND status != 'CANCELLED'
      `).get(customer.id, billingMonth);

      if (existingBill && existingBill.billing_type !== 'WEEKLY') {
        try {
          const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
          await syncCustomerBillingAfterSubscriptionChange(customer.id, billingMonth);
        } catch (e) {
          console.warn('Auto bill refresh on extra product notice:', e.message);
        }
      }
    }

    const [updatedDayDeliveries, custPayments] = await Promise.all([
      db.prepare(`
        SELECT d.*, 
               c.name as customer_name, c.phone as customer_phone, c.address as customer_address,
               c.flat_no, c.route as customer_route, c.customer_category, c.billing_type,
               c.delivery_charge_type, c.custom_delivery_charges,
               c.coupon_balance as customer_coupon_balance,
               c.coupon_balance, c.advance_balance, c.pending_balance,
               c.serial_no as customer_serial_no, c.serial_no,
               c.zone_id, z.name as zone_name, z.address as zone_address, z.route_order as zone_route_order, z.image_url as zone_image_url, z.route_id,
               p.image_url as product_image_url, p.is_coupon_eligible,
               u.name as delivery_boy_name
        FROM deliveries d
        JOIN customers c ON d.customer_id = c.id
        LEFT JOIN zones z ON c.zone_id = z.id
        LEFT JOIN products p ON d.product_id = p.id
        LEFT JOIN users u ON d.delivery_boy_id = u.id
        WHERE d.customer_id = ? AND d.delivery_date = ?
        ORDER BY d.id ASC
      `).all(customer.id, targetDate),
      Promise.resolve().then(() => db.prepare(`
        SELECT p.id, p.receipt_number, p.customer_id, p.payment_type, p.amount,
               p.payment_date, p.payment_method, p.reference_number, p.notes,
               p.created_at, p.recorded_by_user_id, u.name as recorded_by_name
        FROM payments p
        LEFT JOIN users u ON p.recorded_by_user_id = u.id
        WHERE p.customer_id = ? AND p.payment_date = ? AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
        ORDER BY p.id DESC
      `).all(customer.id, targetDate)).catch(() => [])
    ]);

    const paidTodayAmount = (custPayments || []).reduce((sum, cp) => sum + (Number(cp.amount) || 0), 0);
    const enrichedDayDeliveries = (updatedDayDeliveries || []).map((row) => ({
      ...row,
      today_payments: custPayments || [],
      paid_today_amount: paidTodayAmount
    }));

    const createdDeliveryIds = txResult.deliveryIds || [];
    res.status(txResult.idempotentReplay ? 200 : 201).json({
      success: true,
      idempotentReplay: Boolean(txResult.idempotentReplay),
      message: `${txResult.count} extra product(s) added successfully!`,
      count: txResult.count,
      deliveryIds: createdDeliveryIds,
      deliveries: enrichedDayDeliveries,
      delivery: enrichedDayDeliveries.find(d => createdDeliveryIds.includes(d.id)) || enrichedDayDeliveries[0] || null
    });
  } catch (err) {
    console.error('Add extra product error:', err);
    res.status(500).json({ error: err.message || 'Failed to add extra product' });
  }
});

// Add Ad-hoc / One-time delivery (Admin & Delivery Boy compatible)
router.post('/adhoc', verifyToken, async (req, res) => {
  try {
    const { customer_id, product_id, delivery_date, quantity, notes } = req.body;

    if (!customer_id || !product_id || !quantity) {
      return res.status(400).json({ error: 'Customer, product, and quantity are required' });
    }

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customer_id);
    const product = await db.prepare('SELECT * FROM products WHERE id = ?').get(product_id);

    if (!customer || !product) {
      return res.status(404).json({ error: 'Customer or product not found' });
    }

    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customer_id, req.user, req.agentId || 1);
      if (!authorized) {
        return res.status(403).json({ error: 'Not authorized for this customer' });
      }
    }

    const qty = parseInt(quantity, 10);
    if (isNaN(qty) || qty <= 0) {
      return res.status(400).json({ error: 'Quantity must be greater than 0' });
    }

    const targetDate = delivery_date || getLocalDateString();
    const deliveryBoyId = req.user.role === 'DELIVERY_BOY' ? req.user.id : (customer.delivery_boy_id || null);

    const existing = await db.prepare('SELECT * FROM deliveries WHERE customer_id = ? AND product_id = ? AND delivery_date = ?').get(customer_id, product_id, targetDate);

    let deliveryId;
    const effUnitPrice = (existing && Number(existing.unit_price_snapshot) > 0)
      ? Number(existing.unit_price_snapshot)
      : await getProductPriceForDate(product.id, targetDate, product.selling_price);

    if (existing) {
      const newQty = existing.quantity + qty;
      const totalProduct = parseFloat((effUnitPrice * newQty).toFixed(2));
      const itemCalc = calculateDeliveryChargesForCustomerDay(customer, [{
        productId: product.id,
        productName: product.name,
        category: product.category,
        variantLabel: product.variant_label,
        unitVolumeLitres: product.unit_volume_litres,
        quantity: newQty,
        sellingPrice: effUnitPrice,
        deliveryChargeType: product.delivery_charge_type,
        fixedDeliveryCharge: product.fixed_delivery_charge
      }], customer.billing_type);
      const charge = itemCalc[0] ? (itemCalc[0].deliveryCharge || 0) : 0;
      const totalAmount = parseFloat((totalProduct + charge).toFixed(2));

      await db.prepare(`
        UPDATE deliveries
        SET quantity = ?, unit_price_snapshot = ?, total_product_amount = ?,
            delivery_charge_snapshot = ?, total_amount = ?, status = 'DELIVERED',
            notes = COALESCE(notes || ' ', '') || ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(newQty, effUnitPrice, totalProduct, charge, totalAmount, ` [Adhoc +${qty}]`, existing.id);
      deliveryId = existing.id;
    } else {
      const totalProduct = parseFloat((effUnitPrice * qty).toFixed(2));
      const itemCalc = calculateDeliveryChargesForCustomerDay(customer, [{
        productId: product.id,
        productName: product.name,
        category: product.category,
        variantLabel: product.variant_label,
        unitVolumeLitres: product.unit_volume_litres,
        quantity: qty,
        sellingPrice: effUnitPrice,
        deliveryChargeType: product.delivery_charge_type,
        fixedDeliveryCharge: product.fixed_delivery_charge
      }], customer.billing_type);
      const charge = itemCalc[0] ? (itemCalc[0].deliveryCharge || 0) : 0;
      const totalAmount = parseFloat((totalProduct + charge).toFixed(2));

      const result = await db.prepare(`
        INSERT INTO deliveries (
          customer_id, delivery_boy_id, delivery_date, product_id,
          product_name_snapshot, category_snapshot, variant_snapshot,
          unit_volume_litres_snapshot, quantity, unit_price_snapshot,
          total_product_amount, delivery_charge_snapshot, total_amount,
          status, notes, agent_id, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          'DELIVERED', ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
        )
      `).run(
        customer.id,
        deliveryBoyId,
        targetDate,
        product.id,
        product.name,
        product.category,
        product.variant_label,
        product.unit_volume_litres,
        qty,
        effUnitPrice,
        totalProduct,
        charge,
        totalAmount,
        notes || 'Ad-hoc delivery',
        customer.agent_id || req.agentId || 1
      );
      deliveryId = result.lastInsertRowid;
    }

    const created = await db.prepare('SELECT * FROM deliveries WHERE id = ?').get(deliveryId);
    try {
      const { syncCouponsForDelivery } = require('../services/couponService');
      await syncCouponsForDelivery(deliveryId);
    } catch (cpnErr) {
      console.warn('Coupon sync on ad-hoc delivery warning:', cpnErr.message);
    }
    res.status(201).json(created);
  } catch (err) {
    console.error('Adhoc delivery error:', err);
    res.status(500).json({ error: 'Failed to record delivery' });
  }
});

router.syncDeliveriesForDate = syncDeliveriesForDate;
module.exports = router;
