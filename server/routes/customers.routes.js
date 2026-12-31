const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { requireAdmin, verifyToken } = require('../middleware/auth');
const {
  getDeliveryBoyAssignedRouteIds,
  getDeliveryBoyAuthorizedZoneIds,
  isCustomerAuthorized
} = require('../services/routeAuthService');
const { calculateDeliveryChargesForCustomerDay } = require('../services/deliveryChargeService');
const { compareCustomersByFlatAndBlock, resequenceZoneCustomersByFlat } = require('../utils/flatSort');
const { annotateArchivedCouponBooks } = require('../services/couponService');

const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const upload = multer({ dest: os.tmpdir() });
const { importCustomers } = require('../../scripts/import_customers_from_excel');

// Download Excel Customer Onboarding Template
router.get('/download-template', (req, res) => {
  const filePath = path.join(__dirname, '../../Nandini_Customers_Bulk_Import_Template.xlsx');
  if (fs.existsSync(filePath)) {
    res.download(filePath, 'Nandini_Customers_Bulk_Import_Template.xlsx');
  } else {
    res.status(404).json({ error: 'Template file not found' });
  }
});

// Upload and Import Excel Customers
router.post('/upload-import-excel', verifyToken, requireAdmin, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please choose an Excel file to upload (.xlsx)' });
    }
    const uploadedPath = req.file.path;
    const result = await importCustomers(uploadedPath);
    try { fs.unlinkSync(uploadedPath); } catch (e) {}

    res.json({
      success: true,
      message: `Successfully imported ${result.insertedCount} customers (${result.skippedCount} duplicates skipped).`,
      ...result
    });
  } catch (err) {
    console.error('Import error:', err);
    if (req.file && req.file.path) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
    }
    res.status(500).json({ error: err.message || 'Failed to import customers from Excel' });
  }
});

