process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const db = require('../config/db');
const {
  issueCouponBook,
  syncCouponsForDelivery,
  annotateArchivedCouponBooks,
  getCouponMonthEndSummary,
  getCustomerPendingUnrecoveredInfo,
  adjustCouponBalance
} = require('../services/couponService');

async function runTests() {
  console.log('\n================================================================');
  console.log(' NANDINI MILK PARLOUR — COUPON ARCHIVAL & CARRYOVER/PENDING TESTS ');
  console.log('================================================================\n');

  const testAgentId = 997;
  let custId = null;
  let prodId = null;

  async function cleanup() {
    await db.prepare('DELETE FROM coupon_transactions WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM coupon_books WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM customer_ledger WHERE customer_id IN (SELECT id FROM customers WHERE agent_id = ?)').run(testAgentId);
    await db.prepare('DELETE FROM payments WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM deliveries WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM customers WHERE agent_id = ?').run(testAgentId);
    await db.prepare('DELETE FROM products WHERE agent_id = ?').run(testAgentId);
  }

  try {
    await cleanup();

    const prodRes = await db.prepare(`
      INSERT INTO products (name, category, variant_label, unit_volume_litres, selling_price, is_coupon_eligible, agent_id, created_at, updated_at)
      VALUES ('Test Toned Milk 500ml', 'Milk', '500 ml', 0.5, 25, 1, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId);
    prodId = prodRes.lastInsertRowid;

    const custRes = await db.prepare(`
      INSERT INTO customers (name, phone, address, customer_category, billing_type, coupon_balance, status, agent_id, created_at, updated_at)
      VALUES ('Coupon Carryover Tester', '9999900997', 'Test Apt', 'HOUSE', 'COUPON', 0, 'ACTIVE', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId);
    custId = custRes.lastInsertRowid;

    // 1. Issue first small book of 2 coupons and exhaust it completely via deliveries + leave pending unrecovered deliveries
    console.log('[TEST 1] Exhaust Book #1 (2 coupons) and accumulate pending/unrecovered deliveries');
    const b1 = await issueCouponBook({
      customerId: custId,
      productId: prodId,
      bookNumber: 'TEST-OLD-001',
      totalCoupons: 2,
      pricePaid: 53,
      issueDate: '2026-12-01',
      agentId: testAgentId
    });
    assert.strictEqual(b1.newCouponBalance, 2);

    // Day 1: 2 packets (consumes all 2 coupons -> Book #1 becomes EXHAUSTED)
    const d1 = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, delivery_date, product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount,
        status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-12-02', 'Test Toned Milk 500ml', 'Milk', '500 ml', 0.5, 2, 25, 50, 0, 50, 'DELIVERED', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(custId, prodId, testAgentId);
    await syncCouponsForDelivery(d1.lastInsertRowid);

    // Day 2 & Day 3: 3 packets delivered while exhausted (0 deducted so far -> 3 pending coupons)
    const d2 = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, delivery_date, product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount,
        status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-12-03', 'Test Toned Milk 500ml', 'Milk', '500 ml', 0.5, 2, 25, 50, 0, 50, 'DELIVERED', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(custId, prodId, testAgentId);
    const d3 = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, delivery_date, product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount,
        status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-12-04', 'Test Toned Milk 500ml', 'Milk', '500 ml', 0.5, 1, 25, 25, 0, 25, 'DELIVERED', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(custId, prodId, testAgentId);
    await syncCouponsForDelivery(d2.lastInsertRowid);
    await syncCouponsForDelivery(d3.lastInsertRowid);

    const pendingBefore = await getCustomerPendingUnrecoveredInfo(custId);
    assert.strictEqual(pendingBefore.pendingCouponsCount, 3, 'Expected 3 pending coupons before renewal');

    const summaryBefore = await getCouponMonthEndSummary(testAgentId, '2026-12');
    const rowBefore = summaryBefore.report.find((r) => r.customerId === custId);
    assert.strictEqual(rowBefore.status, 'EXHAUSTED', 'Customer should be EXHAUSTED before adding new book');
    assert.strictEqual(rowBefore.pendingCoupons, 3, 'Summary must expose 3 pendingCoupons');
    console.log('  ✓ Passed: Customer EXHAUSTED with 3 pending unrecovered coupons');

    // 2. Credit 5 leftover manual balance coupons, then issue a 30-coupon book on 2026-12-10
    console.log('[TEST 2a] Add new 30-coupon book by default -> keeps all 30 coupons + 5 leftover = 35');
    await adjustCouponBalance({ customerId: custId, changeAmount: 5, reason: 'Leftover physical carryover', agentId: testAgentId });

    const b2 = await issueCouponBook({
      customerId: custId,
      productId: prodId,
      bookNumber: 'TEST-NEW-002',
      totalCoupons: 30,
      pricePaid: 795,
      issueDate: '2026-12-10',
      agentId: testAgentId
    });

    assert.strictEqual(b2.recoveredCoupons, 0, 'Default issueCouponBook must NOT auto-deduct pending deliveries');
    assert.strictEqual(b2.book.remaining_coupons, 30, 'New book remaining must equal added totalCoupons (30)');
    assert.strictEqual(b2.previousLeftoverCoupons, 5, 'Should report +5 previous leftover coupons');
    assert.strictEqual(b2.newCouponBalance, 35, 'Total balance must be +5 leftover + 30 new = 35');

    console.log('[TEST 2b] Explicit recoverPending=true deducts -3 post-onboarding pending, keeps +5 leftover -> 32');
    const b2Recovered = await require('../services/couponService').recoverCustomerUnrecoveredDeliveries(custId, {
      preserveUnbookedCarryover: 5
    });
    assert.strictEqual(b2Recovered.recoveredCouponsCount, 3, 'Explicit recovery deducts 3 post-onboarding pending coupons');
    const b2RowAfter = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE id = ?').get(b2.book.id);
    assert.strictEqual(b2RowAfter.remaining_coupons, 27, 'Book 2 remaining after explicit recovery must be 30 - 3 = 27');
    assert.strictEqual(b2Recovered.remainingCouponBalance, 32, 'Total balance must be +5 leftover + 27 = 32');

    const summaryAfter = await getCouponMonthEndSummary(testAgentId, '2026-12');
    const rowAfter = summaryAfter.report.find((r) => r.customerId === custId);
    assert.strictEqual(rowAfter.status, 'ACTIVE', 'Customer must immediately leave EXHAUSTED status');
    assert.strictEqual(rowAfter.pendingCoupons, 0, 'Pending coupons must drop to 0 after recovery');
    console.log('  ✓ Passed: Default preserves full 30 added; explicit recovery deducts -3 post-onboarding only');

    // 3. Verify 7-day archive rule on old exhausted book TEST-OLD-001
    console.log('[TEST 3] Verify exhausted book archives 7 days after newer book issue_date');
    const rawBooks = await db.prepare('SELECT * FROM coupon_books WHERE customer_id = ? ORDER BY id DESC').all(custId);

    // 6 days after 2026-12-10 -> 2026-12-16: NOT archived yet
    const at6Days = annotateArchivedCouponBooks(rawBooks, '2026-12-16');
    const oldAt6 = at6Days.find((b) => b.book_number === 'TEST-OLD-001');
    const newAt6 = at6Days.find((b) => b.book_number === 'TEST-NEW-002');
    assert.strictEqual(oldAt6.is_archived, false, 'Old exhausted book stays visible for first 6 days');
    assert.strictEqual(newAt6.is_archived, false);

    // 7 days after 2026-12-10 -> 2026-12-17: Archived automatically!
    const at7Days = annotateArchivedCouponBooks(rawBooks, '2026-12-17');
    const oldAt7 = at7Days.find((b) => b.book_number === 'TEST-OLD-001');
    const newAt7 = at7Days.find((b) => b.book_number === 'TEST-NEW-002');
    assert.strictEqual(oldAt7.is_archived, true, 'Old exhausted book must archive after 7 days of renewal');
    assert.strictEqual(newAt7.is_archived, false, 'Active renewal book must remain unarchived');
    console.log('  ✓ Passed: Archived automatically on day 7 (visible days 0..6, archived day >=7)');

    // 4. Verify historical pre-onboarding deliveries (before first book issue_date) & Curd isolation
    console.log('[TEST 4] Pre-onboarding deliveries never drain new Milk or Curd books');
    const curdProdRes = await db.prepare(`
      INSERT INTO products (name, category, variant_label, unit_volume_litres, selling_price, is_coupon_eligible, agent_id, created_at, updated_at)
      VALUES ('Test Curd 500g', 'Curd', '500 g', 0.5, 33, 1, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId);
    const freshCustRes = await db.prepare(`
      INSERT INTO customers (name, phone, address, customer_category, billing_type, coupon_balance, status, agent_id, created_at, updated_at)
      VALUES ('Fresh Onboarding Tester', '9999900998', 'Test Apt 2', 'HOUSE', 'COUPON', 0, 'ACTIVE', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testAgentId);
    const freshCustId = freshCustRes.lastInsertRowid;

    // Pre-book historical milk delivery from last month
    await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, delivery_date, product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount,
        status, agent_id, created_at, updated_at
      ) VALUES (?, ?, '2026-11-15', 'Test Toned Milk 500ml', 'Milk', '500 ml', 0.5, 4, 25, 100, 0, 100, 'DELIVERED', ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(freshCustId, prodId, testAgentId);

    const curdBook = await issueCouponBook({
      customerId: freshCustId,
      productId: curdProdRes.lastInsertRowid,
      bookNumber: 'TEST-CURD-001',
      totalCoupons: 50,
      pricePaid: 1650,
      issueDate: '2026-12-25',
      agentId: testAgentId
    });
    const milkBook = await issueCouponBook({
      customerId: freshCustId,
      productId: prodId,
      bookNumber: 'TEST-MILK-001',
      totalCoupons: 100,
      pricePaid: 2650,
      issueDate: '2026-12-25',
      agentId: testAgentId
    });

    assert.strictEqual(curdBook.book.remaining_coupons, 50, 'Curd book must retain exact 50 coupons');
    assert.strictEqual(milkBook.book.remaining_coupons, 100, 'Milk book must retain exact 100 coupons');
    assert.strictEqual(milkBook.newCouponBalance, 150, 'Customer balance must be 50 + 100 = 150');

    // Even explicit recovery must not reach before first issue_date (2026-12-25) or leak Milk into Curd book
    const explicitRec = await require('../services/couponService').recoverCustomerUnrecoveredDeliveries(freshCustId);
    assert.strictEqual(explicitRec.recoveredCouponsCount, 0, 'Pre-onboarding 2026-11-15 delivery must NOT be deducted');
    const curdRow = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE id = ?').get(curdBook.book.id);
    const milkRow = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE id = ?').get(milkBook.book.id);
    assert.strictEqual(curdRow.remaining_coupons, 50);
    assert.strictEqual(milkRow.remaining_coupons, 100);
    console.log('  ✓ Passed: Both Curd (50) and Milk (100) retained full coupons; pre-issue deliveries untouched');

    console.log('\n================================================================');
    console.log(' ALL COUPON ARCHIVAL & CARRYOVER/PENDING TESTS PASSED! ✓');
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
