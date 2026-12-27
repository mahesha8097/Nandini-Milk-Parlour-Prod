process.env.USE_LOCAL_SQLITE = 'true';

const assert = require('assert');
const express = require('express');
const http = require('http');
const db = require('../config/db');
const { generateToken } = require('../middleware/auth');
const deliveriesRouter = require('../routes/deliveries.routes');

async function postJson(baseUrl, path, body, token) {
  const res = await fetch(`${baseUrl}${path}`, {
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
  console.log('============================================================================');
  console.log(' EXTRA PRODUCT VISIBILITY (ZONE METADATA) & IDEMPOTENCY REGRESSION TESTS');
  console.log('============================================================================\n');

  const testDate = '2099-01-15';
  let createdCustomerId = null;
  let createdZoneId = null;
  let server = null;

  try {
    const adminUser = await db.prepare("SELECT * FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    assert.ok(adminUser, 'Admin user required for test');
    const token = generateToken(adminUser);

    const activeProducts = await db.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY id ASC LIMIT 2').all();
    assert.ok(activeProducts.length >= 2, 'At least 2 active products required');
    const extraProd = activeProducts[1];

    const routeRow = await db.prepare('SELECT id FROM routes LIMIT 1').get();
    const zoneRes = await db.prepare(`
      INSERT INTO zones (name, address, route_id, route_order, agent_id, created_at, updated_at)
      VALUES (?, ?, ?, 99, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(`Test Zone Extra Sync ${Date.now()}`, 'Test Zone Addr', routeRow ? routeRow.id : null, adminUser.id);
    createdZoneId = zoneRes.lastInsertRowid;

    const custRes = await db.prepare(`
      INSERT INTO customers (
        name, phone, address, flat_no, zone_id, customer_category, billing_type,
        status, advance_balance, pending_balance, agent_id, created_at, updated_at
      ) VALUES (?, ?, 'Test Addr', 'H-99', ?, 'HOUSE', 'PREPAID', 'ACTIVE', 0, 0, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(`Test Extra Visibility Customer ${Date.now()}`, `99999${String(Date.now()).slice(-5)}`, createdZoneId, adminUser.id);
    createdCustomerId = custRes.lastInsertRowid;

    const app = express();
    app.use(express.json());
    app.use('/api/deliveries', deliveriesRouter);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // TEST 1: Brand-new extra product returns zone_id, zone_name, and payment fields
    const key1 = `idem-first-${Date.now()}`;
    const res1 = await postJson(baseUrl, '/api/deliveries/extra', {
      customer_id: createdCustomerId,
      items: [{ product_id: extraProd.id, quantity: 1 }],
      delivery_date: testDate,
      status: 'DELIVERED',
      notes: 'Customer requested extra item',
      idempotency_key: key1
    }, token);

    assert.strictEqual(res1.status, 201, 'First extra product POST should return 201');
    assert.strictEqual(res1.data.idempotentReplay, false, 'First request must not be an idempotent replay');
    assert.ok(Array.isArray(res1.data.deliveries) && res1.data.deliveries.length === 1, 'Should return 1 delivery row');
    const createdRow = res1.data.deliveries[0];
    assert.strictEqual(Number(createdRow.zone_id), Number(createdZoneId), 'Returned delivery row MUST include customer zone_id so frontend keeps item in active zone');
    assert.ok(createdRow.zone_name && createdRow.zone_name.includes('Test Zone Extra Sync'), 'Returned delivery row MUST include zone_name');
    assert.ok(Array.isArray(createdRow.today_payments), 'Returned delivery row should include today_payments array');
    assert.strictEqual(createdRow.paid_today_amount, 0, 'Returned delivery row should include paid_today_amount');
    assert.strictEqual(Number(createdRow.quantity), 1, 'Quantity should be 1');
    console.log('✓ Test 1 passed: Brand-new extra product includes zone_id, zone_name, today_payments, and quantity=1');

    // TEST 2: Sequential retry with identical idempotency_key must NOT duplicate quantity
    const res1Retry = await postJson(baseUrl, '/api/deliveries/extra', {
      customer_id: createdCustomerId,
      items: [{ product_id: extraProd.id, quantity: 1 }],
      delivery_date: testDate,
      status: 'DELIVERED',
      notes: 'Customer requested extra item',
      idempotency_key: key1
    }, token);

    assert.strictEqual(res1Retry.status, 200, 'Idempotent retry should return 200');
    assert.strictEqual(res1Retry.data.idempotentReplay, true, 'Retry with same idempotency_key must be flagged idempotentReplay=true');
    const dbAfterRetry = await db.prepare('SELECT quantity FROM deliveries WHERE customer_id = ? AND delivery_date = ? AND product_id = ?').get(createdCustomerId, testDate, extraProd.id);
    assert.strictEqual(Number(dbAfterRetry.quantity), 1, 'Quantity in DB must still be 1 after retried submission');
    console.log('✓ Test 2 passed: Sequential retry with same idempotency_key did not increment quantity');

    // TEST 3: Concurrent burst with the same idempotency_key must record only once
    const key2 = `idem-concurrent-${Date.now()}`;
    const [burstA, burstB, burstC] = await Promise.all([
      postJson(baseUrl, '/api/deliveries/extra', {
        customer_id: createdCustomerId,
        items: [{ product_id: extraProd.id, quantity: 1 }],
        delivery_date: testDate,
        idempotency_key: key2
      }, token),
      postJson(baseUrl, '/api/deliveries/extra', {
        customer_id: createdCustomerId,
        items: [{ product_id: extraProd.id, quantity: 1 }],
        delivery_date: testDate,
        idempotency_key: key2
      }, token),
      postJson(baseUrl, '/api/deliveries/extra', {
        customer_id: createdCustomerId,
        items: [{ product_id: extraProd.id, quantity: 1 }],
        delivery_date: testDate,
        idempotency_key: key2
      }, token)
    ]);

    const nonReplays = [burstA, burstB, burstC].filter((r) => r.data && r.data.idempotentReplay === false);
    const replays = [burstA, burstB, burstC].filter((r) => r.data && r.data.idempotentReplay === true);
    assert.strictEqual(nonReplays.length, 1, 'Exactly one concurrent request with the same key should execute');
    assert.strictEqual(replays.length, 2, 'Two concurrent duplicate requests should replay without incrementing');
    const dbAfterBurst = await db.prepare('SELECT quantity FROM deliveries WHERE customer_id = ? AND delivery_date = ? AND product_id = ?').get(createdCustomerId, testDate, extraProd.id);
    assert.strictEqual(Number(dbAfterBurst.quantity), 2, 'Quantity in DB must be exactly 2 (1 initial + 1 burst)');
    console.log('✓ Test 3 passed: 3 simultaneous requests with same idempotency_key incremented quantity only once (qty=2)');

    // TEST 4: A genuine distinct submission with a new idempotency_key increments separately
    const key3 = `idem-distinct-${Date.now()}`;
    const resDistinct = await postJson(baseUrl, '/api/deliveries/extra', {
      customer_id: createdCustomerId,
      items: [{ product_id: extraProd.id, quantity: 1 }],
      delivery_date: testDate,
      idempotency_key: key3
    }, token);

    assert.strictEqual(resDistinct.status, 201, 'Distinct genuine submission should return 201');
    assert.strictEqual(resDistinct.data.idempotentReplay, false, 'Distinct submission must not replay');
    const dbAfterDistinct = await db.prepare('SELECT quantity FROM deliveries WHERE customer_id = ? AND delivery_date = ? AND product_id = ?').get(createdCustomerId, testDate, extraProd.id);
    assert.strictEqual(Number(dbAfterDistinct.quantity), 3, 'Quantity in DB must now be 3 after genuine extra submission');
    console.log('✓ Test 4 passed: Distinct extra submission with new idempotency_key incremented quantity to 3');

    console.log('\nALL EXTRA PRODUCT VISIBILITY & IDEMPOTENCY TESTS PASSED!');
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (createdCustomerId) {
      await db.prepare('DELETE FROM deliveries WHERE customer_id = ?').run(createdCustomerId);
      await db.prepare('DELETE FROM customers WHERE id = ?').run(createdCustomerId);
    }
    if (createdZoneId) {
      await db.prepare('DELETE FROM zones WHERE id = ?').run(createdZoneId);
    }
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