// Get all customers (with filters: search, category, billing_type, status, route, route_id, zone_id, delivery_boy_id)
router.get('/', verifyToken, async (req, res) => {
  try {
    const { search, category, billing_type, status, delivery_boy_id, route, route_id, zone_id } = req.query;
    const agentId = req.agentId || 1;

    let query = `
      SELECT c.*, 
             z.name as zone_name, z.address as zone_address, z.route_order as zone_route_order, z.route_id,
             r.name as route_name, r.delivery_boy_id as route_delivery_boy_id,
             u.name as delivery_boy_name, u.phone as delivery_boy_phone
      FROM customers c
      LEFT JOIN zones z ON c.zone_id = z.id
      LEFT JOIN routes r ON z.route_id = r.id
      LEFT JOIN users u ON COALESCE(c.delivery_boy_id, r.delivery_boy_id) = u.id
      WHERE c.agent_id = ?
    `;
    const params = [agentId];

    // Delivery boy can only view customers on their assigned route(s) (Requirement 8 & 9)
    if (req.user.role === 'DELIVERY_BOY') {
      const assignedRouteIds = await getDeliveryBoyAssignedRouteIds(req.user.id, agentId);
      if (assignedRouteIds.length === 0) {
        // No active route assigned -> return empty list (Rule 8)
        return res.json([]);
      }
      const authorizedZoneIds = await getDeliveryBoyAuthorizedZoneIds(req.user.id, agentId);
      if (authorizedZoneIds.length > 0) {
        const placeholders = authorizedZoneIds.map(() => '?').join(', ');
        query += ` AND (c.zone_id IN (${placeholders}) OR c.delivery_boy_id = ?)`;
        params.push(...authorizedZoneIds, req.user.id);
      } else {
        query += ` AND c.delivery_boy_id = ?`;
        params.push(req.user.id);
      }
    } else if (delivery_boy_id) {
      query += ` AND (c.delivery_boy_id = ? OR r.delivery_boy_id = ?)`;
      params.push(delivery_boy_id, delivery_boy_id);
    }

    if (route_id) {
      query += ` AND z.route_id = ?`;
      params.push(route_id);
    }

    if (zone_id) {
      if (zone_id === 'unassigned' || zone_id === 'null') {
        query += ` AND (c.zone_id IS NULL OR c.zone_id = 0)`;
      } else {
        query += ` AND c.zone_id = ?`;
        params.push(zone_id);
      }
    }

    if (category) {
      query += ` AND c.customer_category = ?`;
      params.push(category);
    }

    if (billing_type) {
      query += ` AND c.billing_type = ?`;
      params.push(billing_type);
    }

    if (status) {
      query += ` AND c.status = ?`;
      params.push(status);
    }

    if (route) {
      query += ` AND c.route LIKE ?`;
      params.push(`%${route}%`);
    }

    if (search) {
      query += ` AND (c.name LIKE ? OR c.phone LIKE ? OR c.address LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    query += ` ORDER BY CASE WHEN c.serial_no IS NULL OR c.serial_no = 0 THEN 1 ELSE 0 END, c.serial_no ASC, c.name ASC`;

    // Calculate current billing month range (e.g. 2026-11-01 to 2026-11-30)
    const now = new Date();
    const currentMonthStr = (req.query.month && req.query.month.length === 7) ? req.query.month : now.toISOString().slice(0, 7);
    const monthStart = `${currentMonthStr}-01`;
    const [cYear, cMonth] = currentMonthStr.split('-').map(Number);
    const daysInCurrentMonth = new Date(cYear, cMonth, 0).getDate();
    const monthEnd = `${currentMonthStr}-${String(daysInCurrentMonth).padStart(2, '0')}`;

    // Execute customers, monthly delivery stats, and active subscriptions in 3 parallel batch queries (zero N+1 queries)
    const [customers, delStats, allActiveSubs] = await Promise.all([
      db.prepare(query).all(...params),
      db.prepare(`
        SELECT 
          customer_id,
          COUNT(DISTINCT delivery_date) as delivered_days_count,
          COUNT(id) as delivered_items_count,
          COALESCE(SUM(total_amount), 0) as delivered_milk_price
        FROM deliveries
        WHERE delivery_date >= ? AND delivery_date <= ? AND status = 'DELIVERED'
        GROUP BY customer_id
      `).all(monthStart, monthEnd),
      db.prepare(`
        SELECT s.*, p.name as product_name, p.variant_label, p.category, p.unit_volume_litres,
               p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge, p.image_url
        FROM subscriptions s
        JOIN products p ON s.product_id = p.id
        WHERE s.is_active = 1
      `).all()
    ]);

    const delMap = new Map();
    for (const ds of (delStats || [])) {
      delMap.set(Number(ds.customer_id), {
        delivered_days_count: Number(ds.delivered_days_count || 0),
        delivered_items_count: Number(ds.delivered_items_count || 0),
        delivered_milk_price: parseFloat(Number(ds.delivered_milk_price || 0).toFixed(2))
      });
    }

    const subsMap = new Map();
    for (const s of (allActiveSubs || [])) {
      const cid = Number(s.customer_id);
      if (!subsMap.has(cid)) subsMap.set(cid, []);
      subsMap.get(cid).push(s);
    }

    // Fetch active coupon books for coupon customers
    const couponCustIds = (customers || []).filter(c => c.billing_type === 'COUPON' || Number(c.coupon_balance) > 0).map(c => c.id);
    const couponMap = new Map();
    if (couponCustIds.length > 0) {
      try {
        const placeholders = couponCustIds.map(() => '?').join(', ');
        const activeBooks = await db.prepare(`
          SELECT cb.id, cb.customer_id, cb.product_id, cb.remaining_coupons, cb.total_coupons,
                 p.name as product_name, p.variant_label as product_variant,
                 COALESCE(p.category, 'Milk') as product_category
          FROM coupon_books cb
          LEFT JOIN products p ON cb.product_id = p.id
          WHERE cb.customer_id IN (${placeholders}) AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
          ORDER BY cb.issue_date ASC, cb.id ASC
        `).all(...couponCustIds);

        for (const b of activeBooks) {
          if (!couponMap.has(b.customer_id)) {
            couponMap.set(b.customer_id, {
              total: 0,
              by_category: { Milk: 0, Curd: 0 },
              by_product: {},
              books: []
            });
          }
          const cData = couponMap.get(b.customer_id);
          const rem = parseInt(b.remaining_coupons, 10) || 0;
          cData.total += rem;
          const isCurd = (b.product_category || '').toLowerCase().includes('curd') || (b.product_name || '').toLowerCase().includes('curd');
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
      } catch (e) {
        console.warn('Coupon books fetch warning in customers route:', e.message);
      }
    }

    // Attach active subscriptions summary and live delivered milk stats in memory
    const enrichedCustomers = (customers || []).map((c) => {
      const subs = subsMap.get(Number(c.id)) || [];

      const dStat = delMap.get(Number(c.id)) || {
        delivered_days_count: 0,
        delivered_items_count: 0,
        delivered_milk_price: 0
      };

      const cBreakdown = couponMap.get(Number(c.id)) || {
        total: Number(c.coupon_balance || 0),
        by_category: { Milk: Number(c.coupon_balance || 0), Curd: 0 },
        by_product: {},
        books: []
      };

      return {
        ...c,
        delivered_days_count: dStat.delivered_days_count,
        delivered_items_count: dStat.delivered_items_count,
        delivered_milk_price: dStat.delivered_milk_price,
        billing_month: currentMonthStr,
        subscriptions: subs,
        coupon_breakdown: cBreakdown
      };
    });

    // Sort zones by route_order/id, and customers within each zone strictly by Block & Flat Number
    enrichedCustomers.sort((a, b) => {
      const zOrderDiff = (Number(a.zone_route_order) || 999999) - (Number(b.zone_route_order) || 999999);
      if (zOrderDiff !== 0) return zOrderDiff;
      const zIdDiff = (Number(a.zone_id) || 999999) - (Number(b.zone_id) || 999999);
      if (zIdDiff !== 0) return zIdDiff;
      return compareCustomersByFlatAndBlock(a, b);
    });

    res.json(enrichedCustomers);
  } catch (err) {
    console.error('Fetch customers error:', err);
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

// Get customer dues, advance balance, and unpaid bills breakdown (for Payment dashboard & billing)
router.get('/:id/dues', verifyToken, async (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10);
    const agentId = req.agentId || 1;

    const customer = await db.prepare(`
      SELECT id, name, phone, flat_no, customer_category, billing_type, pending_balance, advance_balance
      FROM customers
      WHERE id = ? AND COALESCE(agent_id, 1) = ?
    `).get(customerId, agentId);

    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const targetMonth = req.query.month || new Date().toISOString().slice(0, 7);
    const requestedBillId = req.query.bill_id ? parseInt(req.query.bill_id, 10) : null;
    const isAddonMode = req.query.mode === 'addon';

    const { calculateCustomerPendingDues, getPreviousMonthExtraSummary } = require('../services/billingService');
    const duesInfo = await calculateCustomerPendingDues(customerId, {
      excludeBillId: requestedBillId || null,
      upToBillDate: `${targetMonth}-01`
    });
    const previousMonthExtras = (customer.billing_type === 'PREPAID' && /^\d{4}-\d{2}$/.test(targetMonth))
      ? await getPreviousMonthExtraSummary(customerId, targetMonth)
      : null;

    const freshCustomer = await db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(customerId);

    // Also get all non-cancelled bills to provide complete context
    const bills = await db.prepare(`
      SELECT id, bill_number, billing_month, billing_type, bill_date, due_date,
             start_date, end_date, gross_amount, previous_due, advance_adjusted,
             net_payable, paid_amount, status
      FROM bills
      WHERE customer_id = ? AND status != 'CANCELLED'
      ORDER BY bill_date DESC, id DESC
    `).all(customerId);

    const currentWalletAdvance = Number(freshCustomer?.advance_balance || 0);
    let existingMonthBill = null;
    if (requestedBillId) {
      existingMonthBill = bills.find(b => Number(b.id) === requestedBillId) || null;
    } else if (!isAddonMode && req.query.month) {
      existingMonthBill = bills.find(b => b.billing_month === targetMonth && b.billing_type !== 'PREPAID_ADDON')
        || bills.find(b => b.billing_month === targetMonth)
        || null;
    }
    const advanceForMonth = existingMonthBill
      ? parseFloat((currentWalletAdvance + Number(existingMonthBill.advance_adjusted || 0)).toFixed(2))
      : currentWalletAdvance;

    let portalToken = null;
    try {
      const { getOrCreatePortalToken } = require('../services/portalTokenService');
      portalToken = await getOrCreatePortalToken(customerId, req.user?.id || null);
    } catch (ptErr) {}

    res.json({
      customer,
      portal_token: portalToken,
      pending_balance: freshCustomer?.pending_balance ?? customer.pending_balance,
      advance_balance: currentWalletAdvance,
      advance_for_month: advanceForMonth,
      previous_due_for_month: duesInfo.totalUnpaid,
      existing_paid_for_month: Number(existingMonthBill?.paid_amount || 0),
      surplus_advance: duesInfo.surplusAdvance || 0,
      total_unpaid_bills: duesInfo.totalUnpaid,
      previous_month_extras: previousMonthExtras,
      unpaid_bills: duesInfo.unpaidBillsList.map(b => ({
        ...b,
        remaining_due: Math.max(0, parseFloat((Number(b.net_payable || 0) - Number(b.paid_amount || 0)).toFixed(2)))
      })),
      all_bills: bills
    });
  } catch (err) {
    console.error('Fetch customer dues error:', err);
    res.status(500).json({ error: 'Failed to fetch customer dues' });
  }
});

// Get single customer profile with comprehensive details
router.get('/:id', verifyToken, async (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10);
    const agentId = req.agentId || 1;

    // Delivery boy authorization check (Requirement 9)
    if (req.user.role === 'DELIVERY_BOY') {
      const authorized = await isCustomerAuthorized(customerId, req.user, agentId);
      if (!authorized) {
        return res.status(403).json({ error: 'You are not authorized to view this customer.' });
      }
    }

    const customer = await db.prepare(`
      SELECT c.*, 
             z.name as zone_name, z.address as zone_address, z.route_order as zone_route_order, z.route_id,
             r.name as route_name, r.delivery_boy_id as route_delivery_boy_id,
             u.name as delivery_boy_name, u.phone as delivery_boy_phone
      FROM customers c
      LEFT JOIN zones z ON c.zone_id = z.id
      LEFT JOIN routes r ON z.route_id = r.id
      LEFT JOIN users u ON COALESCE(c.delivery_boy_id, r.delivery_boy_id) = u.id
      WHERE c.id = ? AND COALESCE(c.agent_id, 1) = ?
    `).get(customerId, agentId);

    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const now = new Date();
    const currentMonthStr = (req.query.month && req.query.month.length === 7) ? req.query.month : now.toISOString().slice(0, 7);
    const monthStart = `${currentMonthStr}-01`;
    const [cYear, cMonth] = currentMonthStr.split('-').map(Number);
    const daysInCurrentMonth = new Date(cYear, cMonth, 0).getDate();
    const monthEnd = `${currentMonthStr}-${String(daysInCurrentMonth).padStart(2, '0')}`;

    const [
      delStat,
      subscriptions,
      deliveries,
      bills,
      payments,
      ledger,
      couponBooks,
      couponTransactions
    ] = await Promise.all([
      db.prepare(`
        SELECT 
          COUNT(DISTINCT delivery_date) as delivered_days_count,
          COUNT(id) as delivered_items_count,
          COALESCE(SUM(total_amount), 0) as delivered_milk_price
        FROM deliveries
        WHERE customer_id = ? AND delivery_date >= ? AND delivery_date <= ? AND status = 'DELIVERED'
      `).get(customerId, monthStart, monthEnd),
      db.prepare(`
        SELECT s.*, p.name as product_name, p.category, p.variant_label, p.unit_volume_litres,
               p.selling_price, p.delivery_charge_type, p.fixed_delivery_charge, p.image_url
        FROM subscriptions s
        JOIN products p ON s.product_id = p.id
        WHERE s.customer_id = ?
        ORDER BY s.is_active DESC, p.name ASC
      `).all(customerId),
      db.prepare(`
        SELECT d.*, u.name as delivery_boy_name
        FROM deliveries d
        LEFT JOIN users u ON d.delivery_boy_id = u.id
        WHERE d.customer_id = ?
        ORDER BY d.delivery_date DESC
        LIMIT 60
      `).all(customerId),
      db.prepare(`
        SELECT * FROM bills
        WHERE customer_id = ?
        ORDER BY billing_month DESC
      `).all(customerId),
      db.prepare(`
        SELECT p.*, u.name as recorded_by_name
        FROM payments p
        LEFT JOIN users u ON p.recorded_by_user_id = u.id
        WHERE p.customer_id = ?
        ORDER BY p.payment_date DESC
      `).all(customerId),
      db.prepare(`
        SELECT * FROM customer_ledger
        WHERE customer_id = ?
        ORDER BY id DESC
        LIMIT 50
      `).all(customerId),
      db.prepare(`
        SELECT cb.*, p.name as product_name, p.variant_label as product_variant
        FROM coupon_books cb
        LEFT JOIN products p ON cb.product_id = p.id
        WHERE cb.customer_id = ?
        ORDER BY cb.issue_date DESC, cb.id DESC
      `).all(customerId),
      db.prepare(`
        SELECT ct.*, cb.book_number
        FROM coupon_transactions ct
        LEFT JOIN coupon_books cb ON ct.coupon_book_id = cb.id
        WHERE ct.customer_id = ?
        ORDER BY ct.created_at DESC, ct.id DESC
        LIMIT 50
      `).all(customerId)
    ]);

    customer.delivered_days_count = Number(delStat?.delivered_days_count || 0);
    customer.delivered_items_count = Number(delStat?.delivered_items_count || 0);
    customer.delivered_milk_price = parseFloat(Number(delStat?.delivered_milk_price || 0).toFixed(2));
    customer.billing_month = currentMonthStr;

    const cBreakdown = {
      total: Number(customer.coupon_balance || 0),
      by_category: { Milk: 0, Curd: 0 },
      by_product: {},
      books: []
    };
    for (const b of (couponBooks || [])) {
      if (b.status === 'ACTIVE' && b.remaining_coupons > 0) {
        const rem = parseInt(b.remaining_coupons, 10) || 0;
        const isCurd = (b.product_category || '').toLowerCase().includes('curd') || (b.product_name || '').toLowerCase().includes('curd');
        const cat = isCurd ? 'Curd' : 'Milk';
        cBreakdown.by_category[cat] = (cBreakdown.by_category[cat] || 0) + rem;
        if (b.product_id) {
          cBreakdown.by_product[b.product_id] = (cBreakdown.by_product[b.product_id] || 0) + rem;
        }
      }
    }
    if (!cBreakdown.by_category.Milk && !cBreakdown.by_category.Curd && Number(customer.coupon_balance) > 0) {
      cBreakdown.by_category.Milk = Number(customer.coupon_balance);
    }
    customer.coupon_breakdown = cBreakdown;

    try {
      const { getOrCreatePortalToken } = require('../services/portalTokenService');
      customer.portal_token = await getOrCreatePortalToken(customer.id, req.user?.id || null);
    } catch (ptErr) {}

    res.json({
      customer,
      subscriptions: subscriptions || [],
      deliveries: deliveries || [],
      bills: bills || [],
      payments: payments || [],
      ledger: ledger || [],
      coupon_books: annotateArchivedCouponBooks(couponBooks || []),
      coupon_transactions: couponTransactions || []
    });
  } catch (err) {
    console.error('Fetch customer profile error:', err);
    res.status(500).json({ error: 'Failed to fetch customer profile' });
  }
});

// Create Customer (Admin only)
router.post('/', requireAdmin, async (req, res) => {
  try {
    const {
      name,
      phone,
      address,
      customer_category,
      billing_type,
      delivery_boy_id,
      route,
      status,
      notes,
      initial_advance,
      serial_no,
      zone_id,
      flat_no,
      delivery_charge_type,
      custom_delivery_charges
    } = req.body;

    if (!name || !phone || !address || !customer_category || !billing_type) {
      return res.status(400).json({ error: 'Name, phone, address, customer category, and billing type are required' });
    }

    const initAdvance = parseFloat(initial_advance || 0);
    const agentId = req.agentId || 1;
    const parsedZoneId = zone_id ? parseInt(zone_id, 10) || null : null;
    const hasExplicitSerial = serial_no !== undefined && serial_no !== '' && serial_no !== null && parseInt(serial_no, 10) > 0;

    let assignedSerial = hasExplicitSerial ? parseInt(serial_no, 10) || 0 : 0;
    if (!assignedSerial && !parsedZoneId && delivery_boy_id) {
      try {
        const maxRow = await db.prepare('SELECT COALESCE(MAX(serial_no), 0) + 1 as next_seq FROM customers WHERE delivery_boy_id = ? AND agent_id = ?').get(delivery_boy_id, agentId);
        assignedSerial = maxRow ? maxRow.next_seq : 1;
      } catch (seqErr) {
        assignedSerial = 0;
      }
    }

    const isCustomDelivery = customer_category !== 'BULK_HOTEL' && delivery_charge_type === 'CUSTOM';
    const finalChargeType = isCustomDelivery ? 'CUSTOM' : 'STANDARD';
    let finalCustomCharges = null;
    if (isCustomDelivery && custom_delivery_charges) {
      finalCustomCharges = typeof custom_delivery_charges === 'string'
        ? custom_delivery_charges
        : JSON.stringify(custom_delivery_charges);
    }

    let newCustomerId = null;
    try {
      const stmt = db.prepare(`
        INSERT INTO customers (
          serial_no, name, phone, address, flat_no, zone_id, customer_category, billing_type, delivery_boy_id,
          route, status, notes, advance_balance, pending_balance, delivery_charge_type, custom_delivery_charges, agent_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `);

      const cleanFlatNo = flat_no ? flat_no.trim() : null;

      let assignedRouteName = route || '';
      let assignedDboyId = delivery_boy_id ? parseInt(delivery_boy_id, 10) || null : null;

      // Automatically determine route and delivery boy from the zone's route (Requirement 6 & Direct Zone Assign)
      if (parsedZoneId) {
        const zInfo = await db.prepare(`
          SELECT z.*, r.name as route_name,
                 COALESCE(
                   r.delivery_boy_id,
                   (SELECT u.id FROM users u WHERE u.role = 'DELIVERY_BOY' AND (LOWER(u.assigned_route) = LOWER(r.name) OR u.assigned_route = CAST(r.id AS TEXT)) LIMIT 1),
                   (SELECT c2.delivery_boy_id FROM customers c2 WHERE c2.zone_id = z.id AND c2.delivery_boy_id IS NOT NULL AND c2.status != 'INACTIVE' ORDER BY c2.id DESC LIMIT 1)
                 ) as route_dboy_id
          FROM zones z
          LEFT JOIN routes r ON z.route_id = r.id
          WHERE z.id = ?
        `).get(parsedZoneId);
        if (zInfo) {
          if (zInfo.route_name) {
            assignedRouteName = zInfo.route_name;
          }
          if (!assignedDboyId && zInfo.route_dboy_id) {
            assignedDboyId = parseInt(zInfo.route_dboy_id, 10) || null;
          }
        }
      }

      // If delivery boy is still not resolved, but route is known, find delivery boy by route
      if (!assignedDboyId && assignedRouteName) {
        const routeUser = await db.prepare(`
          SELECT id FROM users
          WHERE role = 'DELIVERY_BOY'
            AND (LOWER(assigned_route) = LOWER(?) OR assigned_route = ?)
          LIMIT 1
        `).get(assignedRouteName, assignedRouteName);
        if (routeUser) {
          assignedDboyId = routeUser.id;
        }
      }

      const result = await stmt.run(
        assignedSerial,
        name.trim(),
        phone.trim(),
        address.trim(),
        cleanFlatNo,
        parsedZoneId,
        customer_category,
        billing_type,
        assignedDboyId,
        assignedRouteName,
        status || 'ACTIVE',
        notes || '',
        initAdvance,
        finalChargeType,
        finalCustomCharges,
        agentId
      );

      newCustomerId = result.lastInsertRowid;

      // If initial advance deposit was provided, record in ledger
      if (initAdvance > 0) {
        await db.prepare(`
          INSERT INTO customer_ledger (
            customer_id, transaction_date, transaction_type, reference_id, debit, credit,
            advance_balance_after, pending_balance_after, description, created_at
          ) VALUES (?, date('now', 'localtime'), 'ADVANCE_DEPOSITED', 'INIT', 0, ?, ?, 0, 'Opening Advance Balance', datetime('now', 'localtime'))
        `).run(newCustomerId, initAdvance, initAdvance);
      }

      if (parsedZoneId && !hasExplicitSerial) {
        try {
          await resequenceZoneCustomersByFlat(parsedZoneId, agentId);
        } catch (seqSyncErr) {
          console.warn('Auto zone flat resequence notice:', seqSyncErr.message);
        }
      }

      const created = await db.prepare('SELECT * FROM customers WHERE id = ?').get(newCustomerId);

      // Audit log (non-fatal if audit log insert encounters an issue)
      try {
        await db.prepare(`
          INSERT INTO audit_logs (user_id, action, entity, entity_id, details, created_at)
          VALUES (?, 'CREATE_CUSTOMER', 'customers', ?, ?, datetime('now', 'localtime'))
        `).run(req.user?.id || null, newCustomerId, `Created customer: ${created?.name || name} (${customer_category}, ${billing_type})`);
      } catch (auditErr) {
        console.warn('Audit log notice (non-fatal):', auditErr.message);
      }

      res.status(201).json(created);
    } catch (innerErr) {
      // If customer record was created but subsequent operations failed, clean up orphaned customer record
      if (newCustomerId) {
        try {
          await db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(newCustomerId);
          await db.prepare('DELETE FROM customers WHERE id = ?').run(newCustomerId);
        } catch (cleanupErr) {
          console.error('Failed to cleanup orphaned customer record:', cleanupErr);
        }
      }
      throw innerErr;
    }
  } catch (err) {
    console.error('Create customer error:', err);
    res.status(500).json({ error: err.message || 'Failed to create customer' });
  }
});

// Bulk update serial numbers / delivery sequence order (Admin only)
router.put('/reorder', requireAdmin, async (req, res) => {
  try {
    const { orders } = req.body; // Array of { id, serial_no }
    if (!Array.isArray(orders)) {
      return res.status(400).json({ error: 'orders array is required' });
    }

    for (const item of orders) {
      if (item.id) {
        const sNo = item.serial_no !== undefined && item.serial_no !== '' ? parseInt(item.serial_no) || 0 : 0;
        await db.prepare('UPDATE customers SET serial_no = ?, updated_at = datetime(\'now\', \'localtime\') WHERE id = ?').run(sNo, item.id);
      }
    }

    res.json({ message: 'Delivery sequence order updated successfully' });
  } catch (err) {
    console.error('Customer reorder error:', err);
    res.status(500).json({ error: err.message || 'Failed to update order' });
  }
});

// Update Customer Details (Admin only)
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const customerId = req.params.id;
    const existing = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!existing) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const {
      name,
      phone,
      address,
      customer_category,
      billing_type,
      delivery_boy_id,
      route,
      status,
      notes,
      advance_balance,
      initial_advance,
      serial_no,
      zone_id,
      flat_no,
      delivery_charge_type,
      custom_delivery_charges
    } = req.body;

    const targetAdvance = (advance_balance !== undefined && advance_balance !== null && advance_balance !== '')
      ? parseFloat(advance_balance)
      : (initial_advance !== undefined && initial_advance !== null && initial_advance !== ''
          ? parseFloat(initial_advance)
          : existing.advance_balance);

    const oldAdvance = parseFloat(existing.advance_balance || 0);
    const newAdvance = isNaN(targetAdvance) ? oldAdvance : targetAdvance;

    const oldZoneId = existing.zone_id ? parseInt(existing.zone_id, 10) || null : null;
    const oldFlatNo = existing.flat_no || null;
    const hasExplicitSerialUpdate = serial_no !== undefined && serial_no !== null && serial_no !== '' &&
      Number(parseInt(serial_no, 10) || 0) !== Number(existing.serial_no || 0);

    const newSerial = serial_no !== undefined && serial_no !== null && serial_no !== ''
      ? (parseInt(serial_no, 10) || 0)
      : (existing.serial_no || 0);

    const newZoneId = zone_id !== undefined
      ? (zone_id && zone_id !== '' && zone_id !== null ? parseInt(zone_id, 10) || null : null)
      : (existing.zone_id ? parseInt(existing.zone_id, 10) || null : null);

    const newFlatNo = flat_no !== undefined
      ? (flat_no ? flat_no.trim() : null)
      : (existing.flat_no || null);

    let finalRoute = route !== undefined ? (route || '') : (existing.route || '');
    let finalDboyId = delivery_boy_id !== undefined
      ? (delivery_boy_id && delivery_boy_id !== '' && delivery_boy_id !== null ? parseInt(delivery_boy_id, 10) || null : null)
      : (existing.delivery_boy_id ? parseInt(existing.delivery_boy_id, 10) || null : null);

    // Automatically determine route and delivery boy if zone specified or delivery boy unassigned
    const targetZoneId = newZoneId || existing.zone_id;
    if (targetZoneId && (!finalDboyId || newZoneId !== existing.zone_id)) {
      const zInfo = await db.prepare(`
        SELECT z.*, r.name as route_name,
               COALESCE(
                 r.delivery_boy_id,
                 (SELECT u.id FROM users u WHERE u.role = 'DELIVERY_BOY' AND (LOWER(u.assigned_route) = LOWER(r.name) OR u.assigned_route = CAST(r.id AS TEXT)) LIMIT 1),
                 (SELECT c2.delivery_boy_id FROM customers c2 WHERE c2.zone_id = z.id AND c2.delivery_boy_id IS NOT NULL AND c2.status != 'INACTIVE' ORDER BY c2.id DESC LIMIT 1)
               ) as route_dboy_id
        FROM zones z
        LEFT JOIN routes r ON z.route_id = r.id
        WHERE z.id = ?
      `).get(targetZoneId);
      if (zInfo) {
        if (zInfo.route_name && (!finalRoute || newZoneId !== existing.zone_id)) {
          finalRoute = zInfo.route_name;
        }
        if (!finalDboyId && zInfo.route_dboy_id) {
          finalDboyId = parseInt(zInfo.route_dboy_id, 10) || null;
        }
      }
    }

    if (!finalDboyId && finalRoute) {
      const routeUser = await db.prepare(`
        SELECT id FROM users
        WHERE role = 'DELIVERY_BOY'
          AND (LOWER(assigned_route) = LOWER(?) OR assigned_route = ?)
        LIMIT 1
      `).get(finalRoute, finalRoute);
      if (routeUser) {
        finalDboyId = routeUser.id;
      }
    }

    finalDboyId = finalDboyId ? parseInt(finalDboyId, 10) || null : null;

    const targetCategory = customer_category || existing.customer_category;
    let finalChargeType = existing.delivery_charge_type || 'STANDARD';
    if (delivery_charge_type !== undefined) {
      finalChargeType = targetCategory !== 'BULK_HOTEL' && delivery_charge_type === 'CUSTOM' ? 'CUSTOM' : 'STANDARD';
    } else if (targetCategory === 'BULK_HOTEL') {
      finalChargeType = 'STANDARD';
    }

    let finalCustomCharges = existing.custom_delivery_charges;
    if (custom_delivery_charges !== undefined) {
      if (finalChargeType === 'CUSTOM' && custom_delivery_charges) {
        finalCustomCharges = typeof custom_delivery_charges === 'string'
          ? custom_delivery_charges
          : JSON.stringify(custom_delivery_charges);
      } else {
        finalCustomCharges = null;
      }
    } else if (finalChargeType !== 'CUSTOM') {
      finalCustomCharges = null;
    }

    await db.prepare(`
      UPDATE customers
      SET name = ?, phone = ?, address = ?, flat_no = ?, zone_id = ?, customer_category = ?, billing_type = ?,
          delivery_boy_id = ?, route = ?, status = ?, notes = ?, advance_balance = ?, serial_no = ?,
          delivery_charge_type = ?, custom_delivery_charges = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      (name || existing.name).trim(),
      (phone || existing.phone).trim(),
      (address || existing.address).trim(),
      newFlatNo,
      newZoneId,
      customer_category || existing.customer_category,
      billing_type || existing.billing_type,
      finalDboyId,
      finalRoute,
      status || existing.status,
      notes !== undefined ? notes : existing.notes,
      newAdvance,
      newSerial,
      finalChargeType,
      finalCustomCharges,
      customerId
    );

    // If advance balance changed, record adjustment in customer_ledger
    const advanceDiff = parseFloat((newAdvance - oldAdvance).toFixed(2));
    if (advanceDiff !== 0) {
      try {
        await db.prepare(`
          INSERT INTO customer_ledger (
            customer_id, transaction_date, transaction_type, reference_id, debit, credit,
            advance_balance_after, pending_balance_after, description, created_at
          ) VALUES (?, date('now', 'localtime'), 'ADJUSTMENT', 'MANUAL_EDIT', ?, ?, ?, ?, 'Admin adjusted advance balance', datetime('now', 'localtime'))
        `).run(
          customerId,
          advanceDiff < 0 ? Math.abs(advanceDiff) : 0,
          advanceDiff > 0 ? advanceDiff : 0,
          newAdvance,
          parseFloat(existing.pending_balance || 0)
        );
      } catch (ledgerErr) {
        console.warn('Customer ledger adjustment notice:', ledgerErr.message);
      }
    }

    if (!hasExplicitSerialUpdate && (newZoneId !== oldZoneId || newFlatNo !== oldFlatNo)) {
      const custAgentId = existing.agent_id || req.agentId || 1;
      try {
        if (newZoneId) {
          await resequenceZoneCustomersByFlat(newZoneId, custAgentId);
        }
        if (oldZoneId && oldZoneId !== newZoneId) {
          await resequenceZoneCustomersByFlat(oldZoneId, custAgentId);
        }
      } catch (seqSyncErr) {
        console.warn('Customer update flat resequence notice:', seqSyncErr.message);
      }
    }

    const updated = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);

    // Sync unbilled deliveries in current month if delivery charge type or custom slabs changed
    if (finalChargeType !== existing.delivery_charge_type || finalCustomCharges !== existing.custom_delivery_charges) {
      try {
        const currentMonthPrefix = `${new Date().toISOString().slice(0, 7)}%`;
        const unbilledDels = await db.prepare(`
          SELECT d.*, p.category, p.unit_volume_litres, p.delivery_charge_type as prod_delivery_charge_type, p.fixed_delivery_charge
          FROM deliveries d
          LEFT JOIN products p ON d.product_id = p.id
          WHERE d.customer_id = ? AND d.delivery_date LIKE ?
            AND NOT EXISTS (
              SELECT 1 FROM bills b
              WHERE b.customer_id = d.customer_id AND b.status != 'CANCELLED'
                AND b.start_date IS NOT NULL AND b.end_date IS NOT NULL
                AND d.delivery_date >= b.start_date AND d.delivery_date <= b.end_date
            )
        `).all(customerId, currentMonthPrefix);

        const delsByDate = new Map();
        for (const d of unbilledDels) {
          if (!delsByDate.has(d.delivery_date)) delsByDate.set(d.delivery_date, []);
          delsByDate.get(d.delivery_date).push(d);
        }

        for (const [dDate, dayDels] of delsByDate.entries()) {
          const nonSkipped = dayDels.filter(d => d.status !== 'SKIPPED');
          if (nonSkipped.length === 0) continue;
          const calcItems = nonSkipped.map(d => ({
            productId: d.product_id,
            productName: d.product_name_snapshot,
            category: d.category_snapshot || d.category,
            variantLabel: d.variant_snapshot,
            unitVolumeLitres: d.unit_volume_litres_snapshot || d.unit_volume_litres,
            quantity: Number(d.quantity),
            sellingPrice: Number(d.unit_price_snapshot || d.selling_price || 0),
            deliveryChargeType: d.prod_delivery_charge_type,
            fixedDeliveryCharge: d.fixed_delivery_charge
          }));
          const calcs = calculateDeliveryChargesForCustomerDay(updated, calcItems);
          for (const d of nonSkipped) {
            const matchCalc = calcs.find(c => c.productId === d.product_id);
            if (matchCalc) {
              const newDelCharge = matchCalc.deliveryCharge || 0;
              const prodAmt = Number(d.total_product_amount || (d.unit_price_snapshot * d.quantity));
              const newTotal = parseFloat((prodAmt + newDelCharge).toFixed(2));
              await db.prepare(`
                UPDATE deliveries
                SET delivery_charge_snapshot = ?, total_amount = ?, updated_at = datetime('now', 'localtime')
                WHERE id = ?
              `).run(newDelCharge, newTotal, d.id);
            }
          }
        }
      } catch (syncErr) {
        console.warn('Sync unbilled deliveries notice:', syncErr.message);
      }
    }

    // Audit log
    try {
      await db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity, entity_id, details, created_at)
        VALUES (?, 'UPDATE_CUSTOMER', 'customers', ?, ?, datetime('now', 'localtime'))
      `).run(req.user?.id || null, customerId, `Updated customer: ${updated.name} (advance: ₹${newAdvance})`);
    } catch (auditErr) {
      console.warn('Audit log notice:', auditErr.message);
    }

    res.json(updated);
  } catch (err) {
    console.error('Update customer error:', err);
    res.status(500).json({ error: err.message || 'Failed to update customer' });
  }
});

// Delete Customer (Admin only)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const customerId = req.params.id;
    const existing = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!existing) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Clean up dependent child records safely (in correct dependency order)
    await db.prepare('DELETE FROM daily_delivery_requirements WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM customer_vacations WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM coupon_transactions WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM coupon_books WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM payments WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM bills WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM delivery_corrections WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM deliveries WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(customerId);
    await db.prepare('DELETE FROM customers WHERE id = ?').run(customerId);

    // Audit log
    try {
      await db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity, entity_id, details, created_at)
        VALUES (?, 'DELETE_CUSTOMER', 'customers', ?, ?, datetime('now', 'localtime'))
      `).run(req.user?.id || null, customerId, `Deleted customer: ${existing.name}`);
    } catch (auditErr) {
      console.warn('Audit log notice (non-fatal):', auditErr.message);
    }

    res.json({ message: 'Customer deleted successfully', id: customerId });
  } catch (err) {
    console.error('Delete customer error:', err);
    res.status(500).json({ error: err.message || 'Failed to delete customer' });
  }
});

