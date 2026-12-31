/**
 * Frontend helper matching server/services/deliveryChargeService.js rules
 * for standard, coupon, bulk/hotel, and custom discounted delivery charges.
 */

export function parseCustomDeliverySlabs(customDeliveryCharges) {
  let slabs = customDeliveryCharges;
  if (typeof slabs === 'string') {
    try {
      slabs = JSON.parse(slabs);
    } catch {
      slabs = null;
    }
  }

  const slabsList = [];
  if (Array.isArray(slabs)) {
    for (const item of slabs) {
      if (!item) continue;
      let vol = parseFloat(item.volume !== undefined ? item.volume : (item.litres !== undefined ? item.litres : item.qty));
      if (vol >= 50) vol = vol / 1000;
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

  return slabsList.sort((a, b) => a.volume - b.volume);
}

export function calculateCustomDeliveryCharge(totalLitres, customDeliveryCharges) {
  if (totalLitres <= 0) {
    return { charge: 0, valid: true, slabVolume: 0 };
  }

  const slabsList = parseCustomDeliverySlabs(customDeliveryCharges);
  const roundedLitres = parseFloat(Number(totalLitres).toFixed(3));
  const matchingSlab = slabsList.find((s) => Math.abs(s.volume - roundedLitres) < 0.01);

  if (matchingSlab) {
    return {
      charge: parseFloat(matchingSlab.charge.toFixed(2)),
      valid: true,
      slabVolume: matchingSlab.volume
    };
  }

  const volLabel = roundedLitres >= 1.0 ? `${roundedLitres} litre(s)` : `${Math.round(roundedLitres * 1000)} ml`;
  return {
    charge: null,
    valid: false,
    error: `No custom delivery charge slab configured for ${volLabel} for this custom discounted customer. Please configure this slab in Edit Customer or adjust quantity.`
  };
}

export function formatCustomSlabsSummary(customDeliveryCharges) {
  const slabsList = parseCustomDeliverySlabs(customDeliveryCharges);
  if (slabsList.length === 0) return 'No custom slabs configured';
  return slabsList
    .map((s) => {
      const label = s.volume >= 1 ? `${Number(s.volume.toFixed(2))}L` : `${Math.round(s.volume * 1000)}ml`;
      return `${label}: ₹${Number(s.charge).toFixed(0)}`;
    })
    .join(' • ');
}

export function getCustomerMilkDeliveryCharge({
  customer = null,
  totalLitres = 0,
  milkItems = [],
  deliveryRuleMode = 'COMBINED_DAILY',
  isBulkHotel = false
}) {
  if (isBulkHotel || customer?.customer_category === 'BULK_HOTEL') {
    return {
      charge: 0,
      valid: true,
      mode: 'BULK_HOTEL',
      explanation: 'Bulk / Hotel: ₹0 delivery charge'
    };
  }

  if (totalLitres <= 0 || milkItems.length === 0) {
    return {
      charge: 0,
      valid: true,
      mode: 'NONE',
      explanation: 'No milk: ₹0'
    };
  }

  if (customer?.delivery_charge_type === 'CUSTOM') {
    const res = calculateCustomDeliveryCharge(totalLitres, customer.custom_delivery_charges);
    if (!res.valid) {
      return {
        charge: 0,
        valid: false,
        mode: 'CUSTOM',
        error: res.error,
        explanation: res.error
      };
    }
    const volText = totalLitres >= 1 ? `${Number(totalLitres.toFixed(2))}L` : `${Math.round(totalLitres * 1000)}ml`;
    return {
      charge: res.charge,
      valid: true,
      mode: 'CUSTOM',
      explanation: `Special Discounted Rate (${volText}): ₹${res.charge.toFixed(2)}/day`
    };
  }

  const isCoupon = customer?.billing_type === 'COUPON';

  if (deliveryRuleMode === 'PER_PACKET') {
    let total = 0;
    for (const m of milkItems) {
      const qty = Number(m.qty ?? m.dayQty ?? m.quantity ?? 0);
      const vol = Number(m.vol ?? m.unitVolumeLitres ?? 0.5);
      if (qty <= 0) continue;
      const unitCharge = isCoupon ? (vol * 3.0) : (vol <= 0.5 ? 2.0 : (vol * 3.0));
      total += unitCharge * qty;
    }
    total = parseFloat(total.toFixed(2));
    return {
      charge: total,
      valid: true,
      mode: 'PER_PACKET',
      explanation: isCoupon
        ? `Per Packet Coupon Rule: ₹${total.toFixed(2)}`
        : 'Per Packet rule (₹2/pkt ≤0.5L)'
    };
  }

  if (isCoupon) {
    const charge = parseFloat((totalLitres * 3.0).toFixed(2));
    return {
      charge,
      valid: true,
      mode: 'COUPON',
      explanation: `Coupon Rule (${totalLitres.toFixed(1)}L × ₹3): ₹${charge.toFixed(2)}`
    };
  }

  if (totalLitres <= 0.5) {
    return {
      charge: 2.0,
      valid: true,
      mode: 'STANDARD',
      explanation: '≤ 0.5L: ₹2.00 delivery charge'
    };
  }

  const charge = parseFloat((totalLitres * 3.0).toFixed(2));
  return {
    charge,
    valid: true,
    mode: 'STANDARD',
    explanation: `> 0.5L (${totalLitres.toFixed(1)}L): ₹3.00/L = ₹${charge.toFixed(2)}`
  };
}
