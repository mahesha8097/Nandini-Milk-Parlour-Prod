const { AsyncLocalStorage } = require('async_hooks');
const db = require('../config/db');
const { getLocalDateString } = require('../utils/dateUtils');

const couponLockStore = new AsyncLocalStorage();
const customerCouponMutex = new Map();

/**
 * Serializes coupon and delivery-coupon operations per customer across both
 * concurrent in-process async calls and cross-instance PostgreSQL transactions.
 */
async function withCustomerCouponTxLock(customerId, fn) {
  const lockKey = customerId ? `cust:${customerId}` : 'global';
  const currentStore = couponLockStore.getStore();
  if (currentStore && currentStore.has(lockKey)) {
    return await fn();
  }

  const nextLocks = new Set(currentStore || []);
  nextLocks.add(lockKey);

  const prevPromise = customerCouponMutex.get(lockKey) || Promise.resolve();
  let releaseLock;
  const lockPromise = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const chainedTail = prevPromise.then(() => lockPromise);
  customerCouponMutex.set(lockKey, chainedTail);

  await prevPromise;
  try {
    return await couponLockStore.run(nextLocks, async () => {
      return await db.runInTransaction(async () => {
        if (customerId && typeof db.query === 'function') {
          await db.prepare('SELECT id FROM customers WHERE id = ? FOR UPDATE').get(customerId);
        }
        return await fn();
      });
    });
  } finally {
    releaseLock();
    if (customerCouponMutex.get(lockKey) === chainedTail) {
      customerCouponMutex.delete(lockKey);
    }
  }
}

