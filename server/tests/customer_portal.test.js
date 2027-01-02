process.env.USE_LOCAL_SQLITE = 'true';
process.env.NODE_ENV = 'test';
const http = require('http');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const app = require('../index');
const db = require('../config/db');
const { getOrCreatePortalToken, revokePortalTokens } = require('../services/portalTokenService');
const { addDays, getPortalSettings, getCutoffDateInfo, reviewPortalRequest } = require('../services/portalService');

async function runTests() {
  console.log('\n================================================================');
  console.log(' NANDINI MILK PARLOUR — CUSTOMER SELF-SERVICE PORTAL TESTS ');
  console.log('================================================================\n');

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let testCustomerId = null;
  let otherCustomerId = null;

  try {
    // Clean up any leftover rows from prior aborted runs
    const oldLeftovers = await db.prepare(`
      SELECT id FROM customers WHERE name IN ('Portal Test Customer', 'Portal Other Customer')
    `).all();
    for (const row of (oldLeftovers || [])) {
      try {
        await db.prepare(`DELETE FROM customer_portal_requests WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM customer_portal_tokens WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM daily_delivery_requirements WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM customer_vacations WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM deliveries WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM bills WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM subscriptions WHERE customer_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM audit_logs WHERE entity = 'CUSTOMER_PORTAL' AND entity_id = ?`).run(row.id);
        await db.prepare(`DELETE FROM customers WHERE id = ?`).run(row.id);
      } catch (e) {}
    }

    const adminUser = await db.prepare(`SELECT id FROM users ORDER BY id ASC LIMIT 1`).get();
    const createdUserId = adminUser?.id || null;

    // 0. Ensure a deliverable product exists
    const product = await db.prepare(`
      SELECT id, name, category, variant_label, unit_volume_litres, selling_price FROM products WHERE is_active = 1 LIMIT 1
    `).get();
    if (!product) {
      throw new Error('No active product found in database for testing.');
    }

    const portalSettings = await getPortalSettings();
    const cutoff = getCutoffDateInfo(portalSettings.cutoffHour);
    const todayStr = cutoff.todayStr;
    const pastDate = addDays(todayStr, -2);
    const futureStart = cutoff.earliestEffectiveDate;
    const futureEnd = addDays(futureStart, 1);

    // 1. Create isolated test customers (main + second customer for cross-customer check)
    const cRes = await db.prepare(`
      INSERT INTO customers (name, flat_no, phone, address, route, customer_category, billing_type, advance_balance, pending_balance, status, agent_id, created_at, updated_at)
      VALUES ('Portal Test Customer', 'T-901', '9876501234', 'Test Enclave, Bangalore', 'Route Test', 'HOUSE', 'PREPAID', 450.00, 120.00, 'ACTIVE', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run();
    testCustomerId = cRes.lastInsertRowid;

    const c2Res = await db.prepare(`
      INSERT INTO customers (name, flat_no, phone, address, route, customer_category, billing_type, status, agent_id, created_at, updated_at)
      VALUES ('Portal Other Customer', 'T-902', '9876509999', 'Other Enclave', 'Route Test', 'HOUSE', 'PREPAID', 'ACTIVE', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run();
    otherCustomerId = c2Res.lastInsertRowid;

    const subRes = await db.prepare(`
      INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, start_date, is_active, created_at, updated_at)
      VALUES (?, ?, 1, 'DAILY', ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(testCustomerId, product.id, addDays(todayStr, -15));
    const subId = subRes.lastInsertRowid;

    // Historical completed delivery row — must NEVER be altered by portal pause/resume
    await db.prepare(`
      INSERT INTO deliveries (
        customer_id, product_id, delivery_date,
        product_name_snapshot, category_snapshot, variant_snapshot, unit_volume_litres_snapshot,
        quantity, unit_price_snapshot, total_product_amount, delivery_charge_snapshot, total_amount,
        status, agent_id, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, 'DELIVERED', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(
      testCustomerId,
      product.id,
      pastDate,
      product.name || 'Test Milk',
      product.category || 'MILK',
      product.variant_label || '500 ml',
      Number(product.unit_volume_litres || 0.5),
      Number(product.selling_price || 30),
      Number(product.selling_price || 30),
      Number(product.selling_price || 30)
    );

    // Historical bill — must NEVER expose raw numeric id via /portal
    const billNum = `NB-TEST-${Date.now()}`;
    await db.prepare(`
      INSERT INTO bills (bill_number, customer_id, billing_month, billing_type, bill_date, due_date, product_subtotal, gross_amount, net_payable, status, agent_id, created_at, updated_at)
      VALUES (?, ?, '2026-10', 'PREPAID', '2026-10-01', '2026-10-05', 900, 900, 120, 'PARTIALLY_PAID', 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    `).run(billNum, testCustomerId);

    // [TEST 1] Create opaque portal token & verify portal load
    console.log('[TEST 1] Generate revocable token and load GET /api/public/portal');
    const tok1 = await getOrCreatePortalToken(testCustomerId, createdUserId);
    const tokOther = await getOrCreatePortalToken(otherCustomerId, createdUserId);
    if (!tok1 || tok1.length < 24) {
      throw new Error('Expected strong opaque portal token');
    }

    const resPortal = await fetch(`${baseUrl}/api/public/portal?t=${encodeURIComponent(tok1)}&calMonth=${encodeURIComponent(futureStart.slice(0, 7))}`);
    if (resPortal.status !== 200) {
      throw new Error(`Expected 200 from /api/public/portal, got ${resPortal.status}: ${await resPortal.text()}`);
    }
    const portalJson = await resPortal.json();
    if (!portalJson.customer || portalJson.customer.id !== undefined) {
      throw new Error('Security failure: numeric customer.id must be stripped from /portal response');
    }
    if (portalJson.bill && portalJson.bill.id !== undefined) {
      throw new Error('Security failure: numeric bill.id must be stripped from /portal response');
    }
    if (portalJson.customer.name !== 'Portal Test Customer' || Number(portalJson.customer.advanceBalance) !== 450) {
      throw new Error(`Unexpected customer summary in /portal: ${JSON.stringify(portalJson.customer)}`);
    }
    if (!portalJson.portal || !Array.isArray(portalJson.portal.calendarDays) || !portalJson.portal.cutoff) {
      throw new Error('Missing portal calendar/cutoff metadata');
    }
    const currentYm = todayStr.slice(0, 7);
    if (!Array.isArray(portalJson.portal.upcomingDays) || portalJson.portal.upcomingDays.some(d => !String(d.date).startsWith(currentYm))) {
      throw new Error(`Expected upcomingDays to include only current month (${currentYm}), got: ${JSON.stringify((portalJson.portal.upcomingDays || []).map(d => d.date))}`);
    }
    console.log(`  ✓ Passed: Portal loaded without exposing IDs, advanceBalance=₹${portalJson.customer.advanceBalance}, upcomingDays scoped to ${currentYm} (${portalJson.portal.upcomingDays.length} days)`);

    // [TEST 2] Verify invalid token returns 401
    console.log('[TEST 2] Reject tampered/invalid portal token');
    const resBad = await fetch(`${baseUrl}/api/public/portal?t=tampered_invalid_token_123456`);
    if (resBad.status !== 401) {
      throw new Error(`Expected 401 on invalid token, got ${resBad.status}`);
    }
    console.log('  ✓ Passed: Invalid token rejected with 401');

    // [TEST 3] Verify past-date pause is blocked and DELIVERED row remains intact
    console.log('[TEST 3] Reject past-date pause and protect historical DELIVERED rows');
    const resPastPause = await fetch(`${baseUrl}/api/public/portal/pause?t=${encodeURIComponent(tok1)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: pastDate, endDate: pastDate, reason: 'Try past' })
    });
    if (resPastPause.status === 200) {
      throw new Error('Past date pause must be rejected');
    }
    const deliveredCheck = await db.prepare(`
      SELECT status FROM deliveries WHERE customer_id = ? AND delivery_date = ?
    `).get(testCustomerId, pastDate);
    if (!deliveredCheck || deliveredCheck.status !== 'DELIVERED') {
      throw new Error('Historical DELIVERED delivery was unexpectedly modified');
    }
    console.log('  ✓ Passed: Past-date pause rejected; historical DELIVERED row intact');

    // [TEST 4] Future Pause -> verify calendar skipped -> Direct Resume -> verify restored
    console.log('[TEST 4] Pause future dates & resume directly while writing audit logs');
    const resPause = await fetch(`${baseUrl}/api/public/portal/pause?t=${encodeURIComponent(tok1)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: futureStart, endDate: futureEnd, reason: 'Weekend trip' })
    });
    const pauseJson = await resPause.json();
    if (resPause.status !== 200 || !pauseJson.effectiveDate) {
      throw new Error(`Expected pause success, got ${resPause.status}: ${JSON.stringify(pauseJson)}`);
    }

    const resAfterPause = await fetch(`${baseUrl}/api/public/portal?t=${encodeURIComponent(tok1)}&calMonth=${encodeURIComponent(futureStart.slice(0, 7))}`);
    const afterPauseJson = await resAfterPause.json();
    const pausedCalDay = afterPauseJson.portal.calendarDays.find(d => d.date === futureStart);
    if (!pausedCalDay || (!pausedCalDay.isPaused && pausedCalDay.status !== 'SKIPPED')) {
      throw new Error(`Expected ${futureStart} to appear paused in calendar, got: ${JSON.stringify(pausedCalDay)}`);
    }

    const resResume = await fetch(`${baseUrl}/api/public/portal/resume?t=${encodeURIComponent(tok1)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resumeDate: futureStart })
    });
    const resumeJson = await resResume.json();
    if (resResume.status !== 200 || !resumeJson.effectiveDate) {
      throw new Error(`Expected resume success, got ${resResume.status}: ${JSON.stringify(resumeJson)}`);
    }
    console.log(`  ✓ Passed: Paused ${futureStart}..${futureEnd}, reflected on calendar, and resumed from ${resumeJson.effectiveDate}`);

    // [TEST 5] Subscription Quantity Change obeys admin approval default (PENDING -> Admin Approve -> APPLIED)
    console.log('[TEST 5] Submit quantity change request -> cross-customer cancel guard -> Admin approve');
    const resChange = await fetch(`${baseUrl}/api/public/portal/subscription-change?t=${encodeURIComponent(tok1)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionType: 'CHANGE_QUANTITY',
        subscriptionId: subId,
        productId: product.id,
        quantity: 3,
        effectiveDate: futureStart,
        note: 'Need 3 packets for guests'
      })
    });
    const changeJson = await resChange.json();
    if (resChange.status !== 200 || !changeJson.requestId) {
      throw new Error(`Expected 200 on subscription change, got ${resChange.status}: ${JSON.stringify(changeJson)}`);
    }

    // Other customer must NOT be able to cancel tok1's request
    const resCrossCancel = await fetch(`${baseUrl}/api/public/portal/requests/${changeJson.requestId}?t=${encodeURIComponent(tokOther)}`, {
      method: 'DELETE'
    });
    if (resCrossCancel.status !== 404) {
      throw new Error(`Security failure: other customer got ${resCrossCancel.status} cancelling another customer request`);
    }

    if (changeJson.status === 'PENDING') {
      const approved = await reviewPortalRequest(changeJson.requestId, {
        action: 'APPROVE',
        adminUserId: createdUserId,
        adminNote: 'Approved in test'
      });
      if (!approved || approved.status !== 'APPROVED') {
        throw new Error(`Expected APPROVED status after admin review, got: ${JSON.stringify(approved)}`);
      }
    }
    console.log('  ✓ Passed: Quantity change handled securely + cross-customer isolation verified');

    // [TEST 6] Revoking token immediately invalidates old token and issues working new token
    console.log('[TEST 6] Revoke token and verify old link stops working');
    const tok2 = await revokePortalTokens(testCustomerId, createdUserId);
    const resOldAfterRevoke = await fetch(`${baseUrl}/api/public/portal?t=${encodeURIComponent(tok1)}`);
    if (resOldAfterRevoke.status !== 401) {
      throw new Error(`Expected revoked token to return 401, got ${resOldAfterRevoke.status}`);
    }
    const resNewAfterRevoke = await fetch(`${baseUrl}/api/public/portal?t=${encodeURIComponent(tok2)}`);
    if (resNewAfterRevoke.status !== 200) {
      throw new Error(`Expected new token to return 200, got ${resNewAfterRevoke.status}`);
    }
    console.log('  ✓ Passed: Old token revoked (401); rotated token works (200)');

    // [TEST 7] Verify audit logs were written
    const auditRows = await db.prepare(`
      SELECT id, action FROM audit_logs WHERE entity = 'CUSTOMER_PORTAL' AND entity_id = ?
    `).all(testCustomerId);
    if (!auditRows || auditRows.length < 3) {
      throw new Error(`Expected >= 3 audit log entries for customer actions, got ${auditRows?.length || 0}`);
    }
    console.log(`  ✓ Passed: Recorded ${auditRows.length} CUSTOMER_PORTAL audit log entries`);

    // [TEST 8] Brand-new customer with CUSTOM days subscription loads portal & statement cleanly (no customSet.has crash)
    console.log('[TEST 8] Verify customer with CUSTOM delivery days loads /api/public/portal and /api/public/statement cleanly');
    let customCustId = null;
    try {
      const cCustomRes = await db.prepare(`
        INSERT INTO customers (
          name, phone, address, flat_no, customer_category, billing_type,
          status, pending_balance, advance_balance, created_at, updated_at
        ) VALUES (
          'Portal Custom Days Customer', '9888877711', 'Test Custom Apt', 'C101', 'HOUSE', 'PREPAID',
          'ACTIVE', 0, 500, datetime('now', 'localtime'), datetime('now', 'localtime')
        )
      `).run();
      customCustId = cCustomRes.lastInsertRowid;

      await db.prepare(`
        INSERT INTO subscriptions (customer_id, product_id, quantity, frequency, custom_days, start_date, is_active, created_at, updated_at)
        VALUES (?, ?, 1, 'CUSTOM', 'MON,WED,FRI', ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(customCustId, product.id, todayStr);

      const customTok = await getOrCreatePortalToken(customCustId, createdUserId);
      const resCustomPortal = await fetch(`${baseUrl}/api/public/portal?t=${encodeURIComponent(customTok)}`);
      if (resCustomPortal.status !== 200) {
        const errBody = await resCustomPortal.text();
        throw new Error(`Expected 200 for CUSTOM days portal, got ${resCustomPortal.status}: ${errBody}`);
      }
      const resCustomStmt = await fetch(`${baseUrl}/api/public/statement?t=${encodeURIComponent(customTok)}`);
      if (resCustomStmt.status !== 200) {
        const errBody = await resCustomStmt.text();
        throw new Error(`Expected 200 for CUSTOM days statement, got ${resCustomStmt.status}: ${errBody}`);
      }
      console.log('  ✓ Passed: CUSTOM frequency subscription loaded /portal & /statement with HTTP 200');
    } finally {
      if (customCustId) {
        await db.prepare('DELETE FROM customer_portal_tokens WHERE customer_id = ?').run(customCustId);
        await db.prepare('DELETE FROM subscriptions WHERE customer_id = ?').run(customCustId);
        await db.prepare('DELETE FROM customers WHERE id = ?').run(customCustId);
      }
    }

    console.log('\n================================================================');
    console.log(' ALL CUSTOMER SELF-SERVICE PORTAL TESTS PASSED! ✓');
    console.log('================================================================\n');
  } finally {
    server.close();
    // Clean up all temporary test data cleanly
    for (const cid of [testCustomerId, otherCustomerId].filter(Boolean)) {
      try {
        await db.prepare(`DELETE FROM customer_portal_requests WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM customer_portal_tokens WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM daily_delivery_requirements WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM customer_vacations WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM deliveries WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM bills WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM subscriptions WHERE customer_id = ?`).run(cid);
        await db.prepare(`DELETE FROM audit_logs WHERE entity = 'CUSTOMER_PORTAL' AND entity_id = ?`).run(cid);
        await db.prepare(`DELETE FROM customers WHERE id = ?`).run(cid);
      } catch (cleanupErr) {
        console.warn('Test cleanup warning:', cleanupErr.message);
      }
    }
  }
}

runTests().catch(err => {
  console.error('Customer Portal test failed:', err);
  process.exit(1);
});