// ----------------- SUBSCRIPTION MANAGEMENT -----------------

// Add subscription for customer (Admin only) - supports single product or multiple products (e.g. Shubham + Toned)
router.post('/:id/subscriptions', requireAdmin, async (req, res) => {
  try {
    const customerId = req.params.id;
    const { items, product_id, quantity, frequency, custom_days, start_date, end_date } = req.body;

    const subList = Array.isArray(items) && items.length > 0
      ? items
      : [{ product_id, quantity, frequency, custom_days, start_date, end_date }];

    if (subList.length === 0 || !subList[0].product_id) {
      return res.status(400).json({ error: 'At least one product subscription is required' });
    }

    const createdSubs = [];

    for (const item of subList) {
      const pid = item.product_id;
      const qty = parseInt(item.quantity);
      const sDate = item.start_date || start_date;
      const rawEndDate = item.end_date !== undefined ? item.end_date : end_date;
      const eDate = (rawEndDate && typeof rawEndDate === 'string' && rawEndDate.trim() !== '') ? rawEndDate.trim() : null;
      const freq = item.frequency || frequency || 'DAILY';
      const cDays = item.custom_days || custom_days || null;

      if (!pid || isNaN(qty) || qty <= 0 || !sDate) {
        continue;
      }

      const product = await db.prepare('SELECT * FROM products WHERE id = ?').get(pid);
      if (!product) continue;

      const stmt = db.prepare(`
        INSERT INTO subscriptions (
          customer_id, product_id, quantity, frequency, custom_days,
          start_date, end_date, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `);

      const result = await stmt.run(
        customerId,
        pid,
        qty,
        freq,
        cDays ? JSON.stringify(cDays) : null,
        sDate,
        eDate
      );

      const newSub = await db.prepare(`
        SELECT s.*, p.name as product_name, p.category, p.variant_label, p.selling_price, p.image_url
        FROM subscriptions s
        JOIN products p ON s.product_id = p.id
        WHERE s.id = ?
      `).get(result.lastInsertRowid);

      createdSubs.push(newSub);
    }

    if (createdSubs.length === 0) {
      return res.status(400).json({ error: 'Valid product, positive quantity, and start date are required' });
    }

    // Automatically synchronize customer billing and pending balance
    try {
      const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
      const targetMonth = (createdSubs[0]?.start_date ? createdSubs[0].start_date.slice(0, 7) : new Date().toISOString().slice(0, 7));
      await syncCustomerBillingAfterSubscriptionChange(customerId, targetMonth);
    } catch (syncErr) {
      console.warn('Sync customer billing after subscription add warning:', syncErr.message);
    }

    // Return array if items array was supplied, else single object
    res.status(201).json(Array.isArray(items) ? createdSubs : createdSubs[0]);
  } catch (err) {
    console.error('Add subscription error:', err);
    res.status(500).json({ error: err.message || 'Failed to add subscription' });
  }
});

