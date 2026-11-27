const assert = require('assert');
const db = require('../config/db');

console.log('================================================================');
console.log(' NANDINI MILK PARLOUR — PRODUCT DAIRY RETAIL PRICE & PROFIT TEST');
console.log('================================================================\n');

(async () => {
  let createdProductId = null;
  try {
    // 1. Create a new product with retail price from dairy (purchase_price) and selling price
    const dairyRetailPrice = 25.65;
    const sellingPrice = 27.00;
    const expectedProfit = Number((sellingPrice - dairyRetailPrice).toFixed(2));
    const expectedMargin = Number((((sellingPrice - dairyRetailPrice) / sellingPrice) * 100).toFixed(2));

    const insertRes = await db.prepare(`
      INSERT INTO products (
        name, category, variant_label, unit_volume_litres, purchase_price, selling_price,
        delivery_charge_type, fixed_delivery_charge, is_coupon_eligible, is_delivery_available, is_active,
        agent_id, created_at, updated_at
      ) VALUES (
        'Test Shubham Dairy Price', 'Milk', '500 ml', 0.5, ?, ?,
        'MILK_RULE', 0, 1, 1, 1,
        1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run(dairyRetailPrice, sellingPrice);

    createdProductId = insertRes.lastInsertRowid;
    console.log(`[PASS] Created product with ID: ${createdProductId}`);

    // 2. Fetch and assert product columns and profit calculation
    const prod = await db.prepare('SELECT * FROM products WHERE id = ?').get(createdProductId);
    assert.strictEqual(Number(prod.purchase_price), dairyRetailPrice, 'Purchase price matches');
    assert.strictEqual(Number(prod.selling_price), sellingPrice, 'Selling price matches');

    const profit = Number((prod.selling_price - prod.purchase_price).toFixed(2));
    const margin = Number((((prod.selling_price - prod.purchase_price) / prod.selling_price) * 100).toFixed(2));
    assert.strictEqual(profit, expectedProfit, `Profit is ₹${expectedProfit}`);
    assert.strictEqual(margin, expectedMargin, `Margin is ${expectedMargin}%`);
    console.log(`[PASS] Price verification: Dairy Cost=₹${prod.purchase_price}, Selling=₹${prod.selling_price}, Profit=₹${profit}, Margin=${margin}%`);

    // 3. Update retail price from dairy
    const newDairyPrice = 25.00;
    await db.prepare(`
      UPDATE products
      SET purchase_price = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(newDairyPrice, createdProductId);

    const updatedProd = await db.prepare('SELECT * FROM products WHERE id = ?').get(createdProductId);
    assert.strictEqual(Number(updatedProd.purchase_price), 25.00, 'Updated purchase price matches');
    const newProfit = Number((updatedProd.selling_price - updatedProd.purchase_price).toFixed(2));
    assert.strictEqual(newProfit, 2.00, 'New profit is ₹2.00');
    console.log(`[PASS] Updated Dairy Retail Price to ₹${newDairyPrice}. New Profit: ₹${newProfit}`);

    // 4. Test product without purchase_price defaults to 0
    const defaultRes = await db.prepare(`
      INSERT INTO products (
        name, category, variant_label, unit_volume_litres, selling_price,
        delivery_charge_type, fixed_delivery_charge, is_coupon_eligible, is_delivery_available, is_active,
        agent_id, created_at, updated_at
      ) VALUES (
        'Test Default Price Prod', 'Sweets', '250 g', 0, 120.00,
        'NONE', 0, 0, 1, 1,
        1, datetime('now', 'localtime'), datetime('now', 'localtime')
      )
    `).run();
    const defaultProd = await db.prepare('SELECT * FROM products WHERE id = ?').get(defaultRes.lastInsertRowid);
    assert.strictEqual(Number(defaultProd.purchase_price || 0), 0, 'Default purchase_price is 0');
    console.log(`[PASS] Default purchase_price is 0 for products where not configured.`);
    await db.prepare('DELETE FROM products WHERE id = ?').run(defaultRes.lastInsertRowid);

    console.log('\n>>> ALL PRODUCT DAIRY RETAIL PRICE TESTS PASSED SUCCESSFULLY! <<<\n');
  } catch (err) {
    console.error('Test failed:', err);
    process.exit(1);
  } finally {
    if (createdProductId) {
      await db.prepare('DELETE FROM products WHERE id = ?').run(createdProductId);
    }
  }
})();
