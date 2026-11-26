/**
 * Delivery Charge Calculation Service
 * 
 * CRITICAL BUSINESS RULES:
 * 1. Bulk / Hotel / Restaurant customers: Delivery Charge = ₹0 (unless explicitly configured).
 * 2. House customers with Milk rule:
 *    Delivery charge is calculated on the TOTAL QUANTITY (litres) of the SAME PRODUCT delivered to the SAME CUSTOMER on the SAME DAY:
 *    - <= 0.5 L (e.g., 500 ml) = ₹2.00
 *    - > 0.5 L (e.g., 1.0 L, 1.5 L, 2.0 L, 2.5 L, 3.0 L) = Total Litres × ₹3.00
 *    
 *    Examples for the SAME product:
 *    - 1 × 500 ml = 0.5 L -> ₹2.00
 *    - 2 × 500 ml = 1.0 L -> ₹3.00
 *    - 3 × 500 ml = 1.5 L -> ₹4.50
 *    - 4 × 500 ml = 2.0 L -> ₹6.00
 *    - 2 × 1 L    = 2.0 L -> ₹6.00
 *    - 1 × 1 L + 1 × 500 ml = 1.5 L -> ₹4.50
 * 
 * 3. Grouping must be based on actual PRODUCT identity/ID, not simply category.
 *    If two different products have MILK_RULE (e.g., Product A: 500ml and Product B: 500ml),
 *    they are NOT combined into 1.0L. Each product's total volume calculates independently (₹2 + ₹2 = ₹4).
 */

function calculateMilkDeliveryCharge(totalLitres, isCoupon = false) {
  if (totalLitres <= 0) return 0;
  // COUPON SYSTEM DELIVERY RULE:
  // Customers purchase coupon books in advance where each 500ml coupon has a flat ₹1.50 delivery charge (₹3.00/L).
  // 1 coupon (500ml / 0.5L) = ₹1.50
  // 2 coupons (1000ml / 1.0L) = ₹3.00
  // Delivery charge is strictly ₹3.00 per litre (vol × 3.0) with no minimum ₹2 step for 1 packet.
  if (isCoupon) {
    return parseFloat((totalLitres * 3.0).toFixed(2));
  }

  // Standard rule for HOUSE (Prepaid / Postpaid):
  // Exactly or less than 500ml (0.5L) is ₹2.00
  if (totalLitres <= 0.5) {
    return 2.0;
  }
  // For > 0.5L (1.0L = ₹3, 1.5L = ₹4.50, 2.0L = ₹6, etc.)
  return parseFloat((totalLitres * 3.0).toFixed(2));
}

/**
 * Calculates delivery charge for Special / Custom discounted customers
 * based on their configured quantity slabs.
 * 
 * Quantity slabs can be an object: { "0.5": 2.0, "1.0": 2.0, "1.5": 3.0, "2.0": 4.0, "2.5": 5.0, "3.0": 6.0 }
 * or an array of slabs: [{ volume: 0.5, charge: 2.0 }, ...]
 * 
 * @param {number} totalLitres - Actual total milk volume delivered today in litres
 * @param {string|Object|Array} customDeliveryCharges - Configured custom delivery slabs
 * @returns {{ charge: number|null, valid: boolean, error?: string, slabVolume?: number }}
 */
function calculateCustomDeliveryCharge(totalLitres, customDeliveryCharges) {
  if (totalLitres <= 0) {
    return { charge: 0, valid: true, slabVolume: 0 };
  }

  let slabs = customDeliveryCharges;
  if (typeof slabs === 'string') {
    try {
      slabs = JSON.parse(slabs);
    } catch (e) {
      slabs = null;
    }
  }

  const slabsList = [];
  if (Array.isArray(slabs)) {
    for (const item of slabs) {
      if (!item) continue;
      let vol = parseFloat(item.volume !== undefined ? item.volume : (item.litres !== undefined ? item.litres : item.qty));
      if (vol >= 50) vol = vol / 1000; // E.g. 500ml -> 0.5L
      const charge = parseFloat(item.charge !== undefined ? item.charge : (item.rate !== undefined ? item.rate : item.price));
      if (!isNaN(vol) && !isNaN(charge) && vol > 0) {
        slabsList.push({ volume: vol, charge });
      }
    }
  } else if (typeof slabs === 'object' && slabs !== null) {
    for (const [key, val] of Object.entries(slabs)) {
      let vol = parseFloat(key);
      if (vol >= 50) vol = vol / 1000;
      const charge = parseFloat(val);
      if (!isNaN(vol) && !isNaN(charge) && vol > 0) {
        slabsList.push({ volume: vol, charge });
      }
    }
  }

  const roundedLitres = parseFloat(Number(totalLitres).toFixed(3));
  const matchingSlab = slabsList.find(s => Math.abs(s.volume - roundedLitres) < 0.01);

  if (matchingSlab) {
    return {
      charge: parseFloat(matchingSlab.charge.toFixed(2)),
      valid: true,
      slabVolume: matchingSlab.volume
    };
  }

  // If actual quantity does not match a configured slab, return validation failure
  const volLabel = roundedLitres >= 1.0 ? `${roundedLitres} litre(s)` : `${Math.round(roundedLitres * 1000)} ml`;
  return {
    charge: null,
    valid: false,
    error: `No custom delivery charge slab configured for ${volLabel} for this custom discounted customer. Please configure this slab in Edit Customer or adjust quantity.`
  };
}

