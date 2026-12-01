import React, { useState, useEffect, useRef } from 'react';
import { 
  ArrowLeft, ChevronRight, ChevronDown, ChevronUp, Download, Printer, 
  CheckCircle2, Clock, AlertCircle, Calendar, CreditCard, 
  Smartphone, Share2, Milk, MapPin, Phone, FileText, Copy, QrCode, Check,
  Eye, Minimize2
} from 'lucide-react';
import html2canvas from 'html2canvas';

export default function CustomerStatementView() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [expandedDates, setExpandedDates] = useState({});
  const [capturing, setCapturing] = useState(false);
  const [capturingMonthly, setCapturingMonthly] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState('');
  const [activeTab, setActiveTab] = useState('history'); // 'history' | 'upcoming'
  const [copiedText, setCopiedText] = useState('');
  const [showQrModal, setShowQrModal] = useState(false);
  const invoiceRef = useRef(null);
  const monthlyInvoiceRef = useRef(null);

  // Parse URL hash or query params
  // E.g. #statement?c=12&m=2026-10 or #orders?c=12&m=2026-10
  const getParams = () => {
    let hash = window.location.hash || '';
    if (hash.includes('?')) {
      hash = hash.split('?')[1];
    } else {
      hash = window.location.search ? window.location.search.slice(1) : '';
    }
    const params = new URLSearchParams(hash);
    return {
      customerId: params.get('c') || params.get('customer_id') || '',
      month: params.get('m') || params.get('month') || '',
      billId: params.get('b') || params.get('bill_id') || ''
    };
  };

  const fetchStatement = async (cId, mStr, bId) => {
    try {
      setLoading(true);
      setError(null);
      const url = `/api/public/statement?c=${encodeURIComponent(cId || '')}&m=${encodeURIComponent(mStr || '')}&b=${encodeURIComponent(bId || '')}`;
      const res = await fetch(url);
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to load delivery statement');
      }
      setData(json);
      setSelectedMonth(json.month);
    } catch (err) {
      console.error('Fetch statement error:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const { customerId, month, billId } = getParams();
    if (!customerId && !billId) {
      setError('Invalid or incomplete statement link. Please use the link provided on WhatsApp.');
      setLoading(false);
      return;
    }
    fetchStatement(customerId, month, billId);
  }, []);

  const handleMonthChange = (e) => {
    const newMonth = e.target.value;
    setSelectedMonth(newMonth);
    const { customerId } = getParams();
    fetchStatement(customerId, newMonth, '');
  };

  const toggleDate = (dateStr) => {
    setExpandedDates(prev => ({
      ...prev,
      [dateStr]: !prev[dateStr]
    }));
  };

  const handleDownloadInvoice = async () => {
    const targetElement = monthlyInvoiceRef.current || invoiceRef.current;
    if (!targetElement) return;
    try {
      setCapturing(true);
      const canvas = await html2canvas(targetElement, {
        scale: 1.5,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
        ignoreElements: (el) => {
          if (!el || !el.tagName) return false;
          const tag = el.tagName.toUpperCase();
          if (tag === 'HTML' || tag === 'HEAD' || tag === 'BODY' || tag === 'STYLE' || tag === 'LINK') return false;
          return !(el === targetElement || targetElement.contains(el) || el.contains(targetElement));
        }
      });
      const customerClean = (customer?.name || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
      const periodClean = (data?.periodLabel || bill?.billingMonth || selectedMonth || 'Monthly_Invoice').replace(/[^a-zA-Z0-9]/g, '_');
      const link = document.createElement('a');
      link.download = `Invoice_${customerClean}_${periodClean}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (err) {
      console.error('Download error:', err);
      alert('Could not download invoice: ' + err.message);
    } finally {
      setCapturing(false);
    }
  };

  const handleDownloadFullMonthlyInvoice = async () => {
    const targetElement = monthlyInvoiceRef.current;
    if (!targetElement) return;
    try {
      setCapturingMonthly(true);
      const canvas = await html2canvas(targetElement, {
        scale: 1.5,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
        ignoreElements: (el) => {
          if (!el || !el.tagName) return false;
          const tag = el.tagName.toUpperCase();
          if (tag === 'HTML' || tag === 'HEAD' || tag === 'BODY' || tag === 'STYLE' || tag === 'LINK') return false;
          return !(el === targetElement || targetElement.contains(el) || el.contains(targetElement));
        }
      });
      const customerClean = (customer?.name || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
      const periodClean = (data?.periodLabel || bill?.billingMonth || selectedMonth || 'Monthly_Invoice').replace(/[^a-zA-Z0-9]/g, '_');
      const link = document.createElement('a');
      link.download = `Monthly_Invoice_${customerClean}_${periodClean}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (err) {
      console.error('Download monthly invoice error:', err);
      alert('Could not download full monthly invoice: ' + err.message);
    } finally {
      setCapturingMonthly(false);
    }
  };

  const handlePrint = () => {
    const printElement = monthlyInvoiceRef.current || document.getElementById('official-full-monthly-invoice');
    if (!printElement) {
      window.print();
      return;
    }

    const existingIframe = document.getElementById('customer-print-invoice-iframe');
    if (existingIframe) {
      existingIframe.remove();
    }

    const printIframe = document.createElement('iframe');
    printIframe.id = 'customer-print-invoice-iframe';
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
          <meta charset="utf-8" />
          <base href="${window.location.origin}/" />
          <title>Invoice - ${invoiceNumberStr || customer?.name || 'Nandini Milk Parlour'}</title>
          <style>
            @page {
              size: A4 portrait;
              margin: 8mm 10mm;
            }
            * {
              box-sizing: border-box;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            html, body {
              background: #ffffff !important;
              color: #0f172a !important;
              margin: 0 !important;
              padding: 0 !important;
              font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            .print-sheet {
              width: 100%;
              max-width: 720px;
              margin: 0 auto;
              background: #ffffff !important;
              color: #0f172a !important;
              border: 1px solid #cbd5e1;
              border-radius: 8px;
              padding: 16px 18px;
            }
            .print-sheet table {
              page-break-inside: auto;
            }
            .print-sheet thead {
              display: table-header-group;
            }
            .print-sheet tr {
              page-break-inside: avoid;
              break-inside: avoid;
            }
            .print-avoid-break {
              page-break-inside: avoid;
              break-inside: avoid;
            }
            .invoice-datewise-scroll {
              overflow: visible !important;
            }
          </style>
        </head>
        <body>
          <div class="print-sheet">
            ${printElement.innerHTML}
          </div>
        </body>
      </html>
    `);
    doc.close();

    let printed = false;
    const triggerPrint = () => {
      if (printed) return;
      printed = true;
      try {
        printIframe.contentWindow.focus();
        printIframe.contentWindow.print();
      } catch (err) {
        window.print();
      }
    };

    const imgs = Array.from(doc.images || []);
    if (imgs.length === 0) {
      setTimeout(triggerPrint, 150);
    } else {
      let pending = imgs.length;
      const done = () => {
        pending -= 1;
        if (pending <= 0) setTimeout(triggerPrint, 100);
      };
      imgs.forEach((img) => {
        if (img.complete) {
          done();
        } else {
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
        }
      });
      setTimeout(triggerPrint, 1200);
    }
  };

  if (loading) {
    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: '#000000',
        color: '#ffffff',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '16px',
        padding: '20px',
        fontFamily: 'system-ui, -apple-system, sans-serif'
      }}>
        <div style={{
          width: '40px',
          height: '40px',
          border: '3px solid #334155',
          borderTopColor: '#38bdf8',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite'
        }} />
        <div style={{ fontSize: '1rem', fontWeight: 600, color: '#e2e8f0' }}>
          Loading your milk delivery statement...
        </div>
        <style>{`
          @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
        `}</style>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: '#000000',
        color: '#ffffff',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        textAlign: 'center',
        fontFamily: 'system-ui, -apple-system, sans-serif'
      }}>
        <div style={{
          width: '64px',
          height: '64px',
          borderRadius: '50%',
          backgroundColor: '#1f1315',
          border: '1px solid #ef4444',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: '16px'
        }}>
          <AlertCircle size={32} color="#ef4444" />
        </div>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 800, marginBottom: '8px', color: '#ffffff' }}>
          Delivery Statement Unavailable
        </h2>
        <p style={{ color: '#94a3b8', maxWidth: '400px', fontSize: '0.9rem', lineHeight: 1.5, marginBottom: '24px' }}>
          {error || 'Unable to find delivery records for this link.'}
        </p>
        <button
          onClick={() => window.location.reload()}
          style={{
            padding: '10px 20px',
            borderRadius: '8px',
            backgroundColor: '#0284c7',
            color: '#ffffff',
            border: 'none',
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          Try Again
        </button>
      </div>
    );
  }

  const { customer, parlour, bill, summary, days, availableBills, payments, subscriptions } = data;
  const isPrepaid = (data.billingType === 'PREPAID' || (summary && summary.billingType === 'PREPAID'));
  const isWeekly = Boolean(data.isWeekly || (bill && bill.billingType === 'WEEKLY') || customer?.billingType === 'WEEKLY');
  const monthBillValue = (bill ? Number(bill.grossAmount) : Number(summary.monthBillGross || summary.totalDeliveryAmount || 0));
  const advanceSettledValue = (bill ? Number(bill.advanceAdjusted) : Number(summary.advanceAdjusted || 0));
  const billPaidValue = (bill ? Number(bill.paidAmount || 0) : 0);
  const thisMonthNet = Math.max(0, parseFloat((monthBillValue - advanceSettledValue - billPaidValue).toFixed(2)));
  const rawPrevDue = Number(bill?.previousDue !== undefined ? bill.previousDue : (summary?.previousDue || 0));
  const custPending = Number(customer?.pendingBalance || 0);
  const previousDueValue = rawPrevDue > 0
    ? rawPrevDue
    : Math.max(0, parseFloat((custPending - thisMonthNet).toFixed(2)));
  const billUnpaidBase = bill?.netPayable !== undefined ? Math.max(0, parseFloat((Number(bill.netPayable) - billPaidValue).toFixed(2))) : thisMonthNet;
  const totalAmountToPay = (billUnpaidBase > thisMonthNet)
    ? billUnpaidBase
    : parseFloat((thisMonthNet + previousDueValue).toFixed(2));
  const netPayableValue = totalAmountToPay;
  const isPaid = (netPayableValue === 0 && Number(customer?.pendingBalance || 0) === 0) ||
                 (bill && (bill.status === 'PAID' || bill.status === 'ADVANCE_PAID') && netPayableValue === 0);

  const handleCopy = (text, label) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedText(label);
      setTimeout(() => setCopiedText(''), 3500);
    }
  };

  const handleCopyAndOpenApp = (text, label, appScheme) => {
    handleCopy(text, label);
    if (appScheme) {
      setTimeout(() => {
        window.location.href = appScheme;
      }, 350);
    }
  };

  const upiLink = parlour.upiId
    ? `upi://pay?pa=${encodeURIComponent(parlour.upiId)}&pn=${encodeURIComponent(parlour.businessName || 'Mahesha')}&am=${encodeURIComponent(netPayableValue || 0)}&cu=INR&tn=${encodeURIComponent('Milk Bill Payment')}`
    : null;

  const todayStr = data.todayStr || (new Date().toISOString().slice(0, 10));
  const yDate = new Date(todayStr + 'T12:00:00Z');
  yDate.setUTCDate(yDate.getUTCDate() - 1);
  const yesterdayStr = yDate.toISOString().slice(0, 10);

  // Group days into Live / History (today and past) and Upcoming (future)
  const historyDays = (days || []).filter(d => d.date <= todayStr);
  // Sort history days descending so TODAY is first at index 0, YESTERDAY is index 1
  historyDays.sort((a, b) => b.date.localeCompare(a.date));

  const upcomingDays = (days || []).filter(d => d.date > todayStr);
  // Sort upcoming days ascending so tomorrow is first
  upcomingDays.sort((a, b) => a.date.localeCompare(b.date));

  // For the printable / downloadable invoice, show all days in natural chronological order (Day 1 to Day 30)
  const printableDays = [...(days || [])].sort((a, b) => a.date.localeCompare(b.date));

  // Select days to display in current tab
  const displayDays = (activeTab === 'upcoming' && upcomingDays.length > 0) ? upcomingDays : historyDays;

  // Build Item & Schedule products for Full Monthly Invoice (matching official screenshot)
  const invoiceItems = (() => {
    if (bill && bill.items && bill.items.length > 0) {
      return bill.items.map(it => {
        const name = it.product_name || it.product_name_snapshot || it.productName || it.name || 'Milk';
        const variant = it.variant_label || it.variant_snapshot || it.variant || it.variantLabel || '500ml';
        const qty = Number(it.total_quantity || it.quantity) || 1;
        const daysActive = it.days_active_in_month || it.scheduled_days_count || it.delivered_days_count || summary.totalScheduledDays || summary.totalDeliveredDays || (bill.total_deliveries_count || 14);
        const qtyPerDay = it.quantity_per_day || (daysActive ? Math.round(qty / daysActive) : 1);
        const baseMrp = Number(it.unit_price || it.unit_price_snapshot || it.sellingPrice || it.unitPrice || 0);
        const prodAmt = parseFloat((baseMrp * qty).toFixed(2));
        const freq = it.custom_days || (it.frequency === 'DAILY' || !it.frequency ? 'Daily' : it.frequency);

        return {
          name,
          variant,
          quantity: qty,
          quantityPerDay: qtyPerDay,
          daysActive,
          mrp: baseMrp,
          price: baseMrp,
          amount: prodAmt,
          frequency: freq
        };
      });
    }

    if (subscriptions && subscriptions.length > 0) {
      const scheduledDays = summary.totalScheduledDays || summary.totalDeliveredDays || (days ? days.length : 30);
      return subscriptions.map(sub => {
        const name = sub.productName || sub.name || 'Milk';
        const variant = sub.variantLabel || sub.variant || '500ml';
        const qtyPerDay = sub.quantity || 1;
        const matchingDays = days ? days.filter(d => d.items && d.items.some(it => (it.productId === sub.productId || it.productName === name) && d.status !== 'SKIPPED')).length : 0;
        const activeDays = matchingDays > 0 ? matchingDays : Math.round(scheduledDays / Math.max(1, subscriptions.length));
        const qty = qtyPerDay * (activeDays || 14);
        const baseMrp = Number(sub.unitPrice || sub.sellingPrice || 0);
        const prodAmt = parseFloat((baseMrp * qty).toFixed(2));
        const freq = sub.customDays || (sub.frequency === 'DAILY' || !sub.frequency ? 'Daily' : sub.frequency);

        return {
          name,
          variant,
          quantity: qty,
          quantityPerDay: qtyPerDay,
          daysActive: activeDays,
          mrp: baseMrp,
          price: baseMrp,
          amount: prodAmt,
          frequency: freq
        };
      });
    }

    return [];
  })();

  const invoiceNumberStr = bill?.billNumber || `NB-${(bill?.billingMonth || selectedMonth || '202611').replace('-', '')}-${String(customer?.id || '0749').padStart(4, '0')}`;
  const invoiceDateStr = bill?.billDate || (selectedMonth ? `${selectedMonth}-01` : '2026-11-01');
  const invoiceTimeStr = bill?.createdAt
    ? new Date(bill.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    : (bill?.created_at ? new Date(bill.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '18:33');
  const totalVolumeStr = (() => {
    if (!invoiceItems || invoiceItems.length === 0) return `${summary.totalScheduledItems || summary.totalDeliveredItems || 0} pkts`;
    const totalLitres = invoiceItems.reduce((sum, it) => {
      const q = it.quantity || 0;
      const v = String(it.variant || '').toLowerCase().includes('1 l') || String(it.variant || '').toLowerCase().includes('1l') ? 1.0 : 0.5;
      return sum + (q * v);
    }, 0);
    const totalPkts = invoiceItems.reduce((acc, it) => acc + (it.quantity || 0), 0);
    return totalLitres > 0 ? `${totalLitres} Litres (${totalPkts} pkts)` : `${totalPkts} packets`;
  })();

  return (
    <div
      className="customer-statement-root"
      style={{
        minHeight: '100vh',
        backgroundColor: '#000000',
        color: '#ffffff',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        paddingBottom: '60px'
      }}
    >
      <style>{`
        @media print {
          html, body, #root, .customer-statement-root, .statement-web-preview, main {
            background: #ffffff !important;
            background-color: #ffffff !important;
            color: #0f172a !important;
            margin: 0 !important;
            padding: 0 !important;
            min-height: auto !important;
            max-width: 100% !important;
            width: 100% !important;
          }
          header, .no-print, .no-download {
            display: none !important;
          }
          #official-full-monthly-invoice {
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            margin: 0 auto !important;
            box-shadow: none !important;
            border: 1px solid #cbd5e1 !important;
            background: #ffffff !important;
            color: #0f172a !important;
            overflow: visible !important;
          }
          #official-full-monthly-invoice table {
            page-break-inside: auto;
          }
          #official-full-monthly-invoice thead {
            display: table-header-group;
          }
          #official-full-monthly-invoice tr,
          #official-full-monthly-invoice .print-avoid-break {
            page-break-inside: avoid;
            break-inside: avoid;
          }
          .invoice-datewise-scroll {
            overflow: visible !important;
          }
          @page {
            size: A4 portrait;
            margin: 8mm 10mm;
          }
        }
      `}</style>

      {/* Online Web Preview for Customer */}
      <div className="statement-web-preview">
      {/* Top Mobile Bar matching user's screenshot */}
      <header className="no-print" style={{
        position: 'sticky',
        top: 0,
        zIndex: 50,
        backgroundColor: '#000000',
        borderBottom: '1px solid #1e293b',
        padding: '16px 20px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <button 
            onClick={() => window.history.back()}
            style={{
              background: 'none',
              border: 'none',
              color: '#ffffff',
              padding: '4px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
            title="Back"
          >
            <ArrowLeft size={22} color="#ffffff" />
          </button>
          <h1 style={{
            margin: 0,
            fontSize: '1.25rem',
            fontWeight: 800,
            letterSpacing: '-0.02em',
            color: '#ffffff'
          }}>
            My Orders
          </h1>
        </div>

        {/* Invoice / Month Filter Selector */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {availableBills && availableBills.length > 1 ? (
            <select
              value={bill ? bill.id : ''}
              onChange={(e) => {
                const bId = e.target.value;
                const chosen = availableBills.find(x => String(x.id) === String(bId));
                if (chosen) {
                  fetchStatement(customer.id, chosen.period || chosen.billingMonth, chosen.id);
                }
              }}
              style={{
                backgroundColor: '#0f172a',
                color: '#38bdf8',
                border: '1px solid #334155',
                borderRadius: '6px',
                padding: '6px 10px',
                fontSize: '0.82rem',
                fontWeight: 700,
                cursor: 'pointer',
                maxWidth: '220px'
              }}
            >
              {availableBills.map(b => (
                <option key={b.id} value={b.id}>
                  {b.period || b.billNumber} ({b.status === 'PAID' ? '✓ Paid' : `₹${b.netPayable}`})
                </option>
              ))}
            </select>
          ) : (
            <input
              type="month"
              value={selectedMonth}
              onChange={handleMonthChange}
              style={{
                backgroundColor: '#0f172a',
                color: '#38bdf8',
                border: '1px solid #334155',
                borderRadius: '6px',
                padding: '6px 10px',
                fontSize: '0.85rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            />
          )}
        </div>
      </header>

      {/* Main Container */}
      <main style={{ maxWidth: '680px', margin: '0 auto', padding: '16px' }}>
        
        {/* Available Invoices / Weeks Pill Bar (if multiple bills available) */}
        {availableBills && availableBills.length > 1 && (
          <div className="no-print" style={{
            display: 'flex',
            gap: '8px',
            overflowX: 'auto',
            paddingBottom: '12px',
            marginBottom: '8px',
            scrollbarWidth: 'none'
          }}>
            {availableBills.map(b => {
              const isActive = bill && bill.id === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => fetchStatement(customer.id, b.period || b.billingMonth, b.id)}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '20px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    border: `1px solid ${isActive ? '#38bdf8' : '#334155'}`,
                    backgroundColor: isActive ? 'rgba(56, 189, 248, 0.18)' : '#0f172a',
                    color: isActive ? '#38bdf8' : '#94a3b8',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <span>{b.period || b.billNumber}</span>
                  <span style={{
                    fontSize: '0.68rem',
                    padding: '1px 5px',
                    borderRadius: '4px',
                    backgroundColor: b.status === 'PAID' ? 'rgba(34, 197, 94, 0.2)' : 'rgba(234, 179, 8, 0.2)',
                    color: b.status === 'PAID' ? '#4ade80' : '#facc15'
                  }}>
                    {b.status === 'PAID' ? '✓ PAID' : `₹${b.netPayable}`}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        
        {/* Printable/Savable Statement Summary Card with Date-Wise Delivered Products */}
        <div 
          id="full-customer-invoice"
          className="no-print"
          ref={invoiceRef}
          style={{
            backgroundColor: '#0a0a0a',
            border: '1px solid #1e293b',
            borderRadius: '16px',
            padding: '20px',
            marginBottom: '20px',
            boxShadow: '0 4px 20px rgba(0,0,0,0.5)'
          }}
        >
          {/* Parlour & Customer Header */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            borderBottom: '1px solid #1e293b',
            paddingBottom: '16px',
            marginBottom: '16px'
          }}>
            <div>
              <div style={{
                fontSize: '0.75rem',
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                color: '#38bdf8',
                fontWeight: 800,
                marginBottom: '4px'
              }}>
                {parlour.businessName}
              </div>
              <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: '#ffffff' }}>
                {customer.name}
              </h2>
              <div style={{ fontSize: '0.85rem', color: '#94a3b8', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <MapPin size={13} color="#64748b" />
                <span>{customer.flatNo ? `Flat ${customer.flatNo}, ` : ''}{customer.address || customer.route || 'Bangalore'}</span>
              </div>
              {(data.periodLabel || isWeekly) && (
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  backgroundColor: '#0f172a',
                  border: '1px solid #334155',
                  color: '#38bdf8',
                  padding: '3px 8px',
                  borderRadius: '6px',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  marginTop: '8px'
                }}>
                  <Calendar size={12} color="#38bdf8" />
                  <span>{data.periodLabel || bill?.billingMonth}{isWeekly ? ' (Weekly Invoice)' : ''}</span>
                </div>
              )}
            </div>

            <div style={{ textAlign: 'right' }}>
              <span style={{
                display: 'inline-block',
                padding: '4px 10px',
                borderRadius: '6px',
                fontSize: '0.75rem',
                fontWeight: 800,
                letterSpacing: '0.04em',
                backgroundColor: isPaid ? 'rgba(34, 197, 94, 0.15)' : 'rgba(234, 179, 8, 0.15)',
                color: isPaid ? '#4ade80' : '#facc15',
                border: `1px solid ${isPaid ? '#22c55e' : '#eab308'}`
              }}>
                {isPaid ? 'PAID ✓' : (bill ? 'PAYMENT DUE' : (isPrepaid ? 'PREPAID PLAN' : 'DELIVERIES STATEMENT'))}
              </span>
              {bill && (
                <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '6px' }}>
                  Inv #{bill.billNumber}
                </div>
              )}
            </div>
          </div>

          {/* Key Figures Grid */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '12px',
            backgroundColor: '#141414',
            borderRadius: '10px',
            padding: '14px',
            border: '1px solid #262626',
            marginBottom: '16px'
          }}>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#94a3b8', fontWeight: 600 }}>
                {isPrepaid ? 'Scheduled Days' : 'Delivered Days'}
              </div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#ffffff', marginTop: '2px' }}>
                {isPrepaid ? (summary.totalScheduledDays || summary.totalDeliveredDays || 0) : (summary.totalDeliveredDays || 0)}{' '}
                <span style={{ fontSize: '0.75rem', fontWeight: 500, color: '#64748b' }}>days</span>
              </div>
              {isPrepaid && summary.totalDeliveredDays > 0 && (
                <div style={{ fontSize: '0.68rem', color: '#4ade80', marginTop: '2px', fontWeight: 600 }}>
                  {summary.totalDeliveredDays} delivered so far
                </div>
              )}
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#94a3b8', fontWeight: 600 }}>
                {isPrepaid ? 'Scheduled Items' : 'Total Items'}
              </div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#ffffff', marginTop: '2px' }}>
                {isPrepaid ? (summary.totalScheduledItems || summary.totalItemsCount || 0) : (summary.totalDeliveredItems || summary.totalItemsCount || 0)}{' '}
                <span style={{ fontSize: '0.75rem', fontWeight: 500, color: '#64748b' }}>pkts</span>
              </div>
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#94a3b8', fontWeight: 600 }}>
                {isWeekly ? 'Weekly Bill' : (isPrepaid ? 'Month Bill (Advance)' : 'Month Bill')}
              </div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#38bdf8', marginTop: '2px' }}>
                ₹{monthBillValue.toFixed(2)}
              </div>
              {summary.deliveryChargesTotal > 0 && (
                <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '2px', fontWeight: 600 }}>
                  Includes ₹{summary.deliveryChargesTotal.toFixed(2)} delivery
                </div>
              )}
            </div>
          </div>

          {/* Advance & Net Payable Breakdown */}
          {(advanceSettledValue > 0 || previousDueValue > 0 || netPayableValue !== undefined) && (
            <div style={{
              backgroundColor: '#000000',
              border: '1px solid #1e293b',
              borderRadius: '8px',
              padding: '12px 14px',
              marginBottom: '16px',
              fontSize: '0.85rem'
            }}>
              {advanceSettledValue > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#4ade80', marginBottom: '6px', fontWeight: 700 }}>
                  <span>Advance Settled:</span>
                  <span>- ₹{advanceSettledValue.toFixed(2)}</span>
                </div>
              )}
              {previousDueValue > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#f87171', marginBottom: '6px', fontWeight: 700 }}>
                  <span>Previous Pending Due:</span>
                  <span>+ ₹{previousDueValue.toFixed(2)}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '0.95rem', color: '#ffffff', borderTop: (advanceSettledValue > 0 || previousDueValue > 0) ? '1px solid #1e293b' : 'none', paddingTop: (advanceSettledValue > 0 || previousDueValue > 0) ? '6px' : '0' }}>
                <span>Total Amount to Pay:</span>
                <span style={{ color: netPayableValue === 0 ? '#4ade80' : '#38bdf8' }}>
                  ₹{netPayableValue.toFixed(2)} {netPayableValue === 0 ? '(All Clear ✓)' : ''}
                </span>
              </div>
            </div>
          )}

          {/* Scheduled Deliveries Summary (Clean, concise subscription info) */}
          {((subscriptions && subscriptions.length > 0) || (bill && bill.items && bill.items.length > 0)) && (
            <div style={{
              backgroundColor: '#141414',
              border: '1px solid #262626',
              borderRadius: '10px',
              padding: '12px 14px',
              marginBottom: '16px'
            }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '10px',
                borderBottom: '1px solid #262626',
                paddingBottom: '8px'
              }}>
                <div style={{
                  fontSize: '0.8rem',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: '#38bdf8',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <Calendar size={15} color="#38bdf8" />
                  <span>Scheduled Deliveries</span>
                </div>
                <span style={{
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  color: '#4ade80',
                  backgroundColor: 'rgba(34, 197, 94, 0.12)',
                  border: '1px solid rgba(34, 197, 94, 0.25)',
                  padding: '2px 8px',
                  borderRadius: '4px'
                }}>
                  {isPrepaid ? 'Monthly Plan' : 'Active Subscription'}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(subscriptions && subscriptions.length > 0 ? subscriptions : (bill?.items || [])).map((sub, sIdx) => {
                  const qty = sub.quantity || sub.quantityPerDay || 1;
                  const name = sub.productName || sub.name;
                  const variant = sub.variantLabel || sub.variant;
                  const price = sub.unitPrice || sub.sellingPrice;
                  const freq = sub.frequency === 'DAILY' || !sub.frequency ? 'Daily' : sub.frequency;

                  return (
                    <div key={sIdx} style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: '0.85rem',
                      color: '#ffffff'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '1rem' }}>🥛</span>
                        <div>
                          <span style={{ fontWeight: 700 }}>{qty}x {name}</span>
                          {variant && (
                            <span style={{ fontSize: '0.74rem', color: '#94a3b8', marginLeft: '6px' }}>
                              ({variant})
                            </span>
                          )}
                        </div>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: '#94a3b8', fontWeight: 600, textAlign: 'right' }}>
                        <span>{freq}</span>
                        {price ? <span style={{ color: '#cbd5e1', marginLeft: '4px' }}>• ₹{Number(price).toFixed(2)}</span> : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Action Buttons (Excluded from downloaded PNG and printed paper) */}
          <div className="no-print no-download" data-html2canvas-ignore="true" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
            <button
              onClick={handleDownloadInvoice}
              disabled={capturing}
              style={{
                flex: '1 1 140px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '10px 14px',
                backgroundColor: '#1e293b',
                color: '#ffffff',
                border: '1px solid #334155',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '0.85rem',
                cursor: 'pointer'
              }}
            >
              <Download size={16} color="#38bdf8" />
              <span>{capturing ? 'Saving...' : 'Download Invoice'}</span>
            </button>

            <button
              onClick={handlePrint}
              style={{
                flex: '1 1 120px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '10px 14px',
                backgroundColor: '#1e293b',
                color: '#ffffff',
                border: '1px solid #334155',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '0.85rem',
                cursor: 'pointer'
              }}
            >
              <Printer size={16} color="#94a3b8" />
              <span>Print</span>
            </button>

            {upiLink && !isPaid && (
              <a
                href={upiLink}
                style={{
                  flex: '2 1 200px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '10px 16px',
                  backgroundColor: '#0284c7',
                  color: '#ffffff',
                  textDecoration: 'none',
                  borderRadius: '8px',
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: 'pointer'
                }}
              >
                <Smartphone size={16} color="#ffffff" />
                <span>Pay ₹{netPayableValue} via UPI</span>
              </a>
            )}
          </div>

          {/* Quick Payment Options & Direct UPI Assistance Card */}
          {upiLink && !isPaid && (
            <div style={{
              marginTop: '12px',
              background: '#0f172a',
              border: '1.5px solid #1e293b',
              borderRadius: '12px',
              padding: '14px 16px',
              color: '#f8fafc'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                <div style={{ fontSize: '0.85rem', fontWeight: 800, color: '#38bdf8', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <CreditCard size={16} />
                  <span>Direct UPI Payment Options</span>
                </div>
                <div style={{ fontSize: '0.82rem', fontWeight: 900, color: '#4ade80' }}>
                  Amount Due: ₹{netPayableValue}
                </div>
              </div>

              {/* 1-Tap App Opener Buttons for Instant Payment */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                <button
                  type="button"
                  onClick={() => handleCopyAndOpenApp(parlour.upiPhone || parlour.phone || '7022754524', 'Phone Number', 'phonepe://')}
                  style={{
                    flex: '1 1 140px',
                    padding: '9px 12px',
                    background: '#5f259f',
                    color: '#ffffff',
                    border: '1px solid #7c3aed',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                  }}
                >
                  <Smartphone size={14} />
                  <span>Pay via PhonePe</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleCopyAndOpenApp(parlour.upiPhone || parlour.phone || '7022754524', 'Phone Number', 'gpay://')}
                  style={{
                    flex: '1 1 140px',
                    padding: '9px 12px',
                    background: '#1a73e8',
                    color: '#ffffff',
                    border: '1px solid #3b82f6',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                  }}
                >
                  <Smartphone size={14} />
                  <span>Pay via Google Pay</span>
                </button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                {/* Copy Mobile Number */}
                <button
                  type="button"
                  onClick={() => handleCopy(parlour.upiPhone || parlour.phone || '7022754524', 'Phone Number')}
                  style={{
                    flex: '1 1 140px',
                    padding: '8px 12px',
                    background: copiedText === 'Phone Number' ? '#166534' : '#1e293b',
                    color: '#ffffff',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  {copiedText === 'Phone Number' ? <Check size={14} color="#4ade80" /> : <Copy size={14} />}
                  <span>{copiedText === 'Phone Number' ? 'Copied Number!' : `Copy Mobile: ${parlour.upiPhone || parlour.phone || '7022754524'}`}</span>
                </button>

                {/* Copy UPI ID */}
                {parlour.upiId && (
                  <button
                    type="button"
                    onClick={() => handleCopy(parlour.upiId, 'UPI ID')}
                    style={{
                      flex: '1 1 140px',
                      padding: '8px 12px',
                      background: copiedText === 'UPI ID' ? '#166534' : '#1e293b',
                      color: '#ffffff',
                      border: '1px solid #334155',
                      borderRadius: '8px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px'
                    }}
                  >
                    {copiedText === 'UPI ID' ? <Check size={14} color="#4ade80" /> : <Copy size={14} />}
                    <span>{copiedText === 'UPI ID' ? 'Copied UPI ID!' : `Copy UPI: ${parlour.upiId}`}</span>
                  </button>
                )}

                {/* Toggle QR Code */}
                <button
                  type="button"
                  onClick={() => setShowQrModal(prev => !prev)}
                  style={{
                    flex: '1 1 120px',
                    padding: '8px 12px',
                    background: showQrModal ? '#0284c7' : '#1e293b',
                    color: '#ffffff',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <QrCode size={14} />
                  <span>{showQrModal ? 'Hide QR Code' : 'Scan / View QR Code'}</span>
                </button>
              </div>

              {/* QR Code Display when toggled */}
              {showQrModal && (
                <div style={{
                  background: '#ffffff',
                  borderRadius: '10px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: '10px',
                  color: '#0f172a'
                }}>
                  <div style={{ width: '180px', height: '180px', background: 'white', padding: '6px', borderRadius: '8px', border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <img
                      src={parlour.upiQr && !parlour.upiQr.startsWith('/uploads') ? parlour.upiQr : `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(upiLink)}`}
                      alt="Scan QR to Pay"
                      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                    />
                  </div>
                  <div style={{ marginTop: '8px', fontSize: '0.76rem', fontWeight: 800, color: '#334155', textAlign: 'center' }}>
                    Scan using Google Pay, PhonePe, or Paytm camera
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>
                    Exact Bill Amount: <strong>₹{netPayableValue}</strong>
                  </div>
                </div>
              )}

              {/* Helpful Guidance if PhonePe or App shows security decline */}
              <div style={{
                background: 'rgba(234, 88, 12, 0.14)',
                border: '1.5px solid rgba(249, 115, 22, 0.5)',
                borderRadius: '10px',
                padding: '12px 14px',
                fontSize: '0.78rem',
                color: '#fed7aa',
                lineHeight: 1.5,
                marginTop: '10px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                  <AlertCircle size={15} color="#fb923c" />
                  <strong style={{ color: '#fb923c' }}>
                    Seeing "Payment declined for security reasons" in PhonePe?
                  </strong>
                </div>
                <div style={{ color: '#f1f5f9', fontSize: '0.76rem', marginBottom: '6px' }}>
                  NPCI & PhonePe security block browser links for personal accounts. Your bill and payment are 100% safe!
                </div>
                <div style={{ background: 'rgba(15, 23, 42, 0.75)', padding: '8px 10px', borderRadius: '6px', border: '1px solid rgba(255, 255, 255, 0.1)' }}>
                  <strong style={{ color: '#38bdf8', display: 'block', marginBottom: '2px' }}>Easy 10-Second Solution:</strong>
                  1. Open <strong>PhonePe</strong> or <strong>Google Pay</strong> app directly.<br />
                  2. Tap <strong>"To Mobile Number"</strong> and enter <strong style={{ color: '#4ade80' }}>{parlour.upiPhone || parlour.phone || '7022754524'}</strong> (Mahesha).<br />
                  3. Enter <strong style={{ color: '#4ade80' }}>₹{netPayableValue}</strong> and tap Pay safely!
                </div>
              </div>
            </div>
          )}

          {/* Payment Records Section (Inside printable/downloadable invoice) */}
          {payments && payments.length > 0 && (
            <div style={{
              backgroundColor: '#141414',
              border: '1px solid #1e293b',
              borderRadius: '12px',
              padding: '12px 16px',
              marginTop: '16px'
            }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '8px'
              }}>
                <div style={{
                  fontSize: '0.8rem',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  color: '#4ade80',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <CheckCircle2 size={15} color="#4ade80" />
                  <span>Payment Records ({payments.length})</span>
                </div>
                <span style={{ fontSize: '0.7rem', color: '#64748b' }}>
                  Official Receipts
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {payments.map(p => (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      backgroundColor: '#0a0a0a',
                      border: '1px solid #262626',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      fontSize: '0.82rem'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 800, color: '#ffffff' }}>
                        {p.receiptNumber}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                        {p.paymentDate} • Paid via {p.paymentMethod}{p.referenceNumber ? ` • Ref: ${p.referenceNumber}` : ''}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 800, color: '#4ade80' }}>
                        ₹{Number(p.amount).toFixed(2)}
                      </div>
                      <span style={{
                        display: 'inline-block',
                        fontSize: '0.65rem',
                        fontWeight: 800,
                        color: '#22c55e'
                      }}>
                        RECEIVED ✓
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Parlour Support & Contact Footer (Inside printable/downloadable invoice) */}
          <div style={{
            marginTop: '20px',
            paddingTop: '12px',
            borderTop: '1px solid #1e293b',
            textAlign: 'center',
            fontSize: '0.76rem',
            color: '#94a3b8'
          }}>
            <div style={{ fontWeight: 800, color: '#ffffff' }}>
              {parlour.businessName}
            </div>
            <div>For delivery queries or updates, contact {parlour.phone || '7022754524'}</div>
            <div style={{ marginTop: '2px', color: '#64748b' }}>
              {parlour.invoiceFooter || 'Thank you for choosing Nandini Milk! Pure & Fresh.'}
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* OFFICIAL MINIMIZED INVOICE FOR CUSTOMER (100% MOBILE-RESPONSIVE)          */}
        {/* ========================================================================= */}
        <section style={{
          marginTop: '16px',
          marginBottom: '24px'
        }}>
          {/* Action Header */}
          <div className="no-print" style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '10px',
            flexWrap: 'wrap',
            gap: '8px',
            padding: '0 4px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <FileText size={18} color="#38bdf8" />
              <h3 style={{
                margin: 0,
                fontSize: '1rem',
                fontWeight: 900,
                color: '#ffffff'
              }}>
                Online Invoice
              </h3>
              <span style={{
                fontSize: '0.68rem',
                fontWeight: 800,
                padding: '2px 8px',
                borderRadius: '4px',
                backgroundColor: isPaid ? 'rgba(34, 197, 94, 0.15)' : 'rgba(234, 179, 8, 0.15)',
                color: isPaid ? '#4ade80' : '#facc15',
                border: `1px solid ${isPaid ? '#22c55e' : '#eab308'}`
              }}>
                {isPaid ? 'PAID ✓' : (bill ? 'PAYMENT DUE' : 'OFFICIAL BILL')}
              </span>
            </div>

            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                onClick={handleDownloadFullMonthlyInvoice}
                disabled={capturingMonthly}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 12px',
                  backgroundColor: '#0284c7',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 800,
                  fontSize: '0.78rem',
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(2, 132, 199, 0.3)'
                }}
              >
                <Download size={13} color="#ffffff" />
                <span>{capturingMonthly ? 'Saving...' : 'Download Picture'}</span>
              </button>

              <button
                type="button"
                onClick={handlePrint}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '7px 10px',
                  backgroundColor: '#1e293b',
                  color: '#e2e8f0',
                  border: '1px solid #334155',
                  borderRadius: '6px',
                  fontWeight: 700,
                  fontSize: '0.78rem',
                  cursor: 'pointer'
                }}
              >
                <Printer size={13} color="#94a3b8" />
                <span>Print</span>
              </button>
            </div>
          </div>

          {/* MINIMIZED WHITE INVOICE (VISIBLE & FIT FOR ALL MOBILE SCREENS) */}
          <div
            id="official-full-monthly-invoice"
            ref={monthlyInvoiceRef}
            style={{
              backgroundColor: '#ffffff',
              color: '#0f172a',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              padding: '14px 12px',
              width: '100%',
              maxWidth: '680px',
              margin: '0 auto',
              boxShadow: '0 2px 14px rgba(0, 0, 0, 0.15)',
              fontFamily: 'system-ui, -apple-system, sans-serif',
              boxSizing: 'border-box',
              overflow: 'hidden'
            }}
          >
            {/* Top Centered Header: INVOICE */}
            <div style={{ textAlign: 'center', marginBottom: '8px' }}>
              <span style={{
                fontSize: '1.15rem',
                fontWeight: 900,
                letterSpacing: '0.12em',
                color: '#0054a6',
                textTransform: 'uppercase'
              }}>
                INVOICE
              </span>
            </div>

            {/* Business Header & Invoice Meta Info */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              flexWrap: 'wrap',
              gap: '10px',
              paddingBottom: '10px',
              borderBottom: '2px solid #0054a6',
              marginBottom: '10px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: '180px', flex: 1 }}>
                <div style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '50%',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  padding: '2px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  <img
                    src={parlour.logo || '/nandini-logo.png'}
                    alt="Nandini Logo"
                    style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: '50%' }}
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                  />
                </div>
                <div>
                  <h2 style={{
                    fontSize: '1rem',
                    fontWeight: 900,
                    color: '#0054a6',
                    margin: 0,
                    textTransform: 'uppercase',
                    letterSpacing: '-0.01em',
                    lineHeight: 1.2
                  }}>
                    {parlour.businessName || 'SS AGENCY [NANDINI MILK PARLOUR]'}
                  </h2>
                  <div style={{ fontSize: '0.7rem', color: '#475569', marginTop: '2px', lineHeight: 1.3 }}>
                    {parlour.address && `${parlour.address}, `}{parlour.state || 'Karnataka'} {parlour.pincode && `- ${parlour.pincode}`}
                  </div>
                  <div style={{ fontSize: '0.7rem', color: '#475569', marginTop: '1px' }}>
                    Phone: <strong>{parlour.phone || '7022754524'}</strong>
                  </div>
                </div>
              </div>

              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#0f172a' }}>
                  Inv No: <span style={{ color: '#0054a6' }}>{invoiceNumberStr}</span>
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569', marginTop: '1px' }}>
                  Date: <strong>{invoiceDateStr}</strong>
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569' }}>
                  Month: <strong>{bill?.billingMonth || selectedMonth}</strong>
                </div>
                <div style={{ marginTop: '3px' }}>
                  <span style={{
                    display: 'inline-block',
                    padding: '1px 6px',
                    borderRadius: '4px',
                    fontSize: '0.68rem',
                    fontWeight: 800,
                    background: isPaid ? '#dcfce7' : (advanceSettledValue > 0 && netPayableValue > 0 ? '#fffbeb' : '#fee2e2'),
                    color: isPaid ? '#15803d' : (advanceSettledValue > 0 && netPayableValue > 0 ? '#d97706' : '#b91c1c'),
                    border: `1px solid ${isPaid ? '#86efac' : (advanceSettledValue > 0 && netPayableValue > 0 ? '#fde68a' : '#fca5a5')}`
                  }}>
                    {isPaid ? (bill?.status === 'ADVANCE_PAID' ? 'ADVANCE_PAID' : 'PAID') : (advanceSettledValue > 0 && netPayableValue > 0 ? 'PARTIALLY_PAID' : 'PENDING')}
                  </span>
                </div>
              </div>
            </div>

            {/* Bill To & Delivery Details (Clean, full-width responsive) */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: '8px',
              padding: '8px 10px',
              background: '#f8fafc',
              borderRadius: '6px',
              border: '1px solid #e2e8f0',
              marginBottom: '10px'
            }}>
              <div>
                <div style={{ fontSize: '0.65rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  BILL TO:
                </div>
                <div style={{ fontSize: '0.88rem', fontWeight: 900, color: '#0f172a', marginTop: '1px' }}>
                  {customer.name}
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569', marginTop: '1px' }}>
                  Contact: {customer.phone || '9099497014'}
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569' }}>
                  Address: {customer.flatNo ? `Flat ${customer.flatNo}, ` : ''}{customer.address || customer.route || 'seegehalli'}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.65rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  DELIVERY DETAILS:
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569', marginTop: '1px' }}>
                  Route: <strong>{customer.route || 'Route 2'}</strong>
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569' }}>
                  Plan: <strong>{isPrepaid ? 'Prepaid (Advance)' : (isWeekly ? 'Weekly' : 'Postpaid')}</strong>
                </div>
                <div style={{ fontSize: '0.74rem', color: '#475569' }}>
                  Schedule: <strong style={{ color: '#0054a6' }}>{summary.totalScheduledDays || summary.totalDeliveredDays || days.length || 30} Days (Daily)</strong>
                </div>
              </div>
            </div>

            {/* Item & Schedule Table (Streamlined 4 Columns: 100% Fit On Mobile) */}
            <div style={{ width: '100%', marginBottom: '8px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.76rem', tableLayout: 'fixed' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', borderTop: '1px solid #cbd5e1', borderBottom: '2px solid #cbd5e1' }}>
                    <th style={{ padding: '6px 6px', textAlign: 'left', width: '48%' }}>ITEM & SCHEDULE</th>
                    <th style={{ padding: '6px 4px', textAlign: 'center', width: '18%' }}>QTY</th>
                    <th style={{ padding: '6px 4px', textAlign: 'right', width: '16%' }}>PRICE</th>
                    <th style={{ padding: '6px 6px', textAlign: 'right', width: '18%' }}>AMOUNT</th>
                  </tr>
                </thead>
                <tbody>
                  {invoiceItems.map((item, idx) => (
                    <tr key={idx} style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#ffffff' : '#fcfcfd' }}>
                      <td style={{ padding: '6px 6px' }}>
                        <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.8rem', wordBreak: 'break-word' }}>
                          {item.name}
                        </div>
                        <div style={{ marginTop: '2px', display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                          <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: 600 }}>
                            {item.variant}
                          </span>
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '2px',
                            background: '#eff6ff',
                            border: '1px solid #bfdbfe',
                            color: '#0054a6',
                            fontSize: '0.65rem',
                            fontWeight: 700,
                            padding: '1px 4px',
                            borderRadius: '3px'
                          }}>
                            📅 {item.daysActive}d ({item.frequency || 'Daily'})
                          </span>
                        </div>
                      </td>
                      <td style={{ padding: '6px 4px', textAlign: 'center', fontWeight: 800, color: '#0f172a', fontSize: '0.8rem' }}>
                        {item.quantity} pkts
                      </td>
                      <td style={{ padding: '6px 4px', textAlign: 'right', color: '#475569', fontSize: '0.76rem' }}>
                        ₹{Number(item.price || item.mrp || 0).toFixed(2)}
                      </td>
                      <td style={{ padding: '6px 6px', textAlign: 'right', fontWeight: 800, color: '#0f172a', fontSize: '0.8rem' }}>
                        ₹{Number(item.amount || 0).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Delivery Schedule Bar */}
            <div style={{
              marginTop: '-2px',
              marginBottom: '10px',
              padding: '5px 8px',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '4px',
              fontSize: '0.72rem',
              color: '#334155',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '4px'
            }}>
              <div>
                🗓️ <strong>Schedule:</strong> {summary.totalScheduledDays || summary.totalDeliveredDays || days.length || 30} Days ({bill?.billingMonth || selectedMonth})
              </div>
              <div style={{ color: '#0054a6', fontWeight: 800 }}>
                Total: {totalVolumeStr}
              </div>
            </div>

            {/* Date-Wise Delivered / Scheduled Products Breakdown (Visible on Invoice, Download & Print PDF) */}
            {printableDays && printableDays.length > 0 && (() => {
              const deliveredDaysOnly = printableDays.filter(d => d.status === 'DELIVERED');
              const hasDeliveredDays = deliveredDaysOnly.length > 0;
              const totalDeliveredPkts = deliveredDaysOnly.reduce((acc, d) => acc + Number(d.totalItems || 0), 0);
              const totalDeliveredAmt = deliveredDaysOnly.reduce((acc, d) => acc + Number(d.totalAmount || 0), 0);
              const totalScheduledPkts = printableDays.reduce((acc, d) => acc + Number(d.totalItems || 0), 0);
              const totalScheduledAmt = printableDays.reduce((acc, d) => acc + Number(d.totalAmount || 0), 0);

              return (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '6px',
                    flexWrap: 'wrap',
                    gap: '6px'
                  }}>
                    <div style={{
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      color: '#0054a6',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em'
                    }}>
                      DATE-WISE DELIVERED PRODUCTS SCHEDULE
                    </div>
                    <span style={{
                      fontSize: '0.7rem',
                      color: '#0284c7',
                      fontWeight: 800,
                      background: '#eff6ff',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      border: '1px solid #bfdbfe'
                    }}>
                      {hasDeliveredDays
                        ? `${deliveredDaysOnly.length} Delivered Day${deliveredDaysOnly.length === 1 ? '' : 's'}`
                        : `${printableDays.length} Scheduled Days`}
                    </span>
                  </div>

                  <div className="invoice-datewise-scroll" style={{ width: '100%', overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                    <table style={{ width: '100%', minWidth: '480px', borderCollapse: 'collapse', fontSize: '0.72rem' }}>
                      <thead>
                        <tr style={{ background: '#f1f5f9', borderBottom: '2px solid #cbd5e1', color: '#334155' }}>
                          <th style={{ padding: '6px 6px', textAlign: 'center', width: '28px' }}>#</th>
                          <th style={{ padding: '6px 6px', textAlign: 'left', width: '138px' }}>DATE</th>
                          <th style={{ padding: '6px 6px', textAlign: 'left' }}>PRODUCT DELIVERED</th>
                          <th style={{ padding: '6px 6px', textAlign: 'center', width: '64px' }}>QUANTITY</th>
                          <th style={{ padding: '6px 6px', textAlign: 'right', width: '62px' }}>RATE (₹)</th>
                          <th style={{ padding: '6px 6px', textAlign: 'right', width: '74px' }}>AMOUNT (₹)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {printableDays.map((day, idx) => {
                          const isSkipped = day.status === 'SKIPPED';
                          const activeDayItems = (day.items || []).filter(it => it.status !== 'SKIPPED' && Number(it.quantity || 0) > 0);

                          if (isSkipped || activeDayItems.length === 0) {
                            return (
                              <tr key={day.date} style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc', color: '#94a3b8' }}>
                                <td style={{ padding: '5px 6px', textAlign: 'center' }}>{idx + 1}</td>
                                <td style={{ padding: '5px 6px', fontWeight: 600 }}>{day.formattedDate || day.date}</td>
                                <td style={{ padding: '5px 6px', fontStyle: 'italic', color: '#94a3b8' }}>Delivery Paused / Skipped</td>
                                <td style={{ padding: '5px 6px', textAlign: 'center' }}>0 pkts</td>
                                <td style={{ padding: '5px 6px', textAlign: 'right' }}>—</td>
                                <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 600 }}>0.00</td>
                              </tr>
                            );
                          }

                          return activeDayItems.map((it, itIdx) => {
                            const lineAmt = Number(it.totalAmount !== undefined ? it.totalAmount : ((it.quantity || 0) * (it.unitPrice || 0)));
                            return (
                              <tr key={`${day.date}-${itIdx}`} style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                                <td style={{ padding: '5px 6px', textAlign: 'center', color: '#64748b' }}>
                                  {itIdx === 0 ? idx + 1 : ''}
                                </td>
                                <td style={{ padding: '5px 6px', fontWeight: 700, color: '#0f172a' }}>
                                  {itIdx === 0 ? (
                                    <div>
                                      <span>{day.formattedDate || day.date}</span>
                                      {day.status === 'DELIVERED' && (
                                        <span style={{ fontSize: '0.64rem', color: '#16a34a', fontWeight: 700, marginLeft: '4px' }}>
                                          ✓ {day.deliveredTime || 'Delivered'}
                                        </span>
                                      )}
                                      {day.status === 'SCHEDULED' && (
                                        <span style={{ fontSize: '0.62rem', color: '#0284c7', fontWeight: 700, marginLeft: '4px' }}>
                                          (Scheduled)
                                        </span>
                                      )}
                                    </div>
                                  ) : ''}
                                </td>
                                <td style={{ padding: '5px 6px', fontWeight: 700, color: '#0f172a' }}>
                                  {it.productName} {it.variantLabel ? `(${it.variantLabel})` : ''}
                                </td>
                                <td style={{ padding: '5px 6px', textAlign: 'center', fontWeight: 800, color: '#0284c7' }}>
                                  {it.quantity} {Number(it.quantity) === 1 ? 'pkt' : 'pkts'}
                                </td>
                                <td style={{ padding: '5px 6px', textAlign: 'right', color: '#475569' }}>
                                  {Number(it.unitPrice || 0).toFixed(2)}
                                </td>
                                <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 800, color: '#0f172a' }}>
                                  {lineAmt.toFixed(2)}
                                </td>
                              </tr>
                            );
                          });
                        })}
                      </tbody>
                      <tfoot>
                        <tr style={{ background: '#f8fafc', borderTop: '2px solid #cbd5e1', fontWeight: 800 }}>
                          <td colSpan={3} style={{ padding: '7px 6px', color: '#0f172a' }}>
                            {hasDeliveredDays ? 'TOTAL DELIVERED' : 'TOTAL SCHEDULED'}
                          </td>
                          <td style={{ padding: '7px 6px', textAlign: 'center', color: '#0284c7', fontSize: '0.78rem' }}>
                            {hasDeliveredDays ? totalDeliveredPkts : totalScheduledPkts} pkts
                          </td>
                          <td style={{ padding: '7px 6px', textAlign: 'right', color: '#64748b', fontSize: '0.7rem' }}>
                            Total:
                          </td>
                          <td style={{ padding: '7px 6px', textAlign: 'right', color: '#16a34a', fontSize: '0.82rem' }}>
                            ₹{(hasDeliveredDays ? totalDeliveredAmt : totalScheduledAmt).toFixed(2)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* Bill Summary Breakdown (100% Mobile Full-Width) */}
            <div className="print-avoid-break" style={{ width: '100%', marginBottom: '12px' }}>
              <div style={{ width: '100%', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '8px 12px', boxSizing: 'border-box' }}>
                {(() => {
                  const prodSubtotal = invoiceItems.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);
                  const delCharges = Math.max(0, parseFloat((monthBillValue - prodSubtotal).toFixed(2)));
                  return (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', marginBottom: '3px' }}>
                        <span style={{ color: '#64748b' }}>
                          {isPrepaid ? 'Sub Total (Scheduled):' : 'Sub Total (Delivered):'}
                        </span>
                        <span style={{ fontWeight: 600 }}>₹{prodSubtotal.toFixed(2)}</span>
                      </div>
                      {delCharges > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', marginBottom: '3px', color: '#0369a1' }}>
                          <span>Delivery Charges:</span>
                          <span style={{ fontWeight: 600 }}>₹{delCharges.toFixed(2)}</span>
                        </div>
                      )}
                    </>
                  );
                })()}

                {isPrepaid && (
                  <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '4px', padding: '4px 6px', margin: '4px 0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#0369a1', fontWeight: 700 }}>
                      <span>Advance Deposited:</span>
                      <span>₹{Number(customer.advanceBalance || 0).toFixed(2)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: '#dc2626', fontWeight: 700, marginTop: '1px' }}>
                      <span>Advance Settled:</span>
                      <span>₹{advanceSettledValue.toFixed(2)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: '#15803d', fontWeight: 800, borderTop: '1px dashed #86efac', paddingTop: '1px', marginTop: '1px' }}>
                      <span>Remaining Advance:</span>
                      <span>₹{Math.max(0, Number(customer.advanceBalance || 0) - advanceSettledValue).toFixed(2)}</span>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', marginBottom: '2px' }}>
                  <span style={{ color: '#64748b' }}>Round Off:</span>
                  <span style={{ fontWeight: 600 }}>₹0.00</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: 800, borderTop: '1px solid #cbd5e1', paddingTop: '3px', marginBottom: '2px', color: '#0f172a' }}>
                  <span>This Month Bill:</span>
                  <span>₹{monthBillValue.toFixed(2)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: '#16a34a', marginBottom: '2px' }}>
                  <span>Received / Adjusted:</span>
                  <span style={{ fontWeight: 700 }}>- ₹{Number(bill?.paidAmount || advanceSettledValue || 0).toFixed(2)}</span>
                </div>
                {previousDueValue > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: '#dc2626', marginBottom: '2px', fontWeight: 700 }}>
                    <span>Previous Pending Due:</span>
                    <span>+ ₹{previousDueValue.toFixed(2)}</span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: 900, borderTop: '1px solid #e2e8f0', paddingTop: '3px', marginTop: '2px', color: totalAmountToPay > 0 ? '#dc2626' : '#15803d' }}>
                  <span>Total Amount to Pay:</span>
                  <span>₹{totalAmountToPay.toFixed(2)}</span>
                </div>
              </div>
            </div>

            {/* Payment Details & Authorized Signatory Section (Responsive) */}
            <div className="print-avoid-break" style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: '10px',
              padding: '10px',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '6px',
              marginBottom: '10px',
              alignItems: 'center'
            }}>
              {/* Left: Payment Info */}
              <div>
                <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  PAYMENT DETAILS
                </div>
                <div style={{ fontSize: '0.76rem', marginTop: '2px', color: '#0f172a' }}>
                  Gpay / PhonePe / Paytm: <strong style={{ color: '#0054a6' }}>{parlour.upiPhone || parlour.phone || '7022754524'}</strong>
                </div>
                {parlour.upiId && (
                  <div style={{ fontSize: '0.76rem', marginTop: '1px' }}>
                    UPI ID: <strong style={{ color: '#0054a6' }}>{parlour.upiId}</strong>
                  </div>
                )}
                <div style={{ marginTop: '5px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{
                    width: '60px',
                    height: '60px',
                    background: 'white',
                    border: '1px solid #cbd5e1',
                    borderRadius: '4px',
                    padding: '2px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <img
                      src={parlour.upiQr && !parlour.upiQr.startsWith('/uploads') ? parlour.upiQr : `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(upiLink || `upi://pay?pa=${parlour.upiId || '7022754524-2@ybl'}&pn=Mahesha&am=${netPayableValue}&cu=INR`)}`}
                      alt="UPI QR Code"
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                    />
                  </div>
                  <div style={{ fontSize: '0.7rem', color: '#475569' }}>
                    <strong style={{ display: 'block', color: '#0f172a' }}>Scan QR to Pay</strong>
                    <span>PhonePe • GPay • Paytm</span>
                  </div>
                </div>
              </div>

              {/* Right: Authorized Signature */}
              <div style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center' }}>
                {parlour.signature ? (
                  <div style={{ height: '36px', marginBottom: '2px', display: 'flex', alignItems: 'flex-end' }}>
                    <img
                      src={parlour.signature}
                      alt="Signature"
                      style={{ maxHeight: '36px', maxWidth: '120px', objectFit: 'contain' }}
                      onError={(e) => { e.currentTarget.style.display = 'none'; }}
                    />
                  </div>
                ) : (
                  <div style={{ height: '20px' }}></div>
                )}
                <div style={{ borderTop: '1px solid #94a3b8', paddingTop: '2px', minWidth: '140px', textAlign: 'left' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#0f172a' }}>Authorized Signatory</div>
                  <div style={{ fontSize: '0.66rem', color: '#64748b' }}>{parlour.businessName || 'SS Agency [Nandini Milk Parlour]'}</div>
                </div>
              </div>
            </div>

            {/* Bottom Customer-Friendly Quote */}
            <div style={{ textAlign: 'center', borderTop: '1px solid #e2e8f0', paddingTop: '6px' }}>
              <p style={{ margin: 0, fontSize: '0.72rem', color: '#64748b', fontStyle: 'italic' }}>
                "Thank you for choosing Nandini Milk Parlour — Freshness delivered with care."
              </p>
            </div>
          </div>
        </section>

        {/* Section Heading & View Selector */}
        <div className="no-print" style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '12px',
          padding: '0 4px',
          flexWrap: 'wrap',
          gap: '10px'
        }}>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              style={{
                padding: '6px 14px',
                borderRadius: '20px',
                fontSize: '0.82rem',
                fontWeight: 800,
                border: activeTab === 'history' ? '1.5px solid #38bdf8' : '1px solid #334155',
                backgroundColor: activeTab === 'history' ? 'rgba(56, 189, 248, 0.16)' : '#0f172a',
                color: activeTab === 'history' ? '#38bdf8' : '#94a3b8',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <span>🚚 Live Deliveries & History</span>
              <span style={{
                fontSize: '0.7rem',
                padding: '1px 6px',
                borderRadius: '10px',
                backgroundColor: activeTab === 'history' ? '#38bdf8' : '#334155',
                color: activeTab === 'history' ? '#000000' : '#ffffff',
                fontWeight: 800
              }}>
                {historyDays.length}
              </span>
            </button>

            {upcomingDays.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('upcoming')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '20px',
                  fontSize: '0.82rem',
                  fontWeight: 800,
                  border: activeTab === 'upcoming' ? '1.5px solid #38bdf8' : '1px solid #334155',
                  backgroundColor: activeTab === 'upcoming' ? 'rgba(56, 189, 248, 0.16)' : '#0f172a',
                  color: activeTab === 'upcoming' ? '#38bdf8' : '#94a3b8',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <span>🗓️ Upcoming</span>
                <span style={{
                  fontSize: '0.7rem',
                  padding: '1px 6px',
                  borderRadius: '10px',
                  backgroundColor: activeTab === 'upcoming' ? '#38bdf8' : '#334155',
                  color: activeTab === 'upcoming' ? '#000000' : '#ffffff',
                  fontWeight: 800
                }}>
                  {upcomingDays.length}
                </span>
              </button>
            )}
          </div>

          <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
            Tap any date to view items & timing
          </span>
        </div>

        {/* Daily Deliveries List — Exact Visual Match to User Screenshot */}
        <div className="no-print" style={{
          backgroundColor: '#000000',
          border: '1px solid #141414',
          borderRadius: '12px',
          overflow: 'hidden'
        }}>
          {displayDays.length === 0 ? (
            <div style={{
              padding: '40px 20px',
              textAlign: 'center',
              color: '#64748b',
              fontSize: '0.9rem'
            }}>
              {activeTab === 'upcoming' ? 'No upcoming scheduled deliveries for the rest of this month.' : 'No delivery records found for this month.'}
            </div>
          ) : (
            displayDays.map((day, idx) => {
              const isExpanded = !!expandedDates[day.date];
              const isDelivered = day.status === 'DELIVERED';
              const isSkipped = day.status === 'SKIPPED';
              const isScheduled = day.status === 'SCHEDULED';
              const isToday = day.date === todayStr;
              const isYesterday = day.date === yesterdayStr;

              if (isSkipped) {
                return (
                  <div 
                    key={day.date}
                    style={{
                      borderBottom: idx === displayDays.length - 1 ? 'none' : '1px solid #1a1a1a',
                      padding: '12px 18px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      backgroundColor: isToday ? 'rgba(239, 68, 68, 0.06)' : '#050505',
                      opacity: isToday ? 1 : 0.75,
                      borderLeft: isToday ? '3px solid #ef4444' : 'none'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {isToday && (
                        <span style={{
                          fontSize: '0.68rem',
                          fontWeight: 900,
                          padding: '2px 7px',
                          borderRadius: '4px',
                          backgroundColor: '#ef4444',
                          color: '#ffffff',
                          letterSpacing: '0.04em'
                        }}>
                          TODAY
                        </span>
                      )}
                      {isYesterday && (
                        <span style={{
                          fontSize: '0.65rem',
                          fontWeight: 800,
                          padding: '1px 6px',
                          borderRadius: '4px',
                          backgroundColor: '#1e293b',
                          color: '#94a3b8'
                        }}>
                          YESTERDAY
                        </span>
                      )}
                      <span style={{ fontSize: '0.92rem', fontWeight: 600, color: '#94a3b8' }}>
                        {day.formattedDate || day.date}
                      </span>
                      <span style={{
                        fontSize: '0.65rem',
                        padding: '2px 8px',
                        borderRadius: '4px',
                        backgroundColor: '#27272a',
                        color: '#a1a1aa',
                        fontWeight: 800,
                        letterSpacing: '0.04em'
                      }}>
                        PAUSED / SKIP
                      </span>
                    </div>
                    <span style={{ fontSize: '0.75rem', color: '#64748b', fontStyle: 'italic' }}>
                      No delivery
                    </span>
                  </div>
                );
              }

              return (
                <div 
                  key={day.date}
                  style={{
                    borderBottom: idx === displayDays.length - 1 ? 'none' : '1px solid #1a1a1a',
                    borderLeft: isToday ? '3px solid #38bdf8' : (isYesterday ? '3px solid #334155' : 'none'),
                    backgroundColor: isToday ? 'rgba(56, 189, 248, 0.04)' : 'transparent',
                    transition: 'background-color 0.15s ease'
                  }}
                >
                  <div
                    onClick={() => toggleDate(day.date)}
                    style={{
                      padding: '14px 18px',
                      cursor: 'pointer',
                      userSelect: 'none',
                      backgroundColor: isExpanded ? '#0a0a0a' : 'transparent'
                    }}
                  >
                    {/* Date label & timing */}
                    <div style={{
                      fontSize: '0.95rem',
                      fontWeight: 700,
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '8px'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        {isToday && (
                          <span style={{
                            fontSize: '0.68rem',
                            fontWeight: 900,
                            padding: '2px 8px',
                            borderRadius: '4px',
                            backgroundColor: '#0284c7',
                            color: '#ffffff',
                            letterSpacing: '0.05em'
                          }}>
                            TODAY
                          </span>
                        )}
                        {isYesterday && (
                          <span style={{
                            fontSize: '0.65rem',
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: '4px',
                            backgroundColor: '#1e293b',
                            color: '#38bdf8',
                            border: '1px solid #334155'
                          }}>
                            YESTERDAY
                          </span>
                        )}
                        <span>{day.formattedDate || day.date}</span>
                        {isScheduled && !isToday && (
                          <span style={{
                            fontSize: '0.65rem',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            backgroundColor: 'rgba(56, 189, 248, 0.15)',
                            color: '#38bdf8',
                            border: '1px solid rgba(56, 189, 248, 0.3)',
                            fontWeight: 700
                          }}>
                            SCHEDULED
                          </span>
                        )}
                      </div>

                      {/* Delivered time of milk or Pending */}
                      {isDelivered ? (
                        <div style={{
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          color: '#4ade80',
                          backgroundColor: 'rgba(34, 197, 94, 0.12)',
                          border: '1px solid rgba(34, 197, 94, 0.25)',
                          padding: '3px 9px',
                          borderRadius: '6px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px'
                        }}>
                          <Clock size={12} color="#4ade80" />
                          <span>{day.deliveredTime ? `Delivered at ${day.deliveredTime}` : 'Delivered ✓'}</span>
                        </div>
                      ) : (
                        isToday ? (
                          <div style={{
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            color: '#facc15',
                            backgroundColor: 'rgba(234, 179, 8, 0.12)',
                            border: '1px solid rgba(234, 179, 8, 0.25)',
                            padding: '3px 8px',
                            borderRadius: '6px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            <Clock size={11} color="#facc15" />
                            <span>⏳ Pending Delivery</span>
                          </div>
                        ) : null
                      )}
                    </div>

                    {/* Subline: Product badges & Total Amount */}
                    <div style={{
                      marginTop: '8px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '8px'
                    }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {day.items && day.items.map((it, itmIdx) => (
                          <span
                            key={itmIdx}
                            style={{
                              background: 'rgba(56, 189, 248, 0.08)',
                              border: '1px solid rgba(56, 189, 248, 0.2)',
                              color: '#93c5fd',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: '4px'
                            }}
                          >
                            🥛 {it.quantity}x {it.productName} {it.variantLabel ? `(${it.variantLabel})` : ''}
                          </span>
                        ))}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div style={{ textAlign: 'right' }}>
                          <span style={{ color: '#ffffff', fontWeight: 800, fontSize: '0.92rem' }}>
                            ₹{day.totalAmount.toFixed(2)}
                          </span>
                          {day.deliveryCharge > 0 && (
                            <span style={{ fontSize: '0.68rem', color: '#64748b', marginLeft: '4px' }}>
                              (incl. ₹{day.deliveryCharge.toFixed(2)} del.)
                            </span>
                          )}
                        </div>
                        <div style={{ color: '#0284c7' }}>
                          {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Expanded Item Breakdown */}
                  {isExpanded && day.items && day.items.length > 0 && (
                    <div style={{
                      backgroundColor: '#0a0a0a',
                      padding: '12px 18px 16px 18px',
                      borderTop: '1px solid #1f1f1f'
                    }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {day.items.map((item, itemIdx) => (
                          <div 
                            key={item.id || itemIdx}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '10px 12px',
                              backgroundColor: '#141414',
                              borderRadius: '8px',
                              border: '1px solid #262626'
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <div style={{
                                width: '36px',
                                height: '36px',
                                borderRadius: '8px',
                                backgroundColor: '#1e293b',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}>
                                <Milk size={18} color="#38bdf8" />
                              </div>
                              <div>
                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#ffffff' }}>
                                  {item.productName}
                                </div>
                                <div style={{ fontSize: '0.75rem', color: '#94a3b8', marginTop: '2px' }}>
                                  {item.variantLabel} • Qty: <strong style={{ color: '#ffffff' }}>{item.quantity}</strong> × ₹{Number(item.unitPrice || 0).toFixed(2)}
                                  {item.deliveryCharge > 0 ? ` (₹${Number(item.deliveryCharge).toFixed(2)} delivery)` : ''}
                                </div>
                                {(item.deliveredTime || day.deliveredTime) && (
                                  <div style={{ fontSize: '0.72rem', color: '#4ade80', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
                                    <Clock size={11} color="#4ade80" />
                                    <span>Delivered at {item.deliveredTime || day.deliveredTime}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div style={{ textAlign: 'right' }}>
                              <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#ffffff' }}>
                                ₹{Number(item.totalAmount || (item.quantity * item.unitPrice)).toFixed(2)}
                              </div>
                              <span style={{
                                display: 'inline-block',
                                marginTop: '4px',
                                fontSize: '0.65rem',
                                fontWeight: 800,
                                padding: '2px 6px',
                                borderRadius: '4px',
                                backgroundColor: item.status === 'DELIVERED' ? 'rgba(34, 197, 94, 0.15)' : (item.status === 'SCHEDULED' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(234, 179, 8, 0.15)'),
                                color: item.status === 'DELIVERED' ? '#4ade80' : (item.status === 'SCHEDULED' ? '#38bdf8' : '#facc15')
                              }}>
                                {item.status}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Parlour Contact & Help Footer */}
        <div className="no-print" style={{
          marginTop: '30px',
          padding: '16px',
          backgroundColor: '#0a0a0a',
          borderRadius: '12px',
          border: '1px solid #1a1a1a',
          textAlign: 'center',
          fontSize: '0.8rem',
          color: '#94a3b8'
        }}>
          <div style={{ fontWeight: 700, color: '#ffffff', marginBottom: '4px' }}>
            {parlour.businessName}
          </div>
          <div>For delivery queries or updates, contact {parlour.phone}</div>
          <div style={{ marginTop: '4px', color: '#64748b' }}>
            {parlour.invoiceFooter}
          </div>
        </div>

      </main>
      </div> {/* End statement-web-preview */}
    </div>
  );
}