// Update or Deactivate Subscription (Admin only) - Historical delivery records remain intact!
router.put('/:customerId/subscriptions/:subId', requireAdmin, async (req, res) => {
  try {
    const { customerId, subId } = req.params;
    const { product_id, quantity, frequency, custom_days, start_date, end_date, is_active } = req.body;

    const existing = await db.prepare('SELECT * FROM subscriptions WHERE id = ? AND customer_id = ?').get(subId, customerId);
    if (!existing) {
      return res.status(404).json({ error: 'Subscription not found' });
    }

    const sanitizedEndDate = end_date !== undefined
      ? (end_date && typeof end_date === 'string' && end_date.trim() !== '' ? end_date.trim() : null)
      : existing.end_date;

    await db.prepare(`
      UPDATE subscriptions
      SET product_id = ?, quantity = ?, frequency = ?, custom_days = ?, start_date = ?,
          end_date = ?, is_active = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      product_id ? parseInt(product_id) : existing.product_id,
      quantity !== undefined ? parseInt(quantity) : existing.quantity,
      frequency || existing.frequency,
      custom_days ? JSON.stringify(custom_days) : existing.custom_days,
      start_date || existing.start_date,
      sanitizedEndDate,
      is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
      subId
    );

    const updated = await db.prepare(`
      SELECT s.*, p.name as product_name, p.category, p.variant_label, p.selling_price, p.image_url
      FROM subscriptions s
      JOIN products p ON s.product_id = p.id
      WHERE s.id = ?
    `).get(subId);

    // Automatically synchronize customer billing and pending balance
    try {
      const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
      const targetMonth = (updated?.start_date ? updated.start_date.slice(0, 7) : new Date().toISOString().slice(0, 7));
      await syncCustomerBillingAfterSubscriptionChange(customerId, targetMonth);
    } catch (syncErr) {
      console.warn('Sync customer billing after subscription update warning:', syncErr.message);
    }

    res.json(updated);
  } catch (err) {
    console.error('Update subscription error:', err);
    res.status(500).json({ error: 'Failed to update subscription' });
  }
});

// Cancel / Delete Subscription (Admin only) - Past completed deliveries remain intact!
router.delete('/:customerId/subscriptions/:subId', requireAdmin, async (req, res) => {
  try {
    const { customerId, subId } = req.params;
    const sub = await db.prepare('SELECT * FROM subscriptions WHERE id = ? AND customer_id = ?').get(subId, customerId);
    if (!sub) {
      return res.status(404).json({ error: 'Subscription not found' });
    }

    // 1. Remove future PENDING deliveries for this customer & product so that recurring deliveries stop immediately
    await db.prepare(`
      DELETE FROM deliveries 
      WHERE customer_id = ? AND product_id = ? AND status = 'PENDING' AND delivery_date >= date('now', 'localtime')
    `).run(customerId, sub.product_id);

    // 2. Delete the subscription itself
    await db.prepare('DELETE FROM subscriptions WHERE id = ? AND customer_id = ?').run(subId, customerId);

    // 3. Automatically synchronize customer billing and pending balance
    try {
      const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
      const targetMonth = (sub.start_date ? sub.start_date.slice(0, 7) : new Date().toISOString().slice(0, 7));
      await syncCustomerBillingAfterSubscriptionChange(customerId, targetMonth);
    } catch (syncErr) {
      console.warn('Sync customer billing after subscription cancel warning:', syncErr.message);
    }

    const updatedCustomer = await db.prepare('SELECT id, name, pending_balance, advance_balance FROM customers WHERE id = ?').get(customerId);

    // Audit log
    try {
      await db.prepare(`
        INSERT INTO audit_logs (user_id, action, entity, entity_id, details, created_at)
        VALUES (?, 'CANCEL_SUBSCRIPTION', 'subscriptions', ?, ?, datetime('now', 'localtime'))
      `).run(req.user?.id || null, subId, `Cancelled subscription #${subId} for customer #${customerId}`);
    } catch (auditErr) {
      console.warn('Audit log notice (non-fatal):', auditErr.message);
    }

    res.json({
      success: true,
      message: 'Subscription cancelled successfully. Future pending deliveries removed; past completed deliveries remain intact.',
      customer: updatedCustomer
    });
  } catch (err) {
    console.error('Cancel subscription error:', err);
    res.status(500).json({ error: err.message || 'Failed to cancel subscription' });
  }
});