/**
 * Calculates delivery charges for a list of delivered items for a single customer on a given day.
 * All Milk products (e.g. Shubham + Toned) delivered to the customer on the same day are combined
 * together under the Milk rule:
 * - Standard HOUSE: <= 500ml total is ₹2, 1L is ₹3 (and ₹3/L proportional for > 0.5L).
 * - Special / Custom Discounted HOUSE: Looked up against customer's configured quantity slabs based on actual daily volume.
 * - COUPON Customers: 1 coupon (500ml) is ₹1.50, 2 coupons (1L) is ₹3.00 (strictly ₹3/L).
 * - BULK_HOTEL Customers: ₹0 delivery charge.
 * @param {string|Object} customerCategoryOrCustomer - 'HOUSE'/'BULK_HOTEL' or customer object
 * @param {Array} items - Array of { productId, productName, category, unitVolumeLitres, variantLabel, quantity, deliveryChargeType, fixedDeliveryCharge }
 * @param {string} [billingTypeArg] - Optional billing type ('PREPAID', 'POSTPAID', 'COUPON', 'WEEKLY')
 * @returns {Array} items with calculated deliveryCharge attached to each item
 */
function calculateDeliveryChargesForCustomerDay(customerCategoryOrCustomer, items, billingTypeArg = null) {
  if (!items || items.length === 0) return [];

  let customerCategory = 'HOUSE';
  let billingType = billingTypeArg;
  let deliveryChargeType = 'STANDARD';
  let customDeliveryCharges = null;

  if (typeof customerCategoryOrCustomer === 'object' && customerCategoryOrCustomer !== null) {
    customerCategory = customerCategoryOrCustomer.customer_category || customerCategoryOrCustomer.category || 'HOUSE';
    billingType = billingType || customerCategoryOrCustomer.billing_type || customerCategoryOrCustomer.billingType;
    deliveryChargeType = customerCategoryOrCustomer.delivery_charge_type || 'STANDARD';
    customDeliveryCharges = customerCategoryOrCustomer.custom_delivery_charges;
  } else if (typeof customerCategoryOrCustomer === 'string') {
    customerCategory = customerCategoryOrCustomer;
  }

  // If billingType was not explicitly supplied, check if items carry it
  if (!billingType) {
    for (const item of items) {
      if (item.billing_type || item.billingType) {
        billingType = item.billing_type || item.billingType;
        break;
      }
    }
  }

  const isCoupon = billingType === 'COUPON';

  // Bulk / Hotel / Restaurant has ₹0 delivery charge (Rule 1 & Rule 5)
  if (customerCategory === 'BULK_HOTEL') {
    return items.map(item => ({
      ...item,
      deliveryCharge: 0
    }));
  }

  // Separate milk items and other items
  // An item uses MILK_RULE only if:
  // 1) deliveryChargeType is explicitly 'MILK_RULE'
  // 2) OR if deliveryChargeType is not specified and category is 'Milk'
  // If deliveryChargeType is 'FIXED_PER_UNIT' or 'NONE', it must NEVER use the Milk rule.
  const milkItems = [];
  const otherItems = [];

  for (const item of items) {
    const chargeType = item.deliveryChargeType || item.delivery_charge_type;
    const isMilkCategory = Boolean(item.category && item.category.trim().toLowerCase() === 'milk');

    const isMilkRule = chargeType === 'MILK_RULE' || (!chargeType && isMilkCategory);

    if (isMilkRule) {
      milkItems.push(item);
    } else {
      otherItems.push(item);
    }
  }

  const results = [];
  let validationError = null;

  // Calculate combined Milk delivery charge
  if (milkItems.length > 0) {
    let totalMilkLitres = 0;
    for (const m of milkItems) {
      let vol = m.unitVolumeLitres !== undefined ? m.unitVolumeLitres : (m.unit_volume_litres !== undefined ? m.unit_volume_litres : (m.litres || m.volume));
      const vLabel = m.variantLabel || m.variant_label || '';
      if (!vol || vol <= 0) {
        if (vLabel && vLabel.toLowerCase().includes('500')) vol = 0.5;
        else if (vLabel && vLabel.toLowerCase().includes('1')) vol = 1.0;
        else vol = 1.0;
      }
      totalMilkLitres += vol * m.quantity;
    }

    let totalMilkDeliveryCharge = 0;

    if (deliveryChargeType === 'CUSTOM') {
      const customRes = calculateCustomDeliveryCharge(totalMilkLitres, customDeliveryCharges);
      if (customRes.valid) {
        totalMilkDeliveryCharge = customRes.charge;
      } else {
        validationError = customRes.error;
        totalMilkDeliveryCharge = 0;
      }
    } else {
      totalMilkDeliveryCharge = calculateMilkDeliveryCharge(totalMilkLitres, isCoupon);
    }

    // Distribute group charge across milk items proportionally
    let remainingCharge = totalMilkDeliveryCharge;
    for (let i = 0; i < milkItems.length; i++) {
      const m = milkItems[i];
      let vol = m.unitVolumeLitres !== undefined ? m.unitVolumeLitres : (m.unit_volume_litres !== undefined ? m.unit_volume_litres : (m.litres || m.volume));
      const vLabel = m.variantLabel || m.variant_label || '';
      if (!vol || vol <= 0) {
        if (vLabel && vLabel.toLowerCase().includes('500')) vol = 0.5;
        else if (vLabel && vLabel.toLowerCase().includes('1')) vol = 1.0;
        else vol = 1.0;
      }
      const itemVol = vol * m.quantity;

      let itemCharge = 0;
      if (i === milkItems.length - 1) {
        itemCharge = parseFloat(remainingCharge.toFixed(2));
      } else {
        itemCharge = totalMilkLitres > 0
          ? parseFloat(((itemVol / totalMilkLitres) * totalMilkDeliveryCharge).toFixed(2))
          : 0;
        remainingCharge -= itemCharge;
      }

      const resItem = {
        ...m,
        deliveryCharge: itemCharge
      };
      if (validationError) {
        resItem.validationError = validationError;
      }
      results.push(resItem);
    }
  }

  // Handle other items (Fixed per unit or None)
  // Per packet/unit: charge = fixedDeliveryCharge * quantity
  for (const item of otherItems) {
    const chargeType = item.deliveryChargeType || item.delivery_charge_type;
    const fixedCharge = item.fixedDeliveryCharge !== undefined
      ? item.fixedDeliveryCharge
      : (item.fixed_delivery_charge !== undefined ? item.fixed_delivery_charge : 0);

    let charge = 0;
    if (chargeType === 'FIXED_PER_UNIT') {
      const perPacket = parseFloat(fixedCharge) || 0;
      const qty = parseFloat(item.quantity) || 0;
      charge = parseFloat((perPacket * qty).toFixed(2));
    } else if (chargeType === 'NONE') {
      charge = 0;
    } else {
      charge = 0;
    }

    results.push({
      ...item,
      deliveryCharge: charge
    });
  }

  if (validationError) {
    results.validationError = validationError;
  }

  return results;
}

function getProductGroupKey(item) {
  if (item.productGroupId) return `grp_${item.productGroupId}`;
  if (item.productId) {
    const name = (item.productName || '').trim();
    const normalizedName = name.replace(/\s*(500\s*ml|1\s*l|2\s*l|500\s*g|1\s*kg|packet|pkt)\b/gi, '').trim().toLowerCase();
    return normalizedName || `prod_${item.productId}`;
  }
  return (item.productName || 'unknown').trim().toLowerCase();
}

module.exports = {
  calculateMilkDeliveryCharge,
  calculateCustomDeliveryCharge,
  calculateDeliveryChargesForCustomerDay,
  getProductGroupKey
};

