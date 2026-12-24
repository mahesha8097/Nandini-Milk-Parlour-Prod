const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { requireAdmin, verifyToken } = require('../middleware/auth');
const { getDeliveryBoyAssignedRouteIds } = require('../services/routeAuthService');
const { resequenceZoneCustomersByFlat, normalizeZoneRouteOrders } = require('../utils/flatSort');

/**
 * Place a zone inside its route/unassigned sequence cleanly.
 * Supported positionType: 'AFTER', 'BEFORE', 'FIRST', 'LAST'
 */
async function placeZoneInSequence({ agentId, zoneId, scopeRouteId, positionType, referenceZoneId }) {
  const siblings = scopeRouteId
    ? await db.prepare(`
        SELECT id, route_order
        FROM zones
        WHERE COALESCE(agent_id, 1) = ? AND route_id = ? AND id != ?
        ORDER BY COALESCE(route_order, 0) ASC, id ASC
      `).all(agentId, scopeRouteId, zoneId)
    : await db.prepare(`
        SELECT id, route_order
        FROM zones
        WHERE COALESCE(agent_id, 1) = ? AND route_id IS NULL AND id != ?
        ORDER BY COALESCE(route_order, 0) ASC, id ASC
      `).all(agentId, zoneId);

  const ordered = siblings.map((z) => ({ id: Number(z.id), route_order: Number(z.route_order || 0) }));
  let insertIdx = ordered.length;

  if (positionType === 'FIRST') {
    insertIdx = 0;
  } else if (positionType === 'BEFORE' && referenceZoneId) {
    const idx = ordered.findIndex((z) => z.id === Number(referenceZoneId));
    insertIdx = idx >= 0 ? idx : ordered.length;
  } else if (positionType === 'AFTER' && referenceZoneId) {
    const idx = ordered.findIndex((z) => z.id === Number(referenceZoneId));
    insertIdx = idx >= 0 ? idx + 1 : ordered.length;
  }

  ordered.splice(insertIdx, 0, { id: Number(zoneId), route_order: -1 });

  for (let i = 0; i < ordered.length; i++) {
    const nextOrder = i + 1;
    if (ordered[i].route_order !== nextOrder || ordered[i].id === Number(zoneId)) {
      await db.prepare(`
        UPDATE zones
        SET route_order = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ? AND COALESCE(agent_id, 1) = ?
      `).run(nextOrder, ordered[i].id, agentId);
    }
  }
}

// Get all zones
// Admin: gets all zones in parlour/agent
// Delivery Boy: gets ONLY zones belonging to their assigned active route(s)
router.get('/', verifyToken, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const isDeliveryBoy = req.user.role === 'DELIVERY_BOY';

    let assignedRouteIds = [];
    if (isDeliveryBoy) {
      assignedRouteIds = await getDeliveryBoyAssignedRouteIds(req.user.id, agentId);
      if (assignedRouteIds.length === 0) {
        // Delivery boy has no assigned route -> see zero zones (Requirement 8 & 9)
        return res.json([]);
      }
    }

    let query = `
      SELECT z.*, 
             r.name as route_name,
             r.delivery_boy_id as route_delivery_boy_id,
             u.name as delivery_boy_name,
             u.phone as delivery_boy_phone,
             COUNT(c.id) as customer_count
      FROM zones z
      LEFT JOIN routes r ON z.route_id = r.id
      LEFT JOIN users u ON r.delivery_boy_id = u.id
      LEFT JOIN customers c ON c.zone_id = z.id AND c.status = 'ACTIVE' AND COALESCE(c.agent_id, 1) = ?
      WHERE COALESCE(z.agent_id, 1) = ?
    `;
    const params = [agentId, agentId];

    if (isDeliveryBoy) {
      const placeholders = assignedRouteIds.map(() => '?').join(', ');
      query += ` AND z.route_id IN (${placeholders})`;
      params.push(...assignedRouteIds);
    }

    query += `
      GROUP BY z.id, r.name, r.delivery_boy_id, u.name, u.phone
      ORDER BY z.route_order ASC, z.id ASC, z.name ASC
    `;

    const zones = await db.prepare(query).all(...params);

    // Safe JS Fallback: If any zone's route has an unlinked delivery boy, resolve from delivery boys' assigned_route
    if (zones && zones.length > 0) {
      try {
        const unlinked = zones.some(z => z.route_name && !z.route_delivery_boy_id);
        if (unlinked) {
          const dboys = await db.prepare("SELECT id, name, phone, assigned_route FROM users WHERE role = 'DELIVERY_BOY' AND is_active = 1 AND COALESCE(agent_id, 1) = ?").all(agentId);
          for (const z of zones) {
            if (z.route_name && !z.route_delivery_boy_id) {
              const match = dboys.find(d => d.assigned_route && (d.assigned_route === z.route_name || d.assigned_route === String(z.route_id)));
              if (match) {
                z.route_delivery_boy_id = match.id;
                z.delivery_boy_name = match.name;
                z.delivery_boy_phone = match.phone;
              }
            }
          }
        }
      } catch (e) {
        console.warn('Zone delivery boy JS fallback note:', e.message);
      }
    }

    res.json(zones || []);
  } catch (err) {
    console.error('Fetch zones error:', err);
    res.status(500).json({ error: 'Failed to fetch zones' });
  }
});