// Also support direct /subscriptions/:id delete for versatility
router.delete('/subscriptions/:id', requireAdmin, async (req, res) => {
  try {
    const subId = req.params.id;
    const sub = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(subId);
    if (!sub) {
      return res.status(404).json({ error: 'Subscription not found' });
    }

    await db.prepare(`
      DELETE FROM deliveries 
      WHERE customer_id = ? AND product_id = ? AND status = 'PENDING' AND delivery_date >= date('now', 'localtime')
    `).run(sub.customer_id, sub.product_id);

    await db.prepare('DELETE FROM subscriptions WHERE id = ?').run(subId);

    // Automatically synchronize customer billing and pending balance
    try {
      const { syncCustomerBillingAfterSubscriptionChange } = require('../services/billingService');
      const targetMonth = (sub.start_date ? sub.start_date.slice(0, 7) : new Date().toISOString().slice(0, 7));
      await syncCustomerBillingAfterSubscriptionChange(sub.customer_id, targetMonth);
    } catch (syncErr) {
      console.warn('Sync customer billing after subscription cancel warning:', syncErr.message);
    }

    const updatedCustomer = await db.prepare('SELECT id, name, pending_balance, advance_balance FROM customers WHERE id = ?').get(sub.customer_id);

    res.json({
      success: true,
      message: 'Subscription cancelled successfully',
      customer: updatedCustomer
    });
  } catch (err) {
    console.error('Cancel subscription error:', err);
    res.status(500).json({ error: err.message || 'Failed to cancel subscription' });
  }
});

