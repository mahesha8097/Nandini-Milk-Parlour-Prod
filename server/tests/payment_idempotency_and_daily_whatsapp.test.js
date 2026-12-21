const assert = require('assert');
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const {
  recordPaymentTransaction,
  deletePaymentTransaction,
  generateWeeklyBillForCustomer
} = require('../services/billingService');
const {
  isWhatsAppAllowedForCustomer,
  buildWhatsAppBillingMessage
} = require('../services/whatsappMessageService');

async function runTests() {
  console.log('========================================================================');
  console.log(' NANDINI MILK PARLOUR — GLOBAL PAYMENT IDEMPOTENCY & DAILY WHATSAPP TESTS');
  console.log('========================================================================\n');

  const createdCustomerIds = [];

  async function createCustomer({ name, category = 'HOUSE', billingType = 'WEEKLY', phone = '9999911111' }) {
    const res = await db.prepare(`
      INSERT INTO customers (
        name, phone, address, flat_no, customer_category, billing_type,
        status, advance_balance, pending_balance, agent_id, created_at, updated_at
      ) VALUES (?, ?, 'Test Addr', 'T-1', ?, ?, 'ACTIVE', 0, 0, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(name, phone, category, billingType);
    createdCustomerIds.push(res.lastInsertRowid);
    return await db.prepare('SELECT * FROM customers WHERE id = ?').get(res.lastInsertRowid);
  }

  try {
    const prod = await db.prepare('SELECT id, selling_price FROM products WHERE is_active = 1 LIMIT 1').get();
    assert.ok(prod, 'Active product required for test');
    const unitPrice = Number(prod.selling_price || 32);

    // -------------------------------------------------------------------------
    // TEST 1: Repeated requests with same idempotencyKey create only 1 payment
    // -------------------------------------------------------------------------
    const weeklyBulk = await createCustomer({
      name: 'Test Bulk Weekly Customer',
      category: 'BULK_HOTEL',
      billingType: 'WEEKLY',
      phone: '9999911101'
    });
    const bill1 = await db.prepare(`
      INSERT INTO bills (
        bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
        start_date, end_date, gross_amount, previous_due, advance_adjusted, net_payable,
        paid_amount, status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-12-07 to 2026-12-13', 'WEEKLY', '2026-12-13', '2026-12-13',
        '2026-12-07', '2026-12-13', 1000, 0, 0, 1000, 0, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(`TWB-${Date.now()}-1`, weeklyBulk.id);
    await db.prepare('UPDATE customers SET pending_balance = 1000 WHERE id = ?').run(weeklyBulk.id);

    const idemKey1 = `test_idem_${Date.now()}_1`;
    const firstPay = await recordPaymentTransaction({
      customerId: weeklyBulk.id,
      billId: bill1.lastInsertRowid,
      amount: 1000,
      paymentDate: '2026-12-17',
      paymentType: 'POSTPAID_BILL_PAYMENT',
      paymentMethod: 'UPI',
      notes: 'Settling weekly bill',
      idempotencyKey: idemKey1
    });
    assert.strictEqual(firstPay.duplicate, false, 'First submission must not be marked duplicate');

    const secondPay = await recordPaymentTransaction({
      customerId: weeklyBulk.id,
      billId: bill1.lastInsertRowid,
      amount: 1000,
      paymentDate: '2026-12-17',
      paymentType: 'POSTPAID_BILL_PAYMENT',
      paymentMethod: 'UPI',
      notes: 'Settling weekly bill',
      idempotencyKey: idemKey1
    });
    assert.strictEqual(secondPay.duplicate, true, 'Repeated submission with same key must return duplicate: true');
    assert.strictEqual(secondPay.id, firstPay.id, 'Repeated submission must return exact same payment ID');

    const payCount1 = await db.prepare('SELECT COUNT(*) as cnt FROM payments WHERE customer_id = ? AND is_deleted = 0').get(weeklyBulk.id);
    assert.strictEqual(payCount1.cnt, 1, 'Only 1 payment record must exist after repeated clicks');
    const custAfter1 = await db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(weeklyBulk.id);
    assert.strictEqual(custAfter1.advance_balance, 0, 'Duplicate submission must NEVER create advance_balance');
    assert.strictEqual(custAfter1.pending_balance, 0, 'Pending balance must be 0');
    console.log('[TEST 1] Repeated payment click with same idempotencyKey returns existing payment with zero duplication ✓');

    // -------------------------------------------------------------------------
    // TEST 2: Concurrent simultaneous requests (Promise.all) cannot duplicate
    // -------------------------------------------------------------------------
    const postpaidCust = await createCustomer({
      name: 'Test Postpaid Concurrent',
      category: 'HOUSE',
      billingType: 'POSTPAID',
      phone: '9999911102'
    });
    const bill2 = await db.prepare(`
      INSERT INTO bills (
        bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
        gross_amount, previous_due, advance_adjusted, net_payable, paid_amount, status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-11', 'POSTPAID', '2026-11-30', '2026-12-05',
        1500, 0, 0, 1500, 0, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(`TMB-${Date.now()}-2`, postpaidCust.id);
    await db.prepare('UPDATE customers SET pending_balance = 1500 WHERE id = ?').run(postpaidCust.id);

    const idemKey2 = `test_idem_${Date.now()}_2`;
    const concurrentResults = await Promise.all([
      recordPaymentTransaction({
        customerId: postpaidCust.id,
        billId: bill2.lastInsertRowid,
        amount: 1500,
        paymentDate: '2026-12-18',
        paymentType: 'POSTPAID_BILL_PAYMENT',
        paymentMethod: 'UPI',
        idempotencyKey: idemKey2
      }),
      recordPaymentTransaction({
        customerId: postpaidCust.id,
        billId: bill2.lastInsertRowid,
        amount: 1500,
        paymentDate: '2026-12-18',
        paymentType: 'POSTPAID_BILL_PAYMENT',
        paymentMethod: 'UPI',
        idempotencyKey: idemKey2
      }),
      recordPaymentTransaction({
        customerId: postpaidCust.id,
        billId: bill2.lastInsertRowid,
        amount: 1500,
        paymentDate: '2026-12-18',
        paymentType: 'POSTPAID_BILL_PAYMENT',
        paymentMethod: 'UPI',
        idempotencyKey: idemKey2
      })
    ]);

    const uniqueIds = new Set(concurrentResults.map(r => r.id));
    assert.strictEqual(uniqueIds.size, 1, 'All 3 concurrent submissions with same key must resolve to 1 payment ID');
    const payCount2 = await db.prepare('SELECT COUNT(*) as cnt FROM payments WHERE customer_id = ? AND is_deleted = 0').get(postpaidCust.id);
    assert.strictEqual(payCount2.cnt, 1, 'Concurrent submissions must create only 1 row');
    const custAfter2 = await db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(postpaidCust.id);
    assert.strictEqual(custAfter2.advance_balance, 0, 'Concurrent submissions must NEVER create advance');
    console.log('[TEST 2] 3 simultaneous concurrent requests with same idempotencyKey created exactly 1 payment ✓');

    // -------------------------------------------------------------------------
    // TEST 3: Genuine separate payments (same customer, same amount, same date)
    //         with different idempotencyKeys are recorded independently
    // -------------------------------------------------------------------------
    const dailyCust = await createCustomer({
      name: 'Test Daily Customer',
      category: 'HOUSE',
      billingType: 'DAILY',
      phone: '9999911103'
    });
    const dPay1 = await recordPaymentTransaction({
      customerId: dailyCust.id,
      amount: 64,
      paymentDate: '2026-12-20',
      paymentType: 'DIRECT_PAYMENT',
      paymentMethod: 'CASH',
      notes: 'Morning delivery',
      idempotencyKey: `daily_1_${Date.now()}`
    });
    const dPay2 = await recordPaymentTransaction({
      customerId: dailyCust.id,
      amount: 64,
      paymentDate: '2026-12-20',
      paymentType: 'DIRECT_PAYMENT',
      paymentMethod: 'CASH',
      notes: 'Evening extra order',
      idempotencyKey: `daily_2_${Date.now()}`
    });
    assert.notStrictEqual(dPay1.id, dPay2.id, 'Two genuine separate payments with different keys must create two distinct rows');
    assert.notStrictEqual(dPay1.receipt_number, dPay2.receipt_number, 'Separate payments must have distinct receipt numbers');
    const dailyCustAfter = await db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(dailyCust.id);
    assert.strictEqual(dailyCustAfter.advance_balance, 0, 'DIRECT_PAYMENT must never create advance_balance');
    console.log('[TEST 3] Two genuine separate payments (same amount/date/customer) recorded independently with distinct receipts ✓');

    // -------------------------------------------------------------------------
    // TEST 4: Payment against already PAID bill is rejected & never becomes advance
    // -------------------------------------------------------------------------
    let settledBillRejected = false;
    try {
      await recordPaymentTransaction({
        customerId: weeklyBulk.id,
        billId: bill1.lastInsertRowid,
        amount: 1000,
        paymentDate: '2026-12-18',
        paymentType: 'POSTPAID_BILL_PAYMENT',
        paymentMethod: 'UPI',
        idempotencyKey: `new_key_settled_${Date.now()}`
      });
    } catch (err) {
      settledBillRejected = true;
    }
    assert.strictEqual(settledBillRejected, true, 'Payment against an already PAID bill must be rejected');
    const custStillZeroAdv = await db.prepare('SELECT advance_balance FROM customers WHERE id = ?').get(weeklyBulk.id);
    assert.strictEqual(custStillZeroAdv.advance_balance, 0, 'Rejected bill payment must leave advance_balance at 0');
    console.log('[TEST 4] Payment against already PAID bill rejected without creating advance_balance ✓');

    // -------------------------------------------------------------------------
    // TEST 5: Partial & Full payment lifecycle + Payment deletion/reversal
    // -------------------------------------------------------------------------
    const prepaidCust = await createCustomer({
      name: 'Test Prepaid & Partial Customer',
      category: 'HOUSE',
      billingType: 'PREPAID',
      phone: '9999911104'
    });
    const bill3 = await db.prepare(`
      INSERT INTO bills (
        bill_number, customer_id, billing_month, billing_type, bill_date, due_date,
        gross_amount, previous_due, advance_adjusted, net_payable, paid_amount, status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-12', 'PREPAID', '2026-12-01', '2026-12-05',
        1200, 0, 0, 1200, 0, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(`TPB-${Date.now()}-3`, prepaidCust.id);
    await db.prepare('UPDATE customers SET pending_balance = 1200 WHERE id = ?').run(prepaidCust.id);

    const partial1 = await recordPaymentTransaction({
      customerId: prepaidCust.id,
      billId: bill3.lastInsertRowid,
      amount: 500,
      paymentDate: '2026-12-02',
      paymentType: 'POSTPAID_BILL_PAYMENT',
      paymentMethod: 'UPI',
      idempotencyKey: `part_1_${Date.now()}`
    });
    let b3Check = await db.prepare('SELECT paid_amount, status FROM bills WHERE id = ?').get(bill3.lastInsertRowid);
    assert.strictEqual(b3Check.paid_amount, 500, 'Partial payment must set paid_amount to 500');
    assert.strictEqual(b3Check.status, 'PARTIALLY_PAID', 'Partial payment must mark bill PARTIALLY_PAID');

    const partial2 = await recordPaymentTransaction({
      customerId: prepaidCust.id,
      billId: bill3.lastInsertRowid,
      amount: 700,
      paymentDate: '2026-12-03',
      paymentType: 'POSTPAID_BILL_PAYMENT',
      paymentMethod: 'UPI',
      idempotencyKey: `part_2_${Date.now()}`
    });
    b3Check = await db.prepare('SELECT paid_amount, status FROM bills WHERE id = ?').get(bill3.lastInsertRowid);
    assert.strictEqual(b3Check.paid_amount, 1200, 'Remaining payment must bring paid_amount to 1200');
    assert.strictEqual(b3Check.status, 'PAID', 'Full payment must mark bill PAID');

    // Void partial2 -> bill reverts cleanly to PARTIALLY_PAID (500 paid, 700 pending) & advance stays 0
    await deletePaymentTransaction(partial2.id);
    b3Check = await db.prepare('SELECT paid_amount, status FROM bills WHERE id = ?').get(bill3.lastInsertRowid);
    assert.strictEqual(b3Check.paid_amount, 500, 'Voiding second payment must revert paid_amount to 500');
    assert.strictEqual(b3Check.status, 'PARTIALLY_PAID', 'Voiding second payment must revert status to PARTIALLY_PAID');
    const c3AfterVoid = await db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(prepaidCust.id);
    assert.strictEqual(c3AfterVoid.advance_balance, 0, 'Advance balance must stay 0 after void');
    assert.strictEqual(c3AfterVoid.pending_balance, 700, 'Pending balance must restore to 700 after void');

    // Explicit ADVANCE_PAYMENT must credit advance_balance
    await recordPaymentTransaction({
      customerId: prepaidCust.id,
      amount: 400,
      paymentDate: '2026-12-04',
      paymentType: 'ADVANCE_PAYMENT',
      paymentMethod: 'CASH',
      idempotencyKey: `adv_explicit_${Date.now()}`
    });
    // Note: ADVANCE_PAYMENT settles remaining 700 open bill? Here 400 < 700 so it reduces open bill by 400!
    // Let's also record 600 explicit ADVANCE_PAYMENT: 300 clears bill3, 300 goes to advance_balance!
    await recordPaymentTransaction({
      customerId: prepaidCust.id,
      amount: 600,
      paymentDate: '2026-12-05',
      paymentType: 'ADVANCE_PAYMENT',
      paymentMethod: 'CASH',
      idempotencyKey: `adv_explicit_2_${Date.now()}`
    });
    const c3AfterAdv = await db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(prepaidCust.id);
    assert.strictEqual(c3AfterAdv.pending_balance, 0, 'Pending balance cleared to 0');
    assert.strictEqual(c3AfterAdv.advance_balance, 300, 'Explicit ADVANCE_PAYMENT surplus (300) credited to advance_balance');
    console.log('[TEST 5] Partial/full payment, void reversal, and explicit ADVANCE_PAYMENT verified ✓');

    // -------------------------------------------------------------------------
    // TEST 6: Weekly bill generation does NOT invent advance when prior bill was paid
    // -------------------------------------------------------------------------
    const weeklyClean = await createCustomer({
      name: 'Test Clean Weekly Bill',
      category: 'BULK_HOTEL',
      billingType: 'WEEKLY',
      phone: '9999911105'
    });
    for (let d = 7; d <= 13; d++) {
      await db.prepare(`
        INSERT INTO deliveries (
          customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
          variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
          total_product_amount, delivery_charge_snapshot, total_amount, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'Milk', 'Milk', '1 L', 1.0, 10, ?, ?, 0, ?, 'DELIVERED', datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(weeklyClean.id, `2026-12-${String(d).padStart(2, '0')}`, prod.id, unitPrice, unitPrice * 10, unitPrice * 10);
    }
    const wk1 = await generateWeeklyBillForCustomer(weeklyClean, '2026-12-07', '2026-12-13', true);
    const wk1Gross = unitPrice * 10 * 7;
    assert.strictEqual(wk1.gross_amount, wk1Gross);

    await recordPaymentTransaction({
      customerId: weeklyClean.id,
      billId: wk1.id,
      amount: wk1Gross,
      paymentDate: '2026-12-17',
      paymentType: 'POSTPAID_BILL_PAYMENT',
      paymentMethod: 'UPI',
      idempotencyKey: `wk1_pay_${Date.now()}`
    });

    for (let d = 14; d <= 20; d++) {
      await db.prepare(`
        INSERT INTO deliveries (
          customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
          variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
          total_product_amount, delivery_charge_snapshot, total_amount, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'Milk', 'Milk', '1 L', 1.0, 12, ?, ?, 0, ?, 'DELIVERED', datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(weeklyClean.id, `2026-12-${String(d).padStart(2, '0')}`, prod.id, unitPrice, unitPrice * 12, unitPrice * 12);
    }
    const wk2 = await generateWeeklyBillForCustomer(weeklyClean, '2026-12-14', '2026-12-20', true);
    const wk2Gross = unitPrice * 12 * 7;
    assert.strictEqual(wk2.gross_amount, wk2Gross);
    assert.strictEqual(wk2.advance_adjusted, 0, 'New weekly bill must NOT deduct prior bill payment as advance');
    assert.strictEqual(wk2.previous_due, 0, 'New weekly bill must have 0 previous_due');
    assert.strictEqual(wk2.net_payable, wk2Gross, 'New weekly bill net_payable must equal full gross');
    assert.strictEqual(wk2.status, 'PENDING', 'New weekly bill must be PENDING');
    console.log('[TEST 6] New weekly bill after prior paid weekly bill charges full amount with 0 advance deduction ✓');

    // -------------------------------------------------------------------------
    // TEST 7: DAILY WhatsApp restriction vs WEEKLY preservation
    // -------------------------------------------------------------------------
    assert.strictEqual(isWhatsAppAllowedForCustomer('DAILY'), false, 'DAILY string must disallow WhatsApp');
    assert.strictEqual(isWhatsAppAllowedForCustomer({ billing_type: 'DAILY' }), false, 'DAILY customer must disallow WhatsApp');
    assert.strictEqual(isWhatsAppAllowedForCustomer('WEEKLY'), true, 'WEEKLY must allow WhatsApp');
    assert.strictEqual(isWhatsAppAllowedForCustomer({ billing_type: 'PREPAID' }), true, 'PREPAID must allow WhatsApp');
    assert.strictEqual(isWhatsAppAllowedForCustomer({ billing_type: 'POSTPAID' }), true, 'POSTPAID must allow WhatsApp');
    assert.strictEqual(isWhatsAppAllowedForCustomer({ billing_type: 'COUPON' }), true, 'COUPON must allow WhatsApp');

    const weeklyMsg = buildWhatsAppBillingMessage({
      billingScheme: 'WEEKLY',
      customer: { id: 737, name: 'M.A.MILK PARLOUR' },
      bill: { bill_number: 'WB-20261214-0001', start_date: '2026-12-14', end_date: '2026-12-20', gross_amount: 15360, paid_amount: 0, net_payable: 15360 }
    });
    assert.ok(weeklyMsg.includes('15360.00') && weeklyMsg.includes('Weekly Bill'), 'WEEKLY WhatsApp message generation remains intact');
    console.log('[TEST 7] DAILY WhatsApp restriction and WEEKLY WhatsApp preservation verified ✓');

    // -------------------------------------------------------------------------
    // TEST 8: Frontend duplicate-submit lock & DAILY WhatsApp guard static checks
    // -------------------------------------------------------------------------
    const clientRoot = path.join(__dirname, '../../client/src');
    const paymentsPageSrc = fs.readFileSync(path.join(clientRoot, 'pages/admin/PaymentsPage.jsx'), 'utf8');
    const dailyDelivSrc = fs.readFileSync(path.join(clientRoot, 'components/delivery/ZoneBasedDailyDeliveries.jsx'), 'utf8');
    const invoiceModalSrc = fs.readFileSync(path.join(clientRoot, 'pages/admin/BillInvoiceModal.jsx'), 'utf8');
    const monthlyGenSrc = fs.readFileSync(path.join(clientRoot, 'pages/admin/MonthlyBillGeneratePage.jsx'), 'utf8');

    assert.ok(paymentsPageSrc.includes('paymentSubmitLockRef.current'), 'PaymentsPage must use synchronous ref lock');
    assert.ok(paymentsPageSrc.includes('idempotency_key'), 'PaymentsPage must send idempotency_key');
    assert.ok(paymentsPageSrc.includes('Recording Payment...'), 'PaymentsPage must show Recording Payment...');
    assert.ok(paymentsPageSrc.includes('isWhatsAppAllowedForCustomer'), 'PaymentsPage must guard WhatsApp for DAILY');

    assert.ok(dailyDelivSrc.includes('dailyPaymentLockRef.current'), 'ZoneBasedDailyDeliveries must use synchronous ref lock');
    assert.ok(dailyDelivSrc.includes('idempotency_key'), 'ZoneBasedDailyDeliveries must send idempotency_key');
    assert.ok(dailyDelivSrc.includes('Recording Payment...'), 'ZoneBasedDailyDeliveries must show Recording Payment...');
    assert.ok(dailyDelivSrc.includes('isWhatsAppAllowedForCustomer'), 'ZoneBasedDailyDeliveries must block WhatsApp for DAILY');

    assert.ok(invoiceModalSrc.includes('isWhatsAppAllowedForCustomer'), 'BillInvoiceModal must block WhatsApp for DAILY');
    assert.ok(monthlyGenSrc.includes('isWhatsAppAllowedForCustomer'), 'MonthlyBillGeneratePage must block WhatsApp for DAILY');
    console.log('[TEST 8] Frontend duplicate-submit locks, idempotency keys, and DAILY WhatsApp guards verified ✓');

    console.log('\n========================================================================');
    console.log(' ALL GLOBAL PAYMENT IDEMPOTENCY & DAILY WHATSAPP TESTS PASSED! ✓');
    console.log('========================================================================\n');
  } finally {
    for (const cid of createdCustomerIds) {
      await db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM payments WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM bills WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM deliveries WHERE customer_id = ?').run(cid);
      await db.prepare('DELETE FROM customers WHERE id = ?').run(cid);
    }
    console.log('[CLEANUP] All test customers & records purged.');
  }
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
