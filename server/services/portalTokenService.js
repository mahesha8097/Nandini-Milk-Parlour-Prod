const crypto = require('crypto');
const db = require('../config/db');

function getCipherKey() {
  const secret = process.env.PORTAL_TOKEN_SECRET || process.env.JWT_SECRET || 'nandini-parlour-super-secret-key-2026';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function hashPortalToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function encryptPortalToken(rawToken) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(rawToken), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptPortalToken(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, encHex] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getCipherKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encHex, 'hex')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

/**
 * Generates an unpredictable 32-byte base64url token, stores its SHA-256 hash + AES-GCM ciphertext,
 * and returns the raw token for inclusion in portal/invoice URLs.
 */
async function createPortalToken(customerId, createdBy = null, label = 'Invoice Portal Link') {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashPortalToken(rawToken);
  const tokenCiphertext = encryptPortalToken(rawToken);

  await db.prepare(`
    INSERT INTO customer_portal_tokens (
      customer_id, token_hash, token_ciphertext, label, is_revoked, created_by, created_at
    ) VALUES (?, ?, ?, ?, 0, ?, datetime('now', 'localtime'))
  `).run(customerId, tokenHash, tokenCiphertext, label, createdBy);

  return rawToken;
}

/**
 * Returns the customer's existing active portal token (reusing safely so sent invoice links stay valid)
 * or issues a new unpredictable token if none exists.
 */
async function getOrCreatePortalToken(customerId, createdBy = null) {
  const existing = await db.prepare(`
    SELECT id, token_ciphertext
    FROM customer_portal_tokens
    WHERE customer_id = ? AND is_revoked = 0
    ORDER BY id DESC LIMIT 1
  `).get(customerId);

  if (existing && existing.token_ciphertext) {
    try {
      const raw = decryptPortalToken(existing.token_ciphertext);
      if (raw) return raw;
    } catch (e) {
      // Key changed or corrupted ciphertext -> revoke old record and issue fresh token
      await db.prepare(`
        UPDATE customer_portal_tokens
        SET is_revoked = 1, revoked_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(existing.id);
    }
  }

  return await createPortalToken(customerId, createdBy);
}

/**
 * Revokes all existing active tokens for a customer, writes an audit entry, and optionally creates a new one.
 */
async function revokePortalTokens(customerId, adminUserId = null, issueReplacement = true) {
  await db.prepare(`
    UPDATE customer_portal_tokens
    SET is_revoked = 1, revoked_at = datetime('now', 'localtime')
    WHERE customer_id = ? AND is_revoked = 0
  `).run(customerId);

  let nextToken = null;
  if (issueReplacement) {
    nextToken = await createPortalToken(customerId, adminUserId, 'Regenerated Portal Link');
  }

  try {
    await db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity, entity_id, details, created_at)
      VALUES (?, ?, 'CUSTOMER_PORTAL', ?, ?, datetime('now', 'localtime'))
    `).run(
      adminUserId,
      issueReplacement ? 'PORTAL_TOKEN_ROTATED' : 'PORTAL_TOKEN_REVOKED',
      customerId,
      JSON.stringify({ customer_id: Number(customerId), replacement_issued: issueReplacement })
    );
  } catch (auditErr) {
    console.warn('Portal token audit warning:', auditErr.message);
  }

  return nextToken;
}

/**
 * Validates an incoming raw portal token and returns the matching customer row (never trusting raw client IDs).
 */
async function resolveCustomerByToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.trim().length < 20) {
    return null;
  }
  const tokenHash = hashPortalToken(rawToken.trim());
  const tokenRow = await db.prepare(`
    SELECT * FROM customer_portal_tokens
    WHERE token_hash = ? AND is_revoked = 0
    LIMIT 1
  `).get(tokenHash);

  if (!tokenRow) return null;

  const customer = await db.prepare(`
    SELECT c.*, z.name as zone_name
    FROM customers c
    LEFT JOIN zones z ON c.zone_id = z.id
    WHERE c.id = ?
  `).get(tokenRow.customer_id);

  if (!customer) return null;

  try {
    await db.prepare(`
      UPDATE customer_portal_tokens
      SET last_accessed_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(tokenRow.id);
  } catch (e) {}

  return { customer, tokenRow };
}

module.exports = {
  hashPortalToken,
  encryptPortalToken,
  decryptPortalToken,
  createPortalToken,
  getOrCreatePortalToken,
  revokePortalTokens,
  resolveCustomerByToken
};
