process.env.USE_LOCAL_SQLITE = 'true';

const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const express = require('express');
const http = require('http');
const db = require('../config/db');
const { generateToken } = require('../middleware/auth');
const billsRouter = require('../routes/bills.routes');

async function postJson(baseUrl, reqPath, body, token) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function runTests() {
  console.log('================================================================================');
  console.log(' ADVANCE BILL CUSTOM DELIVERY CHARGE (SPECIAL DISCOUNT RATE) REGRESSION TESTS');
  console.log('================================================================================\n');

  const helperUrl = pathToFileURL(
    path.resolve(__dirname, '../../client/src/utils/deliveryChargeHelper.js')
  ).href;
  const { getCustomerMilkDeliveryCharge, formatCustomSlabsSummary } = await import(helperUrl);

  const tivoliSlabs = '{"0.5":2,"1.0":2,"1.5":3,"2.0":4,"2.5":5,"3.0":6}';

  // ---------------------------------------------------------------------------
  // PART 1: Frontend calculation helper tests (MonthlyBillGeneratePage logic)
  // ---------------------------------------------------------------------------
  const tivoliCust = {
    customer_category: 'HOUSE',
    billing_type: 'PREPAID',
    delivery_charge_type: 'CUSTOM',
    custom_delivery_charges: tivoliSlabs
  };

  const r25 = getCustomerMilkDeliveryCharge({
    customer: tivoliCust,
    totalLitres: 2.5,
    milkItems: [{ qty: 5, vol: 0.5 }],
    deliveryRuleMode: 'COMBINED_DAILY'
  });
  assert.strictEqual(r25.valid, true, '2.5L slab should be valid');
  assert.strictEqual(r25.charge, 5, '2.5L on CUSTOM customer must be ₹5/day (not standard ₹7.50)');
  assert.strictEqual(parseFloat((r25.charge * 31).toFixed(2)), 155, '31 days at ₹5/day must be ₹155.00 (not ₹232.50)');
  console.log('✓ Frontend Helper Test 1 passed: Tivoli 2.5L custom rate = ₹5.00/day (₹155.00 for 31 days)');

  // Verify PER_PACKET mode UI toggle cannot accidentally override CUSTOM slab in MonthlyBillGeneratePage logic
  const r10 = getCustomerMilkDeliveryCharge({
    customer: tivoliCust,
    totalLitres: 1.0,
    milkItems: [{ qty: 2, vol: 0.5 }],
    deliveryRuleMode: 'PER_PACKET'
  });
  assert.strictEqual(r10.charge, 2, '1.0L on CUSTOM customer must be ₹2/day (not standard ₹3 or ₹4)');
  console.log('✓ Frontend Helper Test 2 passed: 1.0L custom rate = ₹2.00/day');

  const r40Invalid = getCustomerMilkDeliveryCharge({
    customer: tivoliCust,
    totalLitres: 4.0,
    milkItems: [{ qty: 8, vol: 0.5 }]
  });
  assert.strictEqual(r40Invalid.valid, false, '4.0L unconfigured slab should fail validation cleanly');
  assert.ok(r40Invalid.error.includes('4 litre'), 'Error message should mention 4 litre');
  console.log('✓ Frontend Helper Test 3 passed: Unconfigured 4.0L slab reports explicit error instead of standard fallback');

  const rCoupon = getCustomerMilkDeliveryCharge({
    customer: { customer_category: 'HOUSE', billing_type: 'COUPON', delivery_charge_type: 'STANDARD' },
    totalLitres: 0.5,
    milkItems: [{ qty: 1, vol: 0.5 }]
  });
  assert.strictEqual(rCoupon.charge, 1.5, 'COUPON 500ml must be ₹1.50');
  assert.ok(formatCustomSlabsSummary(tivoliSlabs).includes('2.5L: ₹5'), 'Slab summary formats custom slabs');
  console.log('✓ Frontend Helper Test 4 passed: COUPON & custom summary verified');

  // ---------------------------------------------------------------------------
  // PART 2: Backend /api/bills/save-advance-schedule enforcement tests
  // ---------------------------------------------------------------------------
  const createdCustomerIds = [];
  let server = null;

  try {
    const adminUser = await db.prepare("SELECT * FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    assert.ok(adminUser, 'Admin user required');
    const token = generateToken(adminUser);

    const milkProd = await db.prepare(`
      SELECT * FROM products WHERE is_active = 1 AND (category = 'Milk' OR delivery_charge_type = 'MILK_RULE') LIMIT 1
    `).get();
    assert.ok(milkProd, 'Active Milk product required');

    const createCust = async ({ name, category = 'HOUSE', billingType = 'PREPAID', chargeType = 'CUSTOM', slabs = tivoliSlabs, adv = 190 }) => {
      const res = await db.prepare(`
        INSERT INTO customers (
          name, phone, address, flat_no, customer_category, billing_type,
          delivery_charge_type, custom_delivery_charges,
          status, advance_balance, pending_balance, agent_id, created_at, updated_at
        ) VALUES (?, ?, 'Test Addr', 'C401', ?, ?, ?, ?, 'ACTIVE', ?, 0, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(name, `98888${String(Date.now()).slice(-5)}`, category, billingType, chargeType, slabs, adv, adminUser.id);
      createdCustomerIds.push(res.lastInsertRowid);
      return res.lastInsertRowid;
    };

    const tivoliTestId = await createCust({ name: `Tivoli Custom Test ${Date.now()}` });
    const bulkTestId = await createCust({
      name: `Bulk Enforce Test ${Date.now()}`,
      category: 'BULK_HOTEL',
      billingType: 'PREPAID',
      chargeType: 'STANDARD',
      slabs: null,
      adv: 0
    });

    const app = express();
    app.use(express.json());
    app.use('/api/bills', billsRouter);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const allDays31 = Array.from({ length: 31 }, (_, i) => i + 1);
    // Even if client passes standard ₹232.50 / ₹5967.50, backend must enforce CUSTOM ₹155.00 / ₹5890.00!
    const resEnforce = await postJson(baseUrl, '/api/bills/save-advance-schedule', {
      customer_id: tivoliTestId,
      billing_type: 'PREPAID',
      billing_month: '2098-01',
      selected_days: allDays31,
      off_days: [],
      items: [{
        product_id: milkProd.id,
        product_name: 'Nandini Samruddi Milk',
        variant_label: '500 ml',
        category: 'Milk',
        unit_volume_litres: 0.5,
        delivery_charge_type: 'MILK_RULE',
        fixed_delivery_charge: 0,
        unit_price: 37,
        quantity_per_day: 5,
        quantity: 5,
        selected_days: allDays31
      }],
      gross_amount: 5967.50,
      product_subtotal: 5735.00,
      delivery_charges_total: 232.50,
      advance_adjusted: 190.00,
      net_payable: 5777.50
    }, token);

    assert.strictEqual(resEnforce.status, 200, 'Save advance schedule should succeed');
    const savedBill = resEnforce.data.bill;
    assert.strictEqual(Number(savedBill.product_subtotal), 5735, 'Product subtotal must be ₹5735');
    assert.strictEqual(Number(savedBill.delivery_charges_total), 155, 'Backend must enforce CUSTOM ₹5/day × 31 = ₹155 (not ₹232.50)');
    assert.strictEqual(Number(savedBill.gross_amount), 5890, 'Gross amount must be ₹5890');
    assert.strictEqual(Number(savedBill.advance_adjusted), 190, 'Advance adjusted must be ₹190');
    assert.strictEqual(Number(savedBill.net_payable), 5700, 'Net payable must be ₹5700');
    const parsedItems = JSON.parse(savedBill.items_json);
    assert.strictEqual(Number(parsedItems[0].delivery_charges_total), 155, 'Item JSON delivery_charges_total must be ₹155');
    console.log('✓ Backend Test 1 passed: /save-advance-schedule enforced CUSTOM rate ₹155.00 (even against stale ₹232.50 payload)');

    // Variable dayQuantities test: Day 1=2pkts (1.0L->₹2), Day 2=5pkts (2.5L->₹5), Day 3=1pkt (0.5L->₹2) = ₹9 total delivery
    const resVar = await postJson(baseUrl, '/api/bills/save-advance-schedule', {
      customer_id: tivoliTestId,
      billing_type: 'PREPAID',
      billing_month: '2098-02',
      selected_days: [1, 2, 3],
      off_days: [],
      items: [{
        product_id: milkProd.id,
        product_name: 'Nandini Samruddi Milk',
        variant_label: '500 ml',
        category: 'Milk',
        unit_volume_litres: 0.5,
        delivery_charge_type: 'MILK_RULE',
        unit_price: 37,
        quantity_per_day: 2,
        selected_days: [1, 2, 3],
        dayQuantities: { '1': 2, '2': 5, '3': 1 }
      }],
      gross_amount: 999,
      product_subtotal: 999,
      delivery_charges_total: 99,
      advance_adjusted: 0,
      net_payable: 999
    }, token);
    assert.strictEqual(resVar.status, 200, 'Variable dayQuantities custom bill should save');
    assert.strictEqual(Number(resVar.data.bill.product_subtotal), 296, '8 total pkts × ₹37 = ₹296');
    assert.strictEqual(Number(resVar.data.bill.delivery_charges_total), 9, '₹2 + ₹5 + ₹2 = ₹9 custom delivery');
    console.log('✓ Backend Test 2 passed: Per-day variable dayQuantities enforces exact custom slab charges (₹9.00)');

    // Unconfigured 4.0L slab must reject with 400
    const resInvalid = await postJson(baseUrl, '/api/bills/save-advance-schedule', {
      customer_id: tivoliTestId,
      billing_type: 'PREPAID',
      billing_month: '2098-03',
      selected_days: [1],
      items: [{
        product_id: milkProd.id,
        product_name: 'Nandini Samruddi Milk',
        variant_label: '500 ml',
        category: 'Milk',
        unit_volume_litres: 0.5,
        delivery_charge_type: 'MILK_RULE',
        unit_price: 37,
        quantity_per_day: 8,
        selected_days: [1]
      }],
      gross_amount: 296,
      product_subtotal: 296,
      delivery_charges_total: 0
    }, token);
    assert.strictEqual(resInvalid.status, 400, 'Unconfigured 4.0L custom slab must reject with 400');
    console.log('✓ Backend Test 3 passed: Unconfigured 4.0L custom slab rejected with HTTP 400');

    // BULK_HOTEL must enforce ₹0 delivery charges
    const resBulk = await postJson(baseUrl, '/api/bills/save-advance-schedule', {
      customer_id: bulkTestId,
      billing_type: 'PREPAID',
      billing_month: '2098-04',
      selected_days: [1, 2],
      items: [{
        product_id: milkProd.id,
        product_name: 'Nandini Samruddi Milk',
        variant_label: '500 ml',
        category: 'Milk',
        unit_volume_litres: 0.5,
        delivery_charge_type: 'MILK_RULE',
        unit_price: 37,
        quantity_per_day: 4,
        selected_days: [1, 2]
      }],
      gross_amount: 500,
      product_subtotal: 296,
      delivery_charges_total: 204
    }, token);
    assert.strictEqual(resBulk.status, 200);
    assert.strictEqual(Number(resBulk.data.bill.delivery_charges_total), 0, 'BULK_HOTEL delivery_charges_total must be ₹0');
    assert.strictEqual(Number(resBulk.data.bill.gross_amount), 296, 'BULK_HOTEL gross must exclude delivery charges');
    console.log('✓ Backend Test 4 passed: BULK_HOTEL enforced ₹0 delivery charge');

    console.log('\nALL ADVANCE BILL CUSTOM DELIVERY CHARGE REGRESSION TESTS PASSED!');
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    for (const cid of createdCustomerIds) {
      await db.prepare('DELETE FROM daily_delivery_requirements WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM bills WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM customers WHERE id = ?').run(cid);
    }
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
