/**
 * WhatsApp Billing & Payment Message Helper
 * Generates complete, professional WhatsApp invoice and payment messages for Nandini Milk Parlour.
 * Supports all 5 billing schemes:
 *  A. PREPAID (Monthly Advance)
 *  B. POSTPAID (Monthly actual deliveries)
 *  C. WEEKLY (Weekly actual deliveries)
 *  D. DAILY (Spot / Daily Payment on delivery)
 *  E. COUPON (Pre-purchased coupon book system)
 */

export function formatMonthName(ym) {
  if (!ym || typeof ym !== 'string') return '';
  const parts = ym.slice(0, 7).split('-');
  if (parts.length < 2) return ym;
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const m = parseInt(parts[1], 10);
  if (m >= 1 && m <= 12) return `${months[m - 1]} ${parts[0]}`;
  return ym;
}

export function formatShortDate(dStr) {
  if (!dStr) return '';
  const d = new Date(dStr + (dStr.length === 10 ? 'T12:00:00Z' : ''));
  if (isNaN(d.getTime())) return dStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${day} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function formatCustomerFlat(customer) {
  if (!customer) return 'Valued Customer';
  const name = customer.name || customer.customer_name || 'Customer';
  const flat = customer.flat_no || customer.customer_flat_no || '';
  const address = customer.address || customer.customer_address || '';
  if (flat) {
    const flatClean = flat.toLowerCase().startsWith('flat') || flat.toLowerCase().startsWith('villa')
      ? flat
      : `Flat ${flat}`;
    return `${name} / ${flatClean}`;
  }
  if (address) {
    return `${name} / ${address}`;
  }
  return name;
}

/**
 * Builds the professional WhatsApp message based on the customer's billing scheme.
 */
export function buildWhatsAppBillingMessage({
  billingScheme = '',
  customer = {},
  bill = null,
  payment = null,
  coupon = null,
  profile = {},
  statementUrl = '',
  cloudImageUrl = '',
  previousMonthExtras = null
}) {
  const normScheme = (billingScheme || bill?.billing_type || customer?.billing_type || 'POSTPAID').toUpperCase();
  const customerFlat = formatCustomerFlat(customer);
  const upiPhone = profile.upi_phone || profile.phone || '7022754524';
  const upiId = profile.upi_id || '';

  let msg = '';

  // =========================================================================
  // SCHEME A: PREPAID / MONTHLY ADVANCE (Auto-generated monthly)
  // Display: Invoice Amount, Advance Paid / Advance Adjusted, Remaining Advance Balance
  // Note: Remaining advance is NEVER shown as an outstanding amount!
  // =========================================================================
  if (normScheme === 'PREPAID') {
    const period = formatMonthName(bill?.billing_month) || bill?.billing_month || 'Monthly';
    const invoiceNo = bill?.bill_number || `NB-${(bill?.billing_month || '').replace('-', '')}-${String(customer.id || '').padStart(4, '0')}`;
    const invoiceAmount = Number(bill?.gross_amount || 0);
    const advanceAdjusted = Number(bill?.advance_adjusted || 0);
    const amountPaid = Number(bill?.paid_amount || 0);
    const billNetBeforePaid = (bill?.net_payable !== undefined && bill?.net_payable !== null)
      ? Number(bill.net_payable)
      : Math.max(0, invoiceAmount - advanceAdjusted);
    const thisMonthNet = Math.max(0, parseFloat((billNetBeforePaid - amountPaid).toFixed(2)));
    const previousDue = (bill?.previous_due !== undefined && bill?.previous_due !== null)
      ? Math.max(0, Number(bill.previous_due))
      : Number(
          bill?.customer_pending_balance !== undefined && Number(bill.customer_pending_balance) > thisMonthNet
            ? Number(bill.customer_pending_balance) - thisMonthNet
            : (customer?.pending_balance || customer?.pendingBalance || 0)
        );

    let remainingAdvance = 0;
    if (customer.remaining_advance !== undefined) {
      remainingAdvance = Number(customer.remaining_advance || 0);
    } else if (bill?.remaining_advance !== undefined) {
      remainingAdvance = Number(bill.remaining_advance || 0);
    } else if (customer.total_advance_paid !== undefined) {
      remainingAdvance = Math.max(0, Number(customer.total_advance_paid) - advanceAdjusted);
    } else {
      remainingAdvance = Number(customer.advance_balance || 0);
    }

    const netPayable = parseFloat((thisMonthNet + previousDue).toFixed(2));

    msg += `Dear Valued Customer,\n\n`;
    msg += `Your ${period} invoice/bill has been generated.\n\n`;
    msg += `*Invoice No:* ${invoiceNo}\n`;
    msg += `*Customer / Flat:* ${customerFlat}\n`;
    msg += `*Billing Scheme:* Prepaid (Monthly Advance)\n`;
    msg += `*Invoice Amount:* ₹${invoiceAmount.toFixed(2)}\n`;
    if (customer.total_advance_paid !== undefined && Number(customer.total_advance_paid) > 0) {
      msg += `*Advance Paid:* ₹${Number(customer.total_advance_paid).toFixed(2)}\n`;
    }
    msg += `*Advance Adjusted:* ₹${advanceAdjusted.toFixed(2)}\n`;
    if (previousDue > 0) {
      msg += `*Previous Due:* +₹${previousDue.toFixed(2)}\n`;
      if (previousMonthExtras?.items?.length > 0) {
        const extraSummary = previousMonthExtras.items
          .map((ex) => `${ex.product_name} × ${ex.extra_quantity} (₹${Number(ex.extra_amount || 0).toFixed(0)})`)
          .join(', ');
        msg += `*Previous Month Extra (${previousMonthExtras.previousMonth}):* ${extraSummary}\n`;
      }
    }
    msg += `*Remaining Advance Balance:* ₹${remainingAdvance.toFixed(2)}\n`;

    if (netPayable > 0) {
      msg += `*Net Payable:* ₹${netPayable.toFixed(2)}\n`;
      msg += `\n*Payment Details:*\n`;
      msg += `*GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    } else {
      msg += `*Net Payable:* ₹0.00 (All Clear ✓)\n`;
    }

  // =========================================================================
  // SCHEME B: POSTPAID (Monthly based on actual deliveries)
  // Display: Invoice Amount, Amount Paid, Outstanding Balance
  // =========================================================================
  } else if (normScheme === 'POSTPAID') {
    const period = formatMonthName(bill?.billing_month) || bill?.billing_month || 'Monthly';
    const invoiceNo = bill?.bill_number || `NB-${(bill?.billing_month || '').replace('-', '')}-${String(customer.id || '').padStart(4, '0')}`;
    const invoiceAmount = Number(bill?.gross_amount || 0);
    const advanceAdjusted = Number(bill?.advance_adjusted || 0);
    const amountPaid = Number(bill?.paid_amount || 0);
    const billNetBeforePaid = (bill?.net_payable !== undefined && bill?.net_payable !== null)
      ? Number(bill.net_payable)
      : Math.max(0, invoiceAmount - advanceAdjusted);
    const thisMonthNet = Math.max(0, parseFloat((billNetBeforePaid - amountPaid).toFixed(2)));
    const previousDue = (bill?.previous_due !== undefined && bill?.previous_due !== null)
      ? Math.max(0, Number(bill.previous_due))
      : Number(
          bill?.customer_pending_balance !== undefined && Number(bill.customer_pending_balance) > thisMonthNet
            ? Number(bill.customer_pending_balance) - thisMonthNet
            : (customer?.pending_balance || customer?.pendingBalance || 0)
        );
    const outstanding = parseFloat((thisMonthNet + previousDue).toFixed(2));

    msg += `Dear Valued Customer,\n\n`;
    msg += `Your ${period} invoice/bill has been generated.\n\n`;
    msg += `*Invoice No:* ${invoiceNo}\n`;
    msg += `*Customer / Flat:* ${customerFlat}\n`;
    msg += `*Billing Scheme:* Postpaid\n`;
    msg += `*Invoice Amount:* ₹${invoiceAmount.toFixed(2)}\n`;
    msg += `*Amount Paid:* ₹${amountPaid.toFixed(2)}\n`;
    if (previousDue > 0) {
      msg += `*Previous Due:* +₹${previousDue.toFixed(2)}\n`;
      if (previousMonthExtras?.items?.length > 0) {
        const extraSummary = previousMonthExtras.items
          .map((ex) => `${ex.product_name} × ${ex.extra_quantity} (₹${Number(ex.extra_amount || 0).toFixed(0)})`)
          .join(', ');
        msg += `*Previous Month Extra (${previousMonthExtras.previousMonth}):* ${extraSummary}\n`;
      }
    }
    if (outstanding > 0) {
      msg += `*Outstanding Balance:* ₹${outstanding.toFixed(2)}\n`;
      msg += `\n*Payment Details:*\n`;
      msg += `*GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    } else {
      msg += `*Outstanding Balance:* ₹0.00 (All Clear ✓)\n`;
    }

  // =========================================================================
  // SCHEME C: WEEKLY BILL (Weekly actual deliveries)
  // Display: Billing Period (From Date – To Date), Invoice Amount, Amount Paid, Outstanding Balance
  // =========================================================================
  } else if (normScheme === 'WEEKLY') {
    let periodRange = '';
    if (bill?.start_date && bill?.end_date) {
      periodRange = `${formatShortDate(bill.start_date)} – ${formatShortDate(bill.end_date)}`;
    } else {
      periodRange = bill?.billing_month || 'Weekly';
    }
    const invoiceNo = bill?.bill_number || `WB-${String(bill?.id || '').padStart(4, '0')}`;
    const invoiceAmount = Number(bill?.gross_amount || 0);
    const advanceAdjusted = Number(bill?.advance_adjusted || 0);
    const amountPaid = Number(bill?.paid_amount || 0);
    const billNetBeforePaid = (bill?.net_payable !== undefined && bill?.net_payable !== null)
      ? Number(bill.net_payable)
      : Math.max(0, invoiceAmount - advanceAdjusted);
    const thisMonthNet = Math.max(0, parseFloat((billNetBeforePaid - amountPaid).toFixed(2)));
    const previousDue = (bill?.previous_due !== undefined && bill?.previous_due !== null)
      ? Math.max(0, Number(bill.previous_due))
      : Number(
          bill?.customer_pending_balance !== undefined && Number(bill.customer_pending_balance) > thisMonthNet
            ? Number(bill.customer_pending_balance) - thisMonthNet
            : (customer?.pending_balance || customer?.pendingBalance || 0)
        );
    const outstanding = parseFloat((thisMonthNet + previousDue).toFixed(2));

    msg += `Dear Valued Customer,\n\n`;
    msg += `Your ${periodRange} invoice/bill has been generated.\n\n`;
    msg += `*Invoice No:* ${invoiceNo}\n`;
    msg += `*Customer / Flat:* ${customerFlat}\n`;
    msg += `*Billing Scheme:* Weekly Bill\n`;
    msg += `*Billing Period:* ${periodRange}\n`;
    msg += `*Invoice Amount:* ₹${invoiceAmount.toFixed(2)}\n`;
    msg += `*Amount Paid:* ₹${amountPaid.toFixed(2)}\n`;
    if (previousDue > 0) {
      msg += `*Previous Due:* +₹${previousDue.toFixed(2)}\n`;
      if (previousMonthExtras?.items?.length > 0) {
        const extraSummary = previousMonthExtras.items
          .map((ex) => `${ex.product_name} × ${ex.extra_quantity} (₹${Number(ex.extra_amount || 0).toFixed(0)})`)
          .join(', ');
        msg += `*Previous Month Extra (${previousMonthExtras.previousMonth}):* ${extraSummary}\n`;
      }
    }
    if (outstanding > 0) {
      msg += `*Outstanding Balance:* ₹${outstanding.toFixed(2)}\n`;
      msg += `\n*Payment Details:*\n`;
      msg += `*GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    } else {
      msg += `*Outstanding Balance:* ₹0.00 (All Clear ✓)\n`;
    }

  // =========================================================================
  // SCHEME D: DAILY PAYMENT (Pay daily on delivery / cash / UPI)
  // Generate short daily payment receipt: Delivery Date, Customer/Flat,
  // Delivery Amount, Payment Received, Payment Status, Payment Mode
  // =========================================================================
  } else if (normScheme === 'DAILY') {
    const rawDate = payment?.payment_date || bill?.bill_date || (new Date().toISOString().slice(0, 10));
    const deliveryDate = formatShortDate(rawDate);
    const receiptNo = payment?.receipt_number || bill?.bill_number || `REC-${rawDate.replace(/-/g, '')}-${String(customer.id || '').padStart(3, '0')}`;
    const deliveryAmount = Number(payment?.delivery_amount || bill?.gross_amount || payment?.amount || 0);
    const paymentReceived = Number(payment?.amount || payment?.paid_amount || bill?.paid_amount || 0);
    const isPaid = paymentReceived >= deliveryAmount && deliveryAmount > 0;
    const paymentStatus = payment?.status || (isPaid ? 'Paid ✓' : (paymentReceived > 0 ? `Partial (₹${paymentReceived.toFixed(2)})` : 'Pending'));
    const paymentMode = payment?.payment_method || payment?.payment_mode || 'Cash';

    msg += `Dear Valued Customer,\n\n`;
    msg += `Your ${deliveryDate} daily payment receipt has been generated.\n\n`;
    msg += `*Receipt No:* ${receiptNo}\n`;
    msg += `*Customer / Flat:* ${customerFlat}\n`;
    msg += `*Billing Scheme:* Daily Payment\n`;
    msg += `*Delivery Date:* ${deliveryDate}\n`;
    msg += `*Delivery Amount:* ₹${deliveryAmount.toFixed(2)}\n`;
    msg += `*Payment Received:* ₹${paymentReceived.toFixed(2)}\n`;
    msg += `*Payment Status:* ${paymentStatus}\n`;
    msg += `*Payment Mode:* ${paymentMode}\n`;

    if (!isPaid && deliveryAmount > paymentReceived) {
      const due = deliveryAmount - paymentReceived;
      msg += `*Balance Due:* ₹${due.toFixed(2)}\n`;
      msg += `\n*Payment Details:*\n`;
      msg += `*GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    }

  // =========================================================================
  // SCHEME E: COUPON SYSTEM (Pre-purchased coupon book)
  // Display: Coupons Purchased, Coupons Used, Remaining Coupons, Statement Period
  // Only displays recorded coupon data.
  // =========================================================================
  } else if (normScheme === 'COUPON') {
    const period = coupon?.period || formatMonthName(bill?.billing_month) || 'Current Period';
    const invoiceNo = bill?.bill_number || coupon?.book_number || `CB-${String(customer.id || '').padStart(4, '0')}`;
    const couponsPurchased = coupon?.total_coupons !== undefined ? Number(coupon.total_coupons) : (coupon?.purchased || 0);
    const couponsUsed = coupon?.used_coupons !== undefined ? Number(coupon.used_coupons) : (coupon?.used || 0);
    const remainingCoupons = coupon?.remaining_coupons !== undefined ? Number(coupon.remaining_coupons) : (customer?.coupon_balance || 0);

    msg += `Dear Valued Customer,\n\n`;
    msg += `Your ${period} coupon statement/bill has been generated.\n\n`;
    msg += `*Invoice No:* ${invoiceNo}\n`;
    msg += `*Customer / Flat:* ${customerFlat}\n`;
    msg += `*Billing Scheme:* Coupon System\n`;
    if (period) {
      msg += `*Coupon Statement Period:* ${period}\n`;
    }
    if (coupon?.book_number) {
      msg += `*Coupon Book:* #${coupon.book_number}\n`;
    }
    msg += `*Coupons Purchased:* ${couponsPurchased}\n`;
    msg += `*Coupons Used:* ${couponsUsed}\n`;
    msg += `*Remaining Coupons:* ${remainingCoupons}\n`;

    if (bill && Number(bill.gross_amount) > 0) {
      msg += `*Book Amount:* ₹${Number(bill.gross_amount).toFixed(2)}\n`;
      if (Number(bill.net_payable) > 0) {
        msg += `*Net Payable:* ₹${Number(bill.net_payable).toFixed(2)}\n`;
        msg += `\n*Payment Details:*\n`;
        msg += `*GPay / PhonePe / Paytm:* ${upiPhone}\n`;
        if (upiId) msg += `*UPI ID:* ${upiId}\n`;
      }
    }
  }

  // Online Statement / Invoice Link
  if (statementUrl) {
    msg += `\n📱 *View Online Invoice & Deliveries:* \n${statementUrl}\n`;
  }
  if (cloudImageUrl) {
    msg += `\n📸 *View / Download Invoice Picture:* \n${cloudImageUrl}\n`;
  }

  // Common Professional Closing Message
  msg += `\nKindly refer to the attached invoice/receipt for complete details.\n\n`;
  msg += `We sincerely appreciate your continued trust and support.\n\n`;
  msg += `*Thank you for choosing Nandini Milk Parlour.* 🙏`;

  return msg;
}

/**
 * Returns false for DAILY payment customers (automatic/bill WhatsApp messages disabled),
 * while preserving WhatsApp for WEEKLY, PREPAID, POSTPAID, COUPON, and all other schemes.
 */
export function isWhatsAppAllowedForCustomer(customerOrScheme) {
  if (!customerOrScheme) return true;
  const rawType = typeof customerOrScheme === 'string'
    ? customerOrScheme
    : (customerOrScheme.billing_type || customerOrScheme.customer_billing_type || customerOrScheme.billingScheme || '');
  return String(rawType).trim().toUpperCase() !== 'DAILY';
}

/**
 * Helper to build the direct WhatsApp click URL (e.g. for desktop or wa.me redirection).
 */
export function buildWhatsAppUrl(phone, message) {
  let cleanPhone = String(phone || '').replace(/[^0-9]/g, '').replace(/^0+/, '');
  if (cleanPhone.length === 10) {
    cleanPhone = `91${cleanPhone}`;
  }
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
}

/**
 * Universal helper to open WhatsApp reliably in a separate new tab.
 * Strictly preserves the current Nandini Milk Parlour application tab and state
 * so admin users can seamlessly return right where they left off.
 */
export function openWhatsApp(phone, message) {
  const url = buildWhatsAppUrl(phone, message);

  if (typeof window !== 'undefined') {
    // 1. Attempt to open in a separate new tab
    let opened = false;
    try {
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      if (win && !win.closed) {
        opened = true;
      }
    } catch (e) {
      console.warn('window.open intercepted:', e);
    }

    // 2. If window.open was intercepted by popup blocker, use a transient anchor click with target="_blank"
    // CRITICAL: NEVER navigate window.location.href in the current tab, keeping the Nandini Milk Parlour tab untouched!
    if (!opened) {
      try {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } catch (err) {
        console.warn('Fallback anchor click error:', err);
      }
    }
  }
  return url;
}
