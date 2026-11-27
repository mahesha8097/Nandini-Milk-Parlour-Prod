const ExcelJS = require('exceljs');
const db = require('../config/db');
const storageService = require('./storageService');
const { calculateDeliveryChargesForCustomerDay } = require('./deliveryChargeService');

/**
 * Returns number of days in a given YYYY-MM month
 */
function getDaysInMonth(yearMonthStr) {
  const [year, month] = yearMonthStr.split('-').map(Number);
  return new Date(year, month, 0).getDate();
}

/**
 * Formats a number as a currency string or number
 */
function toNum(val) {
  const n = parseFloat(val);
  return isNaN(n) ? 0 : parseFloat(n.toFixed(2));
}

/**
 * Returns formatted month and year string, e.g. "Nov 2026"
 */
function getMonthYearLabel(yearMonthStr) {
  const [year, month] = yearMonthStr.split('-').map(Number);
  const date = new Date(year, month - 1, 1);
  return {
    short: date.toLocaleString('en-IN', { month: 'short', year: 'numeric' }),
    full: date.toLocaleString('en-IN', { month: 'long', year: 'numeric' }),
    monthShort: date.toLocaleString('en-IN', { month: 'short' }),
    year
  };
}

/**
 * Styles a table header row in an ExcelJS worksheet
 */
function styleHeaderRow(row, bgColor = '1E3A8A', fontColor = 'FFFFFF') {
  row.height = 26;
  row.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: bgColor }
    };
    cell.font = {
      name: 'Calibri',
      size: 11,
      bold: true,
      color: { argb: fontColor }
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true
    };
    cell.border = {
      top: { style: 'thin', color: { argb: '94A3B8' } },
      left: { style: 'thin', color: { argb: '94A3B8' } },
      bottom: { style: 'medium', color: { argb: '0F172A' } },
      right: { style: 'thin', color: { argb: '94A3B8' } }
    };
  });
}

/**
 * Styles a summary/total row at the bottom of a table
 */
function styleSummaryRow(row, bgColor = 'E2E8F0', fontColor = '0F172A') {
  row.height = 24;
  row.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: bgColor }
    };
    cell.font = {
      name: 'Calibri',
      size: 11,
      bold: true,
      color: { argb: fontColor }
    };
    cell.border = {
      top: { style: 'thin', color: { argb: '94A3B8' } },
      bottom: { style: 'double', color: { argb: '0F172A' } }
    };
  });
}

/**
 * Styles a title banner at the top of a worksheet
 */
function addTitleBanner(ws, title, subtitle, periodLabel, notice = null) {
  // Title Row
  ws.mergeCells('A1:L1');
  const r1 = ws.getCell('A1');
  r1.value = `NANDINI MILK PARLOUR — ${title.toUpperCase()}`;
  r1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: '1E3A8A' } };
  r1.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(1).height = 28;

  // Subtitle / Period Row
  ws.mergeCells('A2:L2');
  const r2 = ws.getCell('A2');
  r2.value = `Billing Period: ${periodLabel} | Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | All Amounts in INR (₹)`;
  r2.font = { name: 'Calibri', size: 10, italic: true, color: { argb: '475569' } };
  r2.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(2).height = 20;

  if (notice) {
    ws.mergeCells('A3:L3');
    const r3 = ws.getCell('A3');
    r3.value = notice;
    r3.font = { name: 'Calibri', size: 9, bold: true, color: { argb: '0369A1' } };
    r3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'E0F2FE' } };
    r3.alignment = { vertical: 'middle', horizontal: 'left' };
    ws.getRow(3).height = 22;
  }
}

/**
 * Auto-fits columns in an ExcelJS worksheet
 */
function autoFitColumns(ws, minWidth = 12) {
  ws.columns.forEach(column => {
    let maxLen = minWidth;
    column.eachCell({ includeEmpty: false }, (cell, rowNumber) => {
      if (rowNumber > 3) {
        const val = cell.value ? cell.value.toString() : '';
        if (val.length > maxLen && val.length < 50) {
          maxLen = val.length;
        }
      }
    });
    column.width = Math.max(minWidth, maxLen + 3);
  });
}

/**
 * Compiles all data required for the 12 worksheets for targetMonth (YYYY-MM).
 */
async function compileCompleteMonthlyData(targetMonth, agentId = 1) {
  const daysInMonth = getDaysInMonth(targetMonth);
  const monthStart = `${targetMonth}-01`;
  const monthEnd = `${targetMonth}-${daysInMonth.toString().padStart(2, '0')}`;
  const period = getMonthYearLabel(targetMonth);

  // 1. Fetch Customers
  const customers = await db.prepare(`
    SELECT c.*, r.name as route_name, z.name as zone_name
    FROM customers c
    LEFT JOIN routes r ON c.route = r.name
    LEFT JOIN zones z ON c.zone_id = z.id
    WHERE c.agent_id = ?
    ORDER BY c.route ASC, c.serial_no ASC, c.name ASC
  `).all(agentId);

  // 2. Fetch Bills in targetMonth
  const bills = await db.prepare(`
    SELECT b.*, c.name as customer_name, c.phone as customer_phone, c.flat_no, c.route,
           c.customer_category, c.billing_type as cust_billing_type
    FROM bills b
    JOIN customers c ON b.customer_id = c.id
    WHERE b.agent_id = ? AND b.billing_month = ? AND b.status != 'CANCELLED'
    ORDER BY b.id ASC
  `).all(agentId, targetMonth);

  const billsByCust = {};
  bills.forEach(b => {
    billsByCust[b.customer_id] = b;
  });

  // 3. Fetch Deliveries in targetMonth
  const deliveries = await db.prepare(`
    SELECT d.*, c.name as customer_name, c.customer_category, c.route, c.billing_type as cust_billing_type,
           c.delivery_charge_type as cust_deliv_type, u.name as delivery_boy_name,
           p.purchase_price as current_purchase_price
    FROM deliveries d
    JOIN customers c ON d.customer_id = c.id
    LEFT JOIN users u ON d.delivery_boy_id = u.id
    LEFT JOIN products p ON d.product_id = p.id
    WHERE d.agent_id = ? AND d.delivery_date >= ? AND d.delivery_date <= ?
    ORDER BY d.delivery_date ASC, d.id ASC
  `).all(agentId, monthStart, monthEnd);

  // 4. Fetch Actual Cash/Bank Payments in targetMonth
  const payments = await db.prepare(`
    SELECT p.*, c.name as customer_name, c.customer_category, c.phone as customer_phone,
           u.name as recorded_by_name, b.bill_number
    FROM payments p
    JOIN customers c ON p.customer_id = c.id
    LEFT JOIN users u ON p.recorded_by_user_id = u.id
    LEFT JOIN bills b ON p.bill_id = b.id
    WHERE p.agent_id = ? AND p.payment_date >= ? AND p.payment_date <= ?
      AND (p.is_deleted = 0 OR p.is_deleted IS NULL)
    ORDER BY p.payment_date ASC, p.id ASC
  `).all(agentId, monthStart, monthEnd);

  // Map payments by customer_id
  const paymentsByCust = {};
  payments.forEach(p => {
    if (!paymentsByCust[p.customer_id]) paymentsByCust[p.customer_id] = [];
    paymentsByCust[p.customer_id].push(p);
  });

  // 5. Fetch Coupon Books & Transactions
  const couponBooks = await db.prepare(`
    SELECT cb.*, c.name as customer_name, c.phone as customer_phone, p.name as product_name
    FROM coupon_books cb
    JOIN customers c ON cb.customer_id = c.id
    LEFT JOIN products p ON cb.product_id = p.id
    WHERE cb.agent_id = ?
    ORDER BY cb.id DESC
  `).all(agentId);

  const couponUsageInMonth = await db.prepare(`
    SELECT ct.customer_id, ct.coupon_book_id, SUM(ABS(ct.change_amount)) as used_in_month
    FROM coupon_transactions ct
    JOIN coupon_books cb ON ct.coupon_book_id = cb.id
    WHERE cb.agent_id = ? AND ct.transaction_type = 'DELIVERY_USAGE'
      AND ct.transaction_date >= ? AND ct.transaction_date <= ?
    GROUP BY ct.customer_id, ct.coupon_book_id
  `).all(agentId, monthStart, monthEnd);

  const couponUsageMap = {};
  couponUsageInMonth.forEach(u => {
    couponUsageMap[u.coupon_book_id] = u.used_in_month;
  });

  // 6. Fetch Expenses in targetMonth
  const expenses = await db.prepare(`
    SELECT e.*, u.name as created_by_name
    FROM expenses e
    LEFT JOIN users u ON e.created_by_user_id = u.id
    WHERE e.agent_id = ? AND e.expense_date >= ? AND e.expense_date <= ?
    ORDER BY e.expense_date ASC, e.id ASC
  `).all(agentId, monthStart, monthEnd);

  // 7. Fetch Products Catalog (with dairy purchase prices)
  const products = await db.prepare(`
    SELECT * FROM products WHERE agent_id = ? OR agent_id IS NULL ORDER BY category ASC, name ASC
  `).all(agentId);

  const productMap = {};
  products.forEach(p => {
    productMap[p.id] = p;
  });

  return {
    targetMonth,
    period,
    monthStart,
    monthEnd,
    daysInMonth,
    customers,
    bills,
    billsByCust,
    deliveries,
    payments,
    paymentsByCust,
    couponBooks,
    couponUsageMap,
    expenses,
    products,
    productMap
  };
}