function diffDaysYmd(laterYmd, earlierYmd) {
  if (!laterYmd || !earlierYmd) return 0;
  const a = new Date(`${String(laterYmd).slice(0, 10)}T00:00:00Z`);
  const b = new Date(`${String(earlierYmd).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.floor((a.getTime() - b.getTime()) / (24 * 60 * 60 * 1000));
}

/**
 * Annotates coupon book rows with `is_archived` (true when a book is EXHAUSTED and
 * a newer non-cancelled book was issued for the same customer at least 7 days ago).
 * Preserves all historical records in the database.
 */
function annotateArchivedCouponBooks(books = [], referenceDateStr = null) {
  const todayStr = referenceDateStr || getLocalDateString();
  const byCustomer = new Map();
  for (const b of books) {
    const cid = Number(b.customer_id);
    if (!byCustomer.has(cid)) byCustomer.set(cid, []);
    byCustomer.get(cid).push(b);
  }

  return (books || []).map((b) => {
    const rem = Number(b.remaining_coupons || 0);
    if (b.status !== 'EXHAUSTED' && rem > 0) {
      return { ...b, is_archived: false };
    }
    if (b.status === 'CANCELLED') {
      return { ...b, is_archived: false };
    }

    const peerBooks = byCustomer.get(Number(b.customer_id)) || [];
    const bIssue = String(b.issue_date || b.created_at || '').slice(0, 10);
    const newerBooks = peerBooks.filter((nb) => {
      if (nb.id === b.id || nb.status === 'CANCELLED') return false;
      const nbIssue = String(nb.issue_date || nb.created_at || '').slice(0, 10);
      return Number(nb.id) > Number(b.id) || (nbIssue && bIssue && nbIssue > bIssue);
    });

    if (newerBooks.length === 0) {
      return { ...b, is_archived: false };
    }

    newerBooks.sort((a, c) => {
      const da = String(a.issue_date || a.created_at || '').slice(0, 10);
      const dc = String(c.issue_date || c.created_at || '').slice(0, 10);
      if (da !== dc) return da.localeCompare(dc);
      return Number(a.id) - Number(c.id);
    });

    const firstRenewal = newerBooks[0];
    const renewalDate = String(firstRenewal.issue_date || firstRenewal.created_at || '').slice(0, 10);
    const daysSinceRenewal = diffDaysYmd(todayStr, renewalDate);
    const isArchived = daysSinceRenewal >= 7;

    return {
      ...b,
      is_archived: isArchived,
      days_since_renewal: daysSinceRenewal,
      renewed_on: renewalDate,
      renewed_by_book_id: firstRenewal.id
    };
  });
}

/**
 * Helper to generate sequential coupon receipt numbers
 */
async function generateCouponReceiptNumber() {
  const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `REC-CPN-${todayStr}-`;
  try {
    const maxRow = await db.prepare('SELECT receipt_number FROM payments WHERE receipt_number LIKE ? ORDER BY id DESC LIMIT 1').get(`${prefix}%`);
    let nextSeq = 1;
    if (maxRow && maxRow.receipt_number) {
      const parts = maxRow.receipt_number.split('-');
      const last = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(last)) nextSeq = last + 1;
    }
    return `${prefix}${nextSeq.toString().padStart(4, '0')}`;
  } catch (e) {
    return `${prefix}${Date.now().toString().slice(-4)}`;
  }
}

/**
 * Helper to calculate standard delivery charge per unit/packet for the Coupon System
 * Coupon books represent bulk milk volume in litres (e.g., 100 coupons of 500ml = 50 Litres).
 * The delivery charge uses the ₹3.00/Litre rate:
 * - 500ml packet (0.5L) = 0.5 L × ₹3.00/L = ₹1.50 per coupon
 * - 1000ml / 1L packet (1.0L) = 1.0 L × ₹3.00/L = ₹3.00 per coupon
 * - Bulk customers: ₹0
 */
function getStandardDeliveryChargePerUnit(product, customerCategory = 'HOUSE') {
  if (customerCategory === 'BULK_HOTEL') return 0;
  if (!product) return 1.5; // Standard 500ml milk packet delivery charge in coupon system (0.5L × ₹3 = ₹1.50)

  const chargeType = product.delivery_charge_type;
  if (chargeType === 'NONE') return 0;
  if (chargeType === 'FIXED_PER_UNIT') {
    return parseFloat(product.fixed_delivery_charge || 0);
  }

  // Coupon System Delivery Rule:
  // Coupon books represent bulk volume in litres.
  // Delivery charge uses the ₹3.00/Litre rate: vol × ₹3.00
  let vol = getDeliveryUnitVolumeLitres(null, product);

  return parseFloat((vol * 3.0).toFixed(2));
}

/**
 * Issue a new coupon book to a customer
 */
async function issueCouponBook({
  customerId,
  productId = null,
  bookNumber,
  totalCoupons,
  pricePaid = null,
  paymentMethod = 'CASH',
  issueDate,
  notes = '',
  agentId = 1,
  recordedByUserId = null,
  isLeftover = false,
  recoverPending = false
}) {
  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) {
    throw new Error('Customer not found');
  }

  const couponsCount = parseInt(totalCoupons, 10);
  if (isNaN(couponsCount) || couponsCount <= 0) {
    throw new Error('Total coupons must be a positive integer');
  }

  const finalProductId = productId ? parseInt(productId, 10) : null;
  let product = null;
  if (finalProductId) {
    product = await db.prepare('SELECT id, name, category, variant_label, selling_price, unit_volume_litres, delivery_charge_type, fixed_delivery_charge, is_coupon_eligible FROM products WHERE id = ?').get(finalProductId);
    if (!product) {
      throw new Error(`Product not found (ID: ${finalProductId})`);
    }
    const isEligible = product.is_coupon_eligible === 1 || product.category === 'Milk' || product.category === 'MILK';
    if (!isEligible) {
      throw new Error(`Product "${product.name}" (${product.category}) is not eligible for coupon books. Coupon books can only be issued for coupon-eligible milk products.`);
    }
  }

  const finalBookNumber = bookNumber && bookNumber.trim()
    ? bookNumber.trim()
    : (isLeftover ? `PHYSICAL-${customerId}-${Date.now().toString().slice(-4)}` : `BK-${customerId}-${Date.now().toString().slice(-4)}`);

  const finalIssueDate = issueDate || new Date().toISOString().slice(0, 10);
  let amountPaid = isLeftover ? 0 : (pricePaid !== null && pricePaid !== undefined ? parseFloat(pricePaid) : NaN);
  if (isNaN(amountPaid)) {
    const unitPrice = product ? parseFloat(product.selling_price || 25) : 25;
    const delCharge = getStandardDeliveryChargePerUnit(product, customer.customer_category);
    amountPaid = parseFloat((couponsCount * (unitPrice + delCharge)).toFixed(2));
  }

  const finalNotes = isLeftover
    ? (notes ? `[Existing Physical Coupons] ${notes}` : '[Existing Physical Coupons - Prior to App]')
    : (notes || '');

  // Capture existing balance & unbooked carryover before issuing the new book
  const currentCouponBal = parseInt(customer.coupon_balance, 10) || 0;
  const activeBookStatsBefore = await db.prepare(`
    SELECT COALESCE(SUM(remaining_coupons), 0) as active_sum
    FROM coupon_books
    WHERE customer_id = ? AND status = 'ACTIVE'
  `).get(customerId);
  const activeBookSumBefore = parseInt(activeBookStatsBefore?.active_sum, 10) || 0;
  const unbookedCarryover = Math.max(0, currentCouponBal - activeBookSumBefore);

  // 1. Insert coupon book
  const insertBook = await db.prepare(`
    INSERT INTO coupon_books (
      customer_id, product_id, book_number, total_coupons, used_coupons, remaining_coupons,
      price_paid, payment_method, issue_date, status, notes, agent_id,
      created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, 0, ?,
      ?, ?, ?, 'ACTIVE', ?, ?,
      datetime('now', 'localtime'), datetime('now', 'localtime')
    )
  `).run(
    customerId,
    finalProductId,
    finalBookNumber,
    couponsCount,
    couponsCount,
    amountPaid,
    paymentMethod,
    finalIssueDate,
    finalNotes,
    agentId || customer.agent_id || 1
  );

  const bookId = insertBook.lastInsertRowid;

  // 2. Increase customer coupon_balance (adding leftover + new coupons) and set billing_type to COUPON
  const newCouponBal = currentCouponBal + couponsCount;

  await db.prepare(`
    UPDATE customers
    SET coupon_balance = ?, billing_type = 'COUPON', updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(newCouponBal, customerId);

  // 3. Log in coupon_transactions
  const productLabel = product ? `${product.name} (${product.variant_label || ''})` : 'Universal Milk';
  const txDesc = isLeftover
    ? `Credited ${couponsCount} leftover physical coupons held prior to app onboarding (${productLabel}) - ₹0.00`
    : `Purchased Coupon Book #${finalBookNumber} (${couponsCount} coupons for ${productLabel})${notes ? ` - ${notes}` : ''}`;

  await db.prepare(`
    INSERT INTO coupon_transactions (
      customer_id, coupon_book_id, delivery_id, change_amount, balance_after,
      transaction_type, transaction_date, notes, agent_id, created_at
    ) VALUES (
      ?, ?, NULL, ?, ?,
      'BOOK_PURCHASE', ?, ?, ?, datetime('now', 'localtime')
    )
  `).run(
    customerId,
    bookId,
    couponsCount,
    newCouponBal,
    finalIssueDate,
    txDesc,
    agentId || customer.agent_id || 1
  );

  // 4. If advance payment was made, record receipt in payments and customer_ledger
  if (amountPaid > 0) {
    const receiptNum = await generateCouponReceiptNumber();
    await db.prepare(`
      INSERT INTO payments (
        receipt_number, customer_id, bill_id, payment_type, amount, payment_date,
        payment_method, reference_number, notes, created_at, recorded_by_user_id, agent_id
      ) VALUES (
        ?, ?, NULL, 'ADVANCE_PAYMENT', ?, ?,
        ?, ?, ?, datetime('now', 'localtime'), ?, ?
      )
    `).run(
      receiptNum,
      customerId,
      amountPaid,
      finalIssueDate,
      paymentMethod,
      finalBookNumber,
      `Coupon Book #${finalBookNumber} payment (${couponsCount} coupons)`,
      recordedByUserId,
      agentId || customer.agent_id || 1
    );

    // Record in ledger
    await db.prepare(`
      INSERT INTO customer_ledger (
        customer_id, transaction_date, transaction_type, reference_id, debit, credit,
        advance_balance_after, pending_balance_after, description, created_at
      ) VALUES (
        ?, ?, 'PAYMENT_RECEIVED', ?, 0, ?,
        ?, ?, ?, datetime('now', 'localtime')
      )
    `).run(
      customerId,
      finalIssueDate,
      receiptNum,
      amountPaid,
      customer.advance_balance || 0,
      customer.pending_balance || 0,
      `Payment received for Coupon Book #${finalBookNumber} (${couponsCount} coupons, ₹${amountPaid})`
    );
  }

  // 5. Optionally recover post-onboarding pending deliveries only when explicitly requested.
  // By default, a newly added coupon book retains its full added coupon count (plus any existing carryover).
  let recovery = null;
  if (recoverPending === true) {
    recovery = await recoverCustomerUnrecoveredDeliveries(customerId, {
      preserveUnbookedCarryover: unbookedCarryover
    });
  }

  const createdBook = await db.prepare('SELECT * FROM coupon_books WHERE id = ?').get(bookId);
  return {
    book: createdBook,
    previousLeftoverCoupons: currentCouponBal,
    newCouponBalance: recovery && recovery.remainingCouponBalance !== undefined ? recovery.remainingCouponBalance : newCouponBal,
    recoveredDeliveries: recovery?.recoveredDeliveriesCount || 0,
    recoveredCoupons: recovery?.recoveredCouponsCount || 0
  };
}

function parseVolumeFromText(text) {
  if (!text) return null;
  const t = text.toLowerCase();

  // Check 3 Litre / 3000 ml first
  if (/(?:\b3\s*(?:l|ltr|litre|litres|liter|liters|kg)\b|\b3000\s*(?:ml|g|gm)\b|\b3\.0\s*(?:l|ltr|litre|kg)\b|3ltr|3litre|3000ml)/i.test(t)) {
    return 3.0;
  }

  // Check 2.5 Litre / 2500 ml
  if (/(?:\b2\.5\s*(?:l|ltr|litre|litres|liter|liters|kg)\b|\b2500\s*(?:ml|g|gm)\b|2500ml)/i.test(t)) {
    return 2.5;
  }

  // Check 2 Litre (so "2L" is not confused with "1L")
  if (/(?:\b2\s*(?:l|ltr|litre|litres|liter|liters|kg)\b|\b2000\s*(?:ml|g|gm)\b|\b2\.0\s*(?:l|ltr|litre|kg)\b|2ltr|2litre|2000ml)/i.test(t)) {
    return 2.0;
  }

  // Check 1.5 Litre (so "1.5L" is not confused with "1L")
  if (/(?:\b1\.5\s*(?:l|ltr|litre|litres|liter|liters|kg)\b|\b1500\s*(?:ml|g|gm)\b|1500ml)/i.test(t)) {
    return 1.5;
  }

  // Check 1 Litre / 1000ml / 1kg / 1000g / 1ltr / 1000 ML / 1000ML
  if (
    /(?:\b1\s*(?:l|ltr|litre|litres|liter|liters|kg)\b|\b1000\s*(?:ml|g|gm)\b|\b1\.0\s*(?:l|ltr|litre|kg)\b|1ltr|1litre|1000ml|1000g|1000gm|\b1000\b)/i.test(t) &&
    !/(?:100\s*ml|130\s*ml|140\s*ml|150\s*ml|160\s*ml|180\s*ml)/i.test(t)
  ) {
    return 1.0;
  }

  // Check 500ml / 0.5L / Half Litre
  if (/(?:\b500\s*(?:ml|g|gm)\b|\b0\.5\s*(?:l|ltr|litre|kg)\b|half\s*(?:litre|ltr|l)|500ml|500g|500gm)/i.test(t)) {
    return 0.5;
  }

  // Check 250ml / 0.25L / Quarter Litre
  if (/(?:\b250\s*(?:ml|g|gm)\b|\b0\.25\s*(?:l|ltr|litre|kg)\b|250ml|250g)/i.test(t)) {
    return 0.25;
  }

  // Check 200ml / 0.2L
  if (/(?:\b200\s*(?:ml|g|gm)\b|\b0\.2\s*(?:l|ltr|litre|kg)\b|200ml|200g)/i.test(t)) {
    return 0.2;
  }

  // Generic N Litre fallback (e.g. 4L, 5L)
  const genericLitreMatch = t.match(/\b(\d+(?:\.\d+)?)\s*(?:l|ltr|litre|litres|liter|liters)\b/i);
  if (genericLitreMatch) {
    const parsedL = parseFloat(genericLitreMatch[1]);
    if (!isNaN(parsedL) && parsedL >= 0.5 && parsedL <= 50) {
      return parsedL;
    }
  }

  return null;
}

/**
 * Resolves the unit volume in Litres for a delivery or product.
 * Textual representations of volume (e.g. "1 Litre", "1000 ML[83]", "1ltr", "1000ml", "1 kg")
 * take precedence over potentially outdated or defaulted numeric snapshots.
 */
function getDeliveryUnitVolumeLitres(delivery, product = null) {
  // 1. Text override from delivery record snapshot (actual item delivered)
  const deliveryText = [delivery?.variant_snapshot, delivery?.product_name_snapshot].filter(Boolean).join(' ');
  const deliveryVol = parseVolumeFromText(deliveryText);
  if (deliveryVol !== null) return deliveryVol;

  // 2. Text override from product master
  const productText = [product?.variant_label, product?.name].filter(Boolean).join(' ');
  const productVol = parseVolumeFromText(productText);
  if (productVol !== null) return productVol;

  // 3. Numeric snapshot from delivery
  if (delivery?.unit_volume_litres_snapshot !== undefined && delivery?.unit_volume_litres_snapshot !== null) {
    const parsed = parseFloat(delivery.unit_volume_litres_snapshot);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed > 10 ? parseFloat((parsed / 1000).toFixed(3)) : parsed;
    }
  }

  // 4. Numeric volume from product master
  if (product?.unit_volume_litres !== undefined && product?.unit_volume_litres !== null) {
    const parsed = parseFloat(product.unit_volume_litres);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed > 10 ? parseFloat((parsed / 1000).toFixed(3)) : parsed;
    }
  }

  // Standard Nandini milk default is 500 ml (0.5 L)
  return 0.5;
}

