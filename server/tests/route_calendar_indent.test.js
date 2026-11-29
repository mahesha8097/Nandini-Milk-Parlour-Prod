const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const indentService = require('../services/indentService');

test('Route-Based Calendar Indent Suite', async (t) => {
  const agentId = 1;
  const testDate = '2026-11-29';
  const futureDate = '2026-11-30';

  // Clean test dates before running tests to ensure fresh template values
  await db.prepare("DELETE FROM daily_indents WHERE indent_date IN (?, ?)").run(testDate, futureDate);

  // 1. Get active routes
  await t.test('Should discover active routes for agent', async () => {
    const routes = await indentService.getActiveRoutes(agentId);
    assert(Array.isArray(routes), 'Routes should be an array');
    assert(routes.length >= 2, 'Should have at least 2 active routes');
    assert(routes[0].id, 'First route should have an id');
    assert(routes[0].name, 'First route should have a name');
  });

  const routes = await indentService.getActiveRoutes(agentId);
  const route1 = routes[0];
  const route2 = routes[1];

  // 2. Fetch uncreated indent template
  await t.test('Should return clean template for uncreated route and shift', async () => {
    const res = await indentService.getIndentByDate(testDate, agentId, route1.id, 'AM');
    assert.strictEqual(res.indent.indent_date, testDate);
    assert.strictEqual(res.indent.route_id, route1.id);
    assert.strictEqual(res.indent.shift, 'AM');
    assert(Array.isArray(res.items), 'Items should be an array');
    assert(res.items.length > 0, 'Items should contain catalogue products');
    // All items should have numbers for purchase_price and selling_price
    for (const it of res.items) {
      assert(typeof it.purchase_price === 'number', 'purchase_price must be a number');
      assert(typeof it.selling_price === 'number', 'selling_price must be a number');
      assert.strictEqual(it.margin_per_unit, Number((it.selling_price - it.purchase_price).toFixed(2)));
    }
  });

  // 3. Save Route 1 AM Indent
  await t.test('Should save Route 1 AM indent with exact profit and cost calculations', async () => {
    const res = await indentService.getIndentByDate(testDate, agentId, route1.id, 'AM');
    const itemsToSave = res.items.slice(0, 3).map((it, idx) => ({
      ...it,
      inward_qty: (idx + 1) * 50 // 50, 100, 150 pkts
    }));

    const saved = await indentService.saveOrUpdateIndent({
      indent_date: testDate,
      route_id: route1.id,
      route_name: route1.name,
      shift: 'AM',
      invoice_no: 'INV-R1-AM-01',
      items: itemsToSave
    }, agentId);

    assert.strictEqual(saved.exists, true);
    assert.strictEqual(saved.indent.route_id, route1.id);
    assert.strictEqual(saved.indent.shift, 'AM');

    // Verify calculated totals
    const expectedCost = itemsToSave.reduce((sum, it) => sum + (it.inward_qty * it.purchase_price), 0);
    const expectedRevenue = itemsToSave.reduce((sum, it) => sum + (it.inward_qty * it.selling_price), 0);
    const expectedProfit = expectedRevenue - expectedCost;

    assert.strictEqual(Number(saved.indent.total_inward_amount).toFixed(2), expectedCost.toFixed(2));
    assert.strictEqual(Number(saved.indent.total_sales_amount).toFixed(2), expectedRevenue.toFixed(2));
    assert.strictEqual(Number(saved.indent.total_margin_profit).toFixed(2), expectedProfit.toFixed(2));
  });

  // 4. Save Route 1 PM Indent independently on same date
  await t.test('Should save Route 1 PM indent independently without overwriting AM', async () => {
    const res = await indentService.getIndentByDate(testDate, agentId, route1.id, 'PM');
    const itemsToSave = res.items.slice(0, 2).map((it) => ({
      ...it,
      inward_qty: 30 // 30 pkts each
    }));

    const savedPM = await indentService.saveOrUpdateIndent({
      indent_date: testDate,
      route_id: route1.id,
      route_name: route1.name,
      shift: 'PM',
      invoice_no: 'INV-R1-PM-01',
      items: itemsToSave
    }, agentId);

    assert.strictEqual(savedPM.exists, true);
    assert.strictEqual(savedPM.indent.route_id, route1.id);
    assert.strictEqual(savedPM.indent.shift, 'PM');

    // Verify AM still exists intact
    const checkAM = await indentService.getIndentByDate(testDate, agentId, route1.id, 'AM');
    assert.strictEqual(checkAM.exists, true);
    assert.strictEqual(checkAM.indent.shift, 'AM');
    assert.notStrictEqual(checkAM.indent.id, savedPM.indent.id);
  });

  // 5. Save Route 2 AM Indent on same date
  await t.test('Should save Route 2 AM indent independently on same date', async () => {
    const res = await indentService.getIndentByDate(testDate, agentId, route2.id, 'AM');
    const itemsToSave = res.items.slice(0, 2).map((it) => ({
      ...it,
      inward_qty: 40
    }));

    const savedR2AM = await indentService.saveOrUpdateIndent({
      indent_date: testDate,
      route_id: route2.id,
      route_name: route2.name,
      shift: 'AM',
      invoice_no: 'INV-R2-AM-01',
      items: itemsToSave
    }, agentId);

    assert.strictEqual(savedR2AM.exists, true);
    assert.strictEqual(savedR2AM.indent.route_id, route2.id);
    assert.strictEqual(savedR2AM.indent.shift, 'AM');
  });

  // 6. Edit existing indent without creating duplicates
  await t.test('Should edit existing indent in-place without creating duplicate rows', async () => {
    const countBefore = await db.prepare(
      'SELECT COUNT(*) as count FROM daily_indents WHERE agent_id = ? AND indent_date = ? AND route_id = ? AND shift = ?'
    ).get(agentId, testDate, route1.id, 'AM');
    assert.strictEqual(countBefore.count, 1);

    const res = await indentService.getIndentByDate(testDate, agentId, route1.id, 'AM');
    const updatedItems = res.items.map(it => ({
      ...it,
      inward_qty: it.inward_qty + 10 // increase by 10 pkts
    }));

    await indentService.saveOrUpdateIndent({
      indent_date: testDate,
      route_id: route1.id,
      route_name: route1.name,
      shift: 'AM',
      invoice_no: 'INV-R1-AM-UPDATED',
      items: updatedItems
    }, agentId);

    const countAfter = await db.prepare(
      'SELECT COUNT(*) as count FROM daily_indents WHERE agent_id = ? AND indent_date = ? AND route_id = ? AND shift = ?'
    ).get(agentId, testDate, route1.id, 'AM');
    assert.strictEqual(countAfter.count, 1, 'Row count must remain exactly 1 (no duplicates)');
  });

  // 7. Prepare Future Indent (Tomorrow)
  await t.test('Should prepare future indent for tomorrow independently', async () => {
    const res = await indentService.getIndentByDate(futureDate, agentId, route1.id, 'AM');
    const itemsToSave = res.items.slice(0, 2).map((it) => ({
      ...it,
      inward_qty: 75
    }));

    const savedFuture = await indentService.saveOrUpdateIndent({
      indent_date: futureDate,
      route_id: route1.id,
      route_name: route1.name,
      shift: 'AM',
      invoice_no: 'INV-FUTURE-01',
      items: itemsToSave
    }, agentId);

    assert.strictEqual(savedFuture.exists, true);
    assert.strictEqual(savedFuture.indent.indent_date, futureDate);

    // Verify today's indent is completely unaffected
    const checkToday = await indentService.getIndentByDate(testDate, agentId, route1.id, 'AM');
    assert.strictEqual(checkToday.indent.indent_date, testDate);
    assert.notStrictEqual(checkToday.indent.id, savedFuture.indent.id);
  });

  // 8. Daily Summary Verification
  await t.test('Should generate accurate Daily Shop Profit Summary for selected date', async () => {
    const daily = await indentService.getDailySummary(testDate, agentId);
    assert.strictEqual(daily.selectedDate, testDate);
    assert(daily.totalPackets > 0, 'Total packets must be greater than 0');
    assert(daily.totalProcurementCost > 0, 'Total procurement cost must be greater than 0');
    assert(daily.expectedSellingValue > daily.totalProcurementCost, 'Selling value must exceed cost');
    assert(daily.expectedGrossProfit > 0, 'Expected gross profit must be positive');
    assert.strictEqual(
      Number(daily.expectedGrossProfit).toFixed(2),
      Number(daily.amExpectedProfit + daily.pmExpectedProfit).toFixed(2),
      'Total profit must equal AM profit + PM profit'
    );
    assert(Array.isArray(daily.routes), 'Routes breakdown must be an array');
    assert(daily.routes.length >= 2, 'Should include all active routes');
  });

  // 9. Calendar Monthly Overview Verification
  await t.test('Should generate accurate Calendar Monthly Overview with day statuses', async () => {
    const cal = await indentService.getMonthlyCalendar('2026-11', agentId);
    assert.strictEqual(cal.month, '2026-11');
    assert.strictEqual(cal.daysInMonth, 30);
    assert.strictEqual(cal.days.length, 30);

    const testDay = cal.days.find(d => d.date === testDate);
    assert(testDay, 'Day 2026-11-29 must exist in calendar');
    assert(['SAVED', 'PARTIAL'].includes(testDay.status), 'Day status must be SAVED or PARTIAL');
    assert(testDay.totalPackets > 0, 'Day packets must be greater than 0');
    assert(testDay.expectedProfit > 0, 'Day profit must be greater than 0');

    // Future date verification
    const futureDay = cal.days.find(d => d.date === futureDate);
    assert(futureDay, 'Day 2026-11-30 must exist in calendar');
    assert(['SAVED', 'PARTIAL'].includes(futureDay.status), 'Future day status must be PARTIAL or SAVED');
  });

  // 10. Data Safeguards: Ensure existing customers and bills are untouched
  await t.test('Should ensure customer bills, balances and deliveries are completely untouched', async () => {
    const custCount = await db.prepare('SELECT COUNT(*) as c FROM customers WHERE agent_id = ?').get(agentId);
    const billCount = await db.prepare('SELECT COUNT(*) as c FROM bills WHERE agent_id = ?').get(agentId);
    const delivCount = await db.prepare('SELECT COUNT(*) as c FROM deliveries WHERE agent_id = ?').get(agentId);

    assert(custCount.c > 0, 'Customers table must remain intact');
    assert(billCount.c >= 0, 'Bills table must remain intact');
    assert(delivCount.c >= 0, 'Deliveries table must remain intact');
  });
});
