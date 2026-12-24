const db = require('../config/db');

const NOISE_FLAT_TOKENS = new Set([
  'FLAT', 'FLT', 'APT', 'APARTMENT', 'NO', 'NUM', 'NUMBER',
  'BLOCK', 'BLK', 'WING', 'TOWER', 'TWR'
]);

/**
 * Tokenize a flat/block/unit label into comparable alpha & numeric tokens.
 * Examples:
 *  "A106"      -> ['A', 106]
 *  "A1103"     -> ['A', 1103]
 *  "B0202"     -> ['B', 202]
 *  "B1-213"    -> ['B', 1, 213]
 *  "Block B-4" -> ['B', 4]
 *  "NFH B802"  -> ['NFH', 'B', 802]
 *  "Villa 15"  -> ['VILLA', 15]
 */
function parseFlatTokens(flatNo) {
  const raw = String(flatNo || '').trim().toUpperCase();
  if (!raw) return [];

  const matches = raw.match(/[A-Z]+|\d+/g);
  if (!matches || matches.length === 0) return [];

  const tokens = matches.map((tok) => (/^\d+$/.test(tok) ? parseInt(tok, 10) : tok));
  const filtered = tokens.filter((tok) => typeof tok === 'number' || !NOISE_FLAT_TOKENS.has(tok));
  return filtered.length > 0 ? filtered : tokens;
}

/**
 * Compare two flat_no strings by block & flat number naturally.
 * Empty / missing flat numbers sort AFTER populated ones.
 */
function compareFlatNumbers(aFlat, bFlat) {
  const aTokens = parseFlatTokens(aFlat);
  const bTokens = parseFlatTokens(bFlat);

  if (aTokens.length === 0 && bTokens.length === 0) return 0;
  if (aTokens.length === 0) return 1;
  if (bTokens.length === 0) return -1;

  const minLen = Math.min(aTokens.length, bTokens.length);
  for (let i = 0; i < minLen; i++) {
    const ta = aTokens[i];
    const tb = bTokens[i];
    if (ta === tb) continue;

    const aIsNum = typeof ta === 'number';
    const bIsNum = typeof tb === 'number';
    if (aIsNum && bIsNum) return ta - tb;
    if (aIsNum && !bIsNum) return -1;
    if (!aIsNum && bIsNum) return 1;

    const cmp = String(ta).localeCompare(String(tb));
    if (cmp !== 0) return cmp;
  }

  return aTokens.length - bTokens.length;
}

/**
 * Compare two customer/delivery objects within a zone:
 *  1. Block & Flat Number (natural token comparison)
 *  2. Existing positive serial_no (for ties / customers without flat_no)
 *  3. Customer Name
 *  4. Customer ID
 */
function compareCustomersByFlatAndBlock(a, b) {
  const flatCmp = compareFlatNumbers(
    a?.flat_no ?? a?.customer_flat_no ?? '',
    b?.flat_no ?? b?.customer_flat_no ?? ''
  );
  if (flatCmp !== 0) return flatCmp;

  const aSerial = Number(a?.customer_serial_no ?? a?.serial_no ?? 0) || 0;
  const bSerial = Number(b?.customer_serial_no ?? b?.serial_no ?? 0) || 0;
  if (aSerial > 0 && bSerial > 0 && aSerial !== bSerial) {
    return aSerial - bSerial;
  }
  if (aSerial > 0 && bSerial === 0) return -1;
  if (aSerial === 0 && bSerial > 0) return 1;

  const aName = String(a?.customer_name ?? a?.name ?? '');
  const bName = String(b?.customer_name ?? b?.name ?? '');
  const nameCmp = aName.localeCompare(bName);
  if (nameCmp !== 0) return nameCmp;

  return (Number(a?.customer_id ?? a?.id ?? 0) || 0) - (Number(b?.customer_id ?? b?.id ?? 0) || 0);
}

/**
 * Deterministic comparator for zones across routes/views.
 */
function compareZonesByOrder(a, b) {
  const orderDiff = (Number(a?.route_order) || 0) - (Number(b?.route_order) || 0);
  if (orderDiff !== 0) return orderDiff;

  const routeDiff = (Number(a?.route_id) || 0) - (Number(b?.route_id) || 0);
  if (routeDiff !== 0) return routeDiff;

  const idDiff = (Number(a?.id) || 0) - (Number(b?.id) || 0);
  if (idDiff !== 0) return idDiff;

  return String(a?.name || '').localeCompare(String(b?.name || ''));
}

/**
 * Resequences serial_no (1..N) for all customers inside a zone based on Block & Flat Number.
 * Active customers are sequenced first in Block & Flat order; inactive customers follow.
 */
async function resequenceZoneCustomersByFlat(zoneId, agentId = 1) {
  if (!zoneId) return { updatedCount: 0, totalCount: 0 };

  const custs = await db.prepare(`
    SELECT id, serial_no, flat_no, name, status
    FROM customers
    WHERE zone_id = ? AND COALESCE(agent_id, 1) = ?
  `).all(zoneId, agentId);

  if (!custs || custs.length === 0) {
    return { updatedCount: 0, totalCount: 0 };
  }

  const sorted = [...custs].sort((a, b) => {
    const aActive = a.status !== 'INACTIVE' ? 0 : 1;
    const bActive = b.status !== 'INACTIVE' ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return compareCustomersByFlatAndBlock(a, b);
  });

  let updatedCount = 0;
  for (let i = 0; i < sorted.length; i++) {
    const targetSeq = i + 1;
    if (Number(sorted[i].serial_no || 0) !== targetSeq) {
      await db.prepare(`
        UPDATE customers
        SET serial_no = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ? AND COALESCE(agent_id, 1) = ?
      `).run(targetSeq, sorted[i].id, agentId);
      updatedCount++;
    }
  }

  return { updatedCount, totalCount: sorted.length };
}

/**
 * Normalizes route_order sequentially (1..N) for all zones within a single route scope
 * (or unassigned zones when scopeRouteId is null), eliminating any duplicate or gapped stop numbers.
 */
async function normalizeZoneRouteOrders(agentId = 1, scopeRouteId = null) {
  const rows = scopeRouteId
    ? await db.prepare(`
        SELECT id, route_order
        FROM zones
        WHERE COALESCE(agent_id, 1) = ? AND route_id = ?
        ORDER BY COALESCE(route_order, 0) ASC, id ASC
      `).all(agentId, scopeRouteId)
    : await db.prepare(`
        SELECT id, route_order
        FROM zones
        WHERE COALESCE(agent_id, 1) = ? AND route_id IS NULL
        ORDER BY COALESCE(route_order, 0) ASC, id ASC
      `).all(agentId);

  let updatedCount = 0;
  for (let i = 0; i < (rows || []).length; i++) {
    const targetOrder = i + 1;
    if (Number(rows[i].route_order || 0) !== targetOrder) {
      await db.prepare(`
        UPDATE zones
        SET route_order = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ? AND COALESCE(agent_id, 1) = ?
      `).run(targetOrder, rows[i].id, agentId);
      updatedCount++;
    }
  }
  return { totalZones: (rows || []).length, updatedCount };
}

module.exports = {
  parseFlatTokens,
  compareFlatNumbers,
  compareCustomersByFlatAndBlock,
  compareZonesByOrder,
  resequenceZoneCustomersByFlat,
  normalizeZoneRouteOrders
};
