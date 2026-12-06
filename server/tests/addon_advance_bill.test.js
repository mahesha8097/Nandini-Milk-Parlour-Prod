require('dotenv').config();
process.env.USE_LOCAL_SQLITE = 'true';

const assert = require('assert');
const db = require('../config/db');
const {
  syncCustomerBillingAfterSubscriptionChange,
  recalculateSingleBill,
  recordPaymentTransaction,
  generateAdvanceBillForPrepaidCustomer,
  generateDeliveredMilkBill
} = require('../services/billingService');

async function runTests() {
  await db.ready;
  console.log('================================================================');
  console.log(' ADD-ON ADVANCE BILL (SEPARATE INVOICE) TEST SUITE');
  console.log('================================================================\n');

  const testMonth = '2098-12';
  const prevMonth = '2098-11';
  let custId = null;
  let milkId = null;
  let curdId = null;

  try {
    // 1. Setup test products (Milk with MILK_RULE, Curd 500g with FIXED_PER_UNIT ₹1/pkt)
    const milkRes = db.prepare(`
      INSERT INTO products (name, category, variant_label, unit_volume_litres, selling_price, delivery_charge_type, fixed_delivery_charge, is_active, agent_id, created_at, updated_at)
      VALUES ('Test Shubham Milk', 'Milk', '500 ml', 0.5, 32, 'MILK_RULE', 0, 1, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run();
    milkId = milkRes.lastInsertRowid;

    const curdRes = db.prepare(`
      INSERT INTO products (name, category, variant_label, unit_volume_litres, selling_price, delivery_charge_type, fixed_delivery_charge, is_active, agent_id, created_at, updated_at)
      VALUES ('Test Curd 500g', 'Curd', '500 g', 0.5, 33, 'FIXED_PER_UNIT', 1, 1, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run();
    curdId = curdRes.lastInsertRowid;

    // 2. Setup PREPAID customer with ₹67 advance balance from Nov surplus
    const custRes = db.prepare(`
      INSERT INTO customers (name, phone, address, customer_category, billing_type, status, advance_balance, pending_balance, agent_id, created_at, updated_at)
      VALUES ('Test Addon Customer', '9999988888', 'Test Address', 'HOUSE', 'PREPAID', 'ACTIVE', 67, 0, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run();
    custId = custRes.lastInsertRowid;

    // Record ₹67 INIT ledger advance so reconciliation sees the ₹67 opening credit
    db.prepare(`
      INSERT INTO customer_ledger (customer_id, transaction_date, transaction_type, reference_id, debit, credit, advance_balance_after, pending_balance_after, description, created_at)
      VALUES (?, '2098-11-30', 'PAYMENT_RECEIVED', 'INIT', 0, 67, 67, 0, 'Test Opening Advance', datetime('now', 'localtime'))
    `).run(custId);

    // 3. Add initial Milk subscription (2 pkts/day from Dec 1 = 31 days -> ₹1984 + ₹93 = ₹2077)
    db.prepare(`
      INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, is_active, created_at, updated_at)
      VALUES (?, ?, 2, 'DAILY', '2098-12-01', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(custId, milkId);

    const primaryBill = await syncCustomerBillingAfterSubscriptionChange(custId, testMonth);
    assert.ok(primaryBill, 'Primary Milk bill must be created');
    assert.strictEqual(primaryBill.billing_type, 'PREPAID');
    assert.strictEqual(Number(primaryBill.gross_amount), 2077);
    assert.strictEqual(Number(primaryBill.advance_adjusted), 67);
    assert.strictEqual(Number(primaryBill.net_payable), 2010);

    // 4. Customer pays ₹2010 for the primary Milk bill
    await recordPaymentTransaction({
      customerId: custId,
      billId: primaryBill.id,
      amount: 2010,
      paymentDate: '2098-12-01',
      paymentType: 'ADVANCE_PAYMENT',
      paymentMethod: 'UPI',
      notes: `Settling ${primaryBill.bill_number}`
    });

    const custAfterMilkPay = db.prepare('SELECT advance_balance, pending_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(Number(custAfterMilkPay.advance_balance), 0);
    assert.strictEqual(Number(custAfterMilkPay.pending_balance), 0);
    console.log(`[TEST 1] Primary Milk bill #${primaryBill.bill_number} settled (₹2077: ₹67 adv + ₹2010 paid) ✓`);

    // 5. Add mid-month Curd subscription starting Dec 6 (26 days * ₹34 = ₹884)
    db.prepare(`
      INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, is_active, created_at, updated_at)
      VALUES (?, ?, 1, 'DAILY', '2098-12-06', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(custId, curdId);

    const addonBill = await syncCustomerBillingAfterSubscriptionChange(custId, testMonth);
    assert.ok(addonBill, 'Separate add-on bill must be created');
    assert.strictEqual(addonBill.billing_type, 'PREPAID_ADDON', 'Add-on bill must have billing_type PREPAID_ADDON');
    assert.strictEqual(addonBill.bill_number, `${primaryBill.bill_number}-2`, 'Add-on bill number must increment from primary bill');
    assert.strictEqual(Number(addonBill.product_subtotal), 858, 'Curd subtotal must be 26 * 33 = 858');
    assert.strictEqual(Number(addonBill.delivery_charges_total), 26, 'Curd delivery must be 26 * 1 = 26 (FIXED_PER_UNIT)');
    assert.strictEqual(Number(addonBill.gross_amount), 884, 'Curd gross must be 26 * 34 = 884');
    assert.strictEqual(Number(addonBill.advance_adjusted), 0, 'Nov ₹67 advance must NOT be double-counted onto Add-on bill');
    assert.strictEqual(Number(addonBill.net_payable), 884, 'Curd net payable must be 884');
    assert.strictEqual(addonBill.status, 'PENDING');

    const addonItems = JSON.parse(addonBill.items_json);
    assert.strictEqual(addonItems.length, 1, 'Add-on bill must contain ONLY Curd (not Milk)');
    assert.strictEqual(Number(addonItems[0].product_id), Number(curdId));
    assert.strictEqual(addonItems[0].delivery_charge_type, 'FIXED_PER_UNIT');
    assert.strictEqual(Number(addonItems[0].fixed_delivery_charge), 1);

    const custAfterAddon = db.prepare('SELECT pending_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(Number(custAfterAddon.pending_balance), 884, 'Customer pending balance must equal Add-on ₹884');
    console.log(`[TEST 2] Separate Add-on Curd bill #${addonBill.bill_number} created cleanly at ₹884 (Milk untouched) ✓`);

    // 6. Verify recalculating either bill preserves separation
    const recalcPrimary = await recalculateSingleBill(primaryBill.id);
    const recalcAddon = await recalculateSingleBill(addonBill.id);
    assert.strictEqual(Number(recalcPrimary.gross_amount), 2077, 'Recalculating primary bill must keep Milk only (₹2077)');
    assert.strictEqual(Number(recalcPrimary.net_payable), 0);
    assert.ok(recalcPrimary.status === 'PAID' || recalcPrimary.status === 'ADVANCE_PAID');
    assert.strictEqual(Number(recalcAddon.gross_amount), 884, 'Recalculating add-on bill must keep Curd only (₹884)');
    assert.strictEqual(Number(recalcAddon.net_payable), 884);
    console.log('[TEST 3] recalculateSingleBill preserves separate Primary Milk (₹2077 PAID) and Add-on Curd (₹884 PENDING) ✓');

    // [TEST 4] Post-month payment (Dec 2 settling Nov bill with bill_id = NULL) is preserved across Dec Advance Bill & Delivered Milk Bill regeneration
    let novCustId = null;
    try {
      const novCustRes = db.prepare(`
        INSERT INTO customers (name, phone, address, customer_category, billing_type, status, advance_balance, pending_balance, agent_id, created_at, updated_at)
        VALUES ('Test Post-Month Settler', '9999977771', 'Test Apt', 'HOUSE', 'PREPAID', 'ACTIVE', 0, 0, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run();
      novCustId = novCustRes.lastInsertRowid;

      // Record 2 Nov deliveries (2 * ₹67 = ₹134)
      for (const dayStr of ['2098-11-01', '2098-11-02']) {
        db.prepare(`
          INSERT INTO deliveries (
            customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
            variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
            total_product_amount, delivery_charge_snapshot, total_amount, status, created_at, updated_at
          ) VALUES (
            ?, ?, ?, 'Test Shubham Milk', 'Milk', '500 ml', 0.5, 2, 32, 64, 3, 67, 'DELIVERED',
            datetime('now', 'localtime'), datetime('now', 'localtime')
          )
        `).run(novCustId, dayStr, milkId);
      }

      const novBillRes = db.prepare(`
        INSERT INTO bills (
          customer_id, billing_month, bill_number, gross_amount, product_subtotal, delivery_charges_total,
          net_payable, advance_adjusted, paid_amount, status, billing_type, bill_date, due_date, notes, agent_id, created_at, updated_at
        ) VALUES (
          ?, '2098-11', 'NB-209811-TEST4', 134, 128, 6,
          134, 0, 134, 'PAID', 'PREPAID', '2098-11-30', '2098-12-05', 'Monthly Advance Bill (2098-11, 2 days)', 1,
          datetime('now', 'localtime'), datetime('now', 'localtime')
        )
      `).run(novCustId);
      const novBillId = novBillRes.lastInsertRowid;

      // Record post-month payment on Dec 2 with bill_id = NULL & Settling Bill note
      db.prepare(`
        INSERT INTO payments (
          receipt_number, customer_id, bill_id, payment_date, amount, payment_type, payment_method, notes, is_deleted, agent_id, created_at
        ) VALUES (
          'RCT-TEST-NOV4', ?, NULL, '2098-12-02', 134, 'POSTPAID_BILL_PAYMENT', 'UPI', 'Settling Bill NB-209811-TEST4', 0, 1, datetime('now', 'localtime')
        )
      `).run(novCustId);

      // Customer starts Dec subscription from Dec 7
      db.prepare(`
        INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, is_active, created_at, updated_at)
        VALUES (?, ?, 2, 'DAILY', '2098-12-07', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(novCustId, milkId);

      const novCustRow = db.prepare('SELECT * FROM customers WHERE id = ?').get(novCustId);
      const decAdvanceBill = await generateAdvanceBillForPrepaidCustomer(novCustRow, '2098-12', true);
      assert.ok(decAdvanceBill, 'Dec advance bill must be generated');
      assert.strictEqual(Number(decAdvanceBill.previous_due), 0, 'Dec previous_due must be ₹0 since Nov bill was settled on Dec 2');

      const novAfterDecGen = db.prepare('SELECT * FROM bills WHERE id = ?').get(novBillId);
      assert.strictEqual(novAfterDecGen.status, 'PAID', 'Nov bill must stay PAID after Dec advance bill generation');

      // Also verify generateDeliveredMilkBill preserves paid_amount on Nov bill
      const novDeliveredRecalc = await generateDeliveredMilkBill(novCustRow, '2098-11', true);
      assert.strictEqual(novDeliveredRecalc.status, 'PAID', 'Delivered milk recalc must keep paid Nov bill PAID');
      assert.strictEqual(Number(novDeliveredRecalc.paid_amount), 134, 'Delivered milk recalc must preserve paid_amount = 134');

      const novCustAfter = db.prepare('SELECT pending_balance FROM customers WHERE id = ?').get(novCustId);
      assert.strictEqual(Number(novCustAfter.pending_balance), Number(decAdvanceBill.net_payable), 'Customer pending_balance must strictly match Dec advance bill only');
      console.log('[TEST 4] Post-month payment (Dec 2 settling Nov bill) stays PAID across Dec generation & Delivered recalc ✓');
    } finally {
      if (novCustId) {
        db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(novCustId);
        db.prepare('DELETE FROM payments WHERE customer_id = ?').run(novCustId);
        db.prepare('DELETE FROM bills WHERE customer_id = ?').run(novCustId);
        db.prepare('DELETE FROM deliveries WHERE customer_id = ?').run(novCustId);
        db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(novCustId);
        db.prepare('DELETE FROM customers WHERE id = ?').run(novCustId);
      }
    }

    console.log('\n================================================================');
    console.log(' ALL ADD-ON ADVANCE BILL TESTS PASSED! ✓');
    console.log('================================================================');
  } finally {
    if (custId) {
      db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(custId);
      db.prepare('DELETE FROM payments WHERE customer_id = ?').run(custId);
      db.prepare('DELETE FROM bills WHERE customer_id = ?').run(custId);
      db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(custId);
      db.prepare('DELETE FROM customers WHERE id = ?').run(custId);
    }
    if (milkId) db.prepare('DELETE FROM products WHERE id = ?').run(milkId);
    if (curdId) db.prepare('DELETE FROM products WHERE id = ?').run(curdId);
  }
}

runTests().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
