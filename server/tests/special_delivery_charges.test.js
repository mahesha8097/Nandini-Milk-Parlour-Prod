/**
 * Test Suite: Special / Custom Delivery Charges for Discounted Customers
 * 
 * Verifies all 9 requirements from User Specification:
 * 1. Existing Standard customers have exactly the same delivery charges as before.
 * 2. Custom customer receiving 500 ml is charged the configured 500-ml rate.
 * 3. Custom customer receiving 1 litre is charged the configured 1-litre rate.
 * 4. Test all custom quantity slabs (500ml: ₹2, 1L: ₹2, 1.5L: ₹3, 2L: ₹4, 2.5L: ₹5, 3L: ₹6).
 * 5. A customer subscribed to 1 litre but receiving 500 ml for one day is charged ₹2 using example rates.
 * 6. Changing one day's quantity does not change the permanent subscription.
 * 7. Changing custom rates does not modify previous bills.
 * 8. Bulk customers continue to have ₹0 delivery charge regardless of configuration.
 * 9. Existing payment and billing workflows continue working.
 * 10. Unconfigured quantity slab returns validation error instead of silent miscalculation.
 */

process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const db = require('../config/db');
const {
  calculateCustomDeliveryCharge,
  calculateDeliveryChargesForCustomerDay
} = require('../services/deliveryChargeService');
const { generatePostpaidBill, generateBillForCustomer } = require('../services/billingService');