/**
 * Builds the complete 12-worksheet ExcelJS Workbook
 */
async function buildCompleteMonthlyBillingWorkbook(targetMonth, agentId = 1) {
  const data = await compileCompleteMonthlyData(targetMonth, agentId);
  const {
    period,
    customers,
    bills,
    billsByCust,
    deliveries,
    payments,
    paymentsByCust,
    couponBooks,
    couponUsageMap,
    expenses,
    products,
    productMap
  } = data;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Nandini Milk Parlour System';
  workbook.lastModifiedBy = 'Nandini Parlour Admin';
  workbook.created = new Date();
  workbook.modified = new Date();

  const OFFLINE_TRACKING_NOTICE = 'ℹ️ OFFLINE PAYMENT TRACKING NOTICE: Ticking the "Payment Done" column updates this Excel sheet for your personal bookkeeping. It does NOT alter customer balances, receipts, or invoices in the live Nandini application.';

  // =========================================================================
  // SHEET 1: Monthly Summary
  // =========================================================================
  const wsSummary = workbook.addWorksheet('Monthly Summary', {
    views: [{ state: 'frozen', ySplit: 4 }]
  });
  addTitleBanner(wsSummary, 'Monthly Business & Billing Summary', '', period.full);

  const activeCusts = customers.filter(c => c.status === 'ACTIVE');
  const prepaidCusts = activeCusts.filter(c => c.billing_type === 'PREPAID');
  const postpaidCusts = activeCusts.filter(c => c.billing_type === 'POSTPAID');
  const weeklyCusts = activeCusts.filter(c => c.billing_type === 'WEEKLY');
  const dailyCusts = activeCusts.filter(c => c.billing_type === 'DAILY');
  const bulkCusts = activeCusts.filter(c => (c.customer_category || '').toUpperCase().includes('BULK') || (c.customer_category || '').toUpperCase().includes('HOTEL'));
  const couponCusts = activeCusts.filter(c => c.billing_type === 'COUPON');

  // Completed deliveries for volume & sales
  const completedDelivs = deliveries.filter(d => d.status === 'DELIVERED');
  const milkLitres = completedDelivs
    .filter(d => (d.category_snapshot || '').toUpperCase() === 'MILK' || (d.product_name_snapshot || '').toLowerCase().includes('milk'))
    .reduce((sum, d) => sum + (toNum(d.unit_volume_litres_snapshot) * toNum(d.quantity)), 0);

  const curdLitres = completedDelivs
    .filter(d => (d.category_snapshot || '').toUpperCase() === 'CURD' || (d.product_name_snapshot || '').toLowerCase().includes('curd'))
    .reduce((sum, d) => sum + (toNum(d.unit_volume_litres_snapshot) * toNum(d.quantity)), 0);

  const otherSales = completedDelivs
    .filter(d => !((d.category_snapshot || '').toUpperCase() === 'MILK' || (d.category_snapshot || '').toUpperCase() === 'CURD'))
    .reduce((sum, d) => sum + toNum(d.total_product_amount), 0);

  const totalDelivCharges = completedDelivs.reduce((sum, d) => sum + toNum(d.delivery_charge_snapshot), 0);
  const totalInvoiced = bills.reduce((sum, b) => sum + toNum(b.gross_amount), 0);
  const totalActualPayments = payments.reduce((sum, p) => sum + toNum(p.amount), 0);
  const totalOutstanding = activeCusts.reduce((sum, c) => sum + toNum(c.pending_balance), 0);
  const totalAdvance = activeCusts.reduce((sum, c) => sum + toNum(c.advance_balance), 0);

  wsSummary.getRow(4).values = ['Category / Metric', 'Value', 'Unit / Detail'];
  styleHeaderRow(wsSummary.getRow(4), '1E3A8A');

  const summaryMetrics = [
    ['Billing Month & Year', period.full, 'Period'],
    ['Total Active Customers', activeCusts.length, 'Customers'],
    ['— Prepaid Customers', prepaidCusts.length, 'Customers'],
    ['— Postpaid Customers', postpaidCusts.length, 'Customers'],
    ['— Weekly Payment Customers', weeklyCusts.length, 'Customers'],
    ['— Daily Payment Customers', dailyCusts.length, 'Customers'],
    ['— Bulk / Hotel Customers', bulkCusts.length, 'Customers'],
    ['— Coupon Customers', couponCusts.length, 'Customers'],
    ['Total Invoices Generated', bills.length, 'Invoices'],
    ['Total Milk Quantity Sold', parseFloat(milkLitres.toFixed(2)), 'Litres'],
    ['Total Curd Quantity Sold', parseFloat(curdLitres.toFixed(2)), 'Litres / Kg'],
    ['Total Other Product Sales', parseFloat(otherSales.toFixed(2)), 'INR (₹)'],
    ['Total Delivery Charges Collected', parseFloat(totalDelivCharges.toFixed(2)), 'INR (₹)'],
    ['Total Invoiced Amount (Gross)', parseFloat(totalInvoiced.toFixed(2)), 'INR (₹)'],
    ['Total Actual Payments Collected', parseFloat(totalActualPayments.toFixed(2)), 'INR (₹)'],
    ['Total Outstanding Dues', parseFloat(totalOutstanding.toFixed(2)), 'INR (₹)'],
    ['Total Advance Balances Held', parseFloat(totalAdvance.toFixed(2)), 'INR (₹)']
  ];

  summaryMetrics.forEach((m, idx) => {
    const row = wsSummary.addRow(m);
    row.height = 22;
    if (idx >= 11) {
      row.getCell(2).numFmt = '"₹"#,##0.00';
    }
    if (idx === 0 || idx === 1 || idx === 8 || idx === 13 || idx === 14) {
      row.font = { bold: true };
    }
  });

  autoFitColumns(wsSummary, 20);

  // =========================================================================
  // HELPER: Populate Customer Bill Sheet with Checkbox & Status Formula
  // =========================================================================
  function populateCustomerBillSheet({
    ws,
    title,
    customerList,
    type,
    isPostpaid = false,
    isBulk = false
  }) {
    addTitleBanner(ws, title, '', period.full, OFFLINE_TRACKING_NOTICE);

    const headers = isPostpaid ? [
      'Customer ID', 'Customer Name', 'Flat / House No', 'Phone Number', 'Invoice Number',
      'Billing Period', 'Product Details', 'Delivered Qty', 'Product Price (₹)', 'Product Amount (₹)',
      'Delivery Charges (₹)', 'Previous Due (₹)', 'Current Invoice (₹)', 'Total Payable (₹)',
      'Amount Paid (₹)', 'Pending Amount (₹)', 'Payment Done', 'Payment Date', 'Payment Status'
    ] : [
      'Customer ID', 'Customer Name', 'Flat / House No', 'Phone Number', 'Invoice Number',
      'Billing Period', 'Product Details', 'Delivered Qty', 'Product Price (₹)', 'Product Amount (₹)',
      'Delivery Charges (₹)', 'Product Total (₹)', 'Previous Advance (₹)', 'Advance Received (₹)',
      'Advance Adjusted (₹)', 'Remaining Advance (₹)', 'Amount Payable (₹)', 'Payment Done', 'Payment Date', 'Payment Status'
    ];

    ws.getRow(5).values = headers;
    styleHeaderRow(ws.getRow(5), isBulk ? '047857' : (isPostpaid ? '1E40AF' : '0284C7'));

    let currentRowIdx = 6;

    customerList.forEach(cust => {
      const bill = billsByCust[cust.id] || null;
      const custPayments = paymentsByCust[cust.id] || [];
      const paymentDateStr = custPayments.length > 0 ? custPayments[custPayments.length - 1].payment_date : (bill?.bill_date || '');

      // Parse item details from bill items_json if available
      let productDetails = 'Daily Subscription Deliveries';
      let totalQty = bill?.total_deliveries_count || 0;
      let avgPrice = 0;
      if (bill && bill.items_json) {
        try {
          const items = JSON.parse(bill.items_json);
          if (Array.isArray(items) && items.length > 0) {
            productDetails = items.map(i => `${i.product_name || i.name} (${i.quantity || i.total_quantity} pkts)`).join(', ');
            avgPrice = items[0].price || items[0].unit_price || 0;
          }
        } catch (e) {}
      }

      if (isPostpaid) {
        const prodAmt = toNum(bill?.product_subtotal || 0);
        const delivCharges = toNum(bill?.delivery_charges_total || (isBulk ? 0 : 0));
        const prevDue = toNum(bill?.previous_due || 0);
        const currInv = toNum(bill?.gross_amount || 0);
        const totPayable = toNum(bill?.net_payable !== undefined ? bill.net_payable : currInv);
        const amtPaid = toNum(bill?.paid_amount || 0);
        const pendingAmt = Math.max(0, toNum(totPayable - amtPaid));

        const row = ws.addRow([
          cust.id,
          cust.name,
          cust.flat_no || cust.address || '',
          cust.phone || '',
          bill?.bill_number || 'PENDING_GEN',
          period.full,
          productDetails,
          totalQty,
          avgPrice,
          prodAmt,
          delivCharges,
          prevDue,
          currInv,
          totPayable,
          amtPaid,
          pendingAmt,
          pendingAmt <= 0 ? true : false, // Payment Done (TRUE/FALSE)
          paymentDateStr,
          '' // Payment Status Formula will be inserted below
        ]);

        row.height = 22;
        // Formula in Col S (Col 19): If checked (Q), if Pending (P) > 0 flag partial warning, else PAID
        const doneCol = 'Q';
        const pendingCol = 'P';
        row.getCell(19).value = {
          formula: `IF(ISBLANK(${doneCol}${currentRowIdx}),"PENDING",IF(OR(${doneCol}${currentRowIdx}=TRUE,${doneCol}${currentRowIdx}="TRUE",${doneCol}${currentRowIdx}="true"),IF(${pendingCol}${currentRowIdx}>0,"PARTIAL (₹" & TEXT(${pendingCol}${currentRowIdx},"0.00") & " DUE)","PAID"),"PENDING"))`
        };

        // Format currency columns
        [9, 10, 11, 12, 13, 14, 15, 16].forEach(colIdx => {
          row.getCell(colIdx).numFmt = '"₹"#,##0.00';
        });

        // Data Validation on DoneCol: TRUE / FALSE dropdown
        row.getCell(17).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: ['"TRUE,FALSE"']
        };
      } else {
        // PREPAID Customer Row
        const prodAmt = toNum(bill?.product_subtotal || 0);
        const delivCharges = toNum(bill?.delivery_charges_total || 0);
        const prodTotal = toNum(bill?.gross_amount || (prodAmt + delivCharges));
        const prevAdv = toNum(cust.advance_balance + (bill?.advance_adjusted || 0));
        const advReceived = custPayments.filter(p => p.payment_type === 'ADVANCE_PAYMENT').reduce((sum, p) => sum + toNum(p.amount), 0);
        const advAdjusted = toNum(bill?.advance_adjusted || 0);
        const remAdv = toNum(cust.advance_balance || 0);
        const amtPayable = toNum(bill?.net_payable || 0);

        const row = ws.addRow([
          cust.id,
          cust.name,
          cust.flat_no || cust.address || '',
          cust.phone || '',
          bill?.bill_number || 'PENDING_GEN',
          period.full,
          productDetails,
          totalQty,
          avgPrice,
          prodAmt,
          delivCharges,
          prodTotal,
          prevAdv,
          advReceived,
          advAdjusted,
          remAdv,
          amtPayable,
          amtPayable <= 0 ? true : false, // Payment Done
          paymentDateStr,
          '' // Formula
        ]);

        row.height = 22;
        // Formula in Col T (Col 20): If checked (R), if Payable (Q) > 0 flag partial warning, else PAID
        const doneCol = 'R';
        const payableCol = 'Q';
        row.getCell(20).value = {
          formula: `IF(ISBLANK(${doneCol}${currentRowIdx}),"PENDING",IF(OR(${doneCol}${currentRowIdx}=TRUE,${doneCol}${currentRowIdx}="TRUE",${doneCol}${currentRowIdx}="true"),IF(${payableCol}${currentRowIdx}>0,"PARTIAL (₹" & TEXT(${payableCol}${currentRowIdx},"0.00") & " DUE)","PAID"),"PENDING"))`
        };

        [9, 10, 11, 12, 13, 14, 15, 16, 17].forEach(colIdx => {
          row.getCell(colIdx).numFmt = '"₹"#,##0.00';
        });

        row.getCell(18).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: ['"TRUE,FALSE"']
        };
      }

      currentRowIdx++;
    });

    // Add Totals Row
    const lastDataRow = currentRowIdx - 1;
    if (lastDataRow >= 6) {
      const totRow = ws.addRow([]);
      totRow.height = 24;
      totRow.getCell(2).value = 'TOTALS';
      totRow.font = { bold: true };
      if (isPostpaid) {
        totRow.getCell(10).value = { formula: `SUM(J6:J${lastDataRow})` };
        totRow.getCell(11).value = { formula: `SUM(K6:K${lastDataRow})` };
        totRow.getCell(13).value = { formula: `SUM(M6:M${lastDataRow})` };
        totRow.getCell(14).value = { formula: `SUM(N6:N${lastDataRow})` };
        totRow.getCell(15).value = { formula: `SUM(O6:O${lastDataRow})` };
        totRow.getCell(16).value = { formula: `SUM(P6:P${lastDataRow})` };
        [10, 11, 13, 14, 15, 16].forEach(c => { totRow.getCell(c).numFmt = '"₹"#,##0.00'; totRow.getCell(c).font = { bold: true }; });
      } else {
        totRow.getCell(10).value = { formula: `SUM(J6:J${lastDataRow})` };
        totRow.getCell(11).value = { formula: `SUM(K6:K${lastDataRow})` };
        totRow.getCell(12).value = { formula: `SUM(L6:L${lastDataRow})` };
        totRow.getCell(14).value = { formula: `SUM(N6:N${lastDataRow})` };
        totRow.getCell(15).value = { formula: `SUM(O6:O${lastDataRow})` };
        totRow.getCell(16).value = { formula: `SUM(P6:P${lastDataRow})` };
        totRow.getCell(17).value = { formula: `SUM(Q6:Q${lastDataRow})` };
        [10, 11, 12, 14, 15, 16, 17].forEach(c => { totRow.getCell(c).numFmt = '"₹"#,##0.00'; totRow.getCell(c).font = { bold: true }; });
      }
    }

    autoFitColumns(ws, 12);
  }

  // =========================================================================
  // SHEET: Simple Customer Payment Summary (One row per customer)
  // =========================================================================
  const wsSimpleSummary = workbook.addWorksheet('Simple Payment Summary', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(
    wsSimpleSummary,
    'Simple Customer Payment Summary',
    '',
    period.full,
    'Single-row customer summary for quick balance inquiries. Filter by Customer Category or Payment Status to look up any customer.'
  );

  wsSimpleSummary.getRow(5).values = [
    'Customer Name',
    'Phone Number',
    'Customer Category',
    'Previous Pending Amount (₹)',
    'Current Month Bill Amount (₹)',
    'Total Payable (₹)',
    'Payments Already Received (₹)',
    'Balance to Collect (₹)',
    'Payment Status',
    'Payment Details (Dates & Amounts)'
  ];
  styleHeaderRow(wsSimpleSummary.getRow(5), '0E7490');

  let simpleRowIdx = 6;
  customers.forEach(cust => {
    let catLabel = 'Prepaid';
    if ((cust.customer_category || '').toUpperCase().includes('BULK') || (cust.customer_category || '').toUpperCase().includes('HOTEL')) {
      catLabel = 'Bulk / Hotel';
    } else if (cust.billing_type === 'POSTPAID') {
      catLabel = 'Postpaid';
    } else if (cust.billing_type === 'WEEKLY') {
      catLabel = 'Weekly';
    } else if (cust.billing_type === 'DAILY') {
      catLabel = 'Daily';
    } else if (cust.billing_type === 'COUPON') {
      catLabel = 'Coupon';
    } else {
      catLabel = 'Prepaid';
    }

    const bill = billsByCust[cust.id] || null;
    let currentBillAmount = 0;
    if (bill && bill.status !== 'CANCELLED') {
      if (cust.billing_type === 'PREPAID') {
        currentBillAmount = toNum(bill.net_payable);
      } else {
        currentBillAmount = toNum(bill.net_payable != null ? bill.net_payable : bill.gross_amount);
      }
    }

    let prevPending = 0;
    if (bill && bill.previous_due != null && bill.previous_due > 0) {
      prevPending = toNum(bill.previous_due);
    } else if (cust.pending_balance != null && cust.pending_balance > 0) {
      if (currentBillAmount > 0) {
        prevPending = Math.max(0, toNum(cust.pending_balance - currentBillAmount));
      } else {
        prevPending = toNum(cust.pending_balance);
      }
    }

    const custPayments = paymentsByCust[cust.id] || [];
    const monthPayments = custPayments.filter(p => (p.payment_date || '').startsWith(targetMonth));
    const cashReceivedInMonth = monthPayments.reduce((s, p) => s + toNum(p.amount), 0);
    const paymentsReceived = Math.max(cashReceivedInMonth, toNum(bill?.paid_amount || 0));

    let payDetailsStr = '';
    if (monthPayments.length > 0) {
      payDetailsStr = monthPayments.map(p => `${p.payment_date}: ₹${toNum(p.amount).toFixed(2)} (${p.payment_method || 'CASH'})`).join('; ');
    } else if (bill?.status === 'ADVANCE_PAID' || (bill?.advance_adjusted || 0) > 0) {
      payDetailsStr = `Advance adjusted: ₹${toNum(bill.advance_adjusted).toFixed(2)} (Settled from prepaid wallet)`;
    } else if (cust.billing_type === 'COUPON') {
      payDetailsStr = 'Coupon customer (Paid offline/advance book purchase)';
    } else {
      payDetailsStr = 'No payments recorded for this period';
    }

    const row = wsSimpleSummary.addRow([
      cust.name,
      cust.phone || '',
      catLabel,
      prevPending,
      currentBillAmount,
      { formula: `D${simpleRowIdx}+E${simpleRowIdx}` },
      paymentsReceived,
      { formula: `MAX(0,F${simpleRowIdx}-G${simpleRowIdx})` },
      { formula: `IF(H${simpleRowIdx}<=0,"PAID",IF(G${simpleRowIdx}>0,"PARTIAL","PENDING"))` },
      payDetailsStr
    ]);
    row.height = 22;

    [4, 5, 6, 7, 8].forEach(col => {
      row.getCell(col).numFmt = '"₹"#,##0.00';
    });
    row.getCell(9).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(9).font = { bold: true };

    simpleRowIdx++;
  });

  const lastSimpleDataRow = simpleRowIdx - 1;
  if (lastSimpleDataRow >= 6) {
    const totalRow = wsSimpleSummary.addRow([
      'TOTAL',
      '',
      '',
      { formula: `SUM(D6:D${lastSimpleDataRow})` },
      { formula: `SUM(E6:E${lastSimpleDataRow})` },
      { formula: `SUM(F6:F${lastSimpleDataRow})` },
      { formula: `SUM(G6:G${lastSimpleDataRow})` },
      { formula: `SUM(H6:H${lastSimpleDataRow})` },
      '',
      ''
    ]);
    totalRow.height = 24;
    totalRow.font = { bold: true };
    [4, 5, 6, 7, 8].forEach(col => {
      totalRow.getCell(col).numFmt = '"₹"#,##0.00';
    });
    styleSummaryRow(totalRow, 'E0F2FE');

    wsSimpleSummary.autoFilter = `A5:J${lastSimpleDataRow}`;
  }

  autoFitColumns(wsSimpleSummary, 14);

  // =========================================================================
  // SHEET 2: Prepaid Customers
  // =========================================================================
  const wsPrepaid = workbook.addWorksheet('Prepaid Customers', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  const prepaidList = customers.filter(c => c.billing_type === 'PREPAID' && !(c.customer_category || '').toUpperCase().includes('BULK') && !(c.customer_category || '').toUpperCase().includes('HOTEL'));
  populateCustomerBillSheet({
    ws: wsPrepaid,
    title: 'Prepaid Customers Monthly Bills & Advance Tracking',
    customerList: prepaidList,
    type: 'PREPAID',
    isPostpaid: false
  });

  // =========================================================================
  // SHEET 3: Postpaid Customers
  // =========================================================================
  const wsPostpaid = workbook.addWorksheet('Postpaid Customers', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  const postpaidList = customers.filter(c => c.billing_type === 'POSTPAID' && !(c.customer_category || '').toUpperCase().includes('BULK') && !(c.customer_category || '').toUpperCase().includes('HOTEL'));
  populateCustomerBillSheet({
    ws: wsPostpaid,
    title: 'Postpaid Customers Monthly Bills & Outstanding Dues',
    customerList: postpaidList,
    type: 'POSTPAID',
    isPostpaid: true
  });

  // =========================================================================
  // SHEET 4: Weekly and Daily Payment Customers
  // =========================================================================
  const wsWeeklyDaily = workbook.addWorksheet('Weekly & Daily Customers', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsWeeklyDaily, 'Weekly & Daily Payment Customers', '', period.full, OFFLINE_TRACKING_NOTICE);

  wsWeeklyDaily.getRow(5).values = [
    'Customer ID', 'Customer Name', 'Phone Number', 'Billing Scheme', 'Invoice / Receipt No',
    'Billing Date', 'Product Details', 'Delivered Qty', 'Product Amount (₹)', 'Delivery Charge (₹)',
    'Total Amount (₹)', 'Amount Paid (₹)', 'Pending Amount (₹)', 'Payment Mode',
    'Payment Done', 'Payment Date', 'Payment Status'
  ];
  styleHeaderRow(wsWeeklyDaily.getRow(5), '4338CA');

  const weeklyDailyList = customers.filter(c => c.billing_type === 'WEEKLY' || c.billing_type === 'DAILY');
  let wdRowIdx = 6;
  weeklyDailyList.forEach(cust => {
    const custDelivs = deliveries.filter(d => d.customer_id === cust.id && d.status === 'DELIVERED');
    const custPayments = paymentsByCust[cust.id] || [];
    const bill = billsByCust[cust.id] || null;

    const totQty = custDelivs.reduce((sum, d) => sum + toNum(d.quantity), 0);
    const prodAmt = custDelivs.reduce((sum, d) => sum + toNum(d.total_product_amount), 0);
    const delivCharge = custDelivs.reduce((sum, d) => sum + toNum(d.delivery_charge_snapshot), 0);
    const totAmt = toNum(prodAmt + delivCharge);
    const amtPaid = custPayments.reduce((sum, p) => sum + toNum(p.amount), 0);
    const pendingAmt = Math.max(0, toNum(totAmt - amtPaid));
    const payMode = custPayments.length > 0 ? custPayments[0].payment_method : 'CASH';
    const payDate = custPayments.length > 0 ? custPayments[custPayments.length - 1].payment_date : '';

    const row = wsWeeklyDaily.addRow([
      cust.id,
      cust.name,
      cust.phone || '',
      cust.billing_type,
      bill?.bill_number || (custPayments.length > 0 ? custPayments[0].receipt_number : 'DAILY_REC'),
      period.full,
      custDelivs.length > 0 ? `${custDelivs[0].product_name_snapshot} (${totQty} pkts)` : 'Daily Milk Deliveries',
      totQty,
      prodAmt,
      delivCharge,
      totAmt,
      amtPaid,
      pendingAmt,
      payMode,
      pendingAmt <= 0 ? true : false,
      payDate,
      ''
    ]);
    row.height = 22;

    // Formula: DoneCol O (Col 15), PendingCol M (Col 13), StatusCol Q (Col 17)
    row.getCell(17).value = {
      formula: `IF(ISBLANK(O${wdRowIdx}),"PENDING",IF(OR(O${wdRowIdx}=TRUE,O${wdRowIdx}="TRUE",O${wdRowIdx}="true"),IF(M${wdRowIdx}>0,"PARTIAL (₹" & TEXT(M${wdRowIdx},"0.00") & " DUE)","PAID"),"PENDING"))`
    };

    [9, 10, 11, 12, 13].forEach(c => { row.getCell(c).numFmt = '"₹"#,##0.00'; });
    row.getCell(15).dataValidation = { type: 'list', allowBlank: true, formulae: ['"TRUE,FALSE"'] };
    wdRowIdx++;
  });
  autoFitColumns(wsWeeklyDaily, 12);

  // =========================================================================
  // SHEET 5: Bulk / Hotel Customers
  // =========================================================================
  const wsBulk = workbook.addWorksheet('Bulk & Hotel Customers', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  const bulkList = customers.filter(c => (c.customer_category || '').toUpperCase().includes('BULK') || (c.customer_category || '').toUpperCase().includes('HOTEL'));
  populateCustomerBillSheet({
    ws: wsBulk,
    title: 'Bulk, Hotel & Commercial Customer Bills',
    customerList: bulkList,
    type: 'BULK',
    isPostpaid: true,
    isBulk: true
  });

  // =========================================================================
  // SHEET 6: Coupon Customers
  // =========================================================================
  const wsCoupon = workbook.addWorksheet('Coupon Customers', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsCoupon, 'Coupon Customers & Coupon Book Tracking', '', period.full, OFFLINE_TRACKING_NOTICE);

  wsCoupon.getRow(5).values = [
    'Customer ID', 'Customer Name', 'Phone Number', 'Coupon Book Ref', 'Coupons Purchased',
    'Coupons Used in Month', 'Remaining Coupons', 'Applicable Product', 'Purchase Amount (₹)',
    'Amount Paid (₹)', 'Pending Amount (₹)', 'Payment Done', 'Payment Date', 'Payment Status'
  ];
  styleHeaderRow(wsCoupon.getRow(5), '059669');

  let cpRowIdx = 6;
  const couponCustList = customers.filter(c => c.billing_type === 'COUPON');
  couponCustList.forEach(cust => {
    const custBooks = couponBooks.filter(cb => cb.customer_id === cust.id);
    const book = custBooks.length > 0 ? custBooks[0] : null;
    const purchased = book?.total_coupons || 0;
    const usedInMonth = book ? (couponUsageMap[book.id] || 0) : 0;
    const remaining = book?.remaining_coupons || 0;
    const pricePaid = toNum(book?.price_paid || 0);
    const pendingPrice = toNum(cust.pending_balance || 0);

    const row = wsCoupon.addRow([
      cust.id,
      cust.name,
      cust.phone || '',
      book?.book_number || 'NO_ACTIVE_BOOK',
      purchased,
      usedInMonth,
      remaining,
      book?.product_name || 'Nandini Toned / Special Milk',
      pricePaid,
      pricePaid,
      pendingPrice,
      pendingPrice <= 0 ? true : false,
      book?.issue_date || '',
      ''
    ]);
    row.height = 22;

    // Formula: DoneCol L (12), PendingCol K (11), StatusCol N (14)
    row.getCell(14).value = {
      formula: `IF(ISBLANK(L${cpRowIdx}),"PENDING",IF(OR(L${cpRowIdx}=TRUE,L${cpRowIdx}="TRUE",L${cpRowIdx}="true"),IF(K${cpRowIdx}>0,"PARTIAL (₹" & TEXT(K${cpRowIdx},"0.00") & " DUE)","PAID"),"PENDING"))`
    };

    [9, 10, 11].forEach(c => { row.getCell(c).numFmt = '"₹"#,##0.00'; });
    row.getCell(12).dataValidation = { type: 'list', allowBlank: true, formulae: ['"TRUE,FALSE"'] };
    cpRowIdx++;
  });
  autoFitColumns(wsCoupon, 12);

  // =========================================================================
  // SHEET 7: Daily Delivery Details
  // =========================================================================
  const wsDeliveries = workbook.addWorksheet('Daily Delivery Details', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsDeliveries, 'Daily Delivery Records & Agent Corrections', '', period.full);

  wsDeliveries.getRow(5).values = [
    'Delivery Date', 'Customer Name', 'Category', 'Route / Zone', 'Delivery Boy',
    'Product Name', 'Delivered Qty (pkts)', 'Unit Volume (L)', 'Product Amount (₹)',
    'Delivery Charge (₹)', 'Total Amount (₹)', 'Delivery Charge Type', 'Delivery Status'
  ];
  styleHeaderRow(wsDeliveries.getRow(5), '334155');

  deliveries.forEach(d => {
    const row = wsDeliveries.addRow([
      d.delivery_date,
      d.customer_name,
      d.customer_category || 'House Customer',
      d.route || '',
      d.delivery_boy_name || 'Parlour Staff',
      d.product_name_snapshot,
      toNum(d.quantity),
      toNum(d.unit_volume_litres_snapshot),
      toNum(d.total_product_amount),
      toNum(d.delivery_charge_snapshot),
      toNum(d.total_amount),
      (d.cust_deliv_type || 'STANDARD') === 'CUSTOM' ? 'Special / Custom' : 'Standard Milk Rule',
      d.status
    ]);
    row.height = 20;
    [9, 10, 11].forEach(c => { row.getCell(c).numFmt = '"₹"#,##0.00'; });
    if (d.status === 'SKIPPED') {
      row.getCell(13).font = { color: { argb: 'DC2626' }, bold: true };
    }
  });
  autoFitColumns(wsDeliveries, 12);

  // =========================================================================
  // SHEET 8: Payment Collection
  // =========================================================================
  const wsPayments = workbook.addWorksheet('Payment Collection', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsPayments, 'Actual Cash & UPI Payment Receipts Log', '', period.full);

  wsPayments.getRow(5).values = [
    'Payment Date', 'Receipt Number', 'Customer Name', 'Category', 'Invoice Number',
    'Amount Received (₹)', 'Payment Mode', 'Transaction Reference', 'Recorded By'
  ];
  styleHeaderRow(wsPayments.getRow(5), '0D9488');

  let payRowIdx = 6;
  payments.forEach(p => {
    const row = wsPayments.addRow([
      p.payment_date,
      p.receipt_number || `RCT-${p.id}`,
      p.customer_name,
      p.customer_category || 'House Customer',
      p.bill_number || 'ADVANCE_DEPOSIT',
      toNum(p.amount),
      p.payment_method || 'CASH',
      p.reference_number || '—',
      p.recorded_by_name || 'Admin'
    ]);
    row.height = 20;
    row.getCell(6).numFmt = '"₹"#,##0.00';
    payRowIdx++;
  });

  const lastPayRow = payRowIdx - 1;
  if (lastPayRow >= 6) {
    const totPayRow = wsPayments.addRow([]);
    totPayRow.getCell(2).value = 'TOTAL COLLECTED';
    totPayRow.getCell(6).value = { formula: `SUM(F6:F${lastPayRow})` };
    totPayRow.getCell(6).numFmt = '"₹"#,##0.00';
    totPayRow.font = { bold: true };
  }
  autoFitColumns(wsPayments, 12);

  // =========================================================================
  // SHEET 9: Outstanding Payments
  // =========================================================================
  const wsOutstanding = workbook.addWorksheet('Outstanding Payments', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsOutstanding, 'Customers with Outstanding Pending Dues', '', period.full);

  wsOutstanding.getRow(5).values = [
    'Customer Name', 'Category', 'Phone Number', 'Flat / House No', 'Latest Invoice No',
    'Invoice Amount (₹)', 'Amount Paid (₹)', 'Pending Balance (₹)', 'Payment Status'
  ];
  styleHeaderRow(wsOutstanding.getRow(5), 'BE123C');

  const pendingCusts = customers.filter(c => toNum(c.pending_balance) > 0);
  let outRowIdx = 6;
  pendingCusts.forEach(c => {
    const bill = billsByCust[c.id] || null;
    const row = wsOutstanding.addRow([
      c.name,
      c.customer_category || 'House Customer',
      c.phone || '',
      c.flat_no || c.address || '',
      bill?.bill_number || 'PENDING_INV',
      toNum(bill?.gross_amount || c.pending_balance),
      toNum(bill?.paid_amount || 0),
      toNum(c.pending_balance),
      toNum(bill?.paid_amount || 0) > 0 ? 'PARTIALLY_PAID' : 'UNPAID'
    ]);
    row.height = 20;
    [6, 7, 8].forEach(col => { row.getCell(col).numFmt = '"₹"#,##0.00'; });
    row.getCell(8).font = { bold: true, color: { argb: 'BE123C' } };
    outRowIdx++;
  });

  const lastOutRow = outRowIdx - 1;
  if (lastOutRow >= 6) {
    const totOutRow = wsOutstanding.addRow([]);
    totOutRow.getCell(2).value = 'TOTAL OUTSTANDING';
    totOutRow.getCell(8).value = { formula: `SUM(H6:H${lastOutRow})` };
    totOutRow.getCell(8).numFmt = '"₹"#,##0.00';
    totOutRow.font = { bold: true };
  }
  autoFitColumns(wsOutstanding, 12);

  // =========================================================================
  // SHEET 10: Product-wise Sales
  // =========================================================================
  const wsProductSales = workbook.addWorksheet('Product-wise Sales', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsProductSales, 'Product Sales Revenue, Purchase Costs & Gross Profit', '', period.full);

  wsProductSales.getRow(5).values = [
    'Product ID', 'Product Name', 'Variant / Unit', 'Total Qty Sold', 'Retail Selling Price (₹)',
    'Dairy Purchase Price (₹)', 'Total Sales Revenue (₹)', 'Total Purchase Cost (₹)',
    'Gross Profit (₹)', 'Gross Margin (%)'
  ];
  styleHeaderRow(wsProductSales.getRow(5), '0284C7');

  // Group deliveries by product
  const productSalesMap = {};
  completedDelivs.forEach(d => {
    const pid = d.product_id;
    if (!productSalesMap[pid]) {
      productSalesMap[pid] = {
        productId: pid,
        name: d.product_name_snapshot,
        variant: d.variant_snapshot || 'Unit',
        sellingPrice: toNum(d.unit_price_snapshot),
        purchasePrice: toNum(d.current_purchase_price || (productMap[pid]?.purchase_price || 0)),
        qtySold: 0,
        salesRevenue: 0
      };
    }
    productSalesMap[pid].qtySold += toNum(d.quantity);
    productSalesMap[pid].salesRevenue += toNum(d.total_product_amount);
  });

  let prodRowIdx = 6;
  Object.values(productSalesMap).forEach(p => {
    const purchaseCost = toNum(p.qtySold * p.purchasePrice);
    const grossProfit = p.purchasePrice > 0 ? toNum(p.salesRevenue - purchaseCost) : null;
    const marginPct = (p.purchasePrice > 0 && p.salesRevenue > 0) ? parseFloat(((grossProfit / p.salesRevenue) * 100).toFixed(2)) : null;

    const row = wsProductSales.addRow([
      p.productId,
      p.name,
      p.variant,
      p.qtySold,
      p.sellingPrice,
      p.purchasePrice > 0 ? p.purchasePrice : 'Unavailable',
      p.salesRevenue,
      p.purchasePrice > 0 ? purchaseCost : 'Unavailable',
      grossProfit !== null ? grossProfit : 'Unavailable',
      marginPct !== null ? `${marginPct}%` : 'Unavailable'
    ]);
    row.height = 20;
    [5, 7].forEach(c => { row.getCell(c).numFmt = '"₹"#,##0.00'; });
    if (p.purchasePrice > 0) {
      row.getCell(6).numFmt = '"₹"#,##0.00';
      row.getCell(8).numFmt = '"₹"#,##0.00';
      row.getCell(9).numFmt = '"₹"#,##0.00';
    }
    prodRowIdx++;
  });
  autoFitColumns(wsProductSales, 14);

  // =========================================================================
  // SHEET 11: Delivery Profit Summary
  // =========================================================================
  const wsDelivProfit = workbook.addWorksheet('Delivery Profit Summary', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsDelivProfit, 'Milk & Curd Delivery Margin & Profit Summary', '', period.full);

  wsDelivProfit.getRow(5).values = ['Delivery Performance Metric', 'Delivered Qty / Value', 'Unit / Detail'];
  styleHeaderRow(wsDelivProfit.getRow(5), '047857');

  // Compute Milk Gross Profit
  let milkPurchaseCost = 0;
  let milkSellingAmt = 0;
  let curdPurchaseCost = 0;
  let curdSellingAmt = 0;

  completedDelivs.forEach(d => {
    const isMilk = (d.category_snapshot || '').toUpperCase() === 'MILK' || (d.product_name_snapshot || '').toLowerCase().includes('milk');
    const isCurd = (d.category_snapshot || '').toUpperCase() === 'CURD' || (d.product_name_snapshot || '').toLowerCase().includes('curd');
    const pCost = toNum(d.current_purchase_price || (productMap[d.product_id]?.purchase_price || 0)) * toNum(d.quantity);
    const sAmt = toNum(d.total_product_amount);

    if (isMilk) {
      milkPurchaseCost += pCost;
      milkSellingAmt += sAmt;
    } else if (isCurd) {
      curdPurchaseCost += pCost;
      curdSellingAmt += sAmt;
    }
  });

  const milkGrossProfit = toNum(milkSellingAmt - milkPurchaseCost);
  const curdGrossProfit = toNum(curdSellingAmt - curdPurchaseCost);
  const grossDeliveryProfit = toNum(milkGrossProfit + curdGrossProfit + totalDelivCharges);

  // Delivery Expenses from expenses table
  const deliveryBoySalaries = expenses
    .filter(e => (e.category || '').toUpperCase() === 'SALARY' || (e.description || '').toLowerCase().includes('delivery boy'))
    .reduce((sum, e) => sum + toNum(e.amount), 0);

  const deliveryPetrol = expenses
    .filter(e => (e.category || '').toUpperCase() === 'PETROL')
    .reduce((sum, e) => sum + toNum(e.amount), 0);

  const deliveryDamageWastage = expenses
    .filter(e => (e.category || '').toUpperCase() === 'MAINTENANCE' || (e.description || '').toLowerCase().includes('damage') || (e.description || '').toLowerCase().includes('leakage'))
    .reduce((sum, e) => sum + toNum(e.amount), 0);

  const otherDeliveryExpenses = 0; // Distinct from general expenses

  const totalDeliveryExpenses = toNum(deliveryBoySalaries + deliveryPetrol + deliveryDamageWastage + otherDeliveryExpenses);
  const netDeliveryProfit = toNum(grossDeliveryProfit - totalDeliveryExpenses);

  const delivProfitMetrics = [
    ['Total Milk Delivered', parseFloat(milkLitres.toFixed(2)), 'Litres'],
    ['Total Curd Delivered', parseFloat(curdLitres.toFixed(2)), 'Litres / Kg'],
    ['Milk Purchase Cost (KMF / Dairy)', parseFloat(milkPurchaseCost.toFixed(2)), 'INR (₹)'],
    ['Milk Selling Revenue', parseFloat(milkSellingAmt.toFixed(2)), 'INR (₹)'],
    ['Milk Gross Profit Margin', parseFloat(milkGrossProfit.toFixed(2)), 'INR (₹)'],
    ['Curd Purchase Cost', parseFloat(curdPurchaseCost.toFixed(2)), 'INR (₹)'],
    ['Curd Selling Revenue', parseFloat(curdSellingAmt.toFixed(2)), 'INR (₹)'],
    ['Curd Gross Profit Margin', parseFloat(curdGrossProfit.toFixed(2)), 'INR (₹)'],
    ['Total Delivery Charges Collected', parseFloat(totalDelivCharges.toFixed(2)), 'INR (₹)'],
    ['--- GROSS DELIVERY PROFIT ---', parseFloat(grossDeliveryProfit.toFixed(2)), 'INR (₹)'],
    ['Delivery Boy Salaries', parseFloat(deliveryBoySalaries.toFixed(2)), 'INR (₹)'],
    ['Delivery Petrol & Fuel', parseFloat(deliveryPetrol.toFixed(2)), 'INR (₹)'],
    ['Delivery Damage / Wastage / Leakage', parseFloat(deliveryDamageWastage.toFixed(2)), 'INR (₹)'],
    ['Other Direct Delivery Expenses', parseFloat(otherDeliveryExpenses.toFixed(2)), 'INR (₹)'],
    ['--- TOTAL DELIVERY EXPENSES ---', parseFloat(totalDeliveryExpenses.toFixed(2)), 'INR (₹)'],
    ['=== NET DELIVERY PROFIT ===', parseFloat(netDeliveryProfit.toFixed(2)), 'INR (₹)']
  ];

  delivProfitMetrics.forEach((m, idx) => {
    const row = wsDelivProfit.addRow(m);
    row.height = 22;
    if (idx >= 2) {
      row.getCell(2).numFmt = '"₹"#,##0.00';
    }
    if (idx === 9 || idx === 14 || idx === 15) {
      row.font = { bold: true };
      row.getCell(2).font = { bold: true, size: 12, color: { argb: idx === 15 ? '047857' : '0F172A' } };
    }
  });
  autoFitColumns(wsDelivProfit, 22);

  // =========================================================================
  // SHEET 12: Expenses & Overall Profit Summary
  // =========================================================================
  const wsOverallProfit = workbook.addWorksheet('Expenses & Overall Profit', {
    views: [{ state: 'frozen', ySplit: 5 }]
  });
  addTitleBanner(wsOverallProfit, 'Parlour Expenses & Overall Business Profit', '', period.full);

  wsOverallProfit.getRow(5).values = ['Business Profit & Expense Component', 'Amount (₹)', 'Notes / Source'];
  styleHeaderRow(wsOverallProfit.getRow(5), '1E3A8A');

  const totalSalesRevenue = completedDelivs.reduce((sum, d) => sum + toNum(d.total_product_amount), 0);
  const totalPurchaseCost = completedDelivs.reduce((sum, d) => {
    const pPrice = toNum(d.current_purchase_price || (productMap[d.product_id]?.purchase_price || 0));
    return sum + (pPrice * toNum(d.quantity));
  }, 0);
  const grossProductProfit = toNum(totalSalesRevenue - totalPurchaseCost);

  // Group all expenses by category
  const rentExp = expenses.filter(e => (e.category || '').toUpperCase() === 'RENT').reduce((sum, e) => sum + toNum(e.amount), 0);
  const salaryExp = expenses.filter(e => (e.category || '').toUpperCase() === 'SALARY').reduce((sum, e) => sum + toNum(e.amount), 0);
  const electricityExp = expenses.filter(e => (e.category || '').toUpperCase() === 'ELECTRICITY').reduce((sum, e) => sum + toNum(e.amount), 0);
  const petrolExp = expenses.filter(e => (e.category || '').toUpperCase() === 'PETROL').reduce((sum, e) => sum + toNum(e.amount), 0);
  const maintExp = expenses.filter(e => (e.category || '').toUpperCase() === 'MAINTENANCE').reduce((sum, e) => sum + toNum(e.amount), 0);
  const otherExp = expenses.filter(e => !['RENT', 'SALARY', 'ELECTRICITY', 'PETROL', 'MAINTENANCE', 'PURCHASE'].includes((e.category || '').toUpperCase())).reduce((sum, e) => sum + toNum(e.amount), 0);

  const totalOperatingExpenses = toNum(rentExp + salaryExp + electricityExp + petrolExp + maintExp + otherExp);
  const overallBusinessProfit = toNum((grossProductProfit + totalDelivCharges) - totalOperatingExpenses);

  const overallMetrics = [
    ['Total Product Sales Revenue', totalSalesRevenue, 'From completed customer deliveries'],
    ['Total Product Purchase Costs', totalPurchaseCost, 'Calculated from Dairy Purchase Prices'],
    ['Gross Product Profit', grossProductProfit, 'Sales Revenue − Purchase Cost'],
    ['Delivery Charges Collected', totalDelivCharges, 'Cash collected from delivery fees'],
    ['TOTAL REVENUE BEFORE EXPENSES', toNum(grossProductProfit + totalDelivCharges), 'Gross Margin + Delivery Fees'],
    ['Rent Expense', rentExp, 'Recorded under RENT category'],
    ['Salaries (Staff & Delivery Boys)', salaryExp, 'Recorded under SALARY category'],
    ['Electricity & Utilities', electricityExp, 'Recorded under ELECTRICITY category'],
    ['Petrol / Vehicle Fuel', petrolExp, 'Recorded under PETROL category'],
    ['Maintenance & Repairs', maintExp, 'Recorded under MAINTENANCE category'],
    ['Other Miscellaneous Expenses', otherExp, 'Recorded under OTHER category'],
    ['TOTAL OPERATING EXPENSES', totalOperatingExpenses, 'Sum of all parlour business expenses'],
    ['ESTIMATED OVERALL BUSINESS PROFIT', overallBusinessProfit, '(Gross Margin + Delivery Charges) − Operating Expenses']
  ];

  overallMetrics.forEach((m, idx) => {
    const row = wsOverallProfit.addRow(m);
    row.height = 22;
    row.getCell(2).numFmt = '"₹"#,##0.00';
    if (idx === 2 || idx === 4 || idx === 11 || idx === 12) {
      row.font = { bold: true };
      if (idx === 12) {
        row.getCell(2).font = { bold: true, size: 12, color: { argb: overallBusinessProfit >= 0 ? '047857' : 'DC2626' } };
      }
    }
  });
  autoFitColumns(wsOverallProfit, 24);

  return { workbook, data };
}

/**
 * Generates and persistently stores the monthly Excel report.
 * Called automatically after monthly billing or on-demand by Admin.
 */
async function generateAndSaveMonthlyReport(targetMonth, options = {}) {
  const agentId = options.agentId || 1;
  const triggerType = options.triggerType || 'MANUAL';
  const period = getMonthYearLabel(targetMonth);
  const fileName = `Nandini_Monthly_Billing_Report_${period.monthShort}_${period.year}.xlsx`;

  try {
    const { workbook, data } = await buildCompleteMonthlyBillingWorkbook(targetMonth, agentId);
    const buffer = await workbook.xlsx.writeBuffer();

    // Persistently upload using storageService
    const uploadResult = await storageService.uploadFile({
      buffer: buffer,
      originalname: fileName,
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    }, 'reports');

    const summaryPayload = {
      totalCustomers: data.customers.length,
      totalBills: data.bills.length,
      totalPayments: data.payments.length,
      totalDeliveries: data.deliveries.length,
      fileSize: buffer.length
    };

    // Check if an existing report record exists for this month
    const existing = await db.prepare('SELECT id FROM excel_reports WHERE billing_month = ? AND agent_id = ? ORDER BY id DESC LIMIT 1').get(targetMonth, agentId);

    let reportId;
    if (existing) {
      await db.prepare(`
        UPDATE excel_reports
        SET file_name = ?, file_url = ?, file_size = ?, status = 'COMPLETED',
            trigger_type = ?, summary_json = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        fileName,
        uploadResult.fileUrl,
        buffer.length,
        triggerType,
        JSON.stringify(summaryPayload),
        existing.id
      );
      reportId = existing.id;
    } else {
      const insResult = await db.prepare(`
        INSERT INTO excel_reports (
          billing_month, file_name, file_url, file_size, status, trigger_type,
          summary_json, agent_id, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
        )
      `).run(
        targetMonth,
        fileName,
        uploadResult.fileUrl,
        buffer.length,
        triggerType,
        JSON.stringify(summaryPayload),
        agentId
      );
      reportId = insResult.lastInsertRowid;
    }

    return {
      success: true,
      reportId,
      fileName,
      fileUrl: uploadResult.fileUrl,
      fileSize: buffer.length,
      summary: summaryPayload
    };
  } catch (err) {
    console.error(`[Excel Report] Failed to generate report for ${targetMonth}:`, err);
    // Record failure in excel_reports table so Admin can see status and retry
    try {
      await db.prepare(`
        INSERT INTO excel_reports (
          billing_month, file_name, file_url, file_size, status, trigger_type,
          summary_json, agent_id, created_at, updated_at
        ) VALUES (
          ?, ?, '', 0, 'FAILED', ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime')
        )
      `).run(
        targetMonth,
        fileName,
        triggerType,
        JSON.stringify({ error: err.message }),
        agentId
      );
    } catch (e) {}

    throw err;
  }
}

/**
 * Lists previously generated Excel reports
 */
async function getExcelReportsList(agentId = 1) {
  return await db.prepare(`
    SELECT * FROM excel_reports
    WHERE agent_id = ?
    ORDER BY billing_month DESC, id DESC
  `).all(agentId);
}

module.exports = {
  compileCompleteMonthlyData,
  buildCompleteMonthlyBillingWorkbook,
  generateAndSaveMonthlyReport,
  getExcelReportsList
};
