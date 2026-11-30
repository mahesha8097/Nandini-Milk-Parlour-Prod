/**
 * WhatsApp Billing & Payment Message Helper
 * Generates professional, concise WhatsApp invoice and payment messages for Nandini Milk Parlour.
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
  cloudImageUrl = ''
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
    const thisMonthNet = Math.max(0, invoiceAmount - advanceAdjusted);
    const previousDue = Number(
      bill?.previous_due !== undefined && Number(bill.previous_due) > 0
        ? bill.previous_due
        : (bill?.customer_pending_balance !== undefined && Number(bill.customer_pending_balance) > thisMonthNet
            ? Number(bill.customer_pending_balance) - thisMonthNet
            : (customer?.pending_balance || customer?.pendingBalance || 0))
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

    const totalToPay = (bill?.net_payable !== undefined && Number(bill.net_payable) > thisMonthNet)
      ? Number(bill.net_payable)
      : parseFloat((thisMonthNet + previousDue).toFixed(2));

    msg += `🥛 *Nandini Milk Parlour - ${period} Bill*\n\n`;
    msg += `*Invoice:* ${invoiceNo}\n`;
    msg += `*Customer:* ${customerFlat}\n`;
    msg += `*Bill Amount:* ₹${invoiceAmount.toFixed(2)}\n`;
    if (advanceAdjusted > 0) {
      msg += `*Advance Deducted:* -₹${advanceAdjusted.toFixed(2)}\n`;
    }
    if (previousDue > 0) {
      msg += `*Previous Due:* +₹${previousDue.toFixed(2)}\n`;
    }

    if (totalToPay > 0) {
      msg += `*Total to Pay:* ₹${totalToPay.toFixed(2)}\n\n`;
      msg += `*Pay via GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    } else {
      msg += `*Total to Pay:* ₹0.00 (All Clear ✓)\n`;
    }
    if (remainingAdvance > 0) {
      msg += `*Remaining Advance:* ₹${remainingAdvance.toFixed(2)}\n`;
    }

  // =========================================================================
  // SCHEME B: POSTPAID (Monthly based on actual deliveries)
  // Display: Invoice Amount, Amount Paid, Outstanding Balance
  // =========================================================================
  } else if (normScheme === 'POSTPAID') {
    const period = formatMonthName(bill?.billing_month) || bill?.billing_month || 'Monthly';
    const invoiceNo = bill?.bill_number || `NB-${(bill?.billing_month || '').replace('-', '')}-${String(customer.id || '').padStart(4, '0')}`;
    const invoiceAmount = Number(bill?.gross_amount || 0);
    const amountPaid = Number(bill?.paid_amount || 0);
    const thisMonthNet = Math.max(0, invoiceAmount - amountPaid);
    const previousDue = Number(
      bill?.previous_due !== undefined && Number(bill.previous_due) > 0
        ? bill.previous_due
        : (bill?.customer_pending_balance !== undefined && Number(bill.customer_pending_balance) > thisMonthNet
            ? Number(bill.customer_pending_balance) - thisMonthNet
            : (customer?.pending_balance || customer?.pendingBalance || 0))
    );
    const outstanding = (bill?.net_payable !== undefined && Number(bill.net_payable) > thisMonthNet)
      ? Number(bill.net_payable)
      : parseFloat((thisMonthNet + previousDue).toFixed(2));

    msg += `🥛 *Nandini Milk Parlour - ${period} Bill*\n\n`;
    msg += `*Invoice:* ${invoiceNo}\n`;
    msg += `*Customer:* ${customerFlat}\n`;
    msg += `*Bill Amount:* ₹${invoiceAmount.toFixed(2)}\n`;
    if (amountPaid > 0) {
      msg += `*Paid Amount:* ₹${amountPaid.toFixed(2)}\n`;
    }
    if (previousDue > 0) {
      msg += `*Previous Due:* +₹${previousDue.toFixed(2)}\n`;
    }
    if (outstanding > 0) {
      msg += `*Total Outstanding:* ₹${outstanding.toFixed(2)}\n\n`;
      msg += `*Pay via GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    } else {
      msg += `*Total Outstanding:* ₹0.00 (All Clear ✓)\n`;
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
    const amountPaid = Number(bill?.paid_amount || 0);
    const thisPeriodNet = Math.max(0, invoiceAmount - amountPaid);
    const previousDue = Number(
      bill?.previous_due !== undefined && Number(bill.previous_due) > 0
        ? bill.previous_due
        : (bill?.customer_pending_balance !== undefined && Number(bill.customer_pending_balance) > thisPeriodNet
            ? Number(bill.customer_pending_balance) - thisPeriodNet
            : (customer?.pending_balance || customer?.pendingBalance || 0))
    );
    const outstanding = (bill?.net_payable !== undefined && Number(bill.net_payable) > thisPeriodNet)
      ? Number(bill.net_payable)
      : parseFloat((thisPeriodNet + previousDue).toFixed(2));

    msg += `🥛 *Nandini Milk Parlour - Weekly Bill*\n\n`;
    msg += `*Invoice:* ${invoiceNo}\n`;
    msg += `*Customer:* ${customerFlat}\n`;
    msg += `*Period:* ${periodRange}\n`;
    msg += `*Bill Amount:* ₹${invoiceAmount.toFixed(2)}\n`;
    if (amountPaid > 0) {
      msg += `*Paid Amount:* ₹${amountPaid.toFixed(2)}\n`;
    }
    if (previousDue > 0) {
      msg += `*Previous Due:* +₹${previousDue.toFixed(2)}\n`;
    }
    if (outstanding > 0) {
      msg += `*Total to Pay:* ₹${outstanding.toFixed(2)}\n\n`;
      msg += `*Pay via GPay / PhonePe / Paytm:* ${upiPhone}\n`;
      if (upiId) msg += `*UPI ID:* ${upiId}\n`;
    } else {
      msg += `*Total to Pay:* ₹0.00 (All Clear ✓)\n`;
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

    msg += `🥛 *Nandini Milk Parlour - Daily Receipt*\n\n`;
    msg += `*Receipt:* ${receiptNo}\n`;
    msg += `*Customer:* ${customerFlat}\n`;
    msg += `*Date:* ${deliveryDate}\n`;
    msg += `*Amount:* ₹${deliveryAmount.toFixed(2)}\n`;
    msg += `*Status:* ${paymentStatus}\n`;

    if (!isPaid && deliveryAmount > paymentReceived) {
      const due = deliveryAmount - paymentReceived;
      msg += `*Balance Due:* ₹${due.toFixed(2)}\n\n`;
      msg += `*Pay via GPay / PhonePe / Paytm:* ${upiPhone}\n`;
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

    msg += `🥛 *Nandini Milk Parlour - Coupon Statement*\n\n`;
    msg += `*Invoice:* ${invoiceNo}\n`;
    msg += `*Customer:* ${customerFlat}\n`;
    msg += `*Period:* ${period}\n`;
    msg += `*Coupons Purchased:* ${couponsPurchased}\n`;
    msg += `*Coupons Used:* ${couponsUsed}\n`;
    msg += `*Remaining Coupons:* ${remainingCoupons}\n`;

    if (bill && Number(bill.gross_amount) > 0) {
      msg += `*Book Amount:* ₹${Number(bill.gross_amount).toFixed(2)}\n`;
      if (Number(bill.net_payable) > 0) {
        msg += `*Total to Pay:* ₹${Number(bill.net_payable).toFixed(2)}\n\n`;
        msg += `*Pay via GPay / PhonePe / Paytm:* ${upiPhone}\n`;
        if (upiId) msg += `*UPI ID:* ${upiId}\n`;
      }
    }
  }

  // Online Statement / Direct Payment Link
  if (statementUrl) {
    msg += `\n📱 *View & Pay Online:*\n${statementUrl}\n`;
  }

  // Optional online link (only if cloudImageUrl passed)
  if (cloudImageUrl) {
    msg += `\n📸 *View Picture:* ${cloudImageUrl}\n`;
  }

  // Concise professional footer (guaranteed to fit well under WhatsApp caption limit)
  msg += `\n📄 _Invoice picture attached above._\n`;
  msg += `Thank you for choosing Nandini Milk Parlour! 🙏`;

  return msg;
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