// Generate or recalculate bill for specific customer
router.post('/:customerId/bills/generate', requireAdmin, async (req, res) => {
  try {
    const { customerId } = req.params;
    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const targetMonth = req.body.billing_month || req.body.month || new Date().toISOString().slice(0, 7);
    const { generateBillForCustomer } = require('../services/billingService');
    const bill = await generateBillForCustomer(customer, targetMonth, {
      billingBasis: req.body.billingBasis || 'AUTO',
      forceRegenerate: req.body.forceRegenerate !== undefined ? Boolean(req.body.forceRegenerate) : true
    });

    res.json({ message: 'Bill generated successfully', bill });
  } catch (err) {
    console.error('Customer bill generate error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate bill' });
  }
});

// Get or generate secure customer portal access link (Admin only)
router.get('/:id/portal-link', requireAdmin, async (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10);
    const customer = await db.prepare('SELECT id, name, status FROM customers WHERE id = ?').get(customerId);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }
    const { getOrCreatePortalToken } = require('../services/portalTokenService');
    const token = await getOrCreatePortalToken(customerId, req.user?.id || null);
    const tokenRow = await db.prepare(`
      SELECT id, label, last_accessed_at, created_at
      FROM customer_portal_tokens
      WHERE customer_id = ? AND is_revoked = 0
      ORDER BY id DESC LIMIT 1
    `).get(customerId);

    res.json({
      customer_id: customerId,
      token,
      hashRoute: `/#orders?t=${encodeURIComponent(token)}`,
      last_accessed_at: tokenRow?.last_accessed_at || null,
      created_at: tokenRow?.created_at || null
    });
  } catch (err) {
    console.error('Get portal link error:', err);
    res.status(500).json({ error: 'Failed to generate customer portal link' });
  }
});