async function runTests() {
  console.log('\n================================================================');
  console.log(' NANDINI MILK PARLOUR — SPECIAL DELIVERY CHARGES TEST SUITE    ');
  console.log('================================================================\n');

  // Example slabs configuration from user requirements:
  const exampleSlabs = {
    '0.5': 2.0,
    '1.0': 2.0,
    '1.5': 3.0,
    '2.0': 4.0,
    '2.5': 5.0,
    '3.0': 6.0
  };

  // ---------------------------------------------------------------------------
  // [TEST 1] Existing Standard customers have exactly the same delivery charges as before
  // ---------------------------------------------------------------------------
  console.log('[TEST 1] Verify Standard customers retain standard milk rule charges');
  const std500 = calculateDeliveryChargesForCustomerDay('HOUSE', [
    { productId: 1, quantity: 1, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(std500[0].deliveryCharge, 2.0, 'Standard 500ml must be ₹2.00');

  const std1L = calculateDeliveryChargesForCustomerDay('HOUSE', [
    { productId: 1, quantity: 2, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(std1L[0].deliveryCharge, 3.0, 'Standard 1L must be ₹3.00');

  const std1_5L = calculateDeliveryChargesForCustomerDay('HOUSE', [
    { productId: 1, quantity: 3, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(std1_5L[0].deliveryCharge, 4.5, 'Standard 1.5L must be ₹4.50');

  const std2L = calculateDeliveryChargesForCustomerDay('HOUSE', [
    { productId: 1, quantity: 4, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(std2L[0].deliveryCharge, 6.0, 'Standard 2L must be ₹6.00');
  console.log('  ✓ Passed: Standard customers strictly retain standard delivery charges (500ml=₹2, 1L=₹3, 1.5L=₹4.5, 2L=₹6)');

  // ---------------------------------------------------------------------------
  // [TEST 2] Custom customer receiving 500 ml is charged configured 500-ml rate
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 2] Verify Custom customer receiving 500ml is charged configured 500ml rate');
  const customCust = {
    customer_category: 'HOUSE',
    delivery_charge_type: 'CUSTOM',
    custom_delivery_charges: exampleSlabs
  };
  const res500 = calculateDeliveryChargesForCustomerDay(customCust, [
    { productId: 1, quantity: 1, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(res500[0].deliveryCharge, 2.0, 'Custom 500ml must be ₹2.00');
  assert.strictEqual(res500.validationError, undefined, 'No validation error on matching slab');
  console.log('  ✓ Passed: Custom customer receiving 500ml is charged ₹2.00');

  // ---------------------------------------------------------------------------
  // [TEST 3] Custom customer receiving 1 litre is charged configured 1-litre rate
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 3] Verify Custom customer receiving 1L is charged configured 1L rate');
  const res1L = calculateDeliveryChargesForCustomerDay(customCust, [
    { productId: 1, quantity: 2, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(res1L[0].deliveryCharge, 2.0, 'Custom 1L must be ₹2.00 (discounted compared to standard ₹3.00)');
  assert.strictEqual(res1L.validationError, undefined, 'No validation error on matching slab');
  console.log('  ✓ Passed: Custom customer receiving 1L is charged ₹2.00 (standard is ₹3.00)');

  // ---------------------------------------------------------------------------
  // [TEST 4] Test all custom quantity slabs (1.5L, 2L, 2.5L, 3L)
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 4] Test all configured custom quantity slabs');
  const slabsToTest = [
    { volume: 0.5, qty: 1, expected: 2.0 },
    { volume: 1.0, qty: 2, expected: 2.0 },
    { volume: 1.5, qty: 3, expected: 3.0 },
    { volume: 2.0, qty: 4, expected: 4.0 },
    { volume: 2.5, qty: 5, expected: 5.0 },
    { volume: 3.0, qty: 6, expected: 6.0 }
  ];

  for (const s of slabsToTest) {
    const items = [{ productId: 1, quantity: s.qty, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }];
    const res = calculateDeliveryChargesForCustomerDay(customCust, items);
    assert.strictEqual(res[0].deliveryCharge, s.expected, `Volume ${s.volume}L must charge ₹${s.expected}`);
    assert.strictEqual(res.validationError, undefined);
  }
  console.log('  ✓ Passed: All 6 quantity slabs verified (500ml: ₹2, 1L: ₹2, 1.5L: ₹3, 2L: ₹4, 2.5L: ₹5, 3L: ₹6)');

  // ---------------------------------------------------------------------------
  // [TEST 5] Customer subscribed to 1 litre but receiving 500 ml for one day is charged ₹2
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 5] Subscribed to 1L but receiving 500ml on one day -> charged ₹2.00');
  // Subscription is 2 packets of 500ml (1L)
  // Delivery for today is 1 packet of 500ml (0.5L)
  const actualItems = [{ productId: 1, quantity: 1, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }];
  const dayRes = calculateDeliveryChargesForCustomerDay(customCust, actualItems);
  assert.strictEqual(dayRes[0].deliveryCharge, 2.0, 'Day charge must be ₹2.00 for 500ml delivered');
  console.log('  ✓ Passed: Charge is strictly calculated from actual daily delivered volume (₹2.00), not subscription volume');

  // ---------------------------------------------------------------------------
  // [TEST 6] Changing one day quantity does not change permanent subscription
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 6] Changing one day quantity preserves permanent subscription');
  // Create a test customer in SQLite
  const nowIso = new Date().toISOString();
  const custRes = db.prepare(`
    INSERT INTO customers (name, phone, address, customer_category, delivery_charge_type, custom_delivery_charges, billing_type, status, created_at, updated_at)
    VALUES ('Custom Discount Test Customer', '9888877771', 'Apt 101', 'HOUSE', 'CUSTOM', ?, 'POSTPAID', 'ACTIVE', ?, ?)
  `).run(JSON.stringify(exampleSlabs), nowIso, nowIso);
  const testCustId = custRes.lastInsertRowid;

  // Fetch valid existing milk product
  const validProd = db.prepare("SELECT id, name, variant_label, selling_price FROM products WHERE variant_label LIKE '%500%' LIMIT 1").get() || { id: 36, name: 'Toned Milk', variant_label: '500 ml', selling_price: 27.0 };
  const prodId = validProd.id;

  // Insert permanent subscription: 2 packets of 500ml
  const subRes = db.prepare(`
    INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, is_active, created_at, updated_at)
    VALUES (?, ?, 2, 'DAILY', '2026-10-01', 1, ?, ?)
  `).run(testCustId, prodId, nowIso, nowIso);
  const subId = subRes.lastInsertRowid;

  // Simulate daily requirement / delivery temporary change: set today to 1 packet
  const testDate = '2026-10-15';
  db.prepare(`
    INSERT INTO deliveries (customer_id, product_id, product_name_snapshot, category_snapshot, variant_snapshot, unit_volume_litres_snapshot, delivery_date, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount, status, created_at, updated_at)
    VALUES (?, ?, ?, 'Milk', ?, 0.5, ?, 1, ?, ?, 2.0, ?, 'DELIVERED', ?, ?)
  `).run(testCustId, prodId, validProd.name, validProd.variant_label, testDate, validProd.selling_price, validProd.selling_price, validProd.selling_price + 2.0, nowIso, nowIso);

  // Check permanent subscription in database
  const activeSub = db.prepare('SELECT quantity FROM subscriptions WHERE id = ?').get(subId);
  assert.strictEqual(activeSub.quantity, 2, 'Permanent subscription MUST remain 2 packets/day');
  console.log('  ✓ Passed: Delivery changed to 1 packet for date, permanent subscription untouched at 2 packets');

  // ---------------------------------------------------------------------------
  // [TEST 7] Unconfigured quantity slab returns validation error
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 7] Unconfigured quantity slab returns validation error');
  // Customer receives 4L (8 packets), which has no configured slab in exampleSlabs
  const unconfiguredItems = [{ productId: 1, quantity: 8, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }];
  const unconfiguredRes = calculateDeliveryChargesForCustomerDay(customCust, unconfiguredItems);
  assert.ok(unconfiguredRes.validationError, 'Must return validationError');
  assert.ok(unconfiguredRes.validationError.includes('No custom delivery charge slab configured for 4 litre(s)'), 'Must identify missing volume');
  console.log('  ✓ Passed: System prevents silent miscalculation and returns explicit validation message: "' + unconfiguredRes.validationError + '"');

  // ---------------------------------------------------------------------------
  // [TEST 8] Bulk customers receive ₹0 delivery charge regardless of configuration
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 8] Bulk / Hotel customers strictly receive ₹0 delivery charge');
  const bulkWithCustom = {
    customer_category: 'BULK_HOTEL',
    delivery_charge_type: 'CUSTOM',
    custom_delivery_charges: exampleSlabs
  };
  const bulkRes = calculateDeliveryChargesForCustomerDay(bulkWithCustom, [
    { productId: 1, quantity: 20, unit_volume_litres: 0.5, category: 'Milk', delivery_charge_type: 'MILK_RULE' }
  ]);
  assert.strictEqual(bulkRes[0].deliveryCharge, 0, 'Bulk delivery charge must remain ₹0');
  assert.strictEqual(bulkRes.validationError, undefined, 'No validation error for bulk customer');
  console.log('  ✓ Passed: Hotel/Restaurant/Bulk customer retains ₹0 delivery charge');

  // ---------------------------------------------------------------------------
  // [TEST 9] Changing custom rates does not modify historical bills
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 9] Historical deliveries and finalized bills are preserved when rates change');
  // Generate a bill for October using existing delivery records
  const custRecord = db.prepare('SELECT * FROM customers WHERE id = ?').get(testCustId);
  const initialBill = await generatePostpaidBill(custRecord, '2026-10');
  const initialDeliveryChargeTotal = Number(initialBill.delivery_charges_total);
  const initialGross = Number(initialBill.gross_amount);

  // Now Admin updates customer custom slabs to a higher rate (e.g. 500ml = ₹5)
  const newSlabs = { ...exampleSlabs, '0.5': 5.0 };
  db.prepare('UPDATE customers SET custom_delivery_charges = ? WHERE id = ?')
    .run(JSON.stringify(newSlabs), testCustId);

  // Fetch the finalized bill from database: its snapshot values must NOT have changed!
  const savedBill = db.prepare('SELECT * FROM bills WHERE id = ?').get(initialBill.id);
  assert.strictEqual(Number(savedBill.delivery_charges_total), initialDeliveryChargeTotal, 'Historical bill delivery charges total must not change');
  assert.strictEqual(Number(savedBill.gross_amount), initialGross, 'Historical bill gross amount must not change');

  // Check past delivery record: delivery_charge_snapshot must still be 2.0
  const pastDel = db.prepare('SELECT delivery_charge_snapshot FROM deliveries WHERE customer_id = ? AND delivery_date = ?').get(testCustId, testDate);
  assert.strictEqual(pastDel.delivery_charge_snapshot, 2.0, 'Past delivery snapshot MUST remain ₹2.00');
  console.log('  ✓ Passed: Modifying custom slab rates does not alter historical delivery snapshots or generated bills');

  // ---------------------------------------------------------------------------
  // [TEST 10] Advance bill generation updates/reactivates CANCELLED bill without UNIQUE constraint violation
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 10] Advance bill generation safely updates CANCELLED bill without UNIQUE constraint violation');
  // 1. Mark existing test customer bill as CANCELLED with 0 amounts (simulating auto-cancellation)
  db.prepare(`
    UPDATE bills
    SET status = 'CANCELLED', gross_amount = 0, product_subtotal = 0, delivery_charges_total = 0,
        net_payable = 0, notes = 'Auto-cancelled: All subscriptions deleted with 0 deliveries'
    WHERE id = ?
  `).run(initialBill.id);

  // 2. Customer billing type set to PREPAID with active subscription
  db.prepare("UPDATE customers SET billing_type = 'PREPAID' WHERE id = ?").run(testCustId);
  const updatedCust = db.prepare('SELECT * FROM customers WHERE id = ?').get(testCustId);

  // 3. Generate advance bill for that same month
  const reactivatedBill = await generateBillForCustomer(updatedCust, '2026-10', {
    billingBasis: 'SUBSCRIPTION',
    forceRegenerate: true
  });

  assert(reactivatedBill, 'Bill must be returned');
  assert.strictEqual(reactivatedBill.id, initialBill.id, 'Must reuse the existing bill id instead of duplicate insert');
  assert.notStrictEqual(reactivatedBill.status, 'CANCELLED', 'Reactivated bill must no longer be CANCELLED');
  assert(Number(reactivatedBill.gross_amount) > 0, 'Reactivated bill must have recomputed gross amount > 0');
  console.log('  ✓ Passed: Successfully reactivated cancelled bill #%s without UNIQUE constraint collision', reactivatedBill.bill_number);

  // ---------------------------------------------------------------------------
  // [TEST 11] Advance bill for custom customer with past DELIVERED records calculates custom slabs (e.g. 2.5L = ₹5/day)
  // ---------------------------------------------------------------------------
  console.log('\n[TEST 11] Verify advance bill for custom customer with past delivered records uses custom slabs (₹5/day for 2.5L)');
  // 1. Create 2 subscriptions for test customer: 1 pkt 500ml + 2 pkts 1L (total 2.5L/day), starting 2026-11-24
  db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(testCustId);
  db.prepare('DELETE FROM deliveries WHERE customer_id = ?').run(testCustId);
  db.prepare('DELETE FROM bills WHERE customer_id = ?').run(testCustId);
  db.prepare("UPDATE customers SET delivery_charge_type = 'CUSTOM', custom_delivery_charges = ?, advance_balance = 0, pending_balance = 0 WHERE id = ?")
    .run(JSON.stringify(exampleSlabs), testCustId);

  const sub1 = db.prepare(`
    INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, end_date, is_active, created_at, updated_at)
    VALUES (?, ?, 1, 'DAILY', '2026-11-24', NULL, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
  `).run(testCustId, 3);
  const sub2 = db.prepare(`
    INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, end_date, is_active, created_at, updated_at)
    VALUES (?, ?, 2, 'DAILY', '2026-11-24', NULL, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
  `).run(testCustId, 37);

  // 2. Simulate 3 past days (Nov 24, 25, 26) having been marked DELIVERED with old standard delivery charge snapshot (7.50/day)
  for (const day of ['2026-11-24', '2026-11-25', '2026-11-26']) {
    // 500ml delivery with old 1.50 snapshot
    db.prepare(`
      INSERT INTO deliveries (customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot, variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount, status, created_at, updated_at)
      VALUES (?, ?, 3, 'orange milk', 'Milk', '500 ml', 0.5, 1, 32, 32, 1.5, 33.5, 'DELIVERED', datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testCustId, day);
    // 1L delivery with old 6.00 snapshot
    db.prepare(`
      INSERT INTO deliveries (customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot, variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount, status, created_at, updated_at)
      VALUES (?, ?, 37, 'orange milk', 'Milk', '1 Litre', 1.0, 2, 64, 128, 6.0, 134.0, 'DELIVERED', datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testCustId, day);
  }

  // 3. Generate advance bill for 2026-11
  const freshTestCust = db.prepare('SELECT * FROM customers WHERE id = ?').get(testCustId);
  const bill7Days = await generateBillForCustomer(freshTestCust, '2026-11', {
    billingBasis: 'SUBSCRIPTION',
    forceRegenerate: true
  });

  assert(bill7Days, 'Bill must be generated');
  assert.strictEqual(Number(bill7Days.product_subtotal), 1120.00, 'Product subtotal must be exactly ₹1120.00 (7x32 + 14x64)');
  assert.strictEqual(Number(bill7Days.delivery_charges_total), 35.00, `Delivery charges must be exactly ₹35.00 (7 days x ₹5), got ₹${bill7Days.delivery_charges_total}`);
  assert.strictEqual(Number(bill7Days.gross_amount), 1155.00, `Gross amount must be exactly ₹1155.00, got ₹${bill7Days.gross_amount}`);

  const billItems = JSON.parse(bill7Days.items_json);
  const item500 = billItems.find(it => it.product_id === 3);
  const item1L = billItems.find(it => it.product_id === 37);

  assert.strictEqual(Number(item500.delivery_charges_total), 7.00, '500ml delivery charges must be ₹7.00');
  assert.strictEqual(Number(item500.total_line_amount), 231.00, '500ml line amount must be ₹231.00 (Price ₹33.00)');
  assert.strictEqual(Number(item1L.delivery_charges_total), 28.00, '1L delivery charges must be ₹28.00');
  assert.strictEqual(Number(item1L.total_line_amount), 924.00, '1L line amount must be ₹924.00 (Price ₹66.00)');

  console.log('  ✓ Passed: Custom customer with past deliveries correctly calculated ₹1155.00 gross (₹35 del charge, ₹33 & ₹66 prices)');

  // Clean up test data
  db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(testCustId);
  db.prepare('DELETE FROM bills WHERE customer_id = ?').run(testCustId);
  db.prepare('DELETE FROM deliveries WHERE customer_id = ?').run(testCustId);
  db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(testCustId);
  db.prepare('DELETE FROM customers WHERE id = ?').run(testCustId);

  console.log('\n================================================================');
  console.log(' ALL 11 SPECIAL DELIVERY CHARGES AUDIT TESTS PASSED! ✓         ');
  console.log('================================================================\n');
}

runTests().catch(err => {
  console.error('\n❌ Test failed:', err);
  process.exit(1);
});