// Create Zone (Admin only)
router.post('/', requireAdmin, async (req, res) => {
  try {
    const { name, address, route_order, route_id, image_url, position_type, reference_zone_id } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Zone name is required' });
    }

    const agentId = req.agentId || 1;
    const posType = String(position_type || '').toUpperCase();
    const refZoneId = reference_zone_id ? parseInt(reference_zone_id, 10) || null : null;
    let rId = route_id !== undefined ? (route_id ? parseInt(route_id, 10) || null : null) : null;

    let refZone = null;
    if (refZoneId) {
      refZone = await db.prepare('SELECT id, route_id, route_order FROM zones WHERE id = ? AND COALESCE(agent_id, 1) = ?').get(refZoneId, agentId);
      if (refZone && !rId && refZone.route_id) {
        rId = parseInt(refZone.route_id, 10) || null;
      }
    }

    const createdId = await db.runInTransaction(async () => {
      let initialOrder = route_order !== undefined && route_order !== '' && route_order !== null
        ? parseInt(route_order, 10) || 0
        : 0;

      if (!posType || posType === 'LAST') {
        if (initialOrder <= 0) {
          const maxRow = rId
            ? await db.prepare('SELECT COALESCE(MAX(route_order), 0) as max_ord FROM zones WHERE COALESCE(agent_id, 1) = ? AND route_id = ?').get(agentId, rId)
            : await db.prepare('SELECT COALESCE(MAX(route_order), 0) as max_ord FROM zones WHERE COALESCE(agent_id, 1) = ? AND route_id IS NULL').get(agentId);
          initialOrder = Number(maxRow?.max_ord || 0) + 1;
        }
      }

      const result = await db.prepare(`
        INSERT INTO zones (name, address, route_order, route_id, image_url, agent_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
      `).run(name.trim(), (address || '').trim(), initialOrder, rId, image_url || null, agentId);

      const newId = result.lastInsertRowid;

      if (posType === 'BEFORE' || posType === 'AFTER' || posType === 'FIRST') {
        await placeZoneInSequence({
          agentId,
          zoneId: newId,
          scopeRouteId: rId,
          positionType: posType,
          referenceZoneId: refZoneId
        });
      } else {
        await normalizeZoneRouteOrders(agentId, rId);
      }

      return newId;
    });

    const created = await db.prepare(`
      SELECT z.*, r.name as route_name
      FROM zones z
      LEFT JOIN routes r ON z.route_id = r.id
      WHERE z.id = ?
    `).get(createdId);

    res.status(201).json(created);
  } catch (err) {
    console.error('Create zone error:', err);
    res.status(500).json({ error: err.message || 'Failed to create zone' });
  }
});

// Update Zone (Admin only)
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const zoneId = parseInt(req.params.id, 10);
    const agentId = req.agentId || 1;
    const existing = await db.prepare('SELECT * FROM zones WHERE id = ? AND COALESCE(agent_id, 1) = ?').get(zoneId, agentId);
    if (!existing) {
      return res.status(404).json({ error: 'Zone not found' });
    }

    const { name, address, route_order, route_id, image_url, position_type, reference_zone_id } = req.body;
    const newName = (name !== undefined ? name : existing.name).trim();
    const newAddress = address !== undefined ? address.trim() : existing.address;
    const newImage = image_url !== undefined ? image_url : existing.image_url;
    const posType = String(position_type || '').toUpperCase();
    const refZoneId = reference_zone_id ? parseInt(reference_zone_id, 10) || null : null;

    let newRouteId = route_id !== undefined ? (route_id ? parseInt(route_id, 10) || null : null) : existing.route_id;
    if (refZoneId && (posType === 'BEFORE' || posType === 'AFTER') && route_id === undefined) {
      const refZone = await db.prepare('SELECT route_id FROM zones WHERE id = ? AND COALESCE(agent_id, 1) = ?').get(refZoneId, agentId);
      if (refZone) newRouteId = refZone.route_id || null;
    }

    const newOrder = route_order !== undefined && route_order !== '' && route_order !== null
      ? parseInt(route_order, 10) || 0
      : existing.route_order;

    await db.runInTransaction(async () => {
      await db.prepare(`
        UPDATE zones
        SET name = ?, address = ?, route_order = ?, route_id = ?, image_url = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ? AND COALESCE(agent_id, 1) = ?
      `).run(newName, newAddress, newOrder, newRouteId, newImage, zoneId, agentId);

      if (posType === 'BEFORE' || posType === 'AFTER' || posType === 'FIRST' || posType === 'LAST') {
        await placeZoneInSequence({
          agentId,
          zoneId,
          scopeRouteId: newRouteId,
          positionType: posType,
          referenceZoneId: refZoneId
        });
      } else {
        await normalizeZoneRouteOrders(agentId, newRouteId);
      }
      if (existing.route_id !== newRouteId) {
        await normalizeZoneRouteOrders(agentId, existing.route_id || null);
      }
    });

    // If route_id changed, synchronize customer route and delivery boy
    if (route_id !== undefined && newRouteId !== existing.route_id) {
      try {
        let routeName = null;
        let routeDboyId = null;
        if (newRouteId) {
          const r = await db.prepare('SELECT name, delivery_boy_id FROM routes WHERE id = ?').get(newRouteId);
          if (r) {
            routeName = r.name;
            routeDboyId = r.delivery_boy_id;
          }
        }
        await db.prepare(`
          UPDATE customers
          SET route = COALESCE(?, route),
              delivery_boy_id = COALESCE(?, delivery_boy_id),
              updated_at = datetime('now', 'localtime')
          WHERE zone_id = ? AND COALESCE(agent_id, 1) = ?
        `).run(routeName, routeDboyId, zoneId, agentId);
      } catch (syncErr) {
        console.warn('Sync zone route change to customers note:', syncErr.message);
      }
    }

    const updated = await db.prepare(`
      SELECT z.*, r.name as route_name
      FROM zones z
      LEFT JOIN routes r ON z.route_id = r.id
      WHERE z.id = ?
    `).get(zoneId);

    res.json(updated);
  } catch (err) {
    console.error('Update zone error:', err);
    res.status(500).json({ error: err.message || 'Failed to update zone' });
  }
});

