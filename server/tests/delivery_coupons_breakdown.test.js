const db = require('../config/db');
const { issueCouponBook, syncCouponsForDelivery } = require('../services/couponService');

async function runDeliveryCouponsBreakdownTest() {
  console.log('================================================================');
  console.log(' NANDINI MILK PARLOUR — DELIVERY COUPONS BREAKDOWN TEST SUITE  ');
  console.log('================================================================\n');

  let testCustId = null;
  let milkProdId = null;
  let curdProdId = null;
  let milkDelId = null;
  let curdDelId = null;

  try {
    // Setup test customer
    const custRes = await db.prepare(`
      INSERT INTO customers (
        name, phone, address, customer_category, billing_type,
        coupon_balance, advance_balance, pending_balance, agent_id, status, created_at, updated_at
      ) VALUES (
        'Coupon Breakdown Test Customer', '9999888877', 'Flat 101, Test Apartments', 'HOUSE', 'COUPON',
        0, 0, 0, 1, 'ACTIVE', datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run();
    testCustId = custRes.lastInsertRowid;

    // Find or create a Milk product and a Curd product
    let milkProd = await db.prepare("SELECT * FROM products WHERE (category = 'Milk' OR category = 'MILK') LIMIT 1").get();
    if (!milkProd) {
      const pRes = await db.prepare(`
        INSERT INTO products (name, category, variant_label, selling_price, unit_volume_litres, is_coupon_eligible, is_active, agent_id)
        VALUES ('Test Shubham Milk', 'Milk', '500 ml', 32, 0.5, 1, 1, 1)
      `).run();
      milkProd = await db.prepare('SELECT * FROM products WHERE id = ?').get(pRes.lastInsertRowid);
    }
    milkProdId = milkProd.id;

    let curdProd = await db.prepare("SELECT * FROM products WHERE (category = 'Curd' OR category = 'CURD' OR name LIKE '%curd%') AND is_coupon_eligible = 1 LIMIT 1").get();
    if (!curdProd) {
      const pRes = await db.prepare(`
        INSERT INTO products (name, category, variant_label, selling_price, unit_volume_litres, is_coupon_eligible, is_active, agent_id, created_at, updated_at)
        VALUES ('Test Coupon Curd Pkt', 'Curd', '500 g', 35, 0.5, 1, 1, 1, datetime('now'), datetime('now'))
      `).run();
      curdProd = await db.prepare('SELECT * FROM products WHERE id = ?').get(pRes.lastInsertRowid);
    }
    curdProdId = curdProd.id;

    console.log('[TEST 1] Issue separate coupon books for Milk (20 coupons) and Curd (5 coupons)');
    await issueCouponBook({
      customerId: testCustId,
      productId: milkProdId,
      bookNumber: `BK-TEST-MILK-${Date.now()}`,
      totalCoupons: 20,
      pricePaid: 500,
      paymentMethod: 'CASH'
    });

    await issueCouponBook({
      customerId: testCustId,
      productId: curdProdId,
      bookNumber: `BK-TEST-CURD-${Date.now()}`,
      totalCoupons: 5,
      pricePaid: 175,
      paymentMethod: 'CASH'
    });

    const custAfterBooks = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(testCustId);
    console.log(`  ✓ Total coupons balance: ${custAfterBooks.coupon_balance} (Expected 25)`);
    if (custAfterBooks.coupon_balance !== 25) {
      throw new Error(`Expected total coupons 25, got ${custAfterBooks.coupon_balance}`);
    }

    console.log('\n[TEST 2] Create daily deliveries for Milk and Curd on today');
    const todayStr = new Date().toISOString().slice(0, 10);
    const mDelRes = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount,
        delivery_charge_snapshot, total_amount, status, delivery_date, agent_id, created_at, updated_at
      ) VALUES (
        ?, ?, ?, 'Milk', '500 ml',
        0.5, 1, ?, ?,
        0, ?, 'PENDING', ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, milkProdId, milkProd.name, milkProd.selling_price, milkProd.selling_price, milkProd.selling_price, todayStr);
    milkDelId = mDelRes.lastInsertRowid;

    const cDelRes = await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, product_name_snapshot, category_snapshot, variant_snapshot,
        unit_volume_litres_snapshot, quantity, unit_price_snapshot, total_product_amount,
        delivery_charge_snapshot, total_amount, status, delivery_date, agent_id, created_at, updated_at
      ) VALUES (
        ?, ?, ?, 'Curd', '500 g',
        0.5, 1, ?, ?,
        0, ?, 'PENDING', ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(testCustId, curdProdId, curdProd.name, curdProd.selling_price, curdProd.selling_price, curdProd.selling_price, todayStr);
    curdDelId = cDelRes.lastInsertRowid;

    console.log('  ✓ Created test deliveries for Milk (id=' + milkDelId + ') and Curd (id=' + curdDelId + ')');

    console.log('\n[TEST 3] Verify Coupon Breakdown by Category and Product');
    const activeBooks = await db.prepare(`
      SELECT cb.id, cb.customer_id, cb.product_id, cb.remaining_coupons, cb.total_coupons,
             p.name as product_name, p.variant_label as product_variant,
             COALESCE(p.category, 'Milk') as product_category
      FROM coupon_books cb
      LEFT JOIN products p ON cb.product_id = p.id
      WHERE cb.customer_id = ? AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
    `).all(testCustId);

    const breakdown = {
      total: 0,
      by_category: { Milk: 0, Curd: 0 },
      by_product: {}
    };
    for (const b of activeBooks) {
      const rem = parseInt(b.remaining_coupons, 10) || 0;
      breakdown.total += rem;
      const isCurd = (b.product_category || '').toLowerCase().includes('curd') || (b.product_name || '').toLowerCase().includes('curd');
      const cat = isCurd ? 'Curd' : 'Milk';
      breakdown.by_category[cat] = (breakdown.by_category[cat] || 0) + rem;
      if (b.product_id) breakdown.by_product[b.product_id] = (breakdown.by_product[b.product_id] || 0) + rem;
    }

    console.log('  Breakdown:', JSON.stringify(breakdown));
    if (breakdown.by_category.Milk !== 20 || breakdown.by_category.Curd !== 5) {
      throw new Error(`Breakdown mismatch! Milk: ${breakdown.by_category.Milk}, Curd: ${breakdown.by_category.Curd}`);
    }
    console.log('  ✓ Milk coupons remaining: 20');
    console.log('  ✓ Curd coupons remaining: 5');

    console.log('\n[TEST 4] Deliver 1 Milk packet -> Verify Milk coupon deducted (20 -> 19) while Curd remains 5');
    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(milkDelId);
    await syncCouponsForDelivery(milkDelId);

    const milkBook = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE customer_id = ? AND product_id = ?').get(testCustId, milkProdId);
    const curdBook = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE customer_id = ? AND product_id = ?').get(testCustId, curdProdId);
    console.log(`  Milk Book remaining: ${milkBook.remaining_coupons} (Expected 19)`);
    console.log(`  Curd Book remaining: ${curdBook.remaining_coupons} (Expected 5)`);
    if (milkBook.remaining_coupons !== 19 || curdBook.remaining_coupons !== 5) {
      throw new Error('Deduction cross-contamination detected!');
    }
    console.log('  ✓ Milk coupons deducted independently without touching Curd coupons!');

    console.log('\n[TEST 5] Deliver 1 Curd packet -> Verify Curd coupon deducted (5 -> 4) while Milk remains 19');
    await db.prepare("UPDATE deliveries SET status = 'DELIVERED' WHERE id = ?").run(curdDelId);
    await syncCouponsForDelivery(curdDelId);

    const milkBook2 = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE customer_id = ? AND product_id = ?').get(testCustId, milkProdId);
    const curdBook2 = await db.prepare('SELECT remaining_coupons FROM coupon_books WHERE customer_id = ? AND product_id = ?').get(testCustId, curdProdId);
    console.log(`  Milk Book remaining: ${milkBook2.remaining_coupons} (Expected 19)`);
    console.log(`  Curd Book remaining: ${curdBook2.remaining_coupons} (Expected 4)`);
    if (milkBook2.remaining_coupons !== 19 || curdBook2.remaining_coupons !== 4) {
      throw new Error('Deduction cross-contamination detected on Curd!');
    }
    console.log('  ✓ Curd coupons deducted independently without touching Milk coupons!');

    console.log('\n================================================================');
    console.log(' ALL DELIVERY COUPON BREAKDOWN TESTS PASSED! ✓                 ');
    console.log('================================================================\n');
  } finally {
    // Cleanup
    if (milkDelId) await db.prepare('DELETE FROM deliveries WHERE id = ?').run(milkDelId);
    if (curdDelId) await db.prepare('DELETE FROM deliveries WHERE id = ?').run(curdDelId);
    if (testCustId) {
      try { await db.prepare('DELETE FROM customer_ledger WHERE customer_id = ?').run(testCustId); } catch(e){}
      try { await db.prepare('DELETE FROM payments WHERE customer_id = ?').run(testCustId); } catch(e){}
      try { await db.prepare('DELETE FROM coupon_transactions WHERE customer_id = ?').run(testCustId); } catch(e){}
      try { await db.prepare('DELETE FROM coupon_books WHERE customer_id = ?').run(testCustId); } catch(e){}
      try { await db.prepare('DELETE FROM audit_logs WHERE customer_id = ?').run(testCustId); } catch(e){}
      try { await db.prepare('DELETE FROM customers WHERE id = ?').run(testCustId); } catch(e){}
    }
  }
}

runDeliveryCouponsBreakdownTest().catch((err) => {
  console.error('Test failed with error:', err);
  process.exit(1);
});