/**
 * Calculates the required coupon count for a milk delivery.
 * Base unit: 1 standard coupon = 500 ml (0.5 Litre) milk packet.
 * - 500 ml packet (0.5L) = 1 coupon per packet
 * - 1 Litre packet (1.0L) = 2 coupons per packet (1.0 / 0.5 = 2 coupons)
 * - 1.5 Litre packet (1.5L) = 3 coupons per packet
 * - 2 Litre packet (2.0L) = 4 coupons per packet
 * Formula: packets * Math.max(1, Math.round(vol / 0.5))
 */
function calculateCouponsForDelivery(delivery, product = null) {
  const qty = Math.max(0, parseInt(delivery.quantity, 10) || 0);
  if (qty <= 0) return 0;

  const vol = getDeliveryUnitVolumeLitres(delivery, product);
  const couponsPerPacket = Math.max(1, Math.round(vol / 0.5));
  return qty * couponsPerPacket;
}

/**
 * Synchronize coupon deduction for a delivery to match its current status & quantity.
 * Fully idempotent and self-healing:
 * - If delivery is DELIVERED with volume V, coupons = packets * (volume / 0.5L) (1L packet = 2 coupons).
 * - If delivery is SKIPPED / PENDING / MISSED, exactly 0 coupons will be deducted.
 * - If quantity was increased, the extra difference is deducted.
 * - If quantity was decreased, the difference is restored.
 */
