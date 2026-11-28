const assert = require('assert');
const db = require('../config/db');
const {
  syncCouponsForDelivery,
  issueCouponBook,
  reconcileAllCustomerCoupons
} = require('../services/couponService');

async function runTests() {
  console.log('====================================================');
  console.log('RUNNING COMPREHENSIVE COUPON DELIVERY & REVERT TESTS');
  console.log('====================================================');

  const today = '2026-11-28';

  // 1. Setup a test customer for coupon testing
  const custRes = await db.prepare(`
    INSERT INTO customers (
      name, phone, address, customer_category, billing_type, status, coupon_balance, agent_id, created_at, updated_at
    ) VALUES (
      'Coupon Revert Test Customer', '9998887771', 'Test Address A-1', 'HOUSE', 'COUPON', 'ACTIVE', 0, 1, datetime('now', 'localtime'), datetime('now', 'localtime')
    )
  `).run();

  const testCustId = custRes.lastInsertRowid;
  console.log(`[SETUP] Created test customer ID: ${testCustId}`);

  // Also fetch standard milk and curd product IDs
  const milkProds = await db.prepare("SELECT id, name, selling_price FROM products WHERE category = 'Milk' LIMIT 2").all();
  const milkProd = milkProds[0];
  const milkProd2 = milkProds[1] || milkProds[0];
  const curdProd = await db.prepare("SELECT id, name, selling_price FROM products WHERE category = 'Curd' LIMIT 1").get();
  assert(milkProd, 'Milk product must exist');

  try {
    // ----------------------------------------------------
    // TEST 1: Single delivery deduction & revert to PENDING
    // ----------------------------------------------------
    console.log('\n[TEST 1] Single delivery deduction & revert:');
    // Issue a book of 30 coupons
    const book1Res = await issueCouponBook({
      customerId: testCustId,
      bookNumber: 'BK-TEST-REV-01',
      totalCoupons: 30,
      pricePaid: 750,
      paymentMethod: 'CASH',
      issueDate: '2026-11-25',
      agentId: 1
    });
    assert.strictEqual(book1Res.newCouponBalance, 30, 'Initial balance must be 30');

    // Create a delivery of 2 packets of milk (2 coupons)
    const del1Res = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
        variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount, status, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2026-11-25', ?, ?, 'Milk', '500 ml', 0.5, 2, 25, 50, 0, 50, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, milkProd.id, milkProd.name);
    const del1Id = del1Res.lastInsertRowid;

    // Mark DELIVERED
    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(del1Id);
    const syncDelRes = await syncCouponsForDelivery(del1Id);
    assert.strictEqual(syncDelRes.deducted, 2, 'Must deduct 2 coupons');
    assert.strictEqual(syncDelRes.balanceAfter, 28, 'Balance after delivery must be 28');

    let custCheck = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    assert.strictEqual(custCheck.coupon_balance, 28, 'Customer coupon_balance in DB must be 28');

    // Revert to PENDING (mistaken delivery marked!)
    await db.prepare("UPDATE deliveries SET status = 'PENDING' WHERE id = ?").run(del1Id);
    const syncRevRes = await syncCouponsForDelivery(del1Id);
    assert.strictEqual(syncRevRes.restored, 2, 'Must restore 2 coupons');
    assert.strictEqual(syncRevRes.balanceAfter, 30, 'Balance after revert must be 30');

    custCheck = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    assert.strictEqual(custCheck.coupon_balance, 30, 'Customer coupon_balance in DB must be restored to 30');

    let bookCheck = await db.prepare('SELECT remaining_coupons, used_coupons, status FROM coupon_books WHERE id = ?').get(book1Res.book.id);
    assert.strictEqual(bookCheck.remaining_coupons, 30, 'Book remaining must be 30');
    assert.strictEqual(bookCheck.used_coupons, 0, 'Book used must be 0');
    assert.strictEqual(bookCheck.status, 'ACTIVE', 'Book status must be ACTIVE');
    console.log('  ✓ Single delivery deduct & revert passed (30 -> 28 -> 30)');

    // ----------------------------------------------------
    // TEST 2: Exhaust book on delivery & revert retrieves coupons & reactivates book
    // ----------------------------------------------------
    console.log('\n[TEST 2] Exhaust book on delivery and revert restores coupons and reactivates book:');
    // Set book used to 29, remaining to 1, balance to 1
    await db.prepare("UPDATE coupon_books SET used_coupons = 29, remaining_coupons = 1, status = 'ACTIVE' WHERE id = ?").run(book1Res.book.id);
    await db.prepare("UPDATE customers SET coupon_balance = 1 WHERE id = ?").run(testCustId);

    // Create a 1 packet delivery
    const del2Res = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
        variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount, status, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2026-11-26', ?, ?, 'Milk', '500 ml', 0.5, 1, 25, 25, 0, 25, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, milkProd.id, milkProd.name);
    const del2Id = del2Res.lastInsertRowid;

    // Deliver: consumes the 1 remaining coupon -> Book becomes EXHAUSTED, customer balance becomes 0
    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(del2Id);
    const del2Sync = await syncCouponsForDelivery(del2Id);
    assert.strictEqual(del2Sync.deducted, 1, 'Must deduct 1 coupon');
    assert.strictEqual(del2Sync.balanceAfter, 0, 'Balance after exhausting must be 0');

    bookCheck = await db.prepare('SELECT remaining_coupons, status FROM coupon_books WHERE id = ?').get(book1Res.book.id);
    assert.strictEqual(bookCheck.remaining_coupons, 0, 'Book remaining must be 0');
    assert.strictEqual(bookCheck.status, 'EXHAUSTED', 'Book status must be EXHAUSTED');

    // Revert delivery to SKIPPED
    await db.prepare("UPDATE deliveries SET status = 'SKIPPED' WHERE id = ?").run(del2Id);
    const rev2Sync = await syncCouponsForDelivery(del2Id);
    assert.strictEqual(rev2Sync.restored, 1, 'Must restore 1 coupon');
    assert.strictEqual(rev2Sync.balanceAfter, 1, 'Balance after revert must be 1');

    custCheck = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    assert.strictEqual(custCheck.coupon_balance, 1, 'Customer balance must be 1');

    bookCheck = await db.prepare('SELECT remaining_coupons, used_coupons, status FROM coupon_books WHERE id = ?').get(book1Res.book.id);
    assert.strictEqual(bookCheck.remaining_coupons, 1, 'Book remaining must be 1');
    assert.strictEqual(bookCheck.status, 'ACTIVE', 'Book status must be reactivated to ACTIVE');
    console.log('  ✓ Exhausted book reactivated & coupon retrieved passed (0 -> 1 & ACTIVE)');

    // ----------------------------------------------------
    // TEST 3: Multi-book boundary delivery and revert
    // ----------------------------------------------------
    console.log('\n[TEST 3] Multi-book boundary deduction & revert:');
    // Book 1 has 1 remaining coupon (total 30, used 29).
    // Issue Book 2 with 30 coupons (total 30, used 0, remaining 30).
    const book2Res = await issueCouponBook({
      customerId: testCustId,
      bookNumber: 'BK-TEST-REV-02',
      totalCoupons: 30,
      pricePaid: 750,
      paymentMethod: 'CASH',
      issueDate: '2026-11-27',
      agentId: 1
    });
    // Customer now has 1 + 30 = 31 coupons total
    custCheck = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    assert.strictEqual(custCheck.coupon_balance, 31, 'Customer total coupons must be 31');

    // Create a delivery of 1 Litre milk (2 coupons) -> needs 1 from Book 1 and 1 from Book 2
    const del3Res = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
        variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount, status, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2026-11-27', ?, ?, 'Milk', '1 Litre', 1.0, 1, 50, 50, 0, 50, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, milkProd.id, milkProd.name);
    const del3Id = del3Res.lastInsertRowid;

    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(del3Id);
    const del3Sync = await syncCouponsForDelivery(del3Id);
    assert.strictEqual(del3Sync.deducted, 2, 'Must deduct 2 coupons across books');
    assert.strictEqual(del3Sync.balanceAfter, 29, 'Balance after delivery must be 29');

    // Check books: Book 1 should be exhausted (0 rem), Book 2 should have 29 rem
    const b1AfterDel = await db.prepare('SELECT remaining_coupons, status FROM coupon_books WHERE id = ?').get(book1Res.book.id);
    const b2AfterDel = await db.prepare('SELECT remaining_coupons, status FROM coupon_books WHERE id = ?').get(book2Res.book.id);
    assert.strictEqual(b1AfterDel.remaining_coupons, 0, 'Book 1 must be 0');
    assert.strictEqual(b1AfterDel.status, 'EXHAUSTED', 'Book 1 must be EXHAUSTED');
    assert.strictEqual(b2AfterDel.remaining_coupons, 29, 'Book 2 must be 29');

    // Revert delivery del3Id!
    await db.prepare("UPDATE deliveries SET status = 'PENDING' WHERE id = ?").run(del3Id);
    const rev3Sync = await syncCouponsForDelivery(del3Id);
    assert.strictEqual(rev3Sync.restored, 2, 'Must restore 2 coupons across both books');
    assert.strictEqual(rev3Sync.balanceAfter, 31, 'Balance after revert must be 31');

    const b1AfterRev = await db.prepare('SELECT remaining_coupons, status FROM coupon_books WHERE id = ?').get(book1Res.book.id);
    const b2AfterRev = await db.prepare('SELECT remaining_coupons, status FROM coupon_books WHERE id = ?').get(book2Res.book.id);
    assert.strictEqual(b1AfterRev.remaining_coupons, 1, 'Book 1 must be restored to 1');
    assert.strictEqual(b1AfterRev.status, 'ACTIVE', 'Book 1 must be reactivated to ACTIVE');
    assert.strictEqual(b2AfterRev.remaining_coupons, 30, 'Book 2 must be restored to 30');
    assert.strictEqual(b2AfterRev.status, 'ACTIVE', 'Book 2 must be ACTIVE');

    custCheck = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    assert.strictEqual(custCheck.coupon_balance, 31, 'Customer total balance must be 31');
    console.log('  ✓ Multi-book boundary delivery & revert passed (Book 1 & Book 2 both restored!)');

    // ----------------------------------------------------
    // TEST 4: Physical coupon customer with NO coupon_books record
    // ----------------------------------------------------
    console.log('\n[TEST 4] Physical / unbooked coupon customer delivery & revert:');
    const physCustRes = await db.prepare(`
      INSERT INTO customers (
        name, phone, address, customer_category, billing_type, status, coupon_balance, agent_id, created_at, updated_at
      ) VALUES (
        'Pure Physical Coupon Cust', '9998887772', 'Test Address P-1', 'HOUSE', 'COUPON', 'ACTIVE', 10, 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run();
    const physCustId = physCustRes.lastInsertRowid;

    const delPhysRes = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
        variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount, status, agent_id, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, 'Milk', '500 ml', 0.5, 2, 25, 50, 0, 50, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(physCustId, today, milkProd.id, milkProd.name);
    const delPhysId = delPhysRes.lastInsertRowid;

    // Deliver
    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(delPhysId);
    const syncPhysDel = await syncCouponsForDelivery(delPhysId);
    assert.strictEqual(syncPhysDel.deducted, 2, 'Must deduct 2 from physical balance');
    assert.strictEqual(syncPhysDel.balanceAfter, 8, 'Balance after delivery must be 8');

    // Revert
    await db.prepare("UPDATE deliveries SET status = 'PENDING' WHERE id = ?").run(delPhysId);
    const syncPhysRev = await syncCouponsForDelivery(delPhysId);
    assert.strictEqual(syncPhysRev.restored, 2, 'Must restore 2 to physical balance');
    assert.strictEqual(syncPhysRev.balanceAfter, 10, 'Balance after revert must be 10');

    const physCustCheck = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(physCustId);
    assert.strictEqual(physCustCheck.coupon_balance, 10, 'Physical customer balance must be 10');
    console.log('  ✓ Physical coupon customer delivery & revert passed (10 -> 8 -> 10)');

    // ----------------------------------------------------
    // TEST 5: Self-healing reconciliation test
    // ----------------------------------------------------
    console.log('\n[TEST 5] Self-healing reconciliation:');
    // Intentionally corrupt book status (remaining = 5, status = 'EXHAUSTED') and desync customer balance
    await db.prepare("UPDATE coupon_books SET remaining_coupons = 5, status = 'EXHAUSTED' WHERE id = ?").run(book1Res.book.id);
    await db.prepare("UPDATE customers SET coupon_balance = 0 WHERE id = ?").run(testCustId);

    const reconRes = await reconcileAllCustomerCoupons(1);
    assert(reconRes.success, 'Reconciliation must succeed');

    const healedBook = await db.prepare('SELECT remaining_coupons, status FROM coupon_books WHERE id = ?').get(book1Res.book.id);
    assert.strictEqual(healedBook.status, 'ACTIVE', 'Book with remaining 5 must be self-healed to ACTIVE');

    const healedCust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    assert(healedCust.coupon_balance >= 35, `Customer balance must be healed to sum of active books (was ${healedCust.coupon_balance})`);
    console.log('  ✓ Self-healing reconciliation passed');

    // ----------------------------------------------------
    // TEST 6: Multi-item customer stop (bulk status deliver & bulk status revert)
    // ----------------------------------------------------
    console.log('\n[TEST 6] Multi-item customer stop bulk deliver & revert:');
    const startCust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    const startBal = startCust.coupon_balance;
    console.log(`  Starting balance for Test 6: ${startBal}`);

    // Delivery A (1 packet milk = 1 coupon)
    const delARes = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
        variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount, status, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2026-11-29', ?, ?, 'Milk', '500 ml', 0.5, 1, 25, 25, 0, 25, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, milkProd.id, milkProd.name);

    // Delivery B (2 packets of second milk = 2 coupons)
    const delBRes = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_date, product_id, product_name_snapshot, category_snapshot,
        variant_snapshot, unit_volume_litres_snapshot, quantity, unit_price_snapshot,
        total_product_amount, delivery_charge_snapshot, total_amount, status, agent_id, created_at, updated_at
      ) VALUES (
        ?, '2026-11-29', ?, ?, 'Milk', '500 ml', 0.5, 2, 25, 50, 0, 50, 'PENDING', 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, milkProd2.id, milkProd2.name);

    const ids = [delARes.lastInsertRowid, delBRes.lastInsertRowid];

    // Deliver both sequentially (like our bulk-status implementation)
    for (const id of ids) {
      await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(id);
      const sRes = await syncCouponsForDelivery(id);
      console.log(`  Delivered #${id}: deducted=${sRes.deducted}, balAfter=${sRes.balanceAfter}`);
    }

    const afterBulkDelCust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    console.log(`  Balance after bulk deliver: ${afterBulkDelCust.coupon_balance}`);
    assert.strictEqual(afterBulkDelCust.coupon_balance, startBal - 3, `Balance after bulk deliver must be ${startBal - 3} (was ${afterBulkDelCust.coupon_balance})`);

    // Revert both sequentially (like our bulk-status revert implementation)
    for (const id of ids) {
      await db.prepare("UPDATE deliveries SET status = 'PENDING' WHERE id = ?").run(id);
      const sRes = await syncCouponsForDelivery(id);
      console.log(`  Reverted #${id}: restored=${sRes.restored}, balAfter=${sRes.balanceAfter}`);
    }

    const afterBulkRevCust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    console.log(`  Balance after bulk revert: ${afterBulkRevCust.coupon_balance}`);
    assert.strictEqual(afterBulkRevCust.coupon_balance, startBal, `Balance after bulk revert must be restored to ${startBal} (was ${afterBulkRevCust.coupon_balance})`);
    console.log('  ✓ Multi-item bulk deliver & revert passed (perfect balance retention)');

    console.log('\n====================================================');
    console.log('ALL COUPON REVERSAL & RETRIEVAL TESTS PASSED (6/6)!');
    console.log('====================================================');

  } catch (innerErr) {
    console.error('INNER TEST ERROR:', innerErr);
    throw innerErr;
  } finally {
    // Cleanup test data
    try {
      await db.prepare('DELETE FROM customer_ledger WHERE customer_id IN (?, ?)').run(testCustId, testCustId + 1);
      await db.prepare('DELETE FROM payments WHERE customer_id IN (?, ?)').run(testCustId, testCustId + 1);
      await db.prepare('DELETE FROM coupon_transactions WHERE customer_id IN (?, ?)').run(testCustId, testCustId + 1);
      await db.prepare('DELETE FROM coupon_books WHERE customer_id IN (?, ?)').run(testCustId, testCustId + 1);
      await db.prepare('DELETE FROM deliveries WHERE customer_id IN (?, ?)').run(testCustId, testCustId + 1);
      await db.prepare('DELETE FROM customers WHERE id IN (?, ?)').run(testCustId, testCustId + 1);
    } catch (cleanErr) {
      console.warn('Cleanup warning:', cleanErr.message);
    }
  }
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