// Resequence all customers in all zones by Block & Flat Number (Admin only)
router.post('/resequence-all-customers', requireAdmin, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const zoneRows = await db.prepare('SELECT id FROM zones WHERE COALESCE(agent_id, 1) = ?').all(agentId);
    let totalUpdated = 0;
    let totalCustomers = 0;
    for (const z of (zoneRows || [])) {
      const r = await resequenceZoneCustomersByFlat(z.id, agentId);
      totalUpdated += r.updatedCount;
      totalCustomers += r.totalCount;
    }
    res.json({
      success: true,
      zonesProcessed: (zoneRows || []).length,
      updatedCount: totalUpdated,
      totalCount: totalCustomers,
      message: `Resequenced ${totalCustomers} customers by Block & Flat across ${(zoneRows || []).length} zones (${totalUpdated} updated).`
    });
  } catch (err) {
    console.error('Resequence all zones error:', err);
    res.status(500).json({ error: err.message || 'Failed to resequence customers' });
  }
});

// Resequence customers inside a single zone by Block & Flat Number (Admin only)
router.post('/:id/resequence-customers', requireAdmin, async (req, res) => {
  try {
    const zoneId = parseInt(req.params.id, 10);
    const agentId = req.agentId || 1;
    const existing = await db.prepare('SELECT id, name FROM zones WHERE id = ? AND COALESCE(agent_id, 1) = ?').get(zoneId, agentId);
    if (!existing) {
      return res.status(404).json({ error: 'Zone not found' });
    }
    const result = await resequenceZoneCustomersByFlat(zoneId, agentId);
    res.json({
      success: true,
      zoneId,
      zoneName: existing.name,
      ...result,
      message: `Resequenced ${result.totalCount} customers in "${existing.name}" by Block & Flat Number.`
    });
  } catch (err) {
    console.error('Resequence zone error:', err);
    res.status(500).json({ error: err.message || 'Failed to resequence zone customers' });
  }
});

// Normalize stop numbers (1..N) across all routes and unassigned zones (Admin only)
router.post('/normalize-order', requireAdmin, async (req, res) => {
  try {
    const agentId = req.agentId || 1;
    const distinctRoutes = await db.prepare('SELECT DISTINCT route_id FROM zones WHERE COALESCE(agent_id, 1) = ?').all(agentId);
    let updatedCount = 0;
    await db.runInTransaction(async () => {
      for (const row of (distinctRoutes || [])) {
        const r = await normalizeZoneRouteOrders(agentId, row.route_id || null);
        updatedCount += r.updatedCount;
      }
    });
    res.json({ success: true, updatedCount, message: 'All zone sequence numbers normalized cleanly (1..N).' });
  } catch (err) {
    console.error('Normalize zone order error:', err);
    res.status(500).json({ error: err.message || 'Failed to normalize zone sequence' });
  }
});

// Delete Zone (Admin only - sets zone_id = NULL on customers safely)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const zoneId = parseInt(req.params.id, 10);
    const agentId = req.agentId || 1;
    const existing = await db.prepare('SELECT id, route_id FROM zones WHERE id = ? AND COALESCE(agent_id, 1) = ?').get(zoneId, agentId);
    await db.runInTransaction(async () => {
      await db.prepare('UPDATE customers SET zone_id = NULL WHERE zone_id = ? AND COALESCE(agent_id, 1) = ?').run(zoneId, agentId);
      await db.prepare('DELETE FROM zones WHERE id = ? AND COALESCE(agent_id, 1) = ?').run(zoneId, agentId);
      if (existing) {
        await normalizeZoneRouteOrders(agentId, existing.route_id || null);
      }
    });
    res.json({ message: 'Zone deleted successfully' });
  } catch (err) {
    console.error('Delete zone error:', err);
    res.status(500).json({ error: err.message || 'Failed to delete zone' });
  }
});

module.exports = router;