async function syncCouponsForDelivery(deliveryId, options = {}) {
  if (!deliveryId) return null;

  const delPre = await db.prepare('SELECT id, customer_id FROM deliveries WHERE id = ?').get(deliveryId);
  if (!delPre || !delPre.customer_id) return null;

  return await withCustomerCouponTxLock(delPre.customer_id, async () => {
    if (typeof db.query === 'function') {
      await db.prepare('SELECT id FROM deliveries WHERE id = ? FOR UPDATE').get(deliveryId);
    }

    const delivery = await db.prepare('SELECT * FROM deliveries WHERE id = ?').get(deliveryId);
    if (!delivery || !delivery.customer_id) return null;

    const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(delivery.customer_id);
    if (!customer) return null;

    const hasBooks = await db.prepare('SELECT 1 FROM coupon_books WHERE customer_id = ? LIMIT 1').get(customer.id);
    const hasCoupons = (parseInt(customer.coupon_balance, 10) || 0) > 0;
    const hadPastDeduction = await db.prepare(`
      SELECT 1 FROM coupon_transactions WHERE delivery_id = ? AND transaction_type = 'DELIVERY_USAGE' LIMIT 1
    `).get(delivery.id);

    if (!hasBooks && !hasCoupons && !hadPastDeduction && customer.billing_type !== 'COUPON') {
      return null; // Not a coupon customer or no books issued and no past usage
    }

    // Check if delivery product is coupon-eligible (Milk products or products with a specific coupon book)
    let isCouponEligible = false;
    let prodObj = null;
    if (delivery.product_id) {
      prodObj = await db.prepare('SELECT id, name, category, variant_label, unit_volume_litres, is_coupon_eligible FROM products WHERE id = ?').get(delivery.product_id);
      if (prodObj) {
        isCouponEligible = prodObj.is_coupon_eligible === 1 || prodObj.category === 'Milk' || prodObj.category === 'MILK';
      } else {
        isCouponEligible = (delivery.category_snapshot === 'Milk' || delivery.category_snapshot === 'MILK');
      }
    } else if (delivery.category_snapshot) {
      isCouponEligible = (delivery.category_snapshot === 'Milk' || delivery.category_snapshot === 'MILK');
    } else if (delivery.product_name_snapshot) {
      const nameLower = delivery.product_name_snapshot.toLowerCase();
      isCouponEligible = nameLower.includes('milk') && !nameLower.includes('curd');
    }

    const isCurd = (delivery.category_snapshot || '').toLowerCase().includes('curd') ||
                   (prodObj?.category || '').toLowerCase().includes('curd') ||
                   (delivery.product_name_snapshot || '').toLowerCase().includes('curd');

    // Also check if customer holds a coupon book for this product_id or for Curd category (even if currently exhausted or used)
    if (!isCouponEligible && delivery.product_id) {
      if (isCurd) {
        const hasCurdBook = await db.prepare(`
          SELECT 1 FROM coupon_books cb
          LEFT JOIN products p ON cb.product_id = p.id
          WHERE cb.customer_id = ? 
            AND (cb.status = 'ACTIVE' OR cb.used_coupons > 0)
            AND (cb.product_id = ? OR p.category IN ('Curd', 'CURD') OR LOWER(COALESCE(p.name, '')) LIKE '%curd%')
          LIMIT 1
        `).get(customer.id, delivery.product_id);
        if (hasCurdBook) isCouponEligible = true;
      } else {
        const hasProductBook = await db.prepare(`
          SELECT 1 FROM coupon_books 
          WHERE customer_id = ? AND product_id = ? 
            AND (status = 'ACTIVE' OR used_coupons > 0)
          LIMIT 1
        `).get(customer.id, delivery.product_id);
        if (hasProductBook) isCouponEligible = true;
      }
    }

    // 1. Determine target coupons to deduct for this delivery
    let targetCoupons;
    if (!isCouponEligible) {
      // Non-coupon products (Curd, Ghee, Sweets, etc. without specific book) NEVER consume coupons!
      targetCoupons = 0;
    } else if (options.forceTarget !== undefined) {
      targetCoupons = Math.max(0, parseInt(options.forceTarget, 10) || 0);
    } else {
      const isDelivered = delivery.status === 'DELIVERED';
      targetCoupons = isDelivered ? calculateCouponsForDelivery(delivery, prodObj) : 0;
    }

    // 2. Determine current net coupons deducted in coupon_transactions for this delivery
    const currentCheck = await db.prepare(`
      SELECT COALESCE(SUM(
        CASE 
          WHEN transaction_type = 'DELIVERY_USAGE' THEN ABS(change_amount)
          WHEN transaction_type = 'DELIVERY_REVERTED' THEN -ABS(change_amount)
          ELSE 0
        END
      ), 0) as net_deducted
      FROM coupon_transactions
      WHERE delivery_id = ?
    `).get(delivery.id);

    const currentNetDeducted = parseInt(currentCheck?.net_deducted, 10) || 0;
    const currentBal = parseInt(customer.coupon_balance, 10) || 0;

    // Never auto-deduct because of historical negative anomaly, and never re-restore if nothing is owed
    if (targetCoupons === 0 && currentNetDeducted <= 0) {
      return { inSync: true, netDeducted: currentNetDeducted, balanceAfter: currentBal, deducted: 0, restored: 0 };
    }

    const diff = targetCoupons - currentNetDeducted;
    if (diff === 0) {
      return { inSync: true, netDeducted: currentNetDeducted, balanceAfter: currentBal, deducted: 0, restored: 0 };
    }

    const txDate = delivery.delivery_date || new Date().toISOString().slice(0, 10);
    const prodId = delivery.product_id ? parseInt(delivery.product_id, 10) : null;
    const prodDisplay = [
      delivery.product_name_snapshot || prodObj?.name || (isCurd ? 'Curd' : 'Milk'),
      delivery.variant_snapshot || prodObj?.variant_label || ''
    ].filter(Boolean).join(' ');
    const actorText = options.actorName
      ? `${options.actorName}${options.userId ? ` (User #${options.userId})` : ''}`
      : (options.userId ? `User #${options.userId}` : (delivery.delivery_boy_id ? `Delivery Boy #${delivery.delivery_boy_id}` : 'System'));
    const reasonText = options.reason || (diff > 0
      ? `Delivery #${delivery.id} ${delivery.status}`
      : `Delivery #${delivery.id} ${delivery.status !== 'DELIVERED' ? `reverted (${delivery.status})` : 'quantity reduced'}`);

    if (diff > 0) {
      // Need to deduct `diff` more coupons
      const qtyToDeduct = diff;
      let activeBooks = [];

      if (prodId) {
        if (isCurd) {
          // For curd deliveries, only deduct from Curd coupon books (or exact product)
          activeBooks = await db.prepare(`
            SELECT cb.*, p.category as prod_category, p.name as prod_name
            FROM coupon_books cb
            LEFT JOIN products p ON cb.product_id = p.id
            WHERE cb.customer_id = ? AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
              AND (
                cb.product_id = ?
                OR p.category IN ('Curd', 'CURD')
                OR LOWER(COALESCE(p.name, '')) LIKE '%curd%'
              )
            ORDER BY (CASE WHEN cb.product_id = ? THEN 0 ELSE 1 END), cb.issue_date ASC, cb.id ASC
          `).all(customer.id, prodId, prodId);
        } else {
          // For milk deliveries, deduct from exact product, universal book, or non-curd milk books
          activeBooks = await db.prepare(`
            SELECT cb.*, p.category as prod_category, p.name as prod_name
            FROM coupon_books cb
            LEFT JOIN products p ON cb.product_id = p.id
            WHERE cb.customer_id = ? AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
              AND (
                cb.product_id = ?
                OR cb.product_id IS NULL
                OR (
                  NOT EXISTS (
                    SELECT 1 FROM coupon_books cb2 
                    WHERE cb2.customer_id = cb.customer_id 
                      AND cb2.status = 'ACTIVE' 
                      AND cb2.remaining_coupons > 0 
                      AND (cb2.product_id = ? OR cb2.product_id IS NULL)
                  )
                  AND (cb.product_id IS NULL OR p.category IN ('Milk', 'MILK'))
                  AND LOWER(COALESCE(p.category, '')) NOT LIKE '%curd%'
                  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%curd%'
                )
              )
            ORDER BY (CASE WHEN cb.product_id = ? THEN 0 WHEN cb.product_id IS NULL THEN 1 ELSE 2 END), cb.issue_date ASC, cb.id ASC
          `).all(customer.id, prodId, prodId, prodId);
        }
      } else {
        activeBooks = await db.prepare(`
          SELECT cb.*, p.category as prod_category, p.name as prod_name
          FROM coupon_books cb
          LEFT JOIN products p ON cb.product_id = p.id
          WHERE cb.customer_id = ? AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
            AND (cb.product_id IS NULL OR (LOWER(COALESCE(p.category, '')) NOT LIKE '%curd%' AND LOWER(COALESCE(p.name, '')) NOT LIKE '%curd%'))
          ORDER BY (CASE WHEN cb.product_id IS NULL THEN 0 ELSE 1 END), cb.issue_date ASC, cb.id ASC
        `).all(customer.id);
      }

      const activeBeforeRow = await db.prepare(`
        SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining
        FROM coupon_books
        WHERE customer_id = ? AND status = 'ACTIVE'
      `).get(customer.id);
      const activeRemainingBefore = parseInt(activeBeforeRow?.total_remaining, 10) || 0;
      const unbookedCarryoverBefore = Math.max(0, currentBal - activeRemainingBefore);

      let remainingToDeduct = qtyToDeduct;
      let actualDeducted = 0;
      let unbookedDeducted = 0;
      const deductionsPerBook = [];

      for (const book of activeBooks) {
        if (remainingToDeduct <= 0) break;
        const canDeduct = Math.min(book.remaining_coupons, remainingToDeduct);
        if (canDeduct <= 0) continue;

        const newRemaining = Math.max(0, book.remaining_coupons - canDeduct);
        const newUsed = Math.max(0, book.total_coupons - newRemaining);
        const newStatus = newRemaining === 0 ? 'EXHAUSTED' : 'ACTIVE';

        await db.prepare(`
          UPDATE coupon_books
          SET used_coupons = ?, remaining_coupons = ?, status = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(newUsed, newRemaining, newStatus, book.id);

        deductionsPerBook.push({ bookId: book.id, amount: canDeduct });
        remainingToDeduct -= canDeduct;
        actualDeducted += canDeduct;
      }

      // Only deduct unbooked manual carryover if true unbooked carryover exists (never draw against active books)
      if (remainingToDeduct > 0 && unbookedCarryoverBefore > 0) {
        const fromBal = Math.min(remainingToDeduct, unbookedCarryoverBefore);
        if (fromBal > 0) {
          deductionsPerBook.push({ bookId: null, amount: fromBal });
          remainingToDeduct -= fromBal;
          actualDeducted += fromBal;
          unbookedDeducted += fromBal;
        }
      }

      if (actualDeducted <= 0) {
        return { inSync: true, netDeducted: currentNetDeducted, balanceAfter: currentBal, deducted: 0, restored: 0 };
      }

      // Recompute customer balance accurately (active books + remaining unbooked carryover)
      const bookStats = await db.prepare(`
        SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining,
               COUNT(*) as book_count
        FROM coupon_books
        WHERE customer_id = ? AND status = 'ACTIVE'
      `).get(customer.id);

      const bookTotal = parseInt(bookStats?.total_remaining, 10) || 0;
      const bookCount = parseInt(bookStats?.book_count, 10) || 0;
      const remainingUnbooked = Math.max(0, unbookedCarryoverBefore - unbookedDeducted);
      const newBal = bookCount > 0 ? (bookTotal + remainingUnbooked) : Math.max(0, currentBal - actualDeducted);

      await db.prepare(`
        UPDATE customers
        SET coupon_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(newBal, customer.id);

      // Insert separate usage transaction for each book used (guarantees 100% reversible tracking)
      for (const dItem of deductionsPerBook) {
        await db.prepare(`
          INSERT INTO coupon_transactions (
            customer_id, coupon_book_id, delivery_id, change_amount, balance_after,
            transaction_type, transaction_date, notes, agent_id, created_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            'DELIVERY_USAGE', ?, ?, ?, datetime('now', 'localtime')
          )
        `).run(
          customer.id,
          dItem.bookId,
          delivery.id,
          -dItem.amount,
          newBal,
          txDate,
          `[DEDUCTION] ${delivery.quantity}x ${prodDisplay} (${txDate}) [-${dItem.amount} coupon(s)] | Reason: ${reasonText} | By: ${actorText}`,
          delivery.agent_id || customer.agent_id || 1
        );
      }

      return { deducted: actualDeducted, restored: 0, balanceAfter: newBal, netDeducted: currentNetDeducted + actualDeducted };
    } else {
      // diff < 0: Need to restore `Math.abs(diff)` coupons back
      const restoreQty = Math.abs(diff);
      if (restoreQty <= 0) {
        return { inSync: true, netDeducted: currentNetDeducted, balanceAfter: currentBal, deducted: 0, restored: 0 };
      }

      const activeBeforeRow = await db.prepare(`
        SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining
        FROM coupon_books
        WHERE customer_id = ? AND status = 'ACTIVE'
      `).get(customer.id);
      const activeRemainingBefore = parseInt(activeBeforeRow?.total_remaining, 10) || 0;
      const unbookedCarryoverBefore = Math.max(0, currentBal - activeRemainingBefore);

      // Build chronological un-reverted stack for this delivery so re-deliver + re-revert restores the exact active book(s)
      const deliveryTxs = await db.prepare(`
        SELECT id, coupon_book_id, change_amount, transaction_type
        FROM coupon_transactions
        WHERE delivery_id = ? AND transaction_type IN ('DELIVERY_USAGE', 'DELIVERY_REVERTED')
        ORDER BY id ASC
      `).all(delivery.id);

      const unRevertedEntries = [];
      for (const tx of deliveryTxs) {
        const qty = Math.abs(parseInt(tx.change_amount, 10) || 0);
        if (qty <= 0) continue;
        if (tx.transaction_type === 'DELIVERY_USAGE') {
          unRevertedEntries.push({ bookId: tx.coupon_book_id || null, qty });
        } else if (tx.transaction_type === 'DELIVERY_REVERTED') {
          let rem = qty;
          for (let i = unRevertedEntries.length - 1; i >= 0 && rem > 0; i--) {
            if (unRevertedEntries[i].qty <= 0) continue;
            const take = Math.min(rem, unRevertedEntries[i].qty);
            unRevertedEntries[i].qty -= take;
            rem -= take;
          }
        }
      }

      let remainingToRestore = restoreQty;
      let primaryBookId = null;
      let unbookedToRestore = 0;

      // 1. Restore LIFO into the exact un-reverted book(s) or unbooked pool used for this delivery
      for (let i = unRevertedEntries.length - 1; i >= 0 && remainingToRestore > 0; i--) {
        const entry = unRevertedEntries[i];
        if (entry.qty <= 0) continue;
        const targetTake = Math.min(remainingToRestore, entry.qty);

        if (entry.bookId === null) {
          unbookedToRestore += targetTake;
          remainingToRestore -= targetTake;
          continue;
        }

        const book = await db.prepare('SELECT * FROM coupon_books WHERE id = ?').get(entry.bookId);
        if (book && book.remaining_coupons < book.total_coupons) {
          primaryBookId = primaryBookId || book.id;
          const maxBookCanTake = Math.max(0, book.total_coupons - book.remaining_coupons);
          const canRestore = Math.min(targetTake, maxBookCanTake);
          if (canRestore > 0) {
            const restoredRemaining = Math.min(book.total_coupons, book.remaining_coupons + canRestore);
            const restoredUsed = Math.max(0, book.total_coupons - restoredRemaining);
            const restoredStatus = restoredRemaining > 0 ? 'ACTIVE' : 'EXHAUSTED';

            await db.prepare(`
              UPDATE coupon_books
              SET remaining_coupons = ?, used_coupons = ?, status = ?, updated_at = datetime('now', 'localtime')
              WHERE id = ?
            `).run(restoredRemaining, restoredUsed, restoredStatus, book.id);

            remainingToRestore -= canRestore;
          }
        }
      }

      // 2. Fallback if a book-backed deduction couldn't fit back into its original book (e.g. edited/deleted)
      if (remainingToRestore > 0) {
        const availableBooks = await db.prepare(`
          SELECT * FROM coupon_books
          WHERE customer_id = ? AND remaining_coupons < total_coupons
          ORDER BY (CASE WHEN status = 'EXHAUSTED' THEN 0 ELSE 1 END), updated_at DESC, id DESC
        `).all(customer.id);

        for (const book of availableBooks) {
          if (remainingToRestore <= 0) break;
          primaryBookId = primaryBookId || book.id;
          const maxBookCanTake = Math.max(0, book.total_coupons - book.remaining_coupons);
          const canRestore = Math.min(remainingToRestore, maxBookCanTake);
          if (canRestore <= 0) continue;

          const restoredRemaining = Math.min(book.total_coupons, book.remaining_coupons + canRestore);
          const restoredUsed = Math.max(0, book.total_coupons - restoredRemaining);
          const restoredStatus = restoredRemaining > 0 ? 'ACTIVE' : 'EXHAUSTED';

          await db.prepare(`
            UPDATE coupon_books
            SET remaining_coupons = ?, used_coupons = ?, status = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(restoredRemaining, restoredUsed, restoredStatus, book.id);

          remainingToRestore -= canRestore;
        }
      }

      // 3. Recompute true customer balance (active books + preserved/restored unbooked carryover)
      const bookStats = await db.prepare(`
        SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining,
               COUNT(*) as book_count
        FROM coupon_books
        WHERE customer_id = ? AND status = 'ACTIVE'
      `).get(customer.id);

      const activeBookTotal = parseInt(bookStats?.total_remaining, 10) || 0;
      const totalBookCount = parseInt(bookStats?.book_count, 10) || 0;
      const unbookedAfter = unbookedCarryoverBefore + unbookedToRestore + remainingToRestore;
      const newBal = totalBookCount > 0
        ? (activeBookTotal + unbookedAfter)
        : (currentBal + restoreQty);

      await db.prepare(`
        UPDATE customers
        SET coupon_balance = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(newBal, customer.id);

      // 4. Record DELIVERY_REVERTED transaction
      const lastUsedBookTx = [...unRevertedEntries].reverse().find(e => e.bookId !== null);
      await db.prepare(`
        INSERT INTO coupon_transactions (
          customer_id, coupon_book_id, delivery_id, change_amount, balance_after,
          transaction_type, transaction_date, notes, agent_id, created_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          'DELIVERY_REVERTED', ?, ?, ?, datetime('now', 'localtime')
        )
      `).run(
        customer.id,
        primaryBookId || lastUsedBookTx?.bookId || null,
        delivery.id,
        restoreQty,
        newBal,
        txDate,
        `[RESTORATION] ${delivery.quantity}x ${prodDisplay} (${txDate}) [+${restoreQty} coupon(s) restored] | Net: ${targetCoupons} | Reason: ${reasonText} | By: ${actorText}`,
        delivery.agent_id || customer.agent_id || 1
      );

      return { deducted: 0, restored: restoreQty, balanceAfter: newBal, netDeducted: currentNetDeducted - restoreQty };
    }
  });
}

/**
 * Deduct coupons for a delivery when marked DELIVERED (delegates to syncCouponsForDelivery)
 */
async function deductCouponsForDelivery(delivery) {
  if (!delivery) return null;
  const dId = delivery.id || delivery;
  const opts = {};
  if (delivery.forceTarget !== undefined) {
    opts.forceTarget = delivery.forceTarget;
  }
  return await syncCouponsForDelivery(dId, opts);
}

/**
 * Revert coupons if a delivery is un-delivered / skipped / missed / deleted (delegates to syncCouponsForDelivery)
 */
async function revertCouponsForDelivery(deliveryId) {
  if (!deliveryId) return null;
  const res = await syncCouponsForDelivery(deliveryId, { forceTarget: 0 });
  await db.prepare("UPDATE deliveries SET status = 'SKIPPED', updated_at = datetime('now', 'localtime') WHERE id = ? AND status = 'DELIVERED'").run(deliveryId);
  return res;
}

/**
 * Inspects how many pending/unrecovered coupons a customer currently owes from DELIVERED
 * coupon-eligible milk deliveries where net coupons deducted < required coupons.
 */
async function getCustomerCouponTrackingStartDate(customerId) {
  if (!customerId) return null;
  const row = await db.prepare(`
    SELECT MIN(issue_date) as first_issue_date
    FROM coupon_books
    WHERE customer_id = ? AND status != 'CANCELLED'
  `).get(customerId);
  return row?.first_issue_date ? String(row.first_issue_date).slice(0, 10) : null;
}

async function getCustomerPendingUnrecoveredInfo(customerId) {
  if (!customerId) {
    return { pendingCouponsCount: 0, pendingDeliveriesCount: 0, pendingByProduct: {} };
  }

  const trackingStartDate = await getCustomerCouponTrackingStartDate(customerId);
  if (!trackingStartDate) {
    return { pendingCouponsCount: 0, pendingDeliveriesCount: 0, pendingByProduct: {} };
  }

  const deliveries = await db.prepare(`
    SELECT d.id, d.product_id, d.product_name_snapshot, d.category_snapshot,
           d.variant_snapshot, d.unit_volume_litres_snapshot, d.quantity,
           p.name as prod_name, p.category as prod_category, p.variant_label as prod_variant,
           p.unit_volume_litres as prod_vol, p.is_coupon_eligible as prod_coupon_eligible,
           COALESCE((
             SELECT SUM(
               CASE
                 WHEN ct.transaction_type = 'DELIVERY_USAGE' THEN ABS(ct.change_amount)
                 WHEN ct.transaction_type = 'DELIVERY_REVERTED' THEN -ABS(ct.change_amount)
                 ELSE 0
               END
             ) FROM coupon_transactions ct WHERE ct.delivery_id = d.id
           ), 0) as net_deducted
    FROM deliveries d
    LEFT JOIN products p ON d.product_id = p.id
    WHERE d.customer_id = ? AND d.status = 'DELIVERED' AND d.quantity > 0
      AND d.delivery_date >= ?
  `).all(customerId, trackingStartDate);

  let pendingCouponsCount = 0;
  let pendingDeliveriesCount = 0;
  const pendingByProduct = {};

  for (const del of (deliveries || [])) {
    const prodNameLower = String(del.prod_name || del.product_name_snapshot || '').toLowerCase();
    const isCurd = String(del.prod_category || del.category_snapshot || '').toLowerCase().includes('curd') || prodNameLower.includes('curd');
    const isMilkText = prodNameLower.includes('milk') && !isCurd;
    const isEligible = !isCurd && (
      del.prod_coupon_eligible === 1 ||
      del.prod_category === 'Milk' || del.prod_category === 'MILK' ||
      del.category_snapshot === 'Milk' || del.category_snapshot === 'MILK' ||
      isMilkText
    );
    if (!isEligible) continue;

    const prodObj = del.prod_name ? {
      name: del.prod_name,
      category: del.prod_category,
      variant_label: del.prod_variant,
      unit_volume_litres: del.prod_vol
    } : null;

    const reqCoupons = calculateCouponsForDelivery(del, prodObj);
    const alreadyDeducted = Math.max(0, parseInt(del.net_deducted, 10) || 0);
    const missing = Math.max(0, reqCoupons - alreadyDeducted);
    if (missing > 0) {
      pendingCouponsCount += missing;
      pendingDeliveriesCount += 1;
      const pKey = del.product_id ? String(del.product_id) : 'UNIVERSAL';
      pendingByProduct[pKey] = (pendingByProduct[pKey] || 0) + missing;
    }
  }

  return { pendingCouponsCount, pendingDeliveriesCount, pendingByProduct };
}

/**
 * Automatically recover past deliveries that were delivered while coupon books were exhausted
 * (never reaching back before the customer's first coupon book issue_date).
 */
async function recoverCustomerUnrecoveredDeliveries(customerId, options = {}) {
  if (!customerId) return { recoveredDeliveriesCount: 0, recoveredCouponsCount: 0 };

  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return { recoveredDeliveriesCount: 0, recoveredCouponsCount: 0 };

  // Determine unbooked carryover balance to preserve if not explicitly passed
  const currentBalBefore = parseInt(customer.coupon_balance, 10) || 0;
  const activeBeforeRow = await db.prepare(`
    SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining
    FROM coupon_books
    WHERE customer_id = ? AND status = 'ACTIVE'
  `).get(customerId);
  const activeBeforeSum = parseInt(activeBeforeRow?.total_remaining, 10) || 0;
  const preservedUnbooked = options.preserveUnbookedCarryover !== undefined
    ? Math.max(0, parseInt(options.preserveUnbookedCarryover, 10) || 0)
    : Math.max(0, currentBalBefore - activeBeforeSum);

  // Check if customer has any active books with remaining coupons
  const activeBooks = await db.prepare(`
    SELECT * FROM coupon_books
    WHERE customer_id = ? AND status = 'ACTIVE' AND remaining_coupons > 0
    ORDER BY issue_date ASC, id ASC
  `).all(customerId);

  if (!activeBooks || activeBooks.length === 0) {
    return {
      customerId,
      customerName: customer.name,
      recoveredDeliveriesCount: 0,
      recoveredCouponsCount: 0,
      remainingCouponBalance: currentBalBefore
    };
  }

  const trackingStartDate = options.sinceDate || await getCustomerCouponTrackingStartDate(customerId) || getLocalDateString();

  // Find DELIVERED rows on or after trackingStartDate that still have missing or partial coupon deductions
  const deliveries = await db.prepare(`
    SELECT d.id, d.delivery_date, d.product_id, d.product_name_snapshot, d.category_snapshot,
           d.variant_snapshot, d.unit_volume_litres_snapshot, d.quantity, d.status,
           p.name as prod_name, p.category as prod_category, p.variant_label as prod_variant,
           p.unit_volume_litres as prod_vol, p.is_coupon_eligible as prod_coupon_eligible,
           COALESCE((
             SELECT SUM(
               CASE 
                 WHEN ct.transaction_type = 'DELIVERY_USAGE' THEN ABS(ct.change_amount)
                 WHEN ct.transaction_type = 'DELIVERY_REVERTED' THEN -ABS(ct.change_amount)
                 ELSE 0
               END
             ) FROM coupon_transactions ct WHERE ct.delivery_id = d.id
           ), 0) as net_deducted
    FROM deliveries d
    LEFT JOIN products p ON d.product_id = p.id
    WHERE d.customer_id = ? AND d.status = 'DELIVERED' AND d.quantity > 0
      AND d.delivery_date >= ?
    ORDER BY d.delivery_date ASC, d.id ASC
  `).all(customerId, trackingStartDate);

  let recoveredDeliveriesCount = 0;
  let recoveredCouponsCount = 0;

  for (const del of (deliveries || [])) {
    const prodNameLower = String(del.prod_name || del.product_name_snapshot || '').toLowerCase();
    const isCurd = String(del.prod_category || del.category_snapshot || '').toLowerCase().includes('curd') || prodNameLower.includes('curd');
    const isMilkText = prodNameLower.includes('milk') && !isCurd;
    const isEligible = del.prod_coupon_eligible === 1 ||
                       del.prod_category === 'Milk' || del.prod_category === 'MILK' ||
                       del.category_snapshot === 'Milk' || del.category_snapshot === 'MILK' ||
                       isMilkText;
    if (!isEligible) continue;

    const reqCoupons = calculateCouponsForDelivery(del, del.prod_name ? {
      name: del.prod_name,
      category: del.prod_category,
      variant_label: del.prod_variant,
      unit_volume_litres: del.prod_vol
    } : null);
    if ((parseInt(del.net_deducted, 10) || 0) >= reqCoupons) continue;

    // Check if there are still active books with remaining coupons
    const hasRemaining = await db.prepare(`
      SELECT 1 FROM coupon_books
      WHERE customer_id = ? AND status = 'ACTIVE' AND remaining_coupons > 0
      LIMIT 1
    `).get(customerId);
    if (!hasRemaining) break;

    const syncRes = await syncCouponsForDelivery(del.id);
    if (syncRes && syncRes.deducted > 0) {
      recoveredDeliveriesCount += 1;
      recoveredCouponsCount += syncRes.deducted;
    }
  }

  // Clear any dangling pending debt for coupon customers (milk covered by coupon books)
  if (customer.billing_type === 'COUPON') {
    await db.prepare(`
      UPDATE customers
      SET pending_balance = 0, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(customerId);
  }

  // Recalculate true aggregate balance (active books + any preserved unbooked carryover)
  const sumRow = await db.prepare(`
    SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining
    FROM coupon_books
    WHERE customer_id = ? AND status = 'ACTIVE'
  `).get(customerId);

  const activeBookTotal = parseInt(sumRow?.total_remaining, 10) || 0;
  const finalBal = activeBookTotal + preservedUnbooked;

  await db.prepare(`
    UPDATE customers
    SET coupon_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(finalBal, customerId);

  return {
    customerId,
    customerName: customer.name,
    recoveredDeliveriesCount,
    recoveredCouponsCount,
    remainingCouponBalance: finalBal
  };
}

/**
 * Reconcile all customer deliveries for an agent to guarantee 100% coupon balance accuracy
 */
async function reconcileAllCustomerCoupons(agentId = 1) {
  try {
    // 1. Self-healing: Fix any coupon books where status desynced from remaining_coupons
    await db.prepare(`
      UPDATE coupon_books
      SET status = 'ACTIVE', updated_at = datetime('now', 'localtime')
      WHERE remaining_coupons > 0 AND status = 'EXHAUSTED'
    `).run();

    await db.prepare(`
      UPDATE coupon_books
      SET status = 'EXHAUSTED', updated_at = datetime('now', 'localtime')
      WHERE remaining_coupons = 0 AND status = 'ACTIVE'
    `).run();

    // 2. Self-healing: Ensure customers with books have coupon_balance matching sum of active books
    const couponCustsWithBooks = await db.prepare(`
      SELECT c.id, c.name, c.coupon_balance,
             COALESCE(SUM(cb.remaining_coupons), 0) as true_active_balance
      FROM customers c
      JOIN coupon_books cb ON cb.customer_id = c.id
      WHERE (c.agent_id = ? OR c.agent_id IS NULL OR ? = 1)
        AND cb.status = 'ACTIVE'
      GROUP BY c.id, c.name, c.coupon_balance
    `).all(agentId, agentId);

    for (const cust of (couponCustsWithBooks || [])) {
      const trueBal = parseInt(cust.true_active_balance, 10) || 0;
      if (cust.coupon_balance !== trueBal) {
        await db.prepare(`
          UPDATE customers
          SET coupon_balance = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(trueBal, cust.id);
      }
    }

    const targetCusts = await db.prepare(`
      SELECT DISTINCT c.id, c.name
      FROM customers c
      WHERE (c.agent_id = ? OR c.agent_id IS NULL OR ? = 1)
        AND (c.billing_type = 'COUPON' OR c.coupon_balance > 0 OR EXISTS (SELECT 1 FROM coupon_books cb WHERE cb.customer_id = c.id))
        AND EXISTS (
          SELECT 1 FROM deliveries d
          WHERE d.customer_id = c.id AND d.status = 'DELIVERED'
            AND (
              COALESCE((
                SELECT SUM(
                  CASE 
                    WHEN ct.transaction_type = 'DELIVERY_USAGE' THEN ABS(ct.change_amount)
                    WHEN ct.transaction_type = 'DELIVERY_REVERTED' THEN -ABS(ct.change_amount)
                    ELSE 0
                  END
                ) FROM coupon_transactions ct WHERE ct.delivery_id = d.id
              ), 0) = 0
            )
        )
      ORDER BY c.id ASC
    `).all(agentId, agentId);

    const details = [];
    let totalRecoveredDeliveries = 0;
    let totalRecoveredCoupons = 0;

    for (const c of (targetCusts || [])) {
      const res = await recoverCustomerUnrecoveredDeliveries(c.id);
      if (res && res.recoveredCouponsCount > 0) {
        totalRecoveredDeliveries += res.recoveredDeliveriesCount;
        totalRecoveredCoupons += res.recoveredCouponsCount;
        details.push(res);
      }
    }

    return {
      success: true,
      totalCustomersChecked: targetCusts.length,
      totalRecoveredDeliveries,
      totalRecoveredCoupons,
      details
    };
  } catch (err) {
    console.warn('reconcileAllCustomerCoupons warning:', err.message);
    throw err;
  }
}

/**
 * Manual coupon balance adjustment
 */
async function adjustCouponBalance({ customerId, changeAmount, reason = '', agentId = 1 }) {
  const customer = await db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) throw new Error('Customer not found');

  const diff = parseInt(changeAmount, 10);
  if (isNaN(diff) || diff === 0) throw new Error('Change amount must be a non-zero integer');

  const currentBal = parseInt(customer.coupon_balance, 10) || 0;
  const newBal = Math.max(0, currentBal + diff);

  await db.prepare(`
    UPDATE customers
    SET coupon_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(newBal, customerId);

  const todayStr = new Date().toISOString().slice(0, 10);
  await db.prepare(`
    INSERT INTO coupon_transactions (
      customer_id, coupon_book_id, delivery_id, change_amount, balance_after,
      transaction_type, transaction_date, notes, agent_id, created_at
    ) VALUES (
      ?, NULL, NULL, ?, ?,
      'MANUAL_ADJUSTMENT', ?, ?, ?, datetime('now', 'localtime')
    )
  `).run(
    customerId,
    diff,
    newBal,
    todayStr,
    `Manual adjustment: ${diff > 0 ? `+${diff}` : diff} coupons (${reason || 'Admin adjustment'})`,
    agentId || customer.agent_id || 1
  );

  return { newCouponBalance: newBal };
}

/**
 * Update / Edit / Modify an existing coupon book
 */
async function updateCouponBook({
  bookId,
  bookNumber,
  productId,
  totalCoupons,
  usedCoupons,
  remainingCoupons,
  pricePaid,
  paymentMethod,
  issueDate,
  status,
  notes,
  agentId = 1,
  recoverPending = false
}) {
  const book = await db.prepare('SELECT * FROM coupon_books WHERE id = ?').get(bookId);
  if (!book) {
    throw new Error('Coupon book not found');
  }

  const newBookNumber = bookNumber !== undefined ? (bookNumber?.trim() || book.book_number) : book.book_number;

  let newProductId = book.product_id;
  if (productId !== undefined) {
    if (productId === '' || productId === null || productId === 'ALL') {
      newProductId = null;
    } else {
      newProductId = parseInt(productId, 10) || null;
    }
  }

  let newTotal = totalCoupons !== undefined ? parseInt(totalCoupons, 10) : book.total_coupons;
  if (isNaN(newTotal) || newTotal <= 0) newTotal = book.total_coupons;

  let newRemaining = remainingCoupons !== undefined ? parseInt(remainingCoupons, 10) : book.remaining_coupons;
  if (isNaN(newRemaining) || newRemaining < 0) newRemaining = 0;

  let newUsed = usedCoupons !== undefined ? parseInt(usedCoupons, 10) : book.used_coupons;
  if (isNaN(newUsed) || newUsed < 0) {
    newUsed = Math.max(0, newTotal - newRemaining);
  }

  let newStatus = status || book.status;
  if (newRemaining === 0) {
    newStatus = 'EXHAUSTED';
  } else if (newRemaining > 0) {
    newStatus = 'ACTIVE';
  }

  const newPricePaid = pricePaid !== undefined ? parseFloat(pricePaid) : book.price_paid;
  const newPaymentMethod = paymentMethod || book.payment_method;
  const newIssueDate = issueDate || book.issue_date;
  const newNotes = notes !== undefined ? notes : book.notes;

  await db.prepare(`
    UPDATE coupon_books
    SET book_number = ?, product_id = ?, total_coupons = ?, used_coupons = ?,
        remaining_coupons = ?, price_paid = ?, payment_method = ?,
        issue_date = ?, status = ?, notes = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(
    newBookNumber,
    newProductId,
    newTotal,
    newUsed,
    newRemaining,
    newPricePaid,
    newPaymentMethod,
    newIssueDate,
    newStatus,
    newNotes,
    bookId
  );

  // Recalculate customer aggregate active coupon balance
  const sumRow = await db.prepare(`
    SELECT COALESCE(SUM(remaining_coupons), 0) as total_remaining
    FROM coupon_books
    WHERE customer_id = ? AND status = 'ACTIVE'
  `).get(book.customer_id);

  const updatedBalance = parseInt(sumRow?.total_remaining, 10) || 0;

  await db.prepare(`
    UPDATE customers
    SET coupon_balance = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(updatedBalance, book.customer_id);

  // Only recover unrecovered deliveries if explicitly requested (preserve manual remaining edits)
  if (recoverPending === true && newRemaining > 0) {
    await recoverCustomerUnrecoveredDeliveries(book.customer_id);
  }

  const updatedBook = await db.prepare(`
    SELECT cb.*, p.name as product_name, p.variant_label as product_variant
    FROM coupon_books cb
    LEFT JOIN products p ON cb.product_id = p.id
    WHERE cb.id = ?
  `).get(bookId);

  const freshCust = await db.prepare('SELECT coupon_balance FROM customers WHERE id = ?').get(book.customer_id);

  return {
    book: updatedBook,
    newCouponBalance: parseInt(freshCust?.coupon_balance, 10) || updatedBalance
  };
}

/**
 * Get comprehensive coupon details for a customer
 */
async function getCustomerCouponDetails(customerId) {
  if (!customerId) return null;

  const customer = await db.prepare(`
    SELECT c.id, c.name, c.phone, c.address, c.customer_category, c.billing_type,
           c.coupon_balance, c.advance_balance, c.pending_balance, z.name as zone_name
    FROM customers c
    LEFT JOIN zones z ON c.zone_id = z.id
    WHERE c.id = ?
  `).get(customerId);

  if (!customer) return null;

  const [rawBooks, transactions, pendingInfo] = await Promise.all([
    db.prepare(`
      SELECT cb.*, p.name as product_name, p.variant_label as product_variant,
             p.selling_price as product_price
      FROM coupon_books cb
      LEFT JOIN products p ON cb.product_id = p.id
      WHERE cb.customer_id = ?
      ORDER BY cb.issue_date DESC, cb.id DESC
    `).all(customerId),
    db.prepare(`
      SELECT ct.*, cb.book_number
      FROM coupon_transactions ct
      LEFT JOIN coupon_books cb ON ct.coupon_book_id = cb.id
      WHERE ct.customer_id = ?
      ORDER BY ct.id DESC
      LIMIT 50
    `).all(customerId),
    getCustomerPendingUnrecoveredInfo(customerId)
  ]);

  const books = annotateArchivedCouponBooks(rawBooks);

  // Summary statistics & product balances
  const totalIssued = books.reduce((sum, b) => sum + (parseInt(b.total_coupons, 10) || 0), 0);
  const totalUsed = books.reduce((sum, b) => sum + (parseInt(b.used_coupons, 10) || 0), 0);
  const archivedBooksCount = books.filter(b => b.is_archived).length;

  const productBalancesMap = {};
  for (const b of books) {
    if (b.status === 'ACTIVE' && b.remaining_coupons > 0) {
      const key = b.product_id || 'UNIVERSAL';
      if (!productBalancesMap[key]) {
        productBalancesMap[key] = {
          productId: b.product_id || null,
          productName: b.product_name ? `${b.product_name} (${b.product_variant || ''})` : 'Universal / All Milk',
          remainingCoupons: 0,
          totalCoupons: 0
        };
      }
      productBalancesMap[key].remainingCoupons += b.remaining_coupons;
      productBalancesMap[key].totalCoupons += b.total_coupons;
    }
  }

  const productBalances = Object.values(productBalancesMap);

  return {
    customer,
    books,
    transactions,
    productBalances,
    summary: {
      totalBooks: books.length,
      archivedBooksCount,
      totalCouponsIssued: totalIssued,
      totalCouponsUsed: totalUsed,
      remainingCoupons: parseInt(customer.coupon_balance, 10) || 0,
      pendingCoupons: pendingInfo.pendingCouponsCount,
      pendingDeliveries: pendingInfo.pendingDeliveriesCount,
      pendingByProduct: pendingInfo.pendingByProduct,
      productBalances
    }
  };
}

/**
 * Month-End or Anytime Coupon Summary Report
 */
async function getCouponMonthEndSummary(agentId = 1, month = null) {
  const targetMonth = month || new Date().toISOString().slice(0, 7);

  // Get all customers who either:
  // 1. Have billing_type = 'COUPON'
  // 2. OR have coupon_balance > 0
  // 3. OR have any coupon book issued
  const customers = await db.prepare(`
    SELECT c.id, c.name, c.phone, c.flat_no, c.address, c.billing_type, c.coupon_balance,
           c.advance_balance, c.pending_balance, z.name as zone_name, r.name as route_name
    FROM customers c
    LEFT JOIN zones z ON c.zone_id = z.id
    LEFT JOIN routes r ON z.route_id = r.id
    WHERE (c.agent_id = ? OR c.agent_id IS NULL)
      AND (c.billing_type = 'COUPON' OR c.coupon_balance > 0 OR EXISTS (
        SELECT 1 FROM coupon_books cb WHERE cb.customer_id = c.id
      ))
    ORDER BY c.name ASC
  `).all(agentId);

  const report = [];

  for (const cust of customers) {
    const books = await db.prepare(`
      SELECT COUNT(*) as book_count, COALESCE(SUM(total_coupons), 0) as total_issued,
             COALESCE(SUM(price_paid), 0) as total_paid
      FROM coupon_books WHERE customer_id = ?
    `).get(cust.id);

    const hasBooks = (parseInt(books?.book_count, 10) || 0) > 0;

    // Coupons used in this specific month (net of any delivery reverts, tied to valid books)
    const monthUsage = hasBooks ? await db.prepare(`
      SELECT COALESCE(SUM(
        CASE 
          WHEN ct.transaction_type = 'DELIVERY_USAGE' THEN ABS(ct.change_amount)
          WHEN ct.transaction_type = 'DELIVERY_REVERTED' THEN -ABS(ct.change_amount)
          ELSE 0
        END
      ), 0) as used_in_month
      FROM coupon_transactions ct
      JOIN coupon_books cb ON ct.coupon_book_id = cb.id
      WHERE ct.customer_id = ? 
        AND ct.transaction_type IN ('DELIVERY_USAGE', 'DELIVERY_REVERTED')
        AND ct.transaction_date LIKE ?
    `).get(cust.id, `${targetMonth}%`) : { used_in_month: 0 };

    // All time coupons used (net of any delivery reverts, tied to valid books)
    const allTimeUsage = hasBooks ? await db.prepare(`
      SELECT COALESCE(SUM(
        CASE 
          WHEN ct.transaction_type = 'DELIVERY_USAGE' THEN ABS(ct.change_amount)
          WHEN ct.transaction_type = 'DELIVERY_REVERTED' THEN -ABS(ct.change_amount)
          ELSE 0
        END
      ), 0) as total_used
      FROM coupon_transactions ct
      JOIN coupon_books cb ON ct.coupon_book_id = cb.id
      WHERE ct.customer_id = ? 
        AND ct.transaction_type IN ('DELIVERY_USAGE', 'DELIVERY_REVERTED')
    `).get(cust.id) : { total_used: 0 };

    // Active product coupon breakdown
    const activeProductRows = await db.prepare(`
      SELECT cb.product_id, p.name as product_name, p.variant_label as product_variant,
             SUM(cb.remaining_coupons) as remaining
      FROM coupon_books cb
      LEFT JOIN products p ON cb.product_id = p.id
      WHERE cb.customer_id = ? AND cb.status = 'ACTIVE' AND cb.remaining_coupons > 0
      GROUP BY cb.product_id, p.name, p.variant_label
    `).all(cust.id);

    const productBreakdown = activeProductRows.map(pr => ({
      productId: pr.product_id,
      productName: pr.product_name ? `${pr.product_name} (${pr.product_variant || ''})` : 'Universal / All Milk',
      remaining: parseInt(pr.remaining, 10) || 0
    }));

    const remaining = parseInt(cust.coupon_balance, 10) || 0;
    const totalBooks = parseInt(books.book_count, 10) || 0;
    const pendingInfo = (remaining <= 0 || totalBooks > 0)
      ? await getCustomerPendingUnrecoveredInfo(cust.id)
      : { pendingCouponsCount: 0, pendingDeliveriesCount: 0 };

    let balanceStatus = 'ACTIVE';
    if (totalBooks === 0 && cust.billing_type === 'COUPON') balanceStatus = 'PRE_SYSTEM_COUPONS';
    else if (remaining <= 0) balanceStatus = 'EXHAUSTED';
    else if (remaining <= 5) balanceStatus = 'LOW';

    report.push({
      customerId: cust.id,
      customerName: cust.name,
      customerPhone: cust.phone,
      flatNo: cust.flat_no,
      zoneName: cust.zone_name || 'Unassigned',
      routeName: cust.route_name || '',
      billingType: cust.billing_type,
      totalBooks: parseInt(books.book_count, 10) || 0,
      totalCouponsIssued: parseInt(books.total_issued, 10) || 0,
      totalAmountPaid: parseFloat(books.total_paid) || 0,
      usedThisMonth: Math.max(0, parseInt(monthUsage?.used_in_month, 10) || 0),
      totalCouponsUsed: Math.max(0, parseInt(allTimeUsage?.total_used, 10) || 0),
      remainingCoupons: remaining,
      pendingCoupons: pendingInfo.pendingCouponsCount,
      pendingDeliveries: pendingInfo.pendingDeliveriesCount,
      productBreakdown,
      status: balanceStatus
    });
  }

  return {
    targetMonth,
    totalCouponCustomers: report.length,
    totalRemainingCoupons: report.reduce((sum, r) => sum + r.remainingCoupons, 0),
    totalUsedThisMonth: report.reduce((sum, r) => sum + r.usedThisMonth, 0),
    totalPendingCoupons: report.reduce((sum, r) => sum + (r.pendingCoupons || 0), 0),
    report
  };
}

module.exports = {
  issueCouponBook,
  updateCouponBook,
  deductCouponsForDelivery,
  revertCouponsForDelivery,
  syncCouponsForDelivery,
  getDeliveryUnitVolumeLitres,
  calculateCouponsForDelivery,
  reconcileAllCustomerCoupons,
  recoverCustomerUnrecoveredDeliveries,
  getCustomerPendingUnrecoveredInfo,
  annotateArchivedCouponBooks,
  adjustCouponBalance,
  getCustomerCouponDetails,
  getCouponMonthEndSummary,
  withCustomerCouponTxLock,
  calculateCouponsForDelivery,
  getDeliveryUnitVolumeLitres
};
