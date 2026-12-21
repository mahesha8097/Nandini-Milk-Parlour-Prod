import React, { useState, useEffect, useRef } from 'react';
import { api } from '../../api/client';
import html2canvas from 'html2canvas';
import { saveCanvasAsPdf } from '../../utils/invoicePdfHelper';
import Modal from '../../components/common/Modal';
import { buildWhatsAppBillingMessage, buildWhatsAppUrl, openWhatsApp, isWhatsAppAllowedForCustomer } from '../../utils/whatsappMessageHelper';
import {
  Printer,
  RotateCcw,
  CheckCircle2,
  MessageCircle,
  Download,
  Truck,
  Copy,
  FileText
} from 'lucide-react';

export default function BillInvoiceModal({ billId, isOpen, onClose, onRecalculate }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [recalculating, setRecalculating] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [whatsappDirectUrl, setWhatsappDirectUrl] = useState('');
  const [whatsappModalOpen, setWhatsappModalOpen] = useState(false);
  const [copiedBlob, setCopiedBlob] = useState(null);
  const invoiceBlobRef = useRef(null);
  const cachedInvoiceKeyRef = useRef('');

  const fetchBill = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await api.get(`/bills/${billId}`);
      setData(res);
    } catch (err) {
      setError(err.message || 'Unable to load invoice.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && billId) {
      fetchBill();
    }
  }, [isOpen, billId]);

  const renderInvoiceCanvas = async () => {
    const invoiceElement = document.getElementById('printable-invoice-content');
    if (!invoiceElement || typeof html2canvas === 'undefined') return null;

    const scrollParent = invoiceElement.closest('.invoice-scroll-container');
    const prevScrollLeft = scrollParent ? scrollParent.scrollLeft : 0;
    if (scrollParent) scrollParent.scrollLeft = 0;

    try {
      const canvas = await html2canvas(invoiceElement, {
        scale: 1.5,
        width: 800,
        windowWidth: 1200,
        scrollX: 0,
        scrollY: 0,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        logging: false,
        ignoreElements: (el) => {
          if (!el || !el.tagName) return false;
          const tag = el.tagName.toUpperCase();
          if (tag === 'HTML' || tag === 'HEAD' || tag === 'BODY' || tag === 'STYLE' || tag === 'LINK') return false;
          return !(el === invoiceElement || invoiceElement.contains(el) || el.contains(invoiceElement));
        },
        onclone: (clonedDoc) => {
          const el = clonedDoc.getElementById('printable-invoice-content');
          if (el) {
            el.style.width = '800px';
            el.style.minWidth = '800px';
            el.style.maxWidth = '800px';
            el.style.boxSizing = 'border-box';
            el.style.margin = '0 auto';
            el.style.transform = 'none';
          }
          const sc = clonedDoc.querySelector('.invoice-scroll-container');
          if (sc) {
            sc.scrollLeft = 0;
            sc.style.overflow = 'visible';
          }
        }
      });
      return canvas;
    } finally {
      if (scrollParent) scrollParent.scrollLeft = prevScrollLeft;
    }
  };

  const getInvoiceKey = () => {
    if (!data?.bill?.id) return '';
    const b = data.bill;
    const itemsLen = (data.items || []).length;
    return `${b.id}_${b.bill_number}_${b.gross_amount}_${b.advance_adjusted}_${b.net_payable}_${b.status}_${b.updated_at || ''}_${itemsLen}`;
  };

  const getInvoiceBlob = async (force = false) => {
    const currentKey = getInvoiceKey();
    if (!force && invoiceBlobRef.current && cachedInvoiceKeyRef.current === currentKey) {
      return invoiceBlobRef.current;
    }
    const canvas = await renderInvoiceCanvas();
    if (!canvas) return null;
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (blob) {
      invoiceBlobRef.current = blob;
      cachedInvoiceKeyRef.current = currentKey;
      setCopiedBlob(blob);
    }
    return blob;
  };

  // Pre-render invoice to clipboard blob during browser idle time so opening/scrolling remains instantaneous
  useEffect(() => {
    invoiceBlobRef.current = null;
    cachedInvoiceKeyRef.current = '';
    setCopiedBlob(null);

    if (!isOpen || loading || !data?.bill?.id) {
      return;
    }
    let isCancelled = false;
    let idleHandle = null;
    const timer = setTimeout(() => {
      const runCapture = async () => {
        if (isCancelled) return;
        try {
          const blob = await getInvoiceBlob(true);
          if (!isCancelled && blob) {
            invoiceBlobRef.current = blob;
            cachedInvoiceKeyRef.current = getInvoiceKey();
          }
        } catch (e) {
          console.warn('Pre-capture background note:', e);
        }
      };
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        idleHandle = window.requestIdleCallback(runCapture, { timeout: 1200 });
      } else {
        runCapture();
      }
    }, 350);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
      if (idleHandle !== null && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
      }
    };
  }, [isOpen, loading, data?.bill?.id, data?.bill?.updated_at, data?.bill?.net_payable]);

  const handleRecalculate = async (basis = 'AUTO') => {
    try {
      setRecalculating(true);
      setSuccessMsg('');
      invoiceBlobRef.current = null;
      cachedInvoiceKeyRef.current = '';
      setCopiedBlob(null);
      const res = await api.post(`/bills/${billId}/regenerate`, { billingBasis: basis });
      const basisDesc = basis === 'DELIVERIES' ? 'using actual deliveries marked till today' : 'successfully';
      setSuccessMsg(`Invoice recalculated ${basisDesc}!`);
      await fetchBill();
      onRecalculate?.();
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err) {
      alert(err.message || 'Failed to recalculate bill');
    } finally {
      setRecalculating(false);
    }
  };

  if (!isOpen) return null;

  const bill = data?.bill || {};
  const profile = data?.businessProfile || {};
  const items = data?.items || [];
  const isPrepaidBill = bill.billing_type === 'PREPAID' || bill.billing_type === 'PREPAID_ADDON';
  const isDeliveredBill = Boolean(
    bill.notes?.includes('Delivered Milk') ||
    bill.lifecycle_stage === 'DELIVERED' ||
    (!isPrepaidBill && bill.total_deliveries_count > 0 && bill.total_deliveries_count < 28)
  );

  // Summary calculations
  const grossAmount = Number(bill.gross_amount) || 0;
  const productSubtotal = Number(bill.product_subtotal) || items.reduce((sum, it) => {
    const p = Number(it.unit_price ?? it.unit_price_snapshot ?? it.unitPrice ?? it.selling_price ?? it.sellingPrice ?? 0);
    const q = Number(it.total_quantity || it.totalQty || (Number(it.quantity || 1) * Number(it.days || it.itemDays || it.days_active_in_month || 1))) || 1;
    return sum + (p * q);
  }, 0);
  const deliveryChargesTotal = Number(bill.delivery_charges_total) || Math.max(0, parseFloat((grossAmount - productSubtotal).toFixed(2)));
  const advanceAdjusted = Number(bill.advance_adjusted) || 0;
  const paidAmount = Number(bill.paid_amount) || 0;
  const totalReceived = bill.status === 'ADVANCE_PAID'
    ? advanceAdjusted
    : parseFloat(((advanceAdjusted || 0) + (paidAmount || 0)).toFixed(2));
  const netPayable = bill.net_payable !== undefined ? (Number(bill.net_payable) || 0) : Math.max(0, grossAmount - advanceAdjusted);
  const previousDue = Number(bill.previous_due) || 0;

  // Advance balance breakdown
  const remainingAdvance = bill.customer_advance_balance !== undefined ? (Number(bill.customer_advance_balance) || 0) : 0;
  const totalAdvancePaid = parseFloat((remainingAdvance + advanceAdjusted).toFixed(2));
  const hasAdvance = totalAdvancePaid > 0 || advanceAdjusted > 0 || isPrepaidBill;
  const currentPending = bill.customer_pending_balance !== undefined ? (Number(bill.customer_pending_balance) || 0) : (previousDue + netPayable);
  const unpaidBillPortion = Math.max(0, parseFloat((netPayable - paidAmount).toFixed(2)));
  const totalAmountToPay = Math.max(0, parseFloat((unpaidBillPortion + (previousDue || 0)).toFixed(2)));
  const isFullyPaid = (bill.status === 'PAID' || bill.status === 'ADVANCE_PAID') && totalAmountToPay === 0;
  const isPartial = bill.status === 'PARTIALLY_PAID' || (advanceAdjusted > 0 && totalAmountToPay > 0);
  const displayStatus = isFullyPaid
    ? bill.status
    : (isPartial ? 'PARTIALLY_PAID' : (bill.status && bill.status !== 'ADVANCE_PAID' && bill.status !== 'PAID' ? bill.status : 'PENDING'));

  const handlePrint = () => {
    const printElement = document.getElementById('printable-invoice-content');
    if (!printElement) {
      window.print();
      return;
    }

    // Create an isolated hidden iframe for clean, instant, single-sheet printing
    let printIframe = document.getElementById('print-invoice-iframe');
    if (printIframe) {
      printIframe.remove();
    }

    printIframe = document.createElement('iframe');
    printIframe.id = 'print-invoice-iframe';
    printIframe.style.position = 'fixed';
    printIframe.style.right = '0';
    printIframe.style.bottom = '0';
    printIframe.style.width = '0';
    printIframe.style.height = '0';
    printIframe.style.border = '0';
    document.body.appendChild(printIframe);

    const doc = printIframe.contentWindow.document;
    doc.open();
    doc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Invoice - ${bill.bill_number || ''}</title>
          <link rel="preconnect" href="https://fonts.googleapis.com">
          <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
          <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
          <style>
            @page {
              size: A4 portrait;
              margin: 8mm 10mm;
            }
            * {
              box-sizing: border-box;
              margin: 0;
              padding: 0;
              font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            body {
              background: #ffffff;
              color: #1e293b;
              padding: 0;
              margin: 0;
              font-size: 0.813rem;
              line-height: 1.4;
            }
            .invoice-sheet {
              width: 100%;
              border: 1px solid #94a3b8;
              border-radius: 4px;
              padding: 20px 24px;
              background: #ffffff;
              page-break-inside: avoid;
              break-inside: avoid;
            }
            table {
              width: 100%;
              border-collapse: collapse;
            }
            .badge {
              display: inline-block;
              padding: 2px 8px;
              border-radius: 4px;
              font-weight: 700;
              font-size: 0.7rem;
            }
            .badge-success { background: #ecfdf5; color: #065f46; }
            .badge-danger { background: #fef2f2; color: #991b1b; }
            .no-print { display: none !important; }
          </style>
        </head>
        <body>
          <div class="invoice-sheet">
            ${printElement.innerHTML}
          </div>
        </body>
      </html>
    `);
    doc.close();

    // Wait for images and fonts to load, then trigger print
    setTimeout(() => {
      printIframe.contentWindow.focus();
      printIframe.contentWindow.print();
    }, 350);
  };

  const handleCopyInvoicePicture = async () => {
    try {
      setToastMsg('📸 Copying invoice picture to clipboard...');
      setCapturing(true);
      const currentKey = getInvoiceKey();
      let blob = (invoiceBlobRef.current && cachedInvoiceKeyRef.current === currentKey)
        ? invoiceBlobRef.current
        : await getInvoiceBlob(true);
      setCapturing(false);
      if (blob && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setToastMsg('📸 Invoice picture copied to clipboard! Press Ctrl + V in WhatsApp chat to paste.');
        setTimeout(() => setToastMsg(''), 6000);
      } else {
        alert('Clipboard copy is not supported in this browser. Please use Download Picture.');
      }
    } catch (err) {
      setCapturing(false);
      console.warn('Copy picture error:', err);
      alert('Could not copy picture: ' + err.message);
    }
  };

  const handleDownloadImage = async () => {
    const invoiceElement = document.getElementById('printable-invoice-content');
    if (!invoiceElement) return;

    try {
      setCapturing(true);
      const currentKey = getInvoiceKey();
      let blob = (invoiceBlobRef.current && cachedInvoiceKeyRef.current === currentKey)
        ? invoiceBlobRef.current
        : await getInvoiceBlob(true);
      setCapturing(false);
      if (blob) {
        const fileName = `Invoice_${bill.bill_number || 'bill'}.png`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
    } catch (err) {
      setCapturing(false);
      console.error('Download error:', err);
      alert('Could not download image: ' + err.message);
    }
  };

  const handleDownloadPdf = async () => {
    const invoiceElement = document.getElementById('printable-invoice-content');
    if (!invoiceElement || downloadingPdf) return;
    try {
      setDownloadingPdf(true);
      const canvas = await renderInvoiceCanvas();
      if (!canvas) throw new Error('Could not capture invoice.');
      const invPart = (bill.bill_number || 'bill').replace(/[^a-zA-Z0-9._-]+/g, '_');
      const custPart = (bill.customer_name || '').replace(/[^a-zA-Z0-9._-]+/g, '_');
      const fileName = custPart ? `Invoice_${invPart}_${custPart}.pdf` : `Invoice_${invPart}.pdf`;
      const savedName = saveCanvasAsPdf(canvas, fileName);
      setToastMsg(`📄 Downloaded ${savedName}!`);
      setTimeout(() => setToastMsg(''), 4000);
    } catch (err) {
      console.error('Download PDF error:', err);
      alert('Could not download PDF: ' + err.message);
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleShareWhatsApp = async () => {
    const scheme = bill.customer_billing_type || bill.billing_type;
    if (!isWhatsAppAllowedForCustomer(scheme)) {
      alert('WhatsApp messages are disabled for Daily Payment customers.');
      return;
    }
    let phone = bill.customer_phone || '';
    if (!phone || String(phone).trim().length < 5) {
      phone = window.prompt(`Customer "${bill.customer_name || 'Customer'}" does not have a phone number saved.\nPlease enter 10-digit WhatsApp mobile number:`);
      if (!phone) return;
    }

    let cleanPhone = String(phone).replace(/[^0-9]/g, '').replace(/^0+/, '');
    if (cleanPhone.length === 10) {
      cleanPhone = `91${cleanPhone}`;
    }
    const phoneFormatted = cleanPhone;

    if (!phoneFormatted || phoneFormatted.length < 10) {
      alert(`Customer phone number (${phone}) is invalid. Please enter a valid 10-digit mobile number.`);
      return;
    }

    // Save phone to customer if it wasn't saved before
    if (bill.customer_id && (!bill.customer_phone || bill.customer_phone !== cleanPhone.slice(-10))) {
      api.put(`/customers/${bill.customer_id}`, { phone: cleanPhone.slice(-10) }).catch(e => console.warn('Saved phone update note:', e));
      bill.customer_phone = cleanPhone.slice(-10);
    }

    const hostOrigin = (window.location.origin && !window.location.origin.includes('localhost'))
      ? window.location.origin
      : 'https://nandini-milk-parlour-prod.vercel.app';
    const monthParam = (bill.end_date || bill.start_date || bill.billing_month || '').slice(0, 7);
    const statementUrl = bill.portal_token
      ? `${hostOrigin}/#orders?t=${encodeURIComponent(bill.portal_token)}&m=${encodeURIComponent(monthParam)}${bill.bill_number ? `&inv=${encodeURIComponent(bill.bill_number)}` : ''}`
      : `${hostOrigin}/#orders?c=${bill.customer_id}&b=${bill.id}&m=${encodeURIComponent(monthParam)}`;

    const whatsappNetPayable = totalAmountToPay;

    const customerObj = {
      id: bill.customer_id,
      name: bill.customer_name || 'Valued Customer',
      flat_no: bill.customer_flat_no || bill.flat_no || '',
      address: bill.customer_address || '',
      phone: phoneFormatted,
      advance_balance: remainingAdvance,
      remaining_advance: remainingAdvance,
      coupon_balance: bill.customer_coupon_balance !== undefined ? Number(bill.customer_coupon_balance) : 0,
      billing_type: bill.customer_billing_type || (isPrepaidBill ? 'PREPAID' : bill.billing_type)
    };

    const fullMsg = buildWhatsAppBillingMessage({
      billingScheme: (isPrepaidBill ? 'PREPAID' : bill.billing_type) || bill.customer_billing_type || 'PREPAID',
      customer: customerObj,
      bill: {
        ...bill,
        gross_amount: grossAmount,
        advance_adjusted: advanceAdjusted,
        paid_amount: paidAmount,
        previous_due: previousDue,
        net_payable: netPayable,
        outstanding: whatsappNetPayable
      },
      profile,
      statementUrl
    });

    const whatsappUrl = buildWhatsAppUrl(phoneFormatted, fullMsg);
    setWhatsappDirectUrl(whatsappUrl);

    // 1. Open WhatsApp immediately in a separate new tab within active user gesture!
    openWhatsApp(phoneFormatted, fullMsg);

    // 2. Copy invoice picture to clipboard in background for instant pasting (Ctrl + V)
    const currentKey = getInvoiceKey();
    if (invoiceBlobRef.current && cachedInvoiceKeyRef.current === currentKey && navigator.clipboard?.write) {
      navigator.clipboard.write([new ClipboardItem({ 'image/png': invoiceBlobRef.current })])
        .then(() => {
          setToastMsg('📸 Invoice picture copied to clipboard! Press Ctrl + V in WhatsApp chat to paste.');
          setTimeout(() => setToastMsg(''), 8000);
        })
        .catch(clipErr => console.warn('Fast clipboard copy warning:', clipErr));
    } else {
      // If not pre-cached yet or key changed, capture fresh in background
      getInvoiceBlob(true).then(blob => {
        if (blob && navigator.clipboard?.write) {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(e => console.warn(e));
        }
      }).catch(e => console.warn(e));
      setToastMsg('📸 Invoice picture copied to clipboard! Press Ctrl + V in WhatsApp chat to paste.');
      setTimeout(() => setToastMsg(''), 8000);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={`Invoice - ${bill.bill_number || ''}`}
        maxWidth="860px"
      >
        {loading ? (
          <div style={{ padding: '32px', textAlign: 'center' }}>Loading invoice...</div>
        ) : error ? (
          <div style={{ color: 'var(--accent-red)', padding: '20px' }}>{error}</div>
        ) : (
          <div id="printable-invoice">
            {/* Action Bar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '14px', flexWrap: 'wrap' }} className="no-print">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {successMsg && (
                  <span style={{ fontSize: '0.8rem', color: '#166534', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <CheckCircle2 size={16} /> {successMsg}
                  </span>
                )}
                {toastMsg && (
                  <span style={{ fontSize: '0.8rem', color: '#0369a1', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px', background: '#e0f2fe', padding: '4px 8px', borderRadius: '4px' }}>
                    {toastMsg}
                  </span>
                )}
                {whatsappDirectUrl && (
                  <a
                    href={whatsappDirectUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                    style={{
                      background: '#25D366',
                      color: 'white',
                      borderColor: '#22c55e',
                      fontWeight: '700',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '4px 8px',
                      cursor: 'pointer',
                      textDecoration: 'none'
                    }}
                    title="Direct link to open customer chat on WhatsApp"
                  >
                    <MessageCircle size={14} /> Open WhatsApp Chat
                  </a>
                )}
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  onClick={() => handleRecalculate('DELIVERIES')}
                  className="btn btn-outline btn-sm"
                  disabled={recalculating || capturing}
                  style={{ color: '#16a34a', borderColor: '#86efac', fontWeight: '700', background: '#f0fdf4' }}
                  title="Recalculate using actual deliveries marked till today and deduct from advance"
                >
                  <Truck size={15} />
                  {recalculating ? 'Recalculating...' : 'Recalculate (Delivered Till Today)'}
                </button>
                <button
                  onClick={() => handleRecalculate('SUBSCRIPTION')}
                  className="btn btn-outline btn-sm"
                  disabled={recalculating || capturing}
                  title="Recalculate invoice based on full month scheduled days"
                >
                  <RotateCcw size={15} />
                  Full Month
                </button>
                <button
                  type="button"
                  onClick={handleCopyInvoicePicture}
                  className="btn btn-outline btn-sm"
                  disabled={capturing}
                  title="Copy invoice picture to clipboard to paste directly in WhatsApp (Ctrl + V)"
                >
                  <Copy size={15} />
                  Copy Picture
                </button>
                <button
                  onClick={handleDownloadImage}
                  className="btn btn-outline btn-sm"
                  disabled={capturing || downloadingPdf}
                  title="Download invoice as a high-res image picture"
                >
                  <Download size={15} />
                  {capturing ? 'Capturing...' : 'Download Picture'}
                </button>
                <button
                  onClick={handleDownloadPdf}
                  className="btn btn-sm"
                  disabled={capturing || downloadingPdf}
                  style={{ background: '#dc2626', color: 'white', borderColor: '#b91c1c', fontWeight: '700' }}
                  title="Download invoice directly as a PDF file in 1 click"
                >
                  <FileText size={15} />
                  {downloadingPdf ? 'Saving PDF...' : 'Download PDF'}
                </button>
                {isWhatsAppAllowedForCustomer(bill.customer_billing_type || bill.billing_type) && (
                  <button
                    onClick={handleShareWhatsApp}
                    className="btn btn-success btn-sm"
                    style={{ background: '#25D366', color: 'white', borderColor: '#22c55e', fontWeight: '700' }}
                    title="Send invoice details and link directly to customer WhatsApp"
                  >
                    <MessageCircle size={15} /> Send on WhatsApp
                  </button>
                )}
                <button onClick={handlePrint} className="btn btn-primary btn-sm" disabled={capturing || downloadingPdf}>
                  <Printer size={15} /> Print (1 Sheet)
                </button>
              </div>
            </div>

            {/* Single-Sheet Professional Invoice Sheet */}
            <div className="invoice-scroll-container" style={{ width: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch', marginBottom: '16px' }}>
              <div id="printable-invoice-content" className="invoice-sheet" style={{
                width: '800px',
                minWidth: '800px',
                maxWidth: '800px',
                background: 'white',
                border: '1px solid #cbd5e1',
                borderRadius: 'var(--radius-md)',
                padding: '24px 28px',
                color: '#1e293b',
                fontSize: '0.813rem',
                lineHeight: '1.4',
                boxSizing: 'border-box',
                margin: '0 auto'
              }}>
                {/* Top Heading */}
                <div style={{ textAlign: 'center', marginBottom: '12px', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
                  <span style={{ fontSize: '1.15rem', fontWeight: '800', letterSpacing: '0.12em', color: '#0054a6', textTransform: 'uppercase' }}>
                    INVOICE
                  </span>
                </div>

                {/* Business Header & Invoice Meta */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: '12px', borderBottom: '2px solid #0054a6', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    {(profile.business_logo || profile.invoice_logo) && (
                      <div style={{
                        width: '56px',
                        height: '56px',
                        background: 'white',
                        border: '1px solid #cbd5e1',
                        borderRadius: '6px',
                        padding: '3px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0
                      }}>
                        <img
                          src={profile.business_logo || profile.invoice_logo}
                          alt="Business Logo"
                          crossOrigin="anonymous"
                          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                        />
                      </div>
                    )}
                    <div>
                      <h1 style={{ fontSize: '1.25rem', fontWeight: '900', color: '#0054a6', margin: 0, textTransform: 'uppercase' }}>
                        {profile.invoice_business_name || profile.business_name || 'NANDINI MILK PARLOUR'}
                      </h1>
                      <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '3px' }}>
                        {profile.address && `${profile.address}, `}{profile.state || 'Karnataka'} {profile.pincode && `- ${profile.pincode}`}
                      </div>
                      <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                        {profile.phone && `Phone: ${profile.phone}`} {profile.email && ` | Email: ${profile.email}`}
                      </div>
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a' }}>
                      Invoice No: <span style={{ color: '#0054a6' }}>{bill.bill_number}</span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '2px' }}>
                      Date: <strong>{bill.bill_date}</strong>
                    </div>
                    {bill.created_at && (
                      <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                        Time: <strong>{new Date(bill.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong>
                      </div>
                    )}
                    <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                      Month: <strong>{bill.billing_month}</strong>
                    </div>
                    <div style={{ marginTop: '4px' }}>
                      <span
                        className={`badge ${isFullyPaid ? 'badge-success' : isPartial ? 'badge-warning' : 'badge-danger'}`}
                        style={{
                          fontSize: '0.7rem',
                          padding: '3px 8px',
                          fontWeight: '800',
                          background: isFullyPaid ? '#ecfdf5' : (isPartial ? '#fffbeb' : '#fef2f2'),
                          color: isFullyPaid ? '#059669' : (isPartial ? '#d97706' : '#dc2626'),
                          border: `1px solid ${isFullyPaid ? '#a7f3d0' : (isPartial ? '#fde68a' : '#fecaca')}`
                        }}
                      >
                        {displayStatus}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Customer & Delivery Information */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', padding: '10px 12px', background: '#f8fafc', borderRadius: '6px', border: '1px solid #e2e8f0', marginBottom: '14px' }}>
                  <div>
                    <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>BILL TO:</div>
                    <div style={{ fontSize: '0.9rem', fontWeight: '800', color: '#0f172a', marginTop: '2px' }}>{bill.customer_name}</div>
                    <div style={{ fontSize: '0.78rem', color: '#475569' }}>Contact: {bill.customer_phone}</div>
                    <div style={{ fontSize: '0.78rem', color: '#475569' }}>Address: {bill.customer_address}</div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>DELIVERY DETAILS:</div>
                    <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '2px' }}>
                      Route: <strong>{bill.route || 'General Delivery'}</strong>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                      Category: <strong>{bill.customer_category === 'BULK_HOTEL' ? 'Bulk / Commercial' : 'Household'}</strong>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                      Plan: <strong>{bill.billing_type === 'PREPAID_ADDON' ? 'Prepaid (Add-on Advance)' : (isPrepaidBill ? 'Prepaid (Advance)' : (bill.billing_type === 'WEEKLY' ? 'Weekly' : 'Postpaid'))}</strong>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                      Schedule: <strong style={{ color: '#0054a6' }}>{bill.total_deliveries_count ? `${bill.total_deliveries_count} Scheduled Days` : 'Monthly'}</strong>
                      {items[0]?.custom_days ? ` (${items[0].custom_days})` : (items[0]?.frequency && items[0]?.frequency !== 'DAILY' ? ` (${items[0].frequency})` : '')}
                    </div>
                  </div>
                </div>

                {/* Product Item Table (NO GST, Includes MRP & Effective PRICE) */}
                <div style={{ marginBottom: '8px', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                  <table style={{ width: '100%', minWidth: '500px', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                    <thead>
                      <tr style={{ background: '#f1f5f9', borderTop: '1px solid #cbd5e1', borderBottom: '2px solid #cbd5e1' }}>
                        <th style={{ padding: '6px 8px', textAlign: 'center', width: '36px' }}>#</th>
                        <th style={{ padding: '6px 8px', textAlign: 'left' }}>ITEM & SCHEDULE</th>
                        <th style={{ padding: '6px 8px', textAlign: 'center', width: '70px' }}>QUANTITY</th>
                        <th style={{ padding: '6px 8px', textAlign: 'center', width: '65px' }}>UNIT</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', width: '75px' }}>MRP (₹)</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', width: '80px' }}>PRICE (₹)</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', width: '90px' }}>AMOUNT (₹)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, idx) => {
                        const itemName = item.product_name || item.product_name_snapshot || item.productName || item.name || 'Milk Product';
                        const unitLabel = item.variant_label || item.variant_snapshot || item.variantLabel || 'Pkt';
                        const daysCount = Number(item.days_active_in_month || item.scheduled_days_count || item.itemDays || item.days || (item.selected_days || item.selectedDays || []).length || bill.total_deliveries_count || 1);
                        const perDayQty = Number(item.quantity_per_day || item.quantity || 1);
                        const qty = Number(item.total_quantity || item.totalQty || (perDayQty * daysCount) || 1);
                        const baseMrp = Number(item.unit_price ?? item.unit_price_snapshot ?? item.unitPrice ?? item.selling_price ?? item.sellingPrice ?? 0);
                        const productAmount = Number(item.milkSubtotal ?? item.product_subtotal ?? (baseMrp * qty)) || parseFloat((baseMrp * qty).toFixed(2));

                        return (
              <tr key={idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                <td style={{ padding: '6px 8px', textAlign: 'center', color: '#64748b' }}>{idx + 1}</td>
                <td style={{ padding: '6px 8px', fontWeight: '600' }}>
                  <div style={{ color: '#0f172a' }}>{itemName}</div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px', fontWeight: 'normal', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                    <span style={{ background: '#f1f5f9', padding: '1px 5px', borderRadius: '4px', border: '1px solid #e2e8f0', color: '#0054a6', fontWeight: '700' }}>
                      📅 {item.days_active_in_month ? `${item.days_active_in_month} Scheduled Days` : (item.itemDays ? `${item.itemDays} Scheduled Days` : (item.days ? `${item.days} Scheduled Days` : (item.delivered_days_count ? `${item.delivered_days_count} Delivered Days` : (bill.total_deliveries_count ? `${bill.total_deliveries_count} Days` : 'Scheduled'))))}
                    </span>
                    <span>
                      ({perDayQty} {unitLabel}/day)
                    </span>
                    {item.custom_days && (
                      <span style={{ color: '#059669', fontWeight: '700' }}>• {item.custom_days}</span>
                    )}
                    {item.frequency && item.frequency !== 'DAILY' && !item.custom_days && (
                      <span style={{ color: '#059669', fontWeight: '700' }}>• {item.frequency}</span>
                    )}
                  </div>
                </td>
                <td style={{ padding: '6px 8px', textAlign: 'center', fontWeight: '700' }}>{qty}</td>
                <td style={{ padding: '6px 8px', textAlign: 'center', color: '#64748b' }}>{unitLabel}</td>
                <td style={{ padding: '6px 8px', textAlign: 'right' }}>{baseMrp.toFixed(2)}</td>
                <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: '600' }}>{baseMrp.toFixed(2)}</td>
                <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: '700' }}>{productAmount.toFixed(2)}</td>
              </tr>
              );
                  })}
            </tbody>
          </table>
            </div>

      {/* Delivery Schedule Bar */}
      <div style={{
        marginTop: '-2px',
        marginBottom: '14px',
        padding: '6px 10px',
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: '4px',
        fontSize: '0.74rem',
        color: '#334155',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '6px'
      }}>
        <div>
          🗓️ <strong>Delivery Schedule:</strong> {bill.total_deliveries_count || 30} Scheduled Days for <strong>{bill.billing_month}</strong>
          {items[0]?.custom_days ? ` • Days: ${items[0].custom_days}` : (items[0]?.frequency === 'DAILY' ? ' • Daily Delivery' : '')}
        </div>
        <div style={{ color: '#0054a6', fontWeight: '700' }}>
          {(() => {
            const totalLitres = items.reduce((sum, it) => {
              const q = Number(it.total_quantity || it.quantity) || 0;
              const v = Number(it.unit_volume_litres || it.unit_volume_litres_snapshot) || (String(it.variant_label || it.variant_snapshot || '').toLowerCase().includes('1 l') || String(it.variant_label || it.variant_snapshot || '').toLowerCase().includes('1l') ? 1.0 : 0.5);
              return sum + (q * v);
            }, 0);
            const totalPkts = items.reduce((s, it) => s + (Number(it.total_quantity || it.quantity) || 0), 0);
            return totalLitres > 0 ? `Total: ${totalLitres} Litres (${totalPkts} pkts)` : `Total: ${totalPkts} packets`;
          })()}
        </div>
      </div>

      {/* Bill Summary Breakdown */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '14px' }}>
        <div style={{ width: '310px', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '12px 14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '4px' }}>
            <span style={{ color: '#64748b' }}>
              {isDeliveredBill ? 'Sub Total (Delivered Milk):' : (isPrepaidBill ? 'Sub Total (Scheduled Days):' : 'Sub Total (Delivered Milk):')}
            </span>
            <span style={{ fontWeight: '600' }}>₹{productSubtotal.toFixed(2)}</span>
          </div>

          {/* Customer & Delivery Information */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', padding: '10px 12px', background: '#f8fafc', borderRadius: '6px', border: '1px solid #e2e8f0', marginBottom: '14px' }}>
            <div>
              <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>BILL TO:</div>
              <div style={{ fontSize: '0.9rem', fontWeight: '800', color: '#0f172a', marginTop: '2px' }}>{bill.customer_name}</div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>Contact: {bill.customer_phone}</div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>Address: {bill.customer_address}</div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>DELIVERY DETAILS:</div>
              <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '2px' }}>
                Route: <strong>{bill.route || 'General Delivery'}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#dc2626', marginBottom: '3px', fontWeight: '700' }}>
                <span>{isDeliveredBill ? 'Delivered Milk Deducted:' : (isPrepaidBill ? 'Advance Settled / Deducted:' : 'Delivered Milk Deducted:')}</span>
                <span>₹{advanceAdjusted.toFixed(2)}</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Plan: <strong>{bill.billing_type === 'PREPAID' ? 'Prepaid (Advance)' : (bill.billing_type === 'WEEKLY' ? 'Weekly' : 'Postpaid')}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Schedule: <strong style={{ color: '#0054a6' }}>{bill.total_deliveries_count ? `${bill.total_deliveries_count} Scheduled Days` : 'Monthly'}</strong>
                {items[0]?.custom_days ? ` (${items[0].custom_days})` : (items[0]?.frequency && items[0]?.frequency !== 'DAILY' ? ` (${items[0].frequency})` : '')}
              </div>
            </div>
          </div>

          {/* Product Item Table (NO GST, Includes MRP & Effective PRICE) */}
          <div style={{ marginBottom: '8px', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{ width: '100%', minWidth: '500px', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead>
                <tr style={{ background: '#f1f5f9', borderTop: '1px solid #cbd5e1', borderBottom: '2px solid #cbd5e1' }}>
                  <th style={{ padding: '6px 8px', textAlign: 'center', width: '36px' }}>#</th>
                  <th style={{ padding: '6px 8px', textAlign: 'left' }}>ITEM & SCHEDULE</th>
                  <th style={{ padding: '6px 8px', textAlign: 'center', width: '70px' }}>QUANTITY</th>
                  <th style={{ padding: '6px 8px', textAlign: 'center', width: '65px' }}>UNIT</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right', width: '75px' }}>MRP (₹)</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right', width: '80px' }}>PRICE (₹)</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right', width: '90px' }}>AMOUNT (₹)</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, idx) => {
                  const itemName = item.product_name || item.product_name_snapshot || item.productName || item.name || 'Milk Product';
                  const unitLabel = item.variant_label || item.variant_snapshot || item.variantLabel || 'Pkt';
                  const daysCount = Number(item.days_active_in_month || item.scheduled_days_count || item.itemDays || item.days || (item.selected_days || item.selectedDays || []).length || bill.total_deliveries_count || 1);
                  const perDayQty = Number(item.quantity_per_day || item.quantity || 1);
                  const qty = Number(item.total_quantity || item.totalQty || (perDayQty * daysCount) || 1);
                  const baseMrp = Number(item.unit_price ?? item.unit_price_snapshot ?? item.unitPrice ?? item.selling_price ?? item.sellingPrice ?? 0);
                  const productAmount = Number(item.milkSubtotal ?? item.product_subtotal ?? (baseMrp * qty)) || parseFloat((baseMrp * qty).toFixed(2));

                  return (
                    <tr key={idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                      <td style={{ padding: '6px 8px', textAlign: 'center', color: '#64748b' }}>{idx + 1}</td>
                      <td style={{ padding: '6px 8px', fontWeight: '600' }}>
                        <div style={{ color: '#0f172a' }}>{itemName}</div>
                        <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px', fontWeight: 'normal', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                          <span style={{ background: '#f1f5f9', padding: '1px 5px', borderRadius: '4px', border: '1px solid #e2e8f0', color: '#0054a6', fontWeight: '700' }}>
                            📅 {item.days_active_in_month ? `${item.days_active_in_month} Scheduled Days` : (item.itemDays ? `${item.itemDays} Scheduled Days` : (item.days ? `${item.days} Scheduled Days` : (item.delivered_days_count ? `${item.delivered_days_count} Delivered Days` : (bill.total_deliveries_count ? `${bill.total_deliveries_count} Days` : 'Scheduled'))))}
                          </span>
                          <span>
                            ({perDayQty} {unitLabel}/day)
                          </span>
                          {item.custom_days && (
                            <span style={{ color: '#059669', fontWeight: '700' }}>• {item.custom_days}</span>
                          )}
                          {item.frequency && item.frequency !== 'DAILY' && !item.custom_days && (
                            <span style={{ color: '#059669', fontWeight: '700' }}>• {item.frequency}</span>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: '6px 8px', textAlign: 'center', fontWeight: '700' }}>{qty}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'center', color: '#64748b' }}>{unitLabel}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>{baseMrp.toFixed(2)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: '600' }}>{baseMrp.toFixed(2)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: '700' }}>{productAmount.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Delivery Schedule Bar */}
          <div style={{
            marginTop: '-2px',
            marginBottom: '14px',
            padding: '6px 10px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '4px',
            fontSize: '0.74rem',
            color: '#334155',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '6px'
          }}>
            <div>
              🗓️ <strong>Delivery Schedule:</strong> {bill.total_deliveries_count || 30} Scheduled Days for <strong>{bill.billing_month}</strong>
              {items[0]?.custom_days ? ` • Days: ${items[0].custom_days}` : (items[0]?.frequency === 'DAILY' ? ' • Daily Delivery' : '')}
            </div>
            <div style={{ color: '#0054a6', fontWeight: '700' }}>
              {(() => {
                const totalLitres = items.reduce((sum, it) => {
                  const q = Number(it.total_quantity || it.quantity) || 0;
                  const v = Number(it.unit_volume_litres || it.unit_volume_litres_snapshot) || (String(it.variant_label || it.variant_snapshot || '').toLowerCase().includes('1 l') || String(it.variant_label || it.variant_snapshot || '').toLowerCase().includes('1l') ? 1.0 : 0.5);
                  return sum + (q * v);
                }, 0);
                const totalPkts = items.reduce((s, it) => s + (Number(it.total_quantity || it.quantity) || 0), 0);
                return totalLitres > 0 ? `Total: ${totalLitres} Litres (${totalPkts} pkts)` : `Total: ${totalPkts} packets`;
              })()}
            </div>
          </div>

          {/* Advance Deduction Banner if applicable */}
          {advanceAdjusted > 0 && (
            <div style={{ marginBottom: '12px', padding: '8px 12px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '4px', fontSize: '0.75rem', color: '#065f46', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>✓ <strong>Advance Settled:</strong> ₹{advanceAdjusted.toFixed(2)} {isDeliveredBill ? `for ${bill.total_deliveries_count || ''} delivered items has been deducted from advance deposit.` : (isPrepaidBill ? 'has been settled from advance deposit for scheduled deliveries.' : 'for delivered milk has been deducted from advance deposit.')}</span>
              <span>Customer Remaining Advance: <strong>₹{remainingAdvance.toFixed(2)}</strong></span>
            </div>
          )}

          {deliveryChargesTotal > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '4px', color: '#0369a1' }}>
              <span>Delivery Charges:</span>
              <span style={{ fontWeight: '600' }}>₹{deliveryChargesTotal.toFixed(2)}</span>
            </div>
          )}

          {hasAdvance && (
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '4px', padding: '6px 8px', margin: '6px 0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#0369a1', marginBottom: '3px', fontWeight: '700' }}>
                <span>Advance Deposited / Paid:</span>
                <span>₹{totalAdvancePaid.toFixed(2)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#dc2626', marginBottom: '3px', fontWeight: '700' }}>
                <span>{isDeliveredBill ? 'Delivered Milk Deducted:' : (bill.billing_type === 'PREPAID' ? 'Advance Settled / Deducted:' : 'Delivered Milk Deducted:')}</span>
                <span>₹{advanceAdjusted.toFixed(2)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', color: '#15803d', fontWeight: '800', borderTop: '1px dashed #86efac', paddingTop: '3px' }}>
                <span>Remaining Advance Balance:</span>
                <span>₹{remainingAdvance.toFixed(2)}</span>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '3px' }}>
            <span style={{ color: '#64748b' }}>Round Off:</span>
            <span style={{ fontWeight: '600' }}>₹0.00</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', fontWeight: '800', borderTop: '1px solid #cbd5e1', paddingTop: '4px', marginBottom: '4px', color: '#0f172a' }}>
            <span>This Month Bill:</span>
            <span>₹{grossAmount.toFixed(2)}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#16a34a', marginBottom: '3px' }}>
            <span>Received / Adjusted:</span>
            <span style={{ fontWeight: '700' }}>- ₹{totalReceived.toFixed(2)}</span>
          </div>
          {previousDue > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#dc2626', marginBottom: '3px', fontWeight: '600' }}>
              <span>Previous Pending Due:</span>
              <span style={{ fontWeight: '700' }}>+ ₹{previousDue.toFixed(2)}</span>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: totalAmountToPay > 0 ? '#0054a6' : '#16a34a', borderTop: '1px solid #cbd5e1', paddingTop: '4px', marginTop: '3px', fontWeight: '900' }}>
            <span>Total Amount to Pay:</span>
            <span>₹{totalAmountToPay.toFixed(2)}</span>
          </div>
          {remainingAdvance > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: '800', borderTop: '1px solid #e2e8f0', paddingTop: '4px', marginTop: '3px', color: '#15803d' }}>
              <span>Remaining Advance Balance:</span>
              <span>₹{remainingAdvance.toFixed(2)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Advance Deduction Banner if applicable */}
      {advanceAdjusted > 0 && (
        <div style={{ marginBottom: '12px', padding: '8px 12px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '4px', fontSize: '0.75rem', color: '#065f46', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>✓ <strong>Advance Settled:</strong> ₹{advanceAdjusted.toFixed(2)} {isDeliveredBill ? `for ${bill.total_deliveries_count || ''} delivered items has been deducted from advance deposit.` : (bill.billing_type === 'PREPAID' ? 'has been settled from advance deposit for scheduled deliveries.' : 'for delivered milk has been deducted from advance deposit.')}</span>
          <span>Customer Remaining Advance: <strong>₹{remainingAdvance.toFixed(2)}</strong></span>
        </div>
      )}

      {/* Payment Details & Authorized Signatory Section */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: '16px',
        padding: '12px',
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: '6px',
        marginBottom: '14px',
        alignItems: 'center'
      }}>
        {/* Left: Payment Info */}
        <div>
          <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            PAYMENT DETAILS
          </div>
          <div style={{ fontSize: '0.78rem', marginTop: '3px', color: '#0f172a' }}>
            Gpay / PhonePe / Paytm: <strong style={{ color: '#0054a6' }}>{profile.upi_phone || '7022754524'}</strong>
          </div>
          {profile.upi_id && (
            <div style={{ fontSize: '0.78rem', marginTop: '2px' }}>
              UPI ID: <strong style={{ color: '#0054a6' }}>{profile.upi_id}</strong>
            </div>
          )}
          {profile.upi_qr && (
            <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{
                width: '64px',
                height: '64px',
                background: 'white',
                border: '1px solid #cbd5e1',
                borderRadius: '4px',
                padding: '2px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}>
                <img
                  src={profile.upi_qr}
                  alt="UPI QR Code"
                  crossOrigin="anonymous"
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                  onError={(e) => { e.currentTarget.style.display = 'none'; }}
                />
              </div>
              <div style={{ fontSize: '0.72rem', color: '#475569' }}>
                <strong style={{ display: 'block', color: '#0f172a' }}>Scan to Pay</strong>
                <span>Accepted: UPI • Cash • Bank</span>
              </div>
            </div>
          )}
          {!profile.upi_qr && (
            <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '3px' }}>
              Accepted: UPI • Cash • Bank Transfer
            </div>
          )}
        </div>

        {/* Right: Authorized Signature */}
        <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center' }}>
          {profile.signature ? (
            <div style={{ height: '44px', marginBottom: '2px', display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
              <img
                src={profile.signature}
                alt="Signature"
                crossOrigin="anonymous"
                style={{ maxHeight: '44px', maxWidth: '140px', objectFit: 'contain' }}
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            </div>
          ) : (
            <div style={{ height: '24px' }}></div>
          )}
          <div style={{ borderTop: '1px solid #94a3b8', paddingTop: '3px', minWidth: '150px', textAlign: 'center' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '800', color: '#0f172a' }}>Authorized Signatory</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{profile.invoice_business_name || profile.business_name || 'Nandini Milk Parlour'}</div>
          </div>
        </div>
      </div>

      {/* Bottom Customer-Friendly Quote */}
      <div style={{ textAlign: 'center', borderTop: '1px solid #e2e8f0', paddingTop: '10px' }}>
        <p style={{ margin: 0, fontSize: '0.75rem', color: '#64748b', fontStyle: 'italic' }}>
          "Thank you for choosing Nandini Milk Parlour — Freshness delivered with care."
        </p>
      </div>
    </div >
            </div >
          </div >
        )
}
      </Modal >

  {/* WhatsApp Guidance Modal */ }
  < Modal
