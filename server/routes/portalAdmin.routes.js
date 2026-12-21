const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { requireAdmin } = require('../middleware/auth');
const { reviewPortalRequest } = require('../services/portalService');

/**
 * GET /api/portal-admin/requests
 * Lists customer self-service pause/resume/subscription change requests for Admin review.
 */
router.get('/requests', requireAdmin, async (req, res) => {
  try {
    const { status, customer_id } = req.query;
    const agentId = req.agentId || 1;
    let query = `
      SELECT r.*,
             c.name as customer_name, c.flat_no, c.phone as customer_phone,
             c.route as customer_route, c.billing_type as customer_billing_type,
             u.name as reviewed_by_name
      FROM customer_portal_requests r
      JOIN customers c ON r.customer_id = c.id
      LEFT JOIN users u ON r.reviewed_by = u.id
      WHERE COALESCE(c.agent_id, 1) = ?
    `;
    const params = [agentId];

    if (status && status !== 'ALL') {
      query += ` AND r.status = ?`;
      params.push(status);
    }
    if (customer_id) {
      query += ` AND r.customer_id = ?`;
      params.push(customer_id);
    }

    query += ` ORDER BY CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END, r.id DESC LIMIT 200`;
    const rows = await db.prepare(query).all(...params);
    const pendingCount = (rows || []).filter(r => r.status === 'PENDING').length;

    res.json({ requests: rows || [], pendingCount });
  } catch (err) {
    console.error('List portal requests error:', err);
    res.status(500).json({ error: 'Failed to load portal requests' });
  }
});

/**
 * POST /api/portal-admin/requests/:id/approve
 */
router.post('/requests/:id/approve', requireAdmin, async (req, res) => {
  try {
    const updated = await reviewPortalRequest(req.params.id, {
      action: 'APPROVE',
      adminUserId: req.user.id,
      adminNote: req.body?.admin_note ?? req.body?.adminNote ?? ''
    });
    res.json({ success: true, request: updated, message: 'Customer request approved and applied.' });
  } catch (err) {
    console.error('Approve portal request error:', err);
    res.status(400).json({ error: err.message || 'Failed to approve request' });
  }
});

/**
 * POST /api/portal-admin/requests/:id/reject
 */
router.post('/requests/:id/reject', requireAdmin, async (req, res) => {
  try {
    const updated = await reviewPortalRequest(req.params.id, {
      action: 'REJECT',
      adminUserId: req.user.id,
      adminNote: req.body?.admin_note ?? req.body?.adminNote ?? ''
    });
    res.json({ success: true, request: updated, message: 'Customer request rejected.' });
  } catch (err) {
    console.error('Reject portal request error:', err);
    res.status(400).json({ error: err.message || 'Failed to reject request' });
  }
});

/**
 * GET /api/portal-admin/audit-logs
 * Lists recent audit_logs entries for customer portal activities.
 */
router.get('/audit-logs', requireAdmin, async (req, res) => {
  try {
    const { customer_id } = req.query;
    const agentId = req.agentId || 1;
    let query = `
      SELECT a.*, c.name as customer_name, c.flat_no, u.name as actor_name
      FROM audit_logs a
      LEFT JOIN customers c ON a.entity_id = c.id
      LEFT JOIN users u ON a.user_id = u.id
      WHERE a.entity = 'CUSTOMER_PORTAL'
        AND (c.id IS NULL OR COALESCE(c.agent_id, 1) = ?)
    `;
    const params = [agentId];
    if (customer_id) {
      query += ` AND a.entity_id = ?`;
      params.push(customer_id);
    }
    query += ` ORDER BY a.id DESC LIMIT 150`;
    const logs = await db.prepare(query).all(...params);
    res.json({ logs: logs || [] });
  } catch (err) {
    console.error('Portal audit logs error:', err);
    res.status(500).json({ error: 'Failed to load portal audit logs' });
  }
});

module.exports = router;