// Revoke existing portal links and issue a new unpredictable token (Admin only)
router.post('/:id/portal-link/revoke', requireAdmin, async (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10);
    const customer = await db.prepare('SELECT id, name FROM customers WHERE id = ?').get(customerId);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }
    const { revokePortalTokens } = require('../services/portalTokenService');
    const issueNew = req.body?.issue_replacement !== false;
    const newToken = await revokePortalTokens(customerId, req.user?.id || null, issueNew);
    res.json({
      success: true,
      message: issueNew
        ? `Previous portal links revoked and a fresh link issued for ${customer.name}.`
        : `All portal links revoked for ${customer.name}.`,
      token: newToken,
      hashRoute: newToken ? `/#orders?t=${encodeURIComponent(newToken)}` : null
    });
  } catch (err) {
    console.error('Revoke portal link error:', err);
    res.status(500).json({ error: 'Failed to revoke customer portal link' });
  }
});

// Reconcile all customer balances across parlour (Admin only)
router.post('/reconcile-balances', requireAdmin, async (req, res) => {
  try {
    const { reconcileAllCustomerBalances } = require('../services/billingService');
    const result = await reconcileAllCustomerBalances();
    res.json({ message: 'All customer balances reconciled successfully', ...result });
  } catch (err) {
    console.error('Reconcile balances error:', err);
    res.status(500).json({ error: err.message || 'Failed to reconcile customer balances' });
  }
});

module.exports = router;
