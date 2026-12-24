process.env.NODE_ENV = 'test';
const assert = require('assert');
const http = require('http');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const app = require('../index');
const db = require('../config/db');
const { generateToken } = require('../middleware/auth');
const { compareFlatNumbers, compareCustomersByFlatAndBlock } = require('../utils/flatSort');

async function runTests() {
  console.log('\n================================================================');
  console.log(' NANDINI MILK PARLOUR — ZONE PLACEMENT & BLOCK/FLAT ORDER TESTS ');
  console.log('================================================================\n');

  const testAgentId = 998;
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function cleanup() {
    await db.prepare('DELETE FROM audit_logs WHERE user_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM customer_ledger WHERE customer_id IN (SELECT id FROM customers WHERE agent_id = ?)').run(testAgentId);
    await db.prepare('DELETE FROM subscriptions WHERE customer_id IN (SELECT id FROM customers WHERE agent_id = ?)').run(testAgentId);
    await db.prepare('DELETE FROM customers WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM zones WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM routes WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM users WHERE id = ?').run(testAgentId);
  }

  try {
    await cleanup();

    await db.prepare(`
      INSERT INTO users (id, name, username, password_hash, role, phone, agent_id, is_active, created_at, updated_at)
      VALUES (?, 'Seq Test Admin', ?, 'dummy', 'ADMIN', '9999900998', ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId, `seq_admin_${testAgentId}`, testAgentId);

    const token = generateToken({
      id: testAgentId,
      username: `seq_admin_${testAgentId}`,
      role: 'ADMIN',
      name: 'Seq Test Admin',
      agent_id: testAgentId
    });
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    };

    // [TEST 1] Natural Block & Flat comparator unit checks
    console.log('[TEST 1] Natural Block & Flat number ordering across apartment/villa formats');
    const sampleFlats = [
      { id: 1, name: 'NoFlat', flat_no: '' },
      { id: 2, name: 'C2201', flat_no: 'C2201' },
      { id: 3, name: 'A1103', flat_no: 'A1103' },
      { id: 4, name: 'A501', flat_no: 'A501' },
      { id: 5, name: 'A106', flat_no: 'A106' },
      { id: 6, name: 'B1501', flat_no: 'B1501' },
      { id: 7, name: 'B0202', flat_no: 'B0202' },
      { id: 8, name: 'B1005', flat_no: 'B1005' },
      { id: 9, name: 'C0006', flat_no: 'C0006' }
    ];
    sampleFlats.sort(compareCustomersByFlatAndBlock);
    assert.deepStrictEqual(
      sampleFlats.map((c) => c.name),
      ['A106', 'A501', 'A1103', 'B0202', 'B1005', 'B1501', 'C0006', 'C2201', 'NoFlat']
    );

    const blockFlats = ['B2-410', 'B1-316', 'A2-1006', 'B1-213', 'A1-205', 'B2-409', 'A1-103', 'A2-412']
      .map((f, i) => ({ id: i + 1, name: f, flat_no: f }))
      .sort(compareCustomersByFlatAndBlock)
      .map((c) => c.flat_no);
    assert.deepStrictEqual(
      blockFlats,
      ['A1-103', 'A1-205', 'A2-412', 'A2-1006', 'B1-213', 'B1-316', 'B2-409', 'B2-410']
    );
    assert.ok(compareFlatNumbers('NFH B802', 'NFH B1003') < 0);
    assert.ok(compareFlatNumbers('NFH B1003', 'NFM B1003') < 0);
    console.log('  ✓ Passed: Blocks and multi-digit flat numbers sort naturally');

    // [TEST 2] Create zones with LAST, BEFORE, AFTER, FIRST without scrambling
    console.log('[TEST 2] Create zones using LAST, BEFORE, AFTER, FIRST placements');
    const routeRes = await fetch(`${baseUrl}/api/routes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Test Seq Route 1' })
    });
    const route = await routeRes.json();
    assert.strictEqual(routeRes.status, 201);

    const postZone = async (body) => {
      const r = await fetch(`${baseUrl}/api/zones`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      });
      assert.strictEqual(r.status, 201, `Expected 201 creating zone ${body.name}, got ${r.status}`);
      return r.json();
    };

    const zA = await postZone({ name: 'Alpha Apt', address: 'Road 1', route_id: route.id, position_type: 'LAST' });
    const zB = await postZone({ name: 'Beta Apt', address: 'Road 2', route_id: route.id, position_type: 'LAST' });
    const zC = await postZone({ name: 'Gamma Apt', address: 'Road 3', route_id: route.id, position_type: 'LAST' });
    assert.strictEqual(zA.route_order, 1);
    assert.strictEqual(zB.route_order, 2);
    assert.strictEqual(zC.route_order, 3);

    // Insert Before Beta -> [Alpha, BeforeBeta, Beta, Gamma]
    const zBeforeB = await postZone({
      name: 'BeforeBeta Apt',
      address: 'Road 1.5',
      position_type: 'BEFORE',
      reference_zone_id: zB.id
    });
    assert.strictEqual(zBeforeB.route_id, route.id, 'Should inherit route_id from reference zone');

    // Insert After Beta -> [Alpha, BeforeBeta, Beta, AfterBeta, Gamma]
    const zAfterB = await postZone({
      name: 'AfterBeta Apt',
      address: 'Road 2.5',
      route_id: route.id,
      position_type: 'AFTER',
      reference_zone_id: zB.id
    });

    // Insert First -> [StartFirst, Alpha, BeforeBeta, Beta, AfterBeta, Gamma]
    await postZone({
      name: 'StartFirst Apt',
      address: 'Road 0',
      route_id: route.id,
      position_type: 'FIRST'
    });

    const zonesListRes = await fetch(`${baseUrl}/api/zones`, { headers });
    const zonesList = (await zonesListRes.json()).filter((z) => Number(z.route_id) === Number(route.id));
    assert.deepStrictEqual(
      zonesList.map((z) => `${z.route_order}:${z.name}`),
      [
        '1:StartFirst Apt',
        '2:Alpha Apt',
        '3:BeforeBeta Apt',
        '4:Beta Apt',
        '5:AfterBeta Apt',
        '6:Gamma Apt'
      ]
    );
    console.log('  ✓ Passed: Before/After/First/Last placements kept exact stop order 1..6');

    // [TEST 3] Move an existing zone Before another via PUT /api/zones/:id
    console.log('[TEST 3] Move an existing zone After another zone via PUT /api/zones/:id');
    const moveRes = await fetch(`${baseUrl}/api/zones/${zA.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        position_type: 'AFTER',
        reference_zone_id: zC.id
      })
    });
    assert.strictEqual(moveRes.status, 200);
    const afterMoveList = (await (await fetch(`${baseUrl}/api/zones`, { headers })).json())
      .filter((z) => Number(z.route_id) === Number(route.id));
    assert.deepStrictEqual(
      afterMoveList.map((z) => `${z.route_order}:${z.name}`),
      [
        '1:StartFirst Apt',
        '2:BeforeBeta Apt',
        '3:Beta Apt',
        '4:AfterBeta Apt',
        '5:Gamma Apt',
        '6:Alpha Apt'
      ]
    );
    console.log('  ✓ Passed: Existing zone moved cleanly after Gamma Apt without scrambling');

    // [TEST 4] Adding & updating customers preserves Block & Flat sequence inside zone
    console.log('[TEST 4] Adding & updating customers auto-sequences zone by Block & Flat Number');
    const addCustomer = async (payload) => {
      const r = await fetch(`${baseUrl}/api/customers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          phone: '9988776600',
          address: 'Keya Test',
          customer_category: 'HOUSE',
          billing_type: 'PREPAID',
          zone_id: zB.id,
          ...payload
        })
      });
      assert.strictEqual(r.status, 201, `Expected 201 creating ${payload.name}, got ${r.status}`);
      return r.json();
    };

    const cC201 = await addCustomer({ name: 'Cust C201', flat_no: 'C201', phone: '9988776601' });
    const cA106 = await addCustomer({ name: 'Cust A106', flat_no: 'A106', phone: '9988776602' });
    const cB1501 = await addCustomer({ name: 'Cust B1501', flat_no: 'B1501', phone: '9988776603' });
    // Now add B0202 and B1005 — previously appended at end, now auto-inserted in Block B order
    const cB0202 = await addCustomer({ name: 'Cust B0202', flat_no: 'B0202', phone: '9988776604' });
    const cB1005 = await addCustomer({ name: 'Cust B1005', flat_no: 'B1005', phone: '9988776605' });
    assert.ok(cB1005.id && cB0202.id && cA106.id && cB1501.id && cC201.id);

    const custsRes = await fetch(`${baseUrl}/api/customers?zone_id=${zB.id}`, { headers });
    const custs = await custsRes.json();
    assert.deepStrictEqual(
      custs.map((c) => `${c.serial_no}:${c.flat_no}`),
      ['1:A106', '2:B0202', '3:B1005', '4:B1501', '5:C201']
    );

    // Update Cust C201 flat_no -> A050 (moves automatically to #1!)
    const updRes = await fetch(`${baseUrl}/api/customers/${cC201.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ flat_no: 'A050' })
    });
    assert.strictEqual(updRes.status, 200);

    const custsAfterEdit = await (await fetch(`${baseUrl}/api/customers?zone_id=${zB.id}`, { headers })).json();
    assert.deepStrictEqual(
      custsAfterEdit.map((c) => `${c.serial_no}:${c.flat_no}`),
      ['1:A050', '2:A106', '3:B0202', '4:B1005', '5:B1501']
    );
    console.log('  ✓ Passed: Customers auto-sequenced cleanly by Block & Flat on create & edit');

    console.log('\n================================================================');
    console.log(' ALL ZONE PLACEMENT & BLOCK/FLAT SEQUENCING TESTS PASSED! ✓');
    console.log('================================================================\n');
  } finally {
    await cleanup();
    server.close();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  });