isOpen = { whatsappModalOpen }
onClose = {() => setWhatsappModalOpen(false)}
title = "💬 WhatsApp Invoice Sent & Ready"
maxWidth = "480px"
  >
  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', color: '#1e293b' }}>
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      background: '#ecfdf5',
      border: '1px solid #a7f3d0',
      padding: '12px 14px',
      borderRadius: '8px'
    }}>
      <div style={{
        width: '38px',
        height: '38px',
        borderRadius: '50%',
        background: '#10b981',
        color: 'white',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: '800',
        flexShrink: 0
      }}>
        ✓
      </div>
      <div>
        <div style={{ fontWeight: '700', fontSize: '0.92rem', color: '#065f46' }}>
          Invoice Picture Copied & Link Attached!
        </div>
        <div style={{ fontSize: '0.8rem', color: '#047857' }}>
          WhatsApp customer chat has been opened in your browser.
        </div>
      </div>
    </div>

    <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '0.84rem', lineHeight: '1.5' }}>
      <div style={{ fontWeight: '700', color: '#0f172a', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
        💡 How to send the picture directly in WhatsApp Web:
      </div>
      <ol style={{ margin: 0, paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <li>Go to the opened <strong>WhatsApp Web tab</strong>.</li>
        <li>Click inside the message input box.</li>
        <li>Press <strong>Ctrl + V</strong> (or Right-Click → <em>Paste</em>).</li>
        <li>The high-definition invoice picture will attach immediately — hit Send! 🚀</li>
      </ol>
      <div style={{ marginTop: '10px', fontSize: '0.78rem', color: '#64748b' }}>
        ℹ️ A direct cloud view link is also included in the message so the customer can view the invoice online at any time.
      </div>
    </div>

    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
      {copiedBlob && (
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={async () => {
            try {
              await navigator.clipboard.write([
                new ClipboardItem({ 'image/png': copiedBlob })
              ]);
              setToastMsg('📋 Invoice picture copied to clipboard again!');
            } catch (e) {
              alert('Could not copy to clipboard. Please use Download Picture.');
            }
          }}
        >
          📋 Copy Picture Again
        </button>
      )}
      {whatsappDirectUrl && (
        <a
          href={whatsappDirectUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-sm"
          style={{
            background: '#25D366',
            color: 'white',
            borderColor: '#22c55e',
            fontWeight: '700',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 14px',
            cursor: 'pointer',
            textDecoration: 'none'
          }}
        >
          <MessageCircle size={15} /> Open WhatsApp Chat
        </a>
      )}
      {copiedBlob && typeof navigator !== 'undefined' && navigator.share && (
        <button
          type="button"
          className="btn btn-outline btn-sm"
          style={{ borderColor: '#0284c7', color: '#0369a1', fontWeight: '700' }}
          onClick={async () => {
            try {
              const file = new File([copiedBlob], `Invoice_${bill.bill_number || 'bill'}.png`, { type: 'image/png' });
              await navigator.share({
                title: `Invoice ${bill.bill_number || ''}`,
                files: [file]
              });
            } catch (e) {
              if (e.name !== 'AbortError') console.warn('Share picture error:', e);
            }
          }}
        >
          📤 Share Picture
        </button>
      )}
      <button
        type="button"
        className="btn btn-primary btn-sm"
        style={{ marginLeft: 'auto' }}
        onClick={() => setWhatsappModalOpen(false)}
      >
        Done
      </button>
    </div>
  </div>
      </Modal >
    </>
  );
}
