const NOISE_FLAT_TOKENS = new Set([
  'FLAT', 'FLT', 'APT', 'APARTMENT', 'NO', 'NUM', 'NUMBER',
  'BLOCK', 'BLK', 'WING', 'TOWER', 'TWR'
]);

export function parseFlatTokens(flatNo) {
  const raw = String(flatNo || '').trim().toUpperCase();
  if (!raw) return [];

  const matches = raw.match(/[A-Z]+|\d+/g);
  if (!matches || matches.length === 0) return [];

  const tokens = matches.map((tok) => (/^\d+$/.test(tok) ? parseInt(tok, 10) : tok));
  const filtered = tokens.filter((tok) => typeof tok === 'number' || !NOISE_FLAT_TOKENS.has(tok));
  return filtered.length > 0 ? filtered : tokens;
}

export function compareFlatNumbers(aFlat, bFlat) {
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

export function compareCustomersByFlatAndBlock(a, b) {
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

export function compareZonesByOrder(a, b) {
  const orderDiff = (Number(a?.route_order) || 0) - (Number(b?.route_order) || 0);
  if (orderDiff !== 0) return orderDiff;

  const routeDiff = (Number(a?.route_id) || 0) - (Number(b?.route_id) || 0);
  if (routeDiff !== 0) return routeDiff;

  const idDiff = (Number(a?.id) || 0) - (Number(b?.id) || 0);
  if (idDiff !== 0) return idDiff;

  return String(a?.name || '').localeCompare(String(b?.name || ''));
}
