process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const db = require('../config/db');
const {
  issueCouponBook,
  syncCouponsForDelivery,
  revertCouponsForDelivery,
  withCustomerCouponTxLock,
  calculateCouponsForDelivery
} = require('../services/couponService');

async function runTests() {
  console.log('\n================================================================');
  console.log(' MANDATORY COUPON DEDUCTION & REVERSAL ACCURACY TEST SUITE (1-11)');
  console.log('================================================================\n');

  const testAgentId = 996;

  async function cleanup() {
    await db.prepare('DELETE FROM coupon_transactions WHERE agent_id = ? OR customer_id IN (SELECT id FROM customers WHERE agent_id = ?)').run(testAgentId, testAgentId);
    await db.prepare('DELETE FROM coupon_books WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM customer_ledger WHERE customer_id IN (SELECT id FROM customers WHERE agent_id = ?)').run(testAgentId);
    await db.prepare('DELETE FROM payments WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM deliveries WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM customers WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM products WHERE agent_id = ?').run(testAgentId);
  }

  async function createMilkProd(name, variant, vol, price) {
    const res = await db.prepare(`
      INSERT INTO products (name, category, variant_label, unit_volume_litres, selling_price, is_coupon_eligible, agent_id, created_at, updated_at)
      VALUES (?, 'Milk', ?, ?, ?, 1, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(name, variant, vol, price, testAgentId);
    return res.lastInsertRowid;
  }

  async function createCurdProd(name, variant, vol, price) {
    const res = await db.prepare(`
      INSERT INTO products (name, category, variant_label, unit_volume_litres, selling_price, is_coupon_eligible, agent_id, created_at, updated_at)
      VALUES (?, 'Curd', ?, ?, ?, 1, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(name, variant, vol, price, testAgentId);
    return res.lastInsertRowid;
  }

  async function createDelivery(custId, prodId, name, cat, variant, vol, qty, dateStr, status = 'PENDING') {
    const res = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, delivery_boy_id, delivery_date, product_id,
        product_name_snapshot, category_snapshot, variant_snapshot, unit_volume_litres_snapshot,
        quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount,
        status, agent_id, created_at, updated_at
      ) VALUES (
        ?, NULL, ?, ?,
        ?, ?, ?, ?,
        ?, 30, ?, 0, ?,
        ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(custId, dateStr, prodId, name, cat, variant, vol, qty, qty * 30, qty * 30, status, testAgentId);
    return res.lastInsertRowid;
  }

  try {
    await cleanup();

    const p500 = await createMilkProd('Test Milk 500ml', '500 ml', 0.5, 25);
    const p1000 = await createMilkProd('Test Milk 1L', '1 Litre', 1.0, 50);
    const p1500 = await createMilkProd('Test Milk 1.5L', '1.5 Litre', 1.5, 75);
    const p2000 = await createMilkProd('Test Milk 2L', '2 Litre', 2.0, 100);
    const p2500 = await createMilkProd('Test Milk 2.5L', '2.5 Litre', 2.5, 125);
    const p3000 = await createMilkProd('Test Milk 3L', '3 Litre', 3.0, 150);
    const pCurd = await createCurdProd('Test Curd 500g', '500 g', 0.5, 33);

    const custRes = await db.prepare(`
      INSERT INTO customers (name, phone, address, customer_category, billing_type, coupon_balance, status, agent_id, created_at, updated_at)
      VALUES ('Accuracy Test Customer', '9999900996', 'Block A', 'HOUSE', 'COUPON', 0, 'ACTIVE', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId);
    const custId = custRes.lastInsertRowid;

    // Issue 50-coupon Milk book (universal / milk) and 20-coupon Curd book
    const milkBook = await issueCouponBook({
      customerId: custId,
      bookNumber: 'ACC-MILK-50',
      totalCoupons: 50,
      pricePaid: 1325,
      issueDate: '2026-12-01',
      agentId: testAgentId
    });
    assert.strictEqual(milkBook.book.remaining_coupons, 50, 'Case 11: Newly issued milk book must retain full 50 coupons');

    // Also test non-PENDING delivery never deducts
    const dPending = await createDelivery(custId, p1000, 'Test Milk 1L', 'Milk', '1 Litre', 1.0, 1, '2026-12-01', 'PENDING');
    const pendingRes = await syncCouponsForDelivery(dPending);
    assert.strictEqual(pendingRes.deducted, 0, 'PENDING delivery must deduct 0 coupons');

    // Cases 1-4 (+ 2.5L & 3L general rule)
    const d500 = await createDelivery(custId, p500, 'Test Milk 500ml', 'Milk', '500 ml', 0.5, 1, '2026-12-02', 'DELIVERED');
    const r500 = await syncCouponsForDelivery(d500);
    assert.strictEqual(r500.deducted, 1, 'Case 1: 500 ml must deduct 1 coupon');

    const d1L = await createDelivery(custId, p1000, 'Test Milk 1L', 'Milk', '1 Litre', 1.0, 1, '2026-12-03', 'DELIVERED');
    const r1L = await syncCouponsForDelivery(d1L);
    assert.strictEqual(r1L.deducted, 2, 'Case 2: 1 Litre must deduct 2 coupons');

    const d15L = await createDelivery(custId, p1500, 'Test Milk 1.5L', 'Milk', '1.5 Litre', 1.5, 1, '2026-12-04', 'DELIVERED');
    const r15L = await syncCouponsForDelivery(d15L);
    assert.strictEqual(r15L.deducted, 3, 'Case 3: 1.5 Litres must deduct 3 coupons');

    const d2L = await createDelivery(custId, p2000, 'Test Milk 2L', 'Milk', '2 Litre', 2.0, 1, '2026-12-05', 'DELIVERED');
    const r2L = await syncCouponsForDelivery(d2L);
    assert.strictEqual(r2L.deducted, 4, 'Case 4: 2 Litres must deduct 4 coupons');

    assert.strictEqual(calculateCouponsForDelivery({ quantity: 1, product_name_snapshot: 'Milk', variant_snapshot: '2.5 Litre' }), 5, '2.5L = 5 coupons');
    assert.strictEqual(calculateCouponsForDelivery({ quantity: 1, product_name_snapshot: 'Milk', variant_snapshot: '3 Litre' }), 6, '3L = 6 coupons');

    let cust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(cust.coupon_balance, 50 - (1 + 2 + 3 + 4), 'Balance after 1+2+3+4 deductions must be 40');
    console.log('  ✓ Cases 1-4 (+ 2.5L=5, 3L=6, PENDING=0) passed');

    // Cases 5 & 6: Mistakenly delivered 1L order reverted, and reverting twice does not double-restore
    await db.prepare("UPDATE deliveries SET status = 'PENDING' WHERE id = ?").run(d1L);
    const rev1 = await syncCouponsForDelivery(d1L, { reason: 'Delivery boy reverted 1L', actorName: 'DBoy Test' });
    assert.strictEqual(rev1.restored, 2, 'Case 5: Reverting 1L delivery must restore 2 coupons');

    const rev2 = await revertCouponsForDelivery(d1L);
    assert.strictEqual(rev2.restored, 0, 'Case 6: Reverting same delivery twice must restore 0');
    cust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(cust.coupon_balance, 42, 'Balance after reverting 1L (40 -> 42) must remain 42');
    console.log('  ✓ Cases 5-6 (1L revert restores +2; double revert restores 0) passed');

    // Case 7: Re-marking a reverted delivery DELIVERED deducts again exactly once
    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(d1L);
    const reDel = await syncCouponsForDelivery(d1L, { reason: 'Re-marked DELIVERED', actorName: 'DBoy Test' });
    assert.strictEqual(reDel.deducted, 2, 'Case 7: Re-marking DELIVERED deducts 2 again');
    cust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(cust.coupon_balance, 40, 'Balance after re-deliver must be 40');
    console.log('  ✓ Case 7 (Re-marking DELIVERED deducts exactly once) passed');

    // Case 8: Delivery without any deduction receives 0 restoration when reverted/skipped
    const dNeverDeducted = await createDelivery(custId, p1000, 'Test Milk 1L', 'Milk', '1 Litre', 1.0, 1, '2026-12-06', 'SKIPPED');
    const neverRev = await syncCouponsForDelivery(dNeverDeducted);
    assert.strictEqual(neverRev.restored, 0, 'Case 8: Never-deducted delivery must restore 0');
    cust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(cust.coupon_balance, 40);
    console.log('  ✓ Case 8 (No false restoration when never deducted) passed');

    // Case 9: Milk delivery never consumes Curd coupons (dedicated customer with ONLY Curd book + Curd customer isolation)
    const curdCustRes = await db.prepare(`
      INSERT INTO customers (name, phone, address, customer_category, billing_type, coupon_balance, status, agent_id, created_at, updated_at)
      VALUES ('Curd Isolation Tester', '9999900995', 'Block B', 'HOUSE', 'COUPON', 0, 'ACTIVE', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId);
    const curdCustId = curdCustRes.lastInsertRowid;

    const curdBook = await issueCouponBook({
      customerId: curdCustId,
      productId: pCurd,
      bookNumber: 'ACC-CURD-20',
      totalCoupons: 20,
      pricePaid: 660,
      issueDate: '2026-12-01',
      agentId: testAgentId
    });
    assert.strictEqual(curdBook.book.remaining_coupons, 20);

    const dMilkOnlyOnCurdCust = await createDelivery(curdCustId, p500, 'Test Milk 500ml', 'Milk', '500 ml', 0.5, 2, '2026-12-07', 'DELIVERED');
    const milkOnCurdRes = await syncCouponsForDelivery(dMilkOnlyOnCurdCust);
    assert.strictEqual(milkOnCurdRes.deducted, 0, 'Case 9: Milk delivery must NOT consume Curd coupon book');
    const curdBookAfter = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE id = ?').get(curdBook.book.id);
    assert.strictEqual(curdBookAfter.remaining_coupons, 20, 'Curd book must remain untouched at 20');
    console.log('  ✓ Case 9 (Milk never consumes Curd coupons) passed');

    // Case 10: Concurrent delivery updates (double mark DELIVERED, double revert, and simultaneous qty change + status DELIVERED)
    const dConc = await createDelivery(custId, p1000, 'Test Milk 1L', 'Milk', '1 Litre', 1.0, 2, '2026-12-08', 'PENDING');
    await Promise.all([
      withCustomerCouponTxLock(custId, async () => {
        await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(dConc);
        return syncCouponsForDelivery(dConc);
      }),
      withCustomerCouponTxLock(custId, async () => {
        await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(dConc);
        return syncCouponsForDelivery(dConc);
      }),
      withCustomerCouponTxLock(custId, async () => {
        await db.prepare('UPDATE deliveries SET quantity = 1 WHERE id = ?').run(dConc);
        return syncCouponsForDelivery(dConc);
      })
    ]);

    const concTxs = await db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN transaction_type = 'DELIVERY_USAGE' THEN ABS(change_amount) WHEN transaction_type = 'DELIVERY_REVERTED' THEN -ABS(change_amount) ELSE 0 END), 0) AS net
      FROM coupon_transactions WHERE delivery_id = ?
    `).get(dConc);
    assert.strictEqual(concTxs.net, 2, 'Case 10a: Concurrent DELIVERED + qty=1 must settle cleanly at exactly 2 coupons');

    await Promise.all([
      revertCouponsForDelivery(dConc),
      revertCouponsForDelivery(dConc),
      revertCouponsForDelivery(dConc)
    ]);
    const concRevTxs = await db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN transaction_type = 'DELIVERY_USAGE' THEN ABS(change_amount) WHEN transaction_type = 'DELIVERY_REVERTED' THEN -ABS(change_amount) ELSE 0 END), 0) AS net
      FROM coupon_transactions WHERE delivery_id = ?
    `).get(dConc);
    assert.strictEqual(concRevTxs.net, 0, 'Case 10b: Concurrent triple revert must settle cleanly at net 0');
    cust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(custId);
    assert.strictEqual(cust.coupon_balance, 40, 'Customer balance after concurrent deliver+qty+triple-revert must return to 40');
    console.log('  ✓ Case 10 (Concurrent updates & triple revert race protection) passed');

    // Verify enriched audit metadata recorded in coupon_transactions
    const latestTx = await db.prepare('SELECT notes FROM coupon_transactions WHERE delivery_id = ? ORDER BY id DESC LIMIT 1').get(dConc);
    assert(latestTx && latestTx.notes.includes('[RESTORATION]'), 'Ledger entry must include RESTORATION audit details');
    console.log('  ✓ Case 11 & Ledger metadata audit passed');

    console.log('\n================================================================');
    console.log(' ALL 11 MANDATORY COUPON ACCURACY & REVERSAL TESTS PASSED! ✓');
    console.log('================================================================\n');
  } finally {
    await cleanup();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  });
