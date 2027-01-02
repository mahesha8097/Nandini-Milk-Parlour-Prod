process.env.USE_LOCAL_SQLITE = 'true';

const assert = require('assert');
const express = require('express');
const http = require('http');
const ExcelJS = require('exceljs');
const db = require('../config/db');
const { generateToken } = require('../middleware/auth');
const reportsRouter = require('../routes/reports.routes');
const { compilePaymentCollectionData } = require('../services/paymentCollectionExcelService');

async function runTests() {
  console.log('========================================================================');
  console.log(' PAYMENT COLLECTION REGISTER EXCEL (PREPAID/POSTPAID + GREEN BLOCK) TESTS');
  console.log('========================================================================\n');

  let tempAgentId = null;
  let tempZoneId = null;
  const createdCustomerIds = [];
  let server = null;

  try {
    const adminBase = await db.prepare("SELECT * FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    assert.ok(adminBase, 'Admin user required');
    const prod = await db.prepare("SELECT * FROM products WHERE is_active = 1 AND (category = 'Milk' OR delivery_charge_type = 'MILK_RULE') LIMIT 1").get();
    assert.ok(prod, 'Active milk product required');

    const adminRes = await db.prepare(`
      INSERT INTO users (name, username, password_hash, role, is_active, created_at, updated_at)
      VALUES ('Excel Test Admin', ?, ?, 'ADMIN', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(`excel_admin_${Date.now()}`, adminBase.password_hash);
    tempAgentId = adminRes.lastInsertRowid;
    const tempAdmin = await db.prepare('SELECT * FROM users WHERE id = ?').get(tempAgentId);
    const token = generateToken(tempAdmin);

    const zoneRes = await db.prepare(`
      INSERT INTO zones (name, address, route_order, agent_id, created_at, updated_at)
      VALUES ('Excel Test Residency', 'Test Road', 1, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(tempAgentId);
    tempZoneId = zoneRes.lastInsertRowid;

    const addCust = async ({ name, flatNo, billingType, adv = 0, pend = 0, phoneTail }) => {
      const r = await db.prepare(`
        INSERT INTO customers (
          name, phone, address, flat_no, zone_id, customer_category, billing_type,
          status, advance_balance, pending_balance, agent_id, created_at, updated_at
        ) VALUES (?, ?, 'Test Road', ?, ?, 'HOUSE', ?, 'ACTIVE', ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(name, `96666${String(Date.now()).slice(-4)}${phoneTail}`, flatNo, tempZoneId, billingType, adv, pend, tempAgentId);
      createdCustomerIds.push(r.lastInsertRowid);
      return r.lastInsertRowid;
    };

    // 1. Existing Prepaid customer with saved bill
    const prepaidCustId = await addCust({ name: 'Prepaid Saved Cust', flatNo: 'A101', billingType: 'PREPAID', adv: 0, pend: 0, phoneTail: '1' });
    await db.prepare(`
      INSERT INTO bills (
        customer_id, billing_month, bill_number, bill_date, due_date, start_date, end_date,
        product_subtotal, delivery_charges_total, gross_amount, previous_due, advance_adjusted,
        net_payable, paid_amount, status, billing_type, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2097-03', ?, '2097-03-01', '2097-03-05', '2097-03-01', '2097-03-31',
        1000, 62, 1062, 100, 200,
        862, 0, 'PARTIALLY_PAID', 'PREPAID', ?, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(prepaidCustId, `NB-209703-E${prepaidCustId}`, tempAgentId);

    // 2. Existing Postpaid customer with saved bill
    const postpaidCustId = await addCust({ name: 'Postpaid Saved Cust', flatNo: 'B202', billingType: 'POSTPAID', adv: 0, pend: 0, phoneTail: '2' });
    await db.prepare(`
      INSERT INTO bills (
        customer_id, billing_month, bill_number, bill_date, due_date, start_date, end_date,
        product_subtotal, delivery_charges_total, gross_amount, previous_due, advance_adjusted,
        net_payable, paid_amount, status, billing_type, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2097-03', ?, '2097-03-01', '2097-03-05', '2097-03-01', '2097-03-31',
        700, 60, 760, 0, 0,
        760, 160, 'PARTIALLY_PAID', 'POSTPAID', ?, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(postpaidCustId, `NB-209703-E${postpaidCustId}`, tempAgentId);

    const data1 = await compilePaymentCollectionData('2097-03', tempAgentId);
    assert.strictEqual(data1.prepaidRows.length, 1, 'Prepaid list must contain 1 Prepaid customer');
    assert.strictEqual(data1.postpaidRows.length, 1, 'Postpaid list must contain 1 Postpaid customer');
    assert.strictEqual(data1.prepaidRows[0].flat_no, 'A101', 'Prepaid flat_no preserved');
    assert.strictEqual(data1.prepaidRows[0].amount_to_pay, 962, 'Prepaid amount_to_pay = 862 + 100 previous_due = 962');
    assert.strictEqual(data1.postpaidRows[0].flat_no, 'B202', 'Postpaid flat_no preserved');
    assert.strictEqual(data1.postpaidRows[0].amount_to_pay, 600, 'Postpaid amount_to_pay = 760 - 160 paid = 600');
    console.log('✓ Test 1 passed: Prepaid & Postpaid separated accurately with flat numbers and live unpaid amounts');

    // 3. Add a brand-new customer in portal WITHOUT generating a bill yet -> must auto-appear!
    const newPrepaidId = await addCust({ name: 'Brand New Prepaid Cust', flatNo: 'A102', billingType: 'PREPAID', adv: 100, pend: 0, phoneTail: '3' });
    await db.prepare(`
      INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, is_active, created_at, updated_at)
      VALUES (?, ?, 1, 'DAILY', '2097-03-01', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(newPrepaidId, prod.id);

    const data2 = await compilePaymentCollectionData('2097-03', tempAgentId);
    assert.strictEqual(data2.prepaidRows.length, 2, 'Newly added Prepaid customer must auto-appear immediately');
    assert.strictEqual(data2.postpaidRows.length, 1, 'Postpaid count remains isolated');
    const newRow = data2.prepaidRows.find((r) => r.customer_id === newPrepaidId);
    assert.ok(newRow && newRow.flat_no === 'A102', 'New customer flat A102 present');
    assert.ok(newRow.this_month_bill > 0, 'New customer monthly subscription bill calculated live');
    assert.strictEqual(newRow.amount_to_pay, Number((newRow.this_month_bill - 100).toFixed(2)), 'New customer existing ₹100 advance deducted cleanly');
    console.log(`✓ Test 2 passed: Brand-new customer auto-included without saved bill (Flat A102, Est Bill: ₹${newRow.this_month_bill}, To Pay: ₹${newRow.amount_to_pay})`);

    // 4. Hit HTTP GET /api/reports/payment-collection-sheet and parse Excel workbook with ExcelJS
    const app = express();
    app.use('/api/reports', reportsRouter);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const res = await fetch(`http://127.0.0.1:${port}/api/reports/payment-collection-sheet?month=2097-03`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.strictEqual(res.status, 200, 'Download endpoint must return HTTP 200');
    const contentType = res.headers.get('content-type') || '';
    assert.ok(contentType.includes('spreadsheetml'), 'Response must be xlsx spreadsheetml');

    const arrayBuf = await res.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(arrayBuf));

    const wsPrepaid = wb.getWorksheet('Prepaid (Advance)');
    const wsPostpaid = wb.getWorksheet('Postpaid');
    const wsGuide = wb.getWorksheet('How to Use (Guide)');
    assert.ok(wsPrepaid, 'Prepaid (Advance) worksheet must exist');
    assert.ok(wsPostpaid, 'Postpaid worksheet must exist');
    assert.ok(wsGuide, 'How to Use (Guide) worksheet must exist');

    // Verify Green Record Block headers & formula on Row 6
    assert.strictEqual(wsPrepaid.getCell('K4').value, 'SIMPLE GREEN PAYMENT RECORD BLOCK (MARK YOUR REFERENCE HERE)');
    assert.strictEqual(wsPrepaid.getCell('B6').value, 'A101');
    assert.strictEqual(wsPrepaid.getCell('B7').value, 'A102');
    assert.strictEqual(wsPrepaid.getCell('M6').value?.formula, 'MAX(0,J6-L6)', 'Green Balance Left cell must auto-compute MAX(0, J-L)');
    assert.strictEqual(wsPostpaid.getCell('B6').value, 'B202');
    assert.strictEqual(wsPostpaid.getCell('J6').value, 600);
    console.log('✓ Test 3 passed: XLSX stream downloaded & verified (Prepaid/Postpaid sheets, Guide tab, Green Record Block formulas)');

    console.log('\nALL PAYMENT COLLECTION EXCEL REGISTER TESTS PASSED!');
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    for (const cid of createdCustomerIds) {
      await db.prepare('DELETE FROM bills WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM customers WHERE id = ?').run(cid);
    }
    if (tempZoneId) {
      await db.prepare('DELETE FROM zones WHERE id = ?').run(tempZoneId);
    }
    if (tempAgentId) {
      await db.prepare('DELETE FROM users WHERE id = ?').run(tempAgentId);
    }
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
