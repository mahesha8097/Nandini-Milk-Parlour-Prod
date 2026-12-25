import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import {
  Ticket,
  Plus,
  Search,
  Calendar,
  AlertCircle,
  CheckCircle,
  RefreshCw,
  BookOpen,
  ArrowDownLeft,
  ArrowUpRight,
  User,
  Phone,
  Building2,
  DollarSign,
  History,
  Sliders,
  X,
  FileSpreadsheet,
  Edit,
  Trash2,
  Milk,
  Check,
  Filter,
  MessageCircle
} from 'lucide-react';
import CustomerSearchSelect from '../../components/common/CustomerSearchSelect';
import { buildWhatsAppBillingMessage, buildWhatsAppUrl, openWhatsApp, formatShortDate, formatMonthName } from '../../utils/whatsappMessageHelper';

export default function CouponsPage({ onNavigate, initialCustomerId = null }) {
  const [activeTab, setActiveTab] = useState('CUSTOMERS'); // 'CUSTOMERS' or 'BOOKS'
  const [loading, setLoading] = useState(true);
  const [booksLoading, setBooksLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  // Month-end report data
  const [summaryData, setSummaryData] = useState({
    targetMonth: new Date().toISOString().slice(0, 7),
    totalCouponCustomers: 0,
    totalRemainingCoupons: 0,
    totalUsedThisMonth: 0,
    report: []
  });
  const [selectedMonth, setSelectedMonth] = useState(new Date().toISOString().slice(0, 7));
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL'); // ALL, ACTIVE, LOW, EXHAUSTED

  // All coupon books list (Tab 2)
  const [allBooks, setAllBooks] = useState([]);
  const [bookSearchTerm, setBookSearchTerm] = useState('');
  const [bookStatusFilter, setBookStatusFilter] = useState('ALL');
  const [bookProductFilter, setBookProductFilter] = useState('ALL');

  // Customer dropdown list for issuing books
  const [allCustomers, setAllCustomers] = useState([]);

  // Available milk products list
  const [allProducts, setAllProducts] = useState([]);

  // Modals
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerHistory, setCustomerHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Form states
  const [issueForm, setIssueForm] = useState({
    customer_id: '',
    product_id: '',
    book_number: '',
    total_coupons: 30,
    price_paid: 750,
    payment_method: 'CASH',
    issue_date: new Date().toISOString().slice(0, 10),
    notes: '',
    is_leftover: false,
    recover_pending: false
  });

  const [editBookForm, setEditBookForm] = useState({
    id: null,
    customer_id: null,
    customer_name: '',
    product_id: '',
    book_number: '',
    total_coupons: 30,
    used_coupons: 0,
    remaining_coupons: 30,
    price_paid: 750,
    payment_method: 'CASH',
    issue_date: '',
    status: 'ACTIVE',
    notes: ''
  });

  const [adjustForm, setAdjustForm] = useState({
    customer_id: '',
    change_amount: 1,
    reason: ''
  });

  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });

  useEffect(() => {
    fetchSummary();
    fetchCustomers();
    fetchProducts();
    fetchBooks();
  }, [selectedMonth]);

  useEffect(() => {
    if (initialCustomerId && allCustomers.length > 0) {
      const target = allCustomers.find(c => c.id === parseInt(initialCustomerId, 10));
      if (target) {
        handleOpenIssueModal(target);
      }
    }
  }, [initialCustomerId, allCustomers]);

  const fetchSummary = async () => {
    try {
      setLoading(true);
      const res = await api.get(`/coupons/summary?month=${selectedMonth}`);
      setSummaryData(res || {});
    } catch (err) {
      console.error('Error fetching coupon summary:', err);
      setMessage({ type: 'error', text: 'Failed to load coupon summary report' });
    } finally {
      setLoading(false);
    }
  };

  const fetchCustomers = async () => {
    try {
      const res = await api.get('/customers');
      setAllCustomers(res || []);
    } catch (err) {
      console.error('Error fetching customers:', err);
    }
  };

  const fetchProducts = async () => {
    try {
      const res = await api.get('/products');
      setAllProducts(res || []);
    } catch (err) {
      console.error('Error fetching products:', err);
    }
  };

  const fetchBooks = async () => {
    try {
      setBooksLoading(true);
      const res = await api.get('/coupons/books');
      setAllBooks(res || []);
    } catch (err) {
      console.error('Error fetching coupon books:', err);
    } finally {
      setBooksLoading(false);
    }
  };

  const fetchCustomerHistory = async (customerId) => {
    try {
      setHistoryLoading(true);
      const res = await api.get(`/coupons/customers/${customerId}`);
      setCustomerHistory(res);
    } catch (err) {
      console.error('Error fetching customer history:', err);
      setMessage({ type: 'error', text: 'Failed to load customer coupon history' });
    } finally {
      setHistoryLoading(false);
    }
  };

  // Calculate delivery charge per packet for the Coupon System
  // Coupon books represent bulk milk volume in litres (e.g. 100 coupons of 500ml = 50 Litres).
  // Delivery charge uses the ₹3.00/Litre bulk rate:
  // - 500ml packet (0.5L) = 0.5 L × ₹3.00/L = ₹1.50 per coupon
  // - 1000ml / 1L packet (1.0L) = 1.0 L × ₹3.00/L = ₹3.00 per coupon
  // - Bulk customers: ₹0
  const getDeliveryChargePerPacket = (product, customer) => {
    if (customer && customer.customer_category === 'BULK_HOTEL') return 0;
    if (!product) return 1.5; // Standard 500ml milk packet coupon delivery charge (0.5L × ₹3/L = ₹1.50)

    const chargeType = product.delivery_charge_type;
    if (chargeType === 'NONE') return 0;
    if (chargeType === 'FIXED_PER_UNIT') {
      return parseFloat(product.fixed_delivery_charge || 0);
    }

    let vol = product.unit_volume_litres;
    if (!vol || vol <= 0) {
      if (product.variant_label && product.variant_label.toLowerCase().includes('500')) vol = 0.5;
      else if (product.variant_label && product.variant_label.toLowerCase().includes('1')) vol = 1.0;
      else vol = 0.5;
    }

    return parseFloat((vol * 3.0).toFixed(2));
  };

  const getProductUnitPrice = (product) => {
    return product ? parseFloat(product.selling_price || 25) : 25;
  };

  const calculateCouponRate = (product, customer) => {
    const unitPrice = getProductUnitPrice(product);
    const delCharge = getDeliveryChargePerPacket(product, customer);
    const totalRate = parseFloat((unitPrice + delCharge).toFixed(2));
    return { unitPrice, delCharge, totalRate };
  };

  const handleOpenIssueModal = (cust = null, preselectedProductId = null) => {
    const targetCust = cust || allCustomers[0] || null;
    const custId = targetCust ? targetCust.id : '';
    const selectedProd = allProducts.find(p => p.id === parseInt(preselectedProductId, 10));
    const prodPrefix = selectedProd ? (selectedProd.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
    const defaultBookNo = `BK-${prodPrefix}-${custId || '001'}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`;
    const defaultTotal = 30;
    const { totalRate } = calculateCouponRate(selectedProd, targetCust);

    setIssueForm({
      customer_id: custId,
      product_id: preselectedProductId ? String(preselectedProductId) : '',
      book_number: defaultBookNo,
      total_coupons: defaultTotal,
      price_paid: parseFloat((defaultTotal * totalRate).toFixed(2)),
      payment_method: 'CASH',
      issue_date: new Date().toISOString().slice(0, 10),
      notes: targetCust ? `Coupon Book for ${targetCust.name}` : '',
      is_leftover: false,
      recover_pending: false
    });
    setSelectedCustomer(targetCust);
    setShowIssueModal(true);
  };

  const handleOpenLeftoverModal = (cust = null, preselectedProductId = null) => {
    const targetCust = cust || allCustomers[0] || null;
    const custId = targetCust ? targetCust.id : '';
    const selectedProd = allProducts.find(p => p.id === parseInt(preselectedProductId, 10));
    const prodPrefix = selectedProd ? (selectedProd.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
    const defaultBookNo = `PHYSICAL-${prodPrefix}-${custId || '001'}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`;
    const defaultTotal = 15;

    setIssueForm({
      customer_id: custId,
      product_id: preselectedProductId ? String(preselectedProductId) : '',
      book_number: defaultBookNo,
      total_coupons: defaultTotal,
      price_paid: 0,
      payment_method: 'CASH',
      issue_date: new Date().toISOString().slice(0, 10),
      notes: targetCust ? `Existing physical coupons held by ${targetCust.name} prior to app onboarding` : 'Existing physical coupons held prior to app onboarding',
      is_leftover: true,
      recover_pending: false
    });
    setSelectedCustomer(targetCust);
    setShowIssueModal(true);
  };

  const handleIssueProductChange = (prodId) => {
    const p = allProducts.find(item => item.id === parseInt(prodId, 10));
    const total = parseInt(issueForm.total_coupons, 10) || 30;
    const targetCust = allCustomers.find(c => c.id === parseInt(issueForm.customer_id, 10)) || selectedCustomer;
    const { totalRate } = calculateCouponRate(p, targetCust);
    const prodPrefix = p ? (p.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
    const prefix = issueForm.is_leftover ? 'PHYSICAL' : 'BK';
    const newBookNo = (issueForm.book_number.startsWith('BK-') || issueForm.book_number.startsWith('PHYSICAL-'))
      ? `${prefix}-${prodPrefix}-${issueForm.customer_id || '001'}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`
      : issueForm.book_number;

    setIssueForm({
      ...issueForm,
      product_id: prodId,
      price_paid: issueForm.is_leftover ? 0 : parseFloat((total * totalRate).toFixed(2)),
      book_number: newBookNo
    });
  };

  const handleIssueTotalChange = (newTotal) => {
    const total = parseInt(newTotal, 10) || 0;
    const selectedProd = allProducts.find(p => p.id === parseInt(issueForm.product_id, 10));
    const targetCust = allCustomers.find(c => c.id === parseInt(issueForm.customer_id, 10)) || selectedCustomer;
    const { totalRate } = calculateCouponRate(selectedProd, targetCust);
    setIssueForm({
      ...issueForm,
      total_coupons: newTotal,
      price_paid: issueForm.is_leftover ? 0 : parseFloat((total * totalRate).toFixed(2))
    });
  };

  const handleShareCouponBookWhatsApp = (b) => {
    const cust = customers.find(c => (c.id || c.customerId) === b.customer_id) || {};
    const phone = b.customer_phone || cust.phone;
    if (!phone) {
      alert('No phone number recorded for this customer.');
      return;
    }

    const msg = buildWhatsAppBillingMessage({
      billingScheme: 'COUPON',
      customer: {
        id: b.customer_id,
        name: b.customer_name || cust.customerName || cust.name,
        flat_no: b.customer_flat_no || cust.flatNo || cust.flat_no,
        address: b.customer_address || cust.address,
        phone: phone,
        coupon_balance: b.remaining_coupons !== undefined ? b.remaining_coupons : (cust.couponBalance || 0)
      },
      coupon: {
        book_number: b.book_number,
        total_coupons: b.total_coupons,
        used_coupons: b.used_coupons,
        remaining_coupons: b.remaining_coupons,
        period: b.start_date && b.end_date ? `${formatShortDate(b.start_date)} – ${formatShortDate(b.end_date)}` : (b.month_year ? formatMonthName(b.month_year) : 'Current Period')
      },
      bill: {
        bill_number: b.book_number,
        gross_amount: b.total_amount || b.price_paid,
        net_payable: b.status === 'PAID' ? 0 : (b.total_amount || b.price_paid || 0)
      }
    });

    openWhatsApp(phone, msg);
  };

  const handleOpenEditModal = (book) => {
    setEditBookForm({
      id: book.id,
      customer_id: book.customer_id,
      customer_name: book.customer_name || selectedCustomer?.customerName || selectedCustomer?.name || 'Customer',
      product_id: book.product_id ? String(book.product_id) : '',
      book_number: book.book_number || '',
      total_coupons: book.total_coupons || 0,
      used_coupons: book.used_coupons || 0,
      remaining_coupons: book.remaining_coupons !== undefined ? book.remaining_coupons : 0,
      price_paid: book.price_paid || 0,
      payment_method: book.payment_method || 'CASH',
      issue_date: book.issue_date || new Date().toISOString().slice(0, 10),
      status: book.status || 'ACTIVE',
      notes: book.notes || ''
    });
    setShowEditModal(true);
  };

  const handleOpenAdjustModal = (cust) => {
    setSelectedCustomer(cust);
    setAdjustForm({
      customer_id: cust.id || cust.customerId,
      change_amount: 1,
      reason: ''
    });
    setShowAdjustModal(true);
  };

  const handleOpenHistoryModal = (cust) => {
    const custId = cust.customerId || cust.id;
    setSelectedCustomer(cust);
    setShowHistoryModal(true);
    fetchCustomerHistory(custId);
  };

  const handleIssueSubmit = async (e) => {
    e.preventDefault();
    if (!issueForm.customer_id) {
      setMessage({ type: 'error', text: 'Please select a customer' });
      return;
    }
    if (!issueForm.total_coupons || parseInt(issueForm.total_coupons, 10) <= 0) {
      setMessage({ type: 'error', text: 'Total coupons must be greater than 0' });
      return;
    }

    try {
      setSaving(true);
      const res = await api.post('/coupons/issue', {
        ...issueForm,
        price_paid: issueForm.is_leftover ? 0 : parseFloat(issueForm.price_paid || 0),
        product_id: issueForm.product_id ? parseInt(issueForm.product_id, 10) : null
      });
      setMessage({ type: 'success', text: res.message || (issueForm.is_leftover ? 'Leftover physical coupons recorded successfully (₹0 price)!' : 'Coupon book issued successfully!') });
      setShowIssueModal(false);
      fetchSummary();
      fetchCustomers();
      fetchBooks();
    } catch (err) {
      console.error('Issue coupon book error:', err);
      setMessage({ type: 'error', text: err.message || 'Failed to issue coupon book' });
    } finally {
      setSaving(false);
    }
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!editBookForm.id) return;

    try {
      setSaving(true);
      const res = await api.put(`/coupons/books/${editBookForm.id}`, {
        ...editBookForm,
        product_id: editBookForm.product_id ? parseInt(editBookForm.product_id, 10) : null
      });
      setMessage({ type: 'success', text: res.message || 'Coupon book updated successfully!' });
      setShowEditModal(false);
      fetchSummary();
      fetchCustomers();
      fetchBooks();
      if (selectedCustomer) {
        fetchCustomerHistory(selectedCustomer.customerId || selectedCustomer.id);
      }
    } catch (err) {
      console.error('Update book error:', err);
      setMessage({ type: 'error', text: err.message || 'Failed to update coupon book' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBook = async (bookId, bookNumber) => {
    if (!window.confirm(`Are you sure you want to delete / void Coupon Book #${bookNumber}? Unused coupons will be removed from customer balance.`)) {
      return;
    }

    try {
      setSaving(true);
      const res = await api.delete(`/coupons/books/${bookId}`);
      setMessage({ type: 'success', text: res.message || 'Coupon book deleted successfully' });
      fetchSummary();
      fetchCustomers();
      fetchBooks();
      if (selectedCustomer) {
        fetchCustomerHistory(selectedCustomer.customerId || selectedCustomer.id);
      }
    } catch (err) {
      console.error('Delete book error:', err);
      setMessage({ type: 'error', text: err.message || 'Failed to delete coupon book' });
    } finally {
      setSaving(false);
    }
  };

  const handleReconcileCoupons = async (customerId = null) => {
    try {
      setReconciling(true);
      const res = await api.post('/coupons/reconcile', customerId ? { customer_id: customerId } : {});
      setMessage({
        type: 'success',
        text: res.message || 'Coupon deliveries recovered successfully!'
      });
      await fetchSummary();
      await fetchBooks();
      if (selectedCustomer) {
        await fetchCustomerHistory(selectedCustomer.customerId || selectedCustomer.id);
      }
    } catch (err) {
      console.error('Coupon reconcile error:', err);
      setMessage({
        type: 'error',
        text: err.message || 'Failed to reconcile coupon deliveries'
      });
    } finally {
      setReconciling(false);
    }
  };

  const handleAdjustSubmit = async (e) => {
    e.preventDefault();
    if (!adjustForm.customer_id) return;
    const diff = parseInt(adjustForm.change_amount, 10);
    if (isNaN(diff) || diff === 0) {
      setMessage({ type: 'error', text: 'Adjustment amount must be non-zero' });
      return;
    }

    try {
      setSaving(true);
      const res = await api.post('/coupons/adjust', adjustForm);
      setMessage({ type: 'success', text: res.message || 'Balance adjusted successfully!' });
      setShowAdjustModal(false);
      fetchSummary();
      fetchCustomers();
      fetchBooks();
    } catch (err) {
      console.error('Adjust error:', err);
      setMessage({ type: 'error', text: err.message || 'Failed to adjust balance' });
    } finally {
      setSaving(false);
    }
  };

  // Filter report rows (Tab 1)
  const filteredReport = (summaryData.report || []).filter((item) => {
    const matchSearch =
      (item.customerName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (item.customerPhone || '').includes(searchTerm) ||
      (item.zoneName || '').toLowerCase().includes(searchTerm.toLowerCase());

    const matchStatus =
      statusFilter === 'ALL' ||
      (statusFilter === 'ACTIVE' && item.status === 'ACTIVE') ||
      (statusFilter === 'LOW' && item.status === 'LOW') ||
      (statusFilter === 'EXHAUSTED' && item.status === 'EXHAUSTED');

    return matchSearch && matchStatus;
  });

  // Filter books (Tab 2) — auto-hide exhausted books older than 7 days after customer's newer book unless 'ARCHIVED' filter selected
  const archivedBooksCount = allBooks.filter((b) => Boolean(b.is_archived)).length;
  const visibleBooksCount = allBooks.length - archivedBooksCount;

  const filteredBooks = allBooks.filter((book) => {
    const q = bookSearchTerm.toLowerCase();
    const matchSearch =
      (book.book_number || '').toLowerCase().includes(q) ||
      (book.customer_name || '').toLowerCase().includes(q) ||
      (book.customer_phone || '').includes(q) ||
      (book.product_name || '').toLowerCase().includes(q);

    const matchStatus =
      bookStatusFilter === 'ARCHIVED'
        ? Boolean(book.is_archived)
        : (!book.is_archived && (bookStatusFilter === 'ALL' || book.status === bookStatusFilter));

    const matchProduct =
      bookProductFilter === 'ALL' ||
      (bookProductFilter === 'UNIVERSAL' && !book.product_id) ||
      (String(book.product_id) === String(bookProductFilter));

    return matchSearch && matchStatus && matchProduct;
  });

  return (
    <div className="page-wrapper" style={{ minHeight: '100vh', background: '#f8fafc', backgroundColor: '#f8fafc' }}>
      {/* Alert message */}
      {message.text && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: '8px',
            marginBottom: '20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: message.type === 'error' ? '#fef2f2' : '#f0fdf4',
            color: message.type === 'error' ? '#991b1b' : '#166534',
            border: `1px solid ${message.type === 'error' ? '#fecaca' : '#bbf7d0'}`
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {message.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle size={18} />}
            <span style={{ fontSize: '14px', fontWeight: 500 }}>{message.text}</span>
          </div>
          <button
            onClick={() => setMessage({ type: '', text: '' })}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '10px', margin: 0 }}>
            <Ticket size={28} color="#d97706" />
            Coupon Management & Product Book Tracker
          </h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '14px', marginTop: '4px', marginBottom: 0 }}>
            Issue, edit, and track product-specific milk coupon books (Toned Milk, Special Milk, etc.) with automated live deductions.
          </p>
        </div>

        <div className="coupon-header-actions" style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            onClick={() => { fetchSummary(); fetchBooks(); }}
            className="btn btn-outline"
            style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
            title="Refresh Report"
          >
            <RefreshCw size={16} className={loading || booksLoading ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            onClick={() => handleReconcileCoupons()}
            disabled={reconciling}
            className="btn btn-outline"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              borderColor: '#10b981',
              color: '#047857',
              background: '#ecfdf5',
              fontWeight: 600
            }}
            title="Automatically recover deliveries marked while coupons were exhausted into their new coupon books"
          >
            <RefreshCw size={16} className={reconciling ? 'animate-spin' : ''} />
            {reconciling ? 'Recovering...' : 'Recover Exhausted Deliveries'}
          </button>
          <button
            onClick={() => handleOpenLeftoverModal()}
            className="btn btn-secondary"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: '#0284c7',
              borderColor: '#0284c7',
              color: '#fff',
              fontWeight: 600
            }}
            title="Record physical paper coupons customer already holds prior to using the app (₹0 price, normal delivery deduction)"
          >
            <Ticket size={16} />
            Record Leftover (₹0)
          </button>
          <button
            onClick={() => handleOpenIssueModal()}
            className="btn btn-primary"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: '#d97706',
              borderColor: '#d97706',
              color: '#fff',
              fontWeight: 600
            }}
          >
            <Plus size={16} />
            Issue Coupon Book
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="stat-grid" style={{ marginBottom: '20px' }}>
        <div className="stat-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <span className="stat-label">Coupon Customers</span>
            <div className="stat-icon-wrapper" style={{ background: 'var(--accent-amber-light)', color: '#d97706' }}>
              <User size={18} />
            </div>
          </div>
          <div className="stat-value">
            {summaryData.totalCouponCustomers}
          </div>
          <div className="stat-sub">
            Operating on prepaid coupon books
          </div>
        </div>

        <div className="stat-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <span className="stat-label">Active Books</span>
            <div className="stat-icon-wrapper" style={{ background: 'var(--accent-indigo-light)', color: '#4f46e5' }}>
              <BookOpen size={18} />
            </div>
          </div>
          <div className="stat-value" style={{ color: '#4f46e5' }}>
            {allBooks.filter(b => b.status === 'ACTIVE').length}
          </div>
          <div className="stat-sub">
            Books in active customer circulation
          </div>
        </div>

        <div className="stat-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <span className="stat-label">Remaining Coupons</span>
            <div className="stat-icon-wrapper" style={{ background: 'var(--secondary-light)', color: '#16a34a' }}>
              <Ticket size={18} />
            </div>
          </div>
          <div className="stat-value" style={{ color: '#16a34a' }}>
            {summaryData.totalRemainingCoupons}
          </div>
          <div className="stat-sub">
            Leftover coupons across milk varieties
          </div>
        </div>

        <div className="stat-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <span className="stat-label">Used In {selectedMonth}</span>
            <div className="stat-icon-wrapper" style={{ background: 'var(--accent-red-light)', color: '#dc2626' }}>
              <ArrowDownLeft size={18} />
            </div>
          </div>
          <div className="stat-value" style={{ color: '#dc2626' }}>
            {summaryData.totalUsedThisMonth}
          </div>
          <div className="stat-sub">
            Coupons redeemed for delivered packets
          </div>
        </div>
      </div>

      {/* Tabs Navigation */}
      <div className="coupon-tabs-nav">
        <button
          onClick={() => setActiveTab('CUSTOMERS')}
          className="coupon-tab-btn"
          style={{
            borderBottom: activeTab === 'CUSTOMERS' ? '3px solid #d97706' : '3px solid transparent',
            color: activeTab === 'CUSTOMERS' ? '#d97706' : 'var(--text-secondary)'
          }}
        >
          <User size={18} />
          <span className="desktop-only">Customer Balances & Leftovers ({filteredReport.length})</span>
          <span className="mobile-only">Balances ({filteredReport.length})</span>
        </button>
        <button
          onClick={() => setActiveTab('BOOKS')}
          className="coupon-tab-btn"
          style={{
            borderBottom: activeTab === 'BOOKS' ? '3px solid #d97706' : '3px solid transparent',
            color: activeTab === 'BOOKS' ? '#d97706' : 'var(--text-secondary)'
          }}
        >
          <BookOpen size={18} />
          <span className="desktop-only">All Coupon Books (Add / Edit / Modify) ({visibleBooksCount})</span>
          <span className="mobile-only">Books ({visibleBooksCount})</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: Customer Balances & Month-End Leftovers */}
      {/* ========================================================================= */}
      {activeTab === 'CUSTOMERS' && (
        <>
          {/* Filter and Month Toolbar */}
          <div
            className="coupon-toolbar"
            style={{
              background: 'var(--bg-card)',
              padding: '16px 20px',
              borderRadius: '12px',
              border: '1px solid var(--border-color)',
              marginBottom: '20px',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '16px',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}
          >
            <div className="coupon-toolbar-row" style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', flex: 1 }}>
              {/* Month Selector */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Calendar size={18} color="var(--text-muted)" />
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="form-control"
                  style={{ width: '160px', padding: '8px 12px', fontSize: '14px', borderRadius: '8px' }}
                />
              </div>

              {/* Search Bar */}
              <div style={{ position: 'relative', minWidth: '220px', flex: 1, maxWidth: '380px' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  placeholder="Search customer, phone, zone..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="form-control"
                  style={{ paddingLeft: '36px', paddingRight: '12px', width: '100%', borderRadius: '8px' }}
                />
              </div>

              {/* Status Filter */}
              <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '2px', maxWidth: '100%' }}>
                {['ALL', 'ACTIVE', 'LOW', 'EXHAUSTED'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '20px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      border: statusFilter === st ? 'none' : '1px solid var(--border-color)',
                      background:
                        statusFilter === st
                          ? (st === 'ACTIVE' ? '#16a34a' : st === 'LOW' ? '#d97706' : st === 'EXHAUSTED' ? '#dc2626' : 'var(--primary)')
                          : 'transparent',
                      color: statusFilter === st ? '#fff' : 'var(--text-secondary)'
                    }}
                  >
                    {st === 'ALL' ? 'All Customers' : st === 'LOW' ? 'Low (≤5)' : st}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              Showing <strong>{filteredReport.length}</strong> customer{filteredReport.length !== 1 ? 's' : ''}
            </div>
          </div>

          {/* Customer Coupon Report Table (Desktop Only) */}
          <div className="desktop-only" style={{ background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-color)', overflow: 'hidden' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '14px' }}>
                <thead>
                  <tr style={{ background: 'var(--bg-app)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    <th style={{ padding: '12px 16px' }}>Customer</th>
                    <th style={{ padding: '12px 16px' }}>Zone</th>
                    <th style={{ padding: '12px 16px' }}>Milk Product Coupons Breakdown</th>
                    <th style={{ padding: '12px 16px', textAlign: 'center' }}>Books</th>
                    <th style={{ padding: '12px 16px', textAlign: 'center' }}>Used ({selectedMonth})</th>
                    <th style={{ padding: '12px 16px', textAlign: 'center' }}>Total Leftover</th>
                    <th style={{ padding: '12px 16px', textAlign: 'center' }}>Status</th>
                    <th style={{ padding: '12px 16px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan="8" style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        <RefreshCw size={24} className="animate-spin" style={{ margin: '0 auto 8px' }} />
                        Loading coupon tracker...
                      </td>
                    </tr>
                  ) : filteredReport.length === 0 ? (
                    <tr>
                      <td colSpan="8" style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        <Ticket size={32} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                        <p style={{ margin: 0, fontWeight: 500 }}>No coupon customers match the current filter</p>
                        <button
                          onClick={() => handleOpenIssueModal()}
                          className="btn btn-primary"
                          style={{ marginTop: '12px', background: '#d97706', borderColor: '#d97706', fontSize: '13px' }}
                        >
                          <Plus size={14} style={{ marginRight: '4px' }} />
                          Issue First Coupon Book
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filteredReport.map((row) => (
                      <tr
                        key={row.customerId}
                        style={{
                          borderBottom: '1px solid var(--border-color)',
                          transition: 'background 0.15s ease'
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(0,0,0,0.02)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                      >
                        <td style={{ padding: '14px 16px' }}>
                          <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{row.customerName}</div>
                          <div style={{ fontSize: '12px', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px' }}>
                            <Phone size={12} />
                            {row.customerPhone}
                            {row.flatNo && <span>• Flat {row.flatNo}</span>}
                          </div>
                        </td>

                        <td style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--text-secondary)' }}>
                            <Building2 size={13} color="var(--text-muted)" />
                            <span>{row.zoneName}</span>
                          </div>
                          {row.routeName && (
                            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                              {row.routeName}
                            </div>
                          )}
                        </td>

                        {/* Product Coupons Breakdown */}
                        <td style={{ padding: '14px 16px' }}>
                          {row.productBreakdown && row.productBreakdown.length > 0 ? (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                              {row.productBreakdown.map((pb, idx) => (
                                <span
                                  key={idx}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    fontSize: '12px',
                                    fontWeight: 600,
                                    background: pb.productId ? '#eff6ff' : '#f8fafc',
                                    color: pb.productId ? '#1e40af' : '#475569',
                                    border: `1px solid ${pb.productId ? '#bfdbfe' : '#e2e8f0'}`
                                  }}
                                  title={`${pb.remaining} coupons remaining for ${pb.productName}`}
                                >
                                  <span>🥛 {pb.productName}</span>
                                  <span style={{
                                    background: pb.productId ? '#2563eb' : '#64748b',
                                    color: '#fff',
                                    padding: '1px 6px',
                                    borderRadius: '10px',
                                    fontSize: '11px',
                                    fontWeight: 700
                                  }}>
                                    {pb.remaining}
                                  </span>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                              {row.remainingCoupons > 0 ? `${row.remainingCoupons} General coupons` : 'No active books'}
                            </span>
                          )}
                        </td>

                        <td style={{ padding: '14px 16px', textAlign: 'center', fontWeight: 600 }}>
                          <span style={{ padding: '2px 8px', borderRadius: '10px', background: '#f1f5f9', fontSize: '13px' }}>
                            {row.totalBooks} book{row.totalBooks !== 1 ? 's' : ''}
                          </span>
                        </td>

                        <td style={{ padding: '14px 16px', textAlign: 'center', color: '#4f46e5', fontWeight: 600 }}>
                          {row.usedThisMonth}
                        </td>

                        <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '4px 12px',
                              borderRadius: '16px',
                              fontWeight: 700,
                              fontSize: '15px',
                              background:
                                row.remainingCoupons === 0
                                  ? '#fee2e2'
                                  : row.remainingCoupons <= 5
                                  ? '#fef3c7'
                                  : '#dcfce7',
                              color:
                                row.remainingCoupons === 0
                                  ? '#991b1b'
                                  : row.remainingCoupons <= 5
                                  ? '#92400e'
                                  : '#166534'
                            }}
                          >
                            <Ticket size={14} />
                            <span>{row.remainingCoupons}</span>
                          </div>
                          {Number(row.pendingCoupons || 0) > 0 && (
                            <div
                              style={{
                                marginTop: '4px',
                                fontSize: '11px',
                                fontWeight: 700,
                                color: '#b45309',
                                background: '#fef3c7',
                                border: '1px solid #fde68a',
                                borderRadius: '6px',
                                padding: '2px 7px',
                                display: 'inline-block'
                              }}
                              title="Unrecovered deliveries already made while coupons were 0 — will auto-deduct from next book"
                            >
                              Pending Due: -{row.pendingCoupons}
                            </div>
                          )}
                        </td>

                        <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                          {row.remainingCoupons === 0 ? (
                            <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 600, background: '#fee2e2', color: '#991b1b' }}>
                              Exhausted
                            </span>
                          ) : row.remainingCoupons <= 5 ? (
                            <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 600, background: '#fef3c7', color: '#92400e' }}>
                              Low Balance
                            </span>
                          ) : (
                            <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 600, background: '#dcfce7', color: '#166534' }}>
                              Active
                            </span>
                          )}
                        </td>

                        <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' }}>
                            <button
                              onClick={() => handleOpenLeftoverModal({ id: row.customerId, name: row.customerName })}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 8px',
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '3px',
                                borderColor: '#0284c7',
                                color: '#0284c7',
                                background: '#f0f9ff'
                              }}
                              title="Record physical paper coupons customer already holds before app creation (₹0)"
                            >
                              <Ticket size={12} />
                              Leftover (₹0)
                            </button>

                            <button
                              onClick={() => handleOpenIssueModal({ id: row.customerId, name: row.customerName })}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 10px',
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                borderColor: '#d97706',
                                color: '#d97706',
                                background: '#fffbeb'
                              }}
                              title="Add / Top-up Coupon Book"
                            >
                              <Plus size={13} />
                              Add Book
                            </button>

                            <button
                              onClick={() => handleOpenHistoryModal(row)}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 10px',
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px'
                              }}
                              title="View Usage History"
                            >
                              <History size={13} />
                              History
                            </button>

                            <button
                              onClick={() => handleOpenAdjustModal(row)}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 8px',
                                fontSize: '12px',
                                color: 'var(--text-muted)'
                              }}
                              title="Manual Adjustment"
                            >
                              <Sliders size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Customer Coupon Report Cards (Mobile Only) */}
          {loading ? (
            <div className="mobile-only" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-muted)', background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
              <RefreshCw size={24} className="animate-spin" style={{ margin: '0 auto 8px' }} />
              <p style={{ margin: 0, fontSize: '14px' }}>Loading coupon tracker...</p>
            </div>
          ) : filteredReport.length === 0 ? (
            <div className="mobile-only" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-muted)', background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
              <Ticket size={32} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
              <p style={{ margin: 0, fontWeight: 500, fontSize: '14px' }}>No coupon customers match the current filter</p>
              <button
                onClick={() => handleOpenIssueModal()}
                className="btn btn-primary"
                style={{ marginTop: '12px', background: '#d97706', borderColor: '#d97706', fontSize: '13px' }}
              >
                <Plus size={14} style={{ marginRight: '4px' }} />
                Issue First Coupon Book
              </button>
            </div>
          ) : (
            <div className="mobile-only mobile-card-list">
              {filteredReport.map((row) => (
                <div
                  key={row.customerId}
                  className="mobile-data-card"
                  style={{
                    borderLeft: `4px solid ${
                      row.remainingCoupons === 0
                        ? '#dc2626'
                        : row.remainingCoupons <= 5
                        ? '#d97706'
                        : '#16a34a'
                    }`
                  }}
                >
                  {/* Card Header: Customer Name & Status */}
                  <div className="mobile-card-header">
                    <div>
                      <h3 className="mobile-card-title">{row.customerName}</h3>
                      <div className="mobile-card-subtitle" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <Phone size={11} />
                        <span>{row.customerPhone}</span>
                        {row.flatNo && <span>• Flat {row.flatNo}</span>}
                      </div>
                    </div>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: '10px',
                        fontSize: '11px',
                        fontWeight: 700,
                        background:
                          row.remainingCoupons === 0
                            ? '#fee2e2'
                            : row.remainingCoupons <= 5
                            ? '#fef3c7'
                            : '#dcfce7',
                        color:
                          row.remainingCoupons === 0
                            ? '#991b1b'
                            : row.remainingCoupons <= 5
                            ? '#92400e'
                            : '#166534',
                        border: `1px solid ${
                          row.remainingCoupons === 0
                            ? '#fca5a5'
                            : row.remainingCoupons <= 5
                            ? '#fcd34d'
                            : '#86efac'
                        }`
                      }}
                    >
                      {row.remainingCoupons === 0 ? 'Exhausted' : row.remainingCoupons <= 5 ? 'Low (≤5)' : 'Active'}
                    </span>
                  </div>

                  {/* Zone & Route Row */}
                  <div className="mobile-card-row">
                    <span className="mobile-card-row-label">Zone & Route</span>
                    <div style={{ textAlign: 'right', fontSize: '12px' }}>
                      <span style={{ fontWeight: 600 }}>{row.zoneName || 'No Zone'}</span>
                      {row.routeName && (
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{row.routeName}</div>
                      )}
                    </div>
                  </div>

                  {/* Remaining Coupons Highlight Row */}
                  <div
                    className="mobile-card-row"
                    style={{
                      background: 'var(--bg-app)',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      borderTop: 'none',
                      marginTop: '2px'
                    }}
                  >
                    <span
                      className="mobile-card-row-label"
                      style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--text-primary)' }}
                    >
                      <Ticket size={14} color="#d97706" />
                      Coupons Left
                    </span>
                    <span
                      style={{
                        fontSize: '16px',
                        fontWeight: 800,
                        color:
                          row.remainingCoupons === 0
                            ? '#dc2626'
                            : row.remainingCoupons <= 5
                            ? '#d97706'
                            : '#16a34a'
                      }}
                    >
                      {row.remainingCoupons} coupons
                    </span>
                  </div>

                  {/* Milk Product Breakdown if any */}
                  {row.productBreakdown && row.productBreakdown.length > 0 && (
                    <div className="mobile-card-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '6px' }}>
                      <span className="mobile-card-row-label">Product Breakdown</span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', width: '100%' }}>
                        {row.productBreakdown.map((pb, idx) => (
                          <span
                            key={idx}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: 600,
                              background: pb.productId ? '#eff6ff' : '#f8fafc',
                              color: pb.productId ? '#1e40af' : '#475569',
                              border: `1px solid ${pb.productId ? '#bfdbfe' : '#e2e8f0'}`
                            }}
                          >
                            <span>🥛 {pb.productName}</span>
                            <span
                              style={{
                                background: pb.productId ? '#2563eb' : '#64748b',
                                color: '#fff',
                                padding: '1px 5px',
                                borderRadius: '8px',
                                fontSize: '10px',
                                fontWeight: 700
                              }}
                            >
                              {pb.remaining}
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Books Count & Used this Month */}
                  <div className="mobile-card-row">
                    <span className="mobile-card-row-label">Books / Used</span>
                    <div style={{ textAlign: 'right', fontSize: '12px' }}>
                      <span style={{ fontWeight: 600 }}>{row.totalBooks} book{row.totalBooks !== 1 ? 's' : ''}</span>
                      <span style={{ color: 'var(--text-muted)', margin: '0 4px' }}>•</span>
                      <span style={{ color: '#4f46e5', fontWeight: 600 }}>{row.usedThisMonth} used in {selectedMonth}</span>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="mobile-card-actions">
                    <div style={{ display: 'flex', gap: '6px', flex: 1 }}>
                      <button
                        onClick={() => handleOpenIssueModal({ id: row.customerId, name: row.customerName })}
                        className="btn btn-outline"
                        style={{
                          flex: 1,
                          padding: '6px 10px',
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          borderColor: '#d97706',
                          color: '#d97706',
                          background: '#fffbeb',
                          fontWeight: 600
                        }}
                      >
                        <Plus size={14} />
                        Add Book
                      </button>
                      <button
                        onClick={() => handleOpenLeftoverModal({ id: row.customerId, name: row.customerName })}
                        className="btn btn-outline"
                        style={{
                          flex: 1,
                          padding: '6px 10px',
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          borderColor: '#0284c7',
                          color: '#0284c7',
                          background: '#f0f9ff',
                          fontWeight: 600
                        }}
                      >
                        <Ticket size={13} />
                        Leftover (₹0)
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        onClick={() => handleOpenHistoryModal(row)}
                        className="btn btn-outline"
                        style={{ padding: '6px 10px', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '4px' }}
                        title="Usage History"
                      >
                        <History size={14} />
                      </button>
                      <button
                        onClick={() => handleOpenAdjustModal(row)}
                        className="btn btn-outline"
                        style={{ padding: '6px 10px', fontSize: '12px', color: 'var(--text-muted)' }}
                        title="Manual Adjustment"
                      >
                        <Sliders size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: All Coupon Books Management (Add / Edit / Modify) */}
      {/* ========================================================================= */}
      {activeTab === 'BOOKS' && (
        <>
          {/* Books Toolbar */}
          <div
            className="coupon-toolbar"
            style={{
              background: 'var(--bg-card)',
              padding: '16px 20px',
              borderRadius: '12px',
              border: '1px solid var(--border-color)',
              marginBottom: '20px',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '16px',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}
          >
            <div className="coupon-toolbar-row" style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', flex: 1 }}>
              {/* Search Bar */}
              <div style={{ position: 'relative', minWidth: '200px', flex: 1, maxWidth: '340px' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  placeholder="Search book #, customer, phone..."
                  value={bookSearchTerm}
                  onChange={(e) => setBookSearchTerm(e.target.value)}
                  className="form-control"
                  style={{ paddingLeft: '36px', paddingRight: '12px', width: '100%', borderRadius: '8px' }}
                />
              </div>

              {/* Product Filter */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Milk size={16} color="var(--text-muted)" />
                <select
                  value={bookProductFilter}
                  onChange={(e) => setBookProductFilter(e.target.value)}
                  className="form-control"
                  style={{ padding: '6px 10px', fontSize: '13px', borderRadius: '8px', minWidth: '160px' }}
                >
                  <option value="ALL">All Products Filter</option>
                  <option value="UNIVERSAL">🎫 Universal Milk Only</option>
                  {allProducts.filter(p => p.is_coupon_eligible === 1 || p.category === 'Milk').map((p) => (
                    <option key={p.id} value={p.id}>
                      🥛 {p.name} ({p.variant_label || ''})
                    </option>
                  ))}
                </select>
              </div>

              {/* Status Filter */}
              <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '2px', maxWidth: '100%' }}>
                {['ALL', 'ACTIVE', 'EXHAUSTED', 'CANCELLED', ...(archivedBooksCount > 0 ? ['ARCHIVED'] : [])].map((st) => (
                  <button
                    key={st}
                    onClick={() => setBookStatusFilter(st)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '20px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      border: bookStatusFilter === st ? 'none' : '1px solid var(--border-color)',
                      background:
                        bookStatusFilter === st
                          ? (st === 'ACTIVE' ? '#16a34a' : st === 'EXHAUSTED' ? '#dc2626' : st === 'ARCHIVED' ? '#475569' : st === 'CANCELLED' ? '#64748b' : 'var(--primary)')
                          : 'transparent',
                      color: bookStatusFilter === st ? '#fff' : 'var(--text-secondary)'
                    }}
                  >
                    {st === 'ALL' ? 'All Status' : st === 'ARCHIVED' ? `Archived (${archivedBooksCount})` : st}
                  </button>
                ))}
              </div>
            </div>

            <div className="coupon-toolbar-actions">
              <button
                onClick={() => handleOpenLeftoverModal()}
                className="btn btn-secondary"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#0284c7',
                  borderColor: '#0284c7',
                  color: '#fff',
                  fontSize: '13px',
                  padding: '8px 14px',
                  fontWeight: 600
                }}
                title="Record leftover physical paper coupons customers had before app creation (₹0 price)"
              >
                <Ticket size={15} />
                Record Leftover (₹0)
              </button>
              <button
                onClick={() => handleOpenIssueModal()}
                className="btn btn-primary"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#d97706',
                  borderColor: '#d97706',
                  color: '#fff',
                  fontSize: '13px',
                  padding: '8px 14px'
                }}
              >
                <Plus size={16} />
                Add Coupon Book
              </button>
            </div>
          </div>

          {/* All Books Table (Desktop Only) */}
          <div className="desktop-only" style={{ background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-color)', overflow: 'hidden' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: 'var(--bg-app)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    <th style={{ padding: '12px 14px' }}>Book #</th>
                    <th style={{ padding: '12px 14px' }}>Customer</th>
                    <th style={{ padding: '12px 14px' }}>Milk Product</th>
                    <th style={{ padding: '12px 14px', textAlign: 'center' }}>Issue Date</th>
                    <th style={{ padding: '12px 14px', textAlign: 'center' }}>Total</th>
                    <th style={{ padding: '12px 14px', textAlign: 'center' }}>Used</th>
                    <th style={{ padding: '12px 14px', textAlign: 'center' }}>Remaining</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right' }}>Price Paid</th>
                    <th style={{ padding: '12px 14px', textAlign: 'center' }}>Status</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {booksLoading ? (
                    <tr>
                      <td colSpan="10" style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        <RefreshCw size={24} className="animate-spin" style={{ margin: '0 auto 8px' }} />
                        Loading coupon books...
                      </td>
                    </tr>
                  ) : filteredBooks.length === 0 ? (
                    <tr>
                      <td colSpan="10" style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        <BookOpen size={32} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                        <p style={{ margin: 0, fontWeight: 500 }}>No coupon books found matching your criteria</p>
                      </td>
                    </tr>
                  ) : (
                    filteredBooks.map((b) => (
                      <tr
                        key={b.id}
                        style={{ borderBottom: '1px solid var(--border-color)', transition: 'background 0.15s ease' }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(0,0,0,0.02)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                      >
                        <td style={{ padding: '12px 14px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {b.book_number}
                          {b.notes && (
                            <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 400, marginTop: '2px' }}>
                              {b.notes}
                            </div>
                          )}
                        </td>

                        <td style={{ padding: '12px 14px' }}>
                          <div style={{ fontWeight: 600 }}>{b.customer_name}</div>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {b.customer_phone} {b.zone_name ? `• ${b.zone_name}` : ''}
                          </div>
                        </td>

                        <td style={{ padding: '12px 14px' }}>
                          {b.product_name ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                fontSize: '12px',
                                fontWeight: 600,
                                background: '#eff6ff',
                                color: '#1e40af',
                                border: '1px solid #bfdbfe'
                              }}
                            >
                              🥛 {b.product_name} {b.product_variant ? `(${b.product_variant})` : ''}
                            </span>
                          ) : (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                fontSize: '12px',
                                fontWeight: 600,
                                background: '#f8fafc',
                                color: '#475569',
                                border: '1px solid #cbd5e1'
                              }}
                            >
                              🎟️ Universal / All Milk
                            </span>
                          )}
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                          {b.issue_date}
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'center', fontWeight: 600 }}>
                          {b.total_coupons}
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'center', color: '#4f46e5', fontWeight: 600 }}>
                          {b.used_coupons}
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: '12px',
                              fontWeight: 700,
                              fontSize: '13px',
                              background: b.remaining_coupons === 0 ? '#fee2e2' : b.remaining_coupons <= 5 ? '#fef3c7' : '#dcfce7',
                              color: b.remaining_coupons === 0 ? '#991b1b' : b.remaining_coupons <= 5 ? '#92400e' : '#166534'
                            }}
                          >
                            {b.remaining_coupons}
                          </span>
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                          {(!b.price_paid || parseFloat(b.price_paid) === 0) ? (
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '2px 8px',
                              borderRadius: '4px',
                              fontSize: '11px',
                              fontWeight: 600,
                              background: '#f0fdf4',
                              color: '#166534',
                              border: '1px solid #bbf7d0'
                            }} title="Physical coupons held prior to app (₹0 price, normal delivery deduction)">
                              🎟️ Pre-App (₹0)
                            </span>
                          ) : (
                            <>
                              <div style={{ fontWeight: 600 }}>₹{b.price_paid || 0}</div>
                              <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>{b.payment_method}</div>
                            </>
                          )}
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: '10px',
                              fontSize: '11px',
                              fontWeight: 600,
                              background:
                                b.status === 'ACTIVE'
                                  ? '#dcfce7'
                                  : b.status === 'EXHAUSTED'
                                  ? '#fee2e2'
                                  : '#f1f5f9',
                              color:
                                b.status === 'ACTIVE'
                                  ? '#166534'
                                  : b.status === 'EXHAUSTED'
                                  ? '#991b1b'
                                  : '#475569'
                            }}
                          >
                            {b.status}
                          </span>
                        </td>

                        <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', alignItems: 'center' }}>
                            <button
                              onClick={() => handleShareCouponBookWhatsApp(b)}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 8px',
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                color: '#16a34a',
                                borderColor: '#86efac'
                              }}
                              title="Share Coupon Statement / Book via WhatsApp"
                            >
                              <MessageCircle size={13} />
                              Share
                            </button>

                            <button
                              onClick={() => handleOpenEditModal(b)}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 8px',
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                color: '#2563eb',
                                borderColor: '#93c5fd'
                              }}
                              title="Edit / Modify Coupon Book"
                            >
                              <Edit size={13} />
                              Edit
                            </button>

                            <button
                              onClick={() => handleDeleteBook(b.id, b.book_number)}
                              className="btn btn-outline"
                              style={{
                                padding: '4px 8px',
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                color: '#dc2626',
                                borderColor: '#fca5a5'
                              }}
                              title="Delete / Void Coupon Book"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* All Books Cards (Mobile Only) */}
          {booksLoading ? (
            <div className="mobile-only" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-muted)', background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
              <RefreshCw size={24} className="animate-spin" style={{ margin: '0 auto 8px' }} />
              <p style={{ margin: 0, fontSize: '14px' }}>Loading coupon books...</p>
            </div>
          ) : filteredBooks.length === 0 ? (
            <div className="mobile-only" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-muted)', background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
              <BookOpen size={32} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
              <p style={{ margin: 0, fontWeight: 500, fontSize: '14px' }}>No coupon books found matching your criteria</p>
            </div>
          ) : (
            <div className="mobile-only mobile-card-list">
              {filteredBooks.map((b) => (
                <div
                  key={b.id}
                  className="mobile-data-card"
                  style={{
                    borderLeft: `4px solid ${
                      b.status === 'ACTIVE'
                        ? '#16a34a'
                        : b.status === 'EXHAUSTED'
                        ? '#dc2626'
                        : '#64748b'
                    }`
                  }}
                >
                  {/* Header: Book # & Status */}
                  <div className="mobile-card-header">
                    <div>
                      <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--primary)', fontFamily: 'monospace' }}>
                        {b.book_number}
                      </div>
                      <h3 className="mobile-card-title" style={{ marginTop: '2px' }}>{b.customer_name}</h3>
                      <div className="mobile-card-subtitle">
                        {b.customer_phone} {b.zone_name ? `• ${b.zone_name}` : ''}
                      </div>
                    </div>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: '10px',
                        fontSize: '11px',
                        fontWeight: 700,
                        background:
                          b.status === 'ACTIVE'
                            ? '#dcfce7'
                            : b.status === 'EXHAUSTED'
                            ? '#fee2e2'
                            : '#f1f5f9',
                        color:
                          b.status === 'ACTIVE'
                            ? '#166534'
                            : b.status === 'EXHAUSTED'
                            ? '#991b1b'
                            : '#475569',
                        border: `1px solid ${
                          b.status === 'ACTIVE'
                            ? '#86efac'
                            : b.status === 'EXHAUSTED'
                            ? '#fca5a5'
                            : '#cbd5e1'
                        }`
                      }}
                    >
                      {b.status}
                    </span>
                  </div>

                  {/* Product Row */}
                  <div className="mobile-card-row">
                    <span className="mobile-card-row-label">Milk Product</span>
                    <div style={{ textAlign: 'right' }}>
                      {b.product_name ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            fontSize: '11px',
                            fontWeight: 600,
                            background: '#eff6ff',
                            color: '#1e40af',
                            border: '1px solid #bfdbfe'
                          }}
                        >
                          🥛 {b.product_name} {b.product_variant ? `(${b.product_variant})` : ''}
                        </span>
                      ) : (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            fontSize: '11px',
                            fontWeight: 600,
                            background: '#f8fafc',
                            color: '#475569',
                            border: '1px solid #cbd5e1'
                          }}
                        >
                          🎫 Universal / All Milk
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Balance & Progress Row */}
                  <div className="mobile-card-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '6px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mobile-card-row-label">Balance</span>
                      <span
                        style={{
                          fontSize: '13px',
                          fontWeight: 700,
                          color: b.remaining_coupons === 0 ? '#dc2626' : b.remaining_coupons <= 5 ? '#d97706' : '#16a34a'
                        }}
                      >
                        {b.remaining_coupons} / {b.total_coupons} remaining
                      </span>
                    </div>
                    {/* Visual progress bar */}
                    <div style={{ width: '100%', height: '6px', background: '#e2e8f0', borderRadius: '3px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${Math.min(100, Math.max(0, (b.remaining_coupons / (b.total_coupons || 1)) * 100))}%`,
                          height: '100%',
                          background: b.remaining_coupons === 0 ? '#dc2626' : b.remaining_coupons <= 5 ? '#d97706' : '#16a34a',
                          borderRadius: '3px'
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-muted)' }}>
                      <span>{b.used_coupons} used</span>
                      <span>Issued: {b.issue_date}</span>
                    </div>
                  </div>

                  {/* Price Paid / Payment Method */}
                  <div className="mobile-card-row">
                    <span className="mobile-card-row-label">Price Paid</span>
                    <div style={{ textAlign: 'right' }}>
                      {(!b.price_paid || parseFloat(b.price_paid) === 0) ? (
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: '4px',
                            fontSize: '11px',
                            fontWeight: 600,
                            background: '#f0fdf4',
                            color: '#166534',
                            border: '1px solid #bbf7d0'
                          }}
                        >
                          🎫 Pre-App (₹0)
                        </span>
                      ) : (
                        <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          ₹{b.price_paid}{' '}
                          <span style={{ fontSize: '11px', fontWeight: 500, color: 'var(--text-muted)' }}>
                            ({b.payment_method})
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {b.notes && (
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontStyle: 'italic', padding: '2px 0' }}>
                      {b.notes}
                    </div>
                  )}

                  {/* Mobile Actions */}
                  <div className="mobile-card-actions" style={{ justifyContent: 'flex-end', gap: '8px' }}>
                    <button
                      onClick={() => handleShareCouponBookWhatsApp(b)}
                      className="btn btn-outline"
                      style={{
                        flex: 1,
                        padding: '6px 12px',
                        fontSize: '12px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '4px',
                        color: '#16a34a',
                        borderColor: '#86efac'
                      }}
                      title="Share Coupon Statement on WhatsApp"
                    >
                      <MessageCircle size={13} />
                      WhatsApp
                    </button>
                    <button
                      onClick={() => handleOpenEditModal(b)}
                      className="btn btn-outline"
                      style={{
                        flex: 1,
                        padding: '6px 12px',
                        fontSize: '12px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '4px',
                        color: '#2563eb',
                        borderColor: '#93c5fd'
                      }}
                    >
                      <Edit size={13} />
                      Edit Book
                    </button>
                    <button
                      onClick={() => handleDeleteBook(b.id, b.book_number)}
                      className="btn btn-outline"
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        display: 'flex',
                        alignItems: 'center',
                        color: '#dc2626',
                        borderColor: '#fca5a5'
                      }}
                      title="Delete / Void Coupon Book"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* ========================================================================= */}
      {/* MODAL 1: Issue New Coupon Book */}
      {/* ========================================================================= */}
      {showIssueModal && (
        <div
          className="coupon-modal-backdrop"
          onClick={() => setShowIssueModal(false)}
        >
          <div
            className="coupon-modal-content"
            style={{ width: '100%', maxWidth: '580px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{
              padding: '18px 24px',
              borderBottom: '1px solid #e2e8f0',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: issueForm.is_leftover ? '#f0fdf4' : '#fffbeb',
              backgroundColor: issueForm.is_leftover ? '#f0fdf4' : '#fffbeb'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '10px',
                  background: issueForm.is_leftover ? '#dcfce7' : '#fef3c7',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: issueForm.is_leftover ? '#16a34a' : '#d97706'
                }}>
                  <Ticket size={22} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: issueForm.is_leftover ? '#14532d' : '#92400e' }}>
                    {issueForm.is_leftover ? 'Record Leftover Physical Coupons' : 'Issue New Coupon Book'}
                  </h3>
                  <div style={{ fontSize: '12px', color: issueForm.is_leftover ? '#15803d' : '#b45309' }}>
                    {issueForm.is_leftover
                      ? 'Pre-app physical coupons • ₹0 price (no charge/receipt) • Works with normal daily milk deductions'
                      : 'Select milk product, assign coupons, and record advance payment (with delivery charge)'}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setShowIssueModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: issueForm.is_leftover ? '#14532d' : '#92400e' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Mode Switcher Tabs */}
            <div style={{ display: 'flex', padding: '10px 24px 0 24px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', gap: '8px' }}>
              <button
                type="button"
                onClick={() => {
                  const targetCust = allCustomers.find(c => c.id === parseInt(issueForm.customer_id, 10)) || selectedCustomer;
                  const selectedProd = allProducts.find(p => p.id === parseInt(issueForm.product_id, 10));
                  const { totalRate } = calculateCouponRate(selectedProd, targetCust);
                  const total = parseInt(issueForm.total_coupons, 10) || 30;
                  const prodPrefix = selectedProd ? (selectedProd.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
                  setIssueForm({
                    ...issueForm,
                    is_leftover: false,
                    price_paid: parseFloat((total * totalRate).toFixed(2)),
                    book_number: `BK-${prodPrefix}-${issueForm.customer_id || '001'}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`,
                    notes: targetCust ? `Coupon Book for ${targetCust.name}` : ''
                  });
                }}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px 8px 0 0',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: !issueForm.is_leftover ? '#fff' : 'transparent',
                  color: !issueForm.is_leftover ? '#d97706' : 'var(--text-muted)',
                  borderTop: !issueForm.is_leftover ? '2px solid #d97706' : '2px solid transparent',
                  boxShadow: !issueForm.is_leftover ? '0 -1px 3px rgba(0,0,0,0.05)' : 'none'
                }}
              >
                📘 Standard New Coupon Book
              </button>

              <button
                type="button"
                onClick={() => {
                  const targetCust = allCustomers.find(c => c.id === parseInt(issueForm.customer_id, 10)) || selectedCustomer;
                  const selectedProd = allProducts.find(p => p.id === parseInt(issueForm.product_id, 10));
                  const prodPrefix = selectedProd ? (selectedProd.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
                  setIssueForm({
                    ...issueForm,
                    is_leftover: true,
                    price_paid: 0,
                    book_number: `PHYSICAL-${prodPrefix}-${issueForm.customer_id || '001'}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`,
                    notes: targetCust ? `Existing physical coupons held by ${targetCust.name} prior to app onboarding` : 'Existing physical coupons held prior to app onboarding'
                  });
                }}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px 8px 0 0',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: issueForm.is_leftover ? '#fff' : 'transparent',
                  color: issueForm.is_leftover ? '#0284c7' : 'var(--text-muted)',
                  borderTop: issueForm.is_leftover ? '2px solid #0284c7' : '2px solid transparent',
                  boxShadow: issueForm.is_leftover ? '0 -1px 3px rgba(0,0,0,0.05)' : 'none'
                }}
              >
                🎟️ Existing Physical Coupons (Pre-App • ₹0 Price)
              </button>
            </div>

            <form onSubmit={handleIssueSubmit} className="coupon-modal-form">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* Customer Selector */}
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                    Customer *
                  </label>
                  <CustomerSearchSelect
                    customers={allCustomers}
                    value={issueForm.customer_id}
                    onChange={(id, c) => {
                      const selectedProd = allProducts.find(p => p.id === parseInt(issueForm.product_id, 10));
                      const total = parseInt(issueForm.total_coupons, 10) || 30;
                      const { totalRate } = calculateCouponRate(selectedProd, c);
                      const prefix = issueForm.is_leftover ? 'PHYSICAL' : 'BK';
                      setIssueForm({
                        ...issueForm,
                        customer_id: id ? String(id) : '',
                        price_paid: issueForm.is_leftover ? 0 : parseFloat((total * totalRate).toFixed(2)),
                        book_number: `${prefix}-${id || '001'}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`
                      });
                      setSelectedCustomer(c || null);
                    }}
                    placeholder="Search customer by name, phone, flat or zone..."
                    required
                  />
                </div>

                {/* Milk Product Selection */}
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                    Milk Product (Allows 2+ Different Product Coupons) *
                  </label>
                  <select
                    className="form-control"
                    value={issueForm.product_id}
                    onChange={(e) => handleIssueProductChange(e.target.value)}
                    style={{ width: '100%', borderRadius: '8px', padding: '10px', background: '#ffffff', backgroundColor: '#ffffff' }}
                  >
                    <option value="">🎟️ All Milk Products / Universal Milk Coupons (Applies to any milk)</option>
                    <optgroup label="🏷️ Coupon Eligible Milk Products">
                      {allProducts.filter(p => p.is_coupon_eligible === 1 || p.category === 'Milk').map((p) => (
                        <option key={p.id} value={p.id}>
                          🥛 {p.name} {p.variant_label ? `(${p.variant_label})` : ''} • ₹{p.selling_price}/unit
                        </option>
                      ))}
                    </optgroup>
                    {allProducts.filter(p => p.is_coupon_eligible !== 1 && p.category !== 'Milk').length > 0 && (
                      <optgroup label="⚠️ Non-Coupon Products (Billed separately - not eligible for coupon books)" disabled>
                        {allProducts.filter(p => p.is_coupon_eligible !== 1 && p.category !== 'Milk').map((p) => (
                          <option key={p.id} value={p.id} disabled>
                            📦 {p.name} ({p.category}) - Non-Coupon Item
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>
                    Coupons only deduct for coupon-eligible milk products. Non-coupon items (curd, ghee, sweets) are billed separately and never deduct coupons.
                  </div>
                </div>

                {/* Book Number & Total Coupons */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      {issueForm.is_leftover ? 'Physical Book / Serial #' : 'Book Number *'}
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      value={issueForm.book_number}
                      onChange={(e) => setIssueForm({ ...issueForm, book_number: e.target.value })}
                      placeholder={issueForm.is_leftover ? 'e.g. PHYSICAL-001' : 'e.g. BK-TM-2026-001'}
                      required
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      {issueForm.is_leftover ? 'Remaining Leftover Coupons Held *' : 'Total Coupons in Book *'}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      className="form-control"
                      value={issueForm.total_coupons}
                      onChange={(e) => handleIssueTotalChange(e.target.value)}
                      required
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff', fontWeight: 700 }}
                    />
                  </div>
                </div>

                {/* Quick Coupon Presets */}
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Quick Presets:</span>
                  {(issueForm.is_leftover ? [5, 10, 15, 20, 25, 30] : [30, 50, 60, 100]).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleIssueTotalChange(preset)}
                      style={{
                        padding: '4px 8px',
                        borderRadius: '6px',
                        fontSize: '12px',
                        background: issueForm.total_coupons === preset ? (issueForm.is_leftover ? '#0284c7' : '#d97706') : '#f1f5f9',
                        color: issueForm.total_coupons === preset ? '#fff' : 'var(--text-secondary)',
                        border: 'none',
                        cursor: 'pointer'
                      }}
                    >
                      {preset} coupons
                    </button>
                  ))}
                </div>

                {/* Conditional Pricing & Delivery Charge Display */}
                {issueForm.is_leftover ? (
                  <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: '10px', padding: '14px 16px', fontSize: '13px', color: '#166534' }}>
                    <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px', fontSize: '14px' }}>
                      <CheckCircle size={18} color="#16a34a" />
                      <span>Price: ₹0.00 (No Payment Charged)</span>
                    </div>
                    <p style={{ margin: '0 0 10px 0', fontSize: '12px', lineHeight: '1.5', color: '#15803d' }}>
                      Since these physical coupons were already purchased prior to onboarding onto this app, <strong>no payment receipt or ledger entry</strong> will be created. Your financial accounts remain strictly clean and accurate.
                    </p>
                    <div style={{ background: '#dcfce7', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '10px 12px', fontSize: '12px' }}>
                      <div style={{ fontWeight: 700, color: '#14532d', marginBottom: '2px' }}>
                        🥛 Works Seamlessly With Normal Coupon System:
                      </div>
                      <div style={{ color: '#166534', lineHeight: '1.4' }}>
                        These <strong>{issueForm.total_coupons || 0} coupons</strong> will immediately credit to the customer's active coupon balance. When delivery boy marks daily milk deliveries, packets will automatically deduct from these coupons just like regular coupons until exhausted.
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Advance Price Paid & Payment Mode */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                          Advance Amount Paid (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          className="form-control"
                          value={issueForm.price_paid}
                          onChange={(e) => setIssueForm({ ...issueForm, price_paid: parseFloat(e.target.value) || 0 })}
                          style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff', fontWeight: 700 }}
                        />
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                          Payment Method
                        </label>
                        <select
                          className="form-control"
                          value={issueForm.payment_method}
                          onChange={(e) => setIssueForm({ ...issueForm, payment_method: e.target.value })}
                          style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                        >
                          <option value="CASH">CASH</option>
                          <option value="UPI">UPI / GooglePay / PhonePe</option>
                          <option value="BANK_TRANSFER">Bank Transfer (NEFT/IMPS)</option>
                          <option value="CHEQUE">Cheque</option>
                        </select>
                      </div>
                    </div>

                    {/* Delivery Charge & Milk Rate Breakdown Box */}
                    {(() => {
                      const selectedProd = allProducts.find(p => p.id === parseInt(issueForm.product_id, 10));
                      const targetCust = allCustomers.find(c => c.id === parseInt(issueForm.customer_id, 10)) || selectedCustomer;
                      const { unitPrice, delCharge, totalRate } = calculateCouponRate(selectedProd, targetCust);
                      const totalQty = parseInt(issueForm.total_coupons, 10) || 0;
                      const prodLabel = selectedProd ? `${selectedProd.name} ${selectedProd.variant_label ? `(${selectedProd.variant_label})` : ''}` : 'Universal Milk (500ml)';
                      return (
                        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px 14px', fontSize: '12px', color: '#166534' }}>
                          <div style={{ fontWeight: 700, marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
                            <span>🥛 Payment Rate Breakdown (Milk + Coupon Delivery Charge):</span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                            <span>Milk Product Price ({prodLabel}):</span>
                            <strong>₹{unitPrice.toFixed(2)} / packet</strong>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                            <span>Coupon Delivery Charge (₹3.00/L bulk rate):</span>
                            <strong>₹{delCharge.toFixed(2)} / coupon</strong>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '4px', borderTop: '1px dashed #86efac', fontWeight: 700, fontSize: '13px' }}>
                            <span>Total Rate per Packet / Coupon:</span>
                            <span>₹{totalRate.toFixed(2)}</span>
                          </div>
                          <div style={{ marginTop: '6px', fontSize: '11px', color: '#15803d', background: '#dcfce7', padding: '4px 8px', borderRadius: '4px' }}>
                            ✓ Coupon delivery charges included: <strong>{totalQty} coupons × ₹{totalRate.toFixed(2)} = ₹{(totalQty * totalRate).toFixed(2)}</strong> (500ml = ₹1.50/coupon at ₹3.00/L)
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}

                {/* Issue Date & Notes */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      {issueForm.is_leftover ? 'Recorded Date' : 'Issue Date'}
                    </label>
                    <input
                      type="date"
                      className="form-control"
                      value={issueForm.issue_date}
                      onChange={(e) => setIssueForm({ ...issueForm, issue_date: e.target.value })}
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Notes / Remarks
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder={issueForm.is_leftover ? 'e.g. Existing physical coupons held prior to app' : 'Optional notes...'}
                      value={issueForm.notes}
                      onChange={(e) => setIssueForm({ ...issueForm, notes: e.target.value })}
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>
                </div>

                {(() => {
                  const custReportRow = (summaryData.report || []).find(
                    (r) => String(r.customerId) === String(issueForm.customer_id)
                  );
                  const targetCustObj = allCustomers.find((c) => String(c.id) === String(issueForm.customer_id)) || selectedCustomer;
                  const newQty = parseInt(issueForm.total_coupons, 10) || 0;
                  const leftoverBal = Number(custReportRow?.remainingCoupons ?? targetCustObj?.coupon_balance ?? 0) || 0;
                  const pendingDue = Number(custReportRow?.pendingCoupons || 0) || 0;
                  const deductPending = issueForm.recover_pending ? pendingDue : 0;
                  const projectedNewBookRem = Math.max(0, newQty - deductPending);
                  const projectedNet = Math.max(0, leftoverBal + newQty - deductPending);
                  return (
                    <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', fontSize: '12px', color: 'var(--text-secondary)', border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div>
                        {issueForm.is_leftover ? (
                          <span>💡 <strong>Automatic Balance Sync:</strong> Recording these physical coupons will add <strong>+{newQty} coupons</strong> with <strong>₹0.00 price</strong>.</span>
                        ) : (
                          <span>💡 <strong>Automatic Balance Sync:</strong> Adding this book will credit <strong>+{newQty} coupons</strong> (remaining on book: <strong>{projectedNewBookRem}</strong>) and record an advance receipt for <strong>₹{issueForm.price_paid || 0}</strong>.</span>
                        )}
                      </div>
                      {issueForm.customer_id && (leftoverBal > 0 || pendingDue > 0) && (
                        <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '8px 10px', color: '#1e3a8a', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          <div style={{ fontWeight: 700 }}>📊 Carryover &amp; Pending Balance Preview:</div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11.5px' }}>
                            <span>New Book: <strong>+{newQty}</strong></span>
                            {leftoverBal > 0 && <span style={{ color: '#15803d' }}>Previous Leftover Balance: <strong>+{leftoverBal}</strong></span>}
                            {deductPending > 0 && <span style={{ color: '#b91c1c' }}>Deducting Pending: <strong>-{deductPending}</strong></span>}
                            <span>⇒ Net Balance After Save: <strong>{projectedNet} coupons</strong></span>
                          </div>
                          {pendingDue > 0 && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: '#991b1b', cursor: 'pointer', marginTop: '2px' }}>
                              <input
                                type="checkbox"
                                checked={Boolean(issueForm.recover_pending)}
                                onChange={(e) => setIssueForm({ ...issueForm, recover_pending: e.target.checked })}
                              />
                              <span>Also deduct <strong>{pendingDue}</strong> pending unrecovered coupons from this book (leave unchecked to keep all {newQty} coupons)</span>
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div style={{ marginTop: '24px', display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowIssueModal(false)}
                  className="btn btn-outline"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="btn btn-primary"
                  style={{
                    background: issueForm.is_leftover ? '#0284c7' : '#d97706',
                    borderColor: issueForm.is_leftover ? '#0284c7' : '#d97706'
                  }}
                >
                  {saving
                    ? 'Saving...'
                    : issueForm.is_leftover
                    ? `Record ${issueForm.total_coupons || 0} Leftover Coupons (₹0)`
                    : 'Confirm & Issue Book'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: Edit / Modify Coupon Book */}
      {/* ========================================================================= */}
      {showEditModal && (
        <div
          className="coupon-modal-backdrop"
          onClick={() => setShowEditModal(false)}
        >
          <div
            className="coupon-modal-content"
            style={{ width: '100%', maxWidth: '580px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '18px 24px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#eff6ff', backgroundColor: '#eff6ff' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: '#dbeafe', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#2563eb' }}>
                  <Edit size={20} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#1e40af' }}>
                    Edit Coupon Book #{editBookForm.book_number}
                  </h3>
                  <div style={{ fontSize: '12px', color: '#3b82f6' }}>
                    Customer: {editBookForm.customer_name}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setShowEditModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1e40af' }}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="coupon-modal-form">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* Book Number & Product */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Book Number *
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      value={editBookForm.book_number}
                      onChange={(e) => setEditBookForm({ ...editBookForm, book_number: e.target.value })}
                      required
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Milk Product
                    </label>
                    <select
                      className="form-control"
                      value={editBookForm.product_id}
                      onChange={(e) => {
                        const newProdId = e.target.value;
                        const p = allProducts.find(item => item.id === parseInt(newProdId, 10));
                        const targetCust = allCustomers.find(c => c.id === parseInt(editBookForm.customer_id, 10)) || selectedCustomer;
                        const { totalRate } = calculateCouponRate(p, targetCust);
                        const tot = parseInt(editBookForm.total_coupons, 10) || 0;
                        setEditBookForm({
                          ...editBookForm,
                          product_id: newProdId,
                          price_paid: parseFloat((tot * totalRate).toFixed(2))
                        });
                      }}
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    >
                      <option value="">🎟️ Universal / All Milk Products</option>
                      <optgroup label="🏷️ Coupon Eligible Milk Products">
                        {allProducts.filter(p => p.is_coupon_eligible === 1 || p.category === 'Milk').map((p) => (
                          <option key={p.id} value={p.id}>
                            🥛 {p.name} {p.variant_label ? `(${p.variant_label})` : ''} • ₹{p.selling_price}/unit
                          </option>
                        ))}
                      </optgroup>
                      {allProducts.filter(p => p.is_coupon_eligible !== 1 && p.category !== 'Milk').length > 0 && (
                        <optgroup label="⚠️ Non-Coupon Products (Not eligible for coupon books)" disabled>
                          {allProducts.filter(p => p.is_coupon_eligible !== 1 && p.category !== 'Milk').map((p) => (
                            <option key={p.id} value={p.id} disabled>
                              📦 {p.name} ({p.category}) - Non-Coupon
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                </div>

                {/* Total, Used, Remaining */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Total Coupons *
                    </label>
                    <input
                      type="number"
                      min="1"
                      className="form-control"
                      value={editBookForm.total_coupons}
                      onChange={(e) => {
                        const tot = parseInt(e.target.value, 10) || 0;
                        setEditBookForm({
                          ...editBookForm,
                          total_coupons: tot,
                          remaining_coupons: Math.max(0, tot - editBookForm.used_coupons)
                        });
                      }}
                      required
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Used Coupons
                    </label>
                    <input
                      type="number"
                      min="0"
                      className="form-control"
                      value={editBookForm.used_coupons}
                      onChange={(e) => {
                        const used = parseInt(e.target.value, 10) || 0;
                        setEditBookForm({
                          ...editBookForm,
                          used_coupons: used,
                          remaining_coupons: Math.max(0, editBookForm.total_coupons - used)
                        });
                      }}
                      required
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#16a34a', marginBottom: '6px' }}>
                      Remaining Leftover *
                    </label>
                    <input
                      type="number"
                      min="0"
                      className="form-control"
                      value={editBookForm.remaining_coupons}
                      onChange={(e) => {
                        const rem = parseInt(e.target.value, 10) || 0;
                        setEditBookForm({
                          ...editBookForm,
                          remaining_coupons: rem,
                          used_coupons: Math.max(0, editBookForm.total_coupons - rem)
                        });
                      }}
                      required
                      style={{ width: '100%', borderRadius: '8px', fontWeight: 700, color: '#16a34a', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>
                </div>

                {/* Price, Payment Method, Status */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Price Paid (₹)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      className="form-control"
                      value={editBookForm.price_paid}
                      onChange={(e) => setEditBookForm({ ...editBookForm, price_paid: parseFloat(e.target.value) || 0 })}
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff', fontWeight: 700 }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Payment Method
                    </label>
                    <select
                      className="form-control"
                      value={editBookForm.payment_method}
                      onChange={(e) => setEditBookForm({ ...editBookForm, payment_method: e.target.value })}
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    >
                      <option value="CASH">CASH</option>
                      <option value="UPI">UPI</option>
                      <option value="BANK_TRANSFER">Bank Transfer</option>
                      <option value="CHEQUE">Cheque</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Status
                    </label>
                    <select
                      className="form-control"
                      value={editBookForm.status}
                      onChange={(e) => setEditBookForm({ ...editBookForm, status: e.target.value })}
                      style={{ width: '100%', borderRadius: '8px', fontWeight: 600, background: '#ffffff', backgroundColor: '#ffffff' }}
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="EXHAUSTED">EXHAUSTED</option>
                      <option value="CANCELLED">CANCELLED</option>
                    </select>
                  </div>
                </div>

                {/* Delivery Charge Breakdown & Recalculate helper in Edit Modal */}
                {(() => {
                  const selectedProd = allProducts.find(p => p.id === parseInt(editBookForm.product_id, 10));
                  const targetCust = allCustomers.find(c => c.id === parseInt(editBookForm.customer_id, 10)) || selectedCustomer;
                  const { unitPrice, delCharge, totalRate } = calculateCouponRate(selectedProd, targetCust);
                  const totalQty = parseInt(editBookForm.total_coupons, 10) || 0;
                  const standardTotal = parseFloat((totalQty * totalRate).toFixed(2));
                  const prodLabel = selectedProd ? `${selectedProd.name} ${selectedProd.variant_label ? `(${selectedProd.variant_label})` : ''}` : 'Universal Milk (500ml)';
                  return (
                    <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '12px 14px', fontSize: '12px', color: '#1e40af' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <span style={{ fontWeight: 700, fontSize: '13px' }}>
                          🥛 Milk Rate Breakdown (Includes Coupon Delivery Charge):
                        </span>
                        {editBookForm.price_paid !== standardTotal && (
                          <button
                            type="button"
                            onClick={() => setEditBookForm({ ...editBookForm, price_paid: standardTotal })}
                            style={{
                              background: '#2563eb',
                              color: '#ffffff',
                              border: 'none',
                              borderRadius: '6px',
                              padding: '4px 10px',
                              fontSize: '11px',
                              fontWeight: 700,
                              cursor: 'pointer'
                            }}
                          >
                            Apply Rate ₹{standardTotal}
                          </button>
                        )}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                        <span>Milk Price ({prodLabel}):</span>
                        <strong>₹{unitPrice.toFixed(2)}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                        <span>Coupon Delivery Charge (₹3.00/L bulk rate):</span>
                        <strong>₹{delCharge.toFixed(2)} / coupon</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '4px', borderTop: '1px dashed #93c5fd', fontWeight: 700, fontSize: '13px' }}>
                        <span>Total Rate per Packet / Coupon:</span>
                        <span>₹{totalRate.toFixed(2)}</span>
                      </div>
                      <div style={{ marginTop: '6px', fontSize: '11px', color: '#1d4ed8' }}>
                        Standard Total: {totalQty} coupons × ₹{totalRate.toFixed(2)} = <strong>₹{standardTotal.toFixed(2)}</strong> (500ml = ₹1.50/coupon at ₹3.00/L)
                      </div>
                    </div>
                  );
                })()}

                {/* Issue Date & Notes */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Issue Date
                    </label>
                    <input
                      type="date"
                      className="form-control"
                      value={editBookForm.issue_date}
                      onChange={(e) => setEditBookForm({ ...editBookForm, issue_date: e.target.value })}
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Notes / Remarks
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      value={editBookForm.notes}
                      onChange={(e) => setEditBookForm({ ...editBookForm, notes: e.target.value })}
                      placeholder="Optional notes..."
                      style={{ width: '100%', borderRadius: '8px', background: '#ffffff', backgroundColor: '#ffffff' }}
                    />
                  </div>
                </div>

                <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', fontSize: '12px', color: 'var(--text-secondary)', border: '1px solid #e2e8f0' }}>
                  💡 <strong>Automatic Recalculation:</strong> Updating remaining coupons here will automatically sync the customer's total coupon balance.
                </div>
              </div>

              <div style={{ marginTop: '24px', display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="btn btn-outline"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="btn btn-primary"
                  style={{ background: '#2563eb', borderColor: '#2563eb' }}
                >
                  {saving ? 'Saving...' : 'Save & Update Book'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: Customer Coupon History & Breakdown */}
      {/* ========================================================================= */}
      {showHistoryModal && (
        <div
          className="coupon-modal-backdrop"
          onClick={() => setShowHistoryModal(false)}
        >
          <div
            className="coupon-modal-content"
            style={{ width: '100%', maxWidth: '800px', maxHeight: '88vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div style={{ padding: '20px 24px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f8fafc' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Coupon Books & Usage: {selectedCustomer?.customerName || selectedCustomer?.name}
                </h3>
                <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Live Balance: <strong style={{ color: '#16a34a', fontSize: '15px' }}>{customerHistory?.summary?.remainingCoupons || 0} coupons</strong>
                </div>
              </div>
              <button
                onClick={() => setShowHistoryModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '24px', overflowY: 'auto', flex: 1 }}>
              {historyLoading ? (
                <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  <RefreshCw size={24} className="animate-spin" style={{ margin: '0 auto 8px' }} />
                  Loading history...
                </div>
              ) : !customerHistory ? (
                <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  No history available.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                  {/* Summary row */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '12px' }}>
                    <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Books Issued</div>
                      <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>{customerHistory.summary?.totalBooks || 0}</div>
                    </div>
                    <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Total Issued</div>
                      <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>{customerHistory.summary?.totalCouponsIssued || 0}</div>
                    </div>
                    <div style={{ background: '#dcfce7', padding: '12px', borderRadius: '8px', border: '1px solid #bbf7d0', textAlign: 'center' }}>
                      <div style={{ fontSize: '11px', color: '#166534', fontWeight: 600, textTransform: 'uppercase' }}>Total Remaining</div>
                      <div style={{ fontSize: '18px', fontWeight: 700, color: '#16a34a' }}>{customerHistory.summary?.remainingCoupons || 0}</div>
                    </div>
                  </div>

                  {/* Per-Product Balances Chips */}
                  {customerHistory.productBalances && customerHistory.productBalances.length > 0 && (
                    <div style={{ background: '#eff6ff', padding: '14px', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
                      <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e40af', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        Milk Product Specific Balances
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        {customerHistory.productBalances.map((pb, idx) => (
                          <div
                            key={idx}
                            style={{
                              background: '#fff',
                              padding: '6px 12px',
                              borderRadius: '8px',
                              border: '1px solid #93c5fd',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              fontSize: '13px'
                            }}
                          >
                            <span style={{ fontWeight: 600, color: '#1e3a8a' }}>🥛 {pb.productName}</span>
                            <span style={{ background: '#2563eb', color: '#fff', padding: '2px 8px', borderRadius: '12px', fontWeight: 700, fontSize: '12px' }}>
                              {pb.remainingCoupons} left
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Issued Books Table */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                      <h4 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>
                        Issued Coupon Books
                      </h4>
                      <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <button
                          onClick={() => handleReconcileCoupons(selectedCustomer?.customerId || selectedCustomer?.id)}
                          disabled={reconciling}
                          style={{ background: 'none', border: 'none', color: '#059669', fontSize: '12px', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                          title="Recover any deliveries made while coupons were exhausted into this customer's active book"
                        >
                          <RefreshCw size={13} className={reconciling ? 'animate-spin' : ''} /> {reconciling ? 'Recovering...' : 'Recover Past Deliveries'}
                        </button>
                        <button
                          onClick={() => handleOpenLeftoverModal(selectedCustomer)}
                          style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '12px', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Ticket size={13} /> Record Leftover (₹0)
                        </button>
                        <button
                          onClick={() => handleOpenIssueModal(selectedCustomer)}
                          style={{ background: 'none', border: 'none', color: '#d97706', fontSize: '12px', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Plus size={14} /> Add Another Book
                        </button>
                      </div>
                    </div>

                    <div style={{ border: '1px solid var(--border-color)', borderRadius: '8px', overflow: 'hidden' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                        <thead>
                          <tr style={{ background: 'var(--bg-app)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Book #</th>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Milk Product</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center' }}>Total</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center' }}>Used</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center' }}>Left</th>
                            <th style={{ padding: '8px 12px', textAlign: 'right' }}>Price Paid</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center' }}>Status</th>
                            <th style={{ padding: '8px 12px', textAlign: 'right' }}>Edit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(customerHistory.books || []).map((b) => (
                            <tr key={b.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                              <td style={{ padding: '8px 12px', fontWeight: 600 }}>{b.book_number}</td>
                              <td style={{ padding: '8px 12px' }}>
                                {b.product_name ? (
                                  <span style={{ fontSize: '11px', background: '#eff6ff', color: '#1e40af', padding: '2px 6px', borderRadius: '4px', fontWeight: 600 }}>
                                    🥛 {b.product_name}
                                  </span>
                                ) : (
                                  <span style={{ fontSize: '11px', background: '#f1f5f9', color: '#475569', padding: '2px 6px', borderRadius: '4px' }}>
                                    Universal
                                  </span>
                                )}
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>{b.total_coupons}</td>
                              <td style={{ padding: '8px 12px', textAlign: 'center', color: '#4f46e5' }}>{b.used_coupons}</td>
                              <td style={{ padding: '8px 12px', textAlign: 'center', fontWeight: 700, color: '#16a34a' }}>{b.remaining_coupons}</td>
                              <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                {(!b.price_paid || parseFloat(b.price_paid) === 0) ? (
                                  <span style={{ fontSize: '11px', color: '#166534', fontWeight: 600 }}>🎟️ ₹0 (Pre-App)</span>
                                ) : (
                                  `₹${b.price_paid}`
                                )}
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                                <span style={{
                                  padding: '1px 6px',
                                  borderRadius: '8px',
                                  fontSize: '10px',
                                  fontWeight: 600,
                                  background: b.status === 'ACTIVE' ? '#dcfce7' : '#fee2e2',
                                  color: b.status === 'ACTIVE' ? '#166534' : '#991b1b'
                                }}>
                                  {b.status}
                                </span>
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                                <button
                                  onClick={() => handleOpenEditModal(b)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: '#2563eb',
                                    cursor: 'pointer',
                                    padding: '2px 4px'
                                  }}
                                  title="Edit Book"
                                >
                                  <Edit size={14} />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Transaction History Log */}
                  <div>
                    <h4 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '8px' }}>
                      Recent Usage & Deductions (Last 50 entries)
                    </h4>
                    <div style={{ border: '1px solid var(--border-color)', borderRadius: '8px', overflow: 'hidden', maxHeight: '220px', overflowY: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                        <thead>
                          <tr style={{ background: 'var(--bg-app)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Date</th>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Type</th>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Description</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center' }}>Change</th>
                            <th style={{ padding: '8px 12px', textAlign: 'right' }}>Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(customerHistory.transactions || []).map((tx) => (
                            <tr key={tx.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                              <td style={{ padding: '8px 12px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{tx.transaction_date}</td>
                              <td style={{ padding: '8px 12px' }}>
                                <span
                                  style={{
                                    padding: '2px 6px',
                                    borderRadius: '4px',
                                    fontSize: '10px',
                                    fontWeight: 600,
                                    background:
                                      tx.transaction_type === 'BOOK_PURCHASE'
                                        ? '#dcfce7'
                                        : tx.transaction_type === 'DELIVERY_USAGE'
                                        ? '#fee2e2'
                                        : '#e0e7ff',
                                    color:
                                      tx.transaction_type === 'BOOK_PURCHASE'
                                        ? '#166534'
                                        : tx.transaction_type === 'DELIVERY_USAGE'
                                        ? '#991b1b'
                                        : '#3730a3'
                                  }}
                                >
                                  {tx.transaction_type}
                                </span>
                              </td>
                              <td style={{ padding: '8px 12px', color: 'var(--text-secondary)' }}>{tx.notes}</td>
                              <td
                                style={{
                                  padding: '8px 12px',
                                  textAlign: 'center',
                                  fontWeight: 700,
                                  color: tx.change_amount > 0 ? '#16a34a' : '#dc2626'
                                }}
                              >
                                {tx.change_amount > 0 ? `+${tx.change_amount}` : tx.change_amount}
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 600 }}>{tx.balance_after}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div style={{ padding: '16px 24px', borderTop: '1px solid var(--border-color)', display: 'flex', justifyContent: 'flex-end' }}>
              <button onClick={() => setShowHistoryModal(false)} className="btn btn-outline">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 4: Manual Adjustment */}
      {/* ========================================================================= */}
      {showAdjustModal && (
        <div
          className="coupon-modal-backdrop"
          onClick={() => setShowAdjustModal(false)}
        >
          <div
            className="coupon-modal-content"
            style={{ width: '100%', maxWidth: '460px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '18px 20px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f8fafc', backgroundColor: '#f8fafc' }}>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>
                Manual Coupon Adjustment
              </h3>
              <button onClick={() => setShowAdjustModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAdjustSubmit} className="coupon-modal-form" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Customer
                  </label>
                  <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                    {selectedCustomer?.customerName || selectedCustomer?.name}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                    Current Remaining Balance: <strong>{selectedCustomer?.remainingCoupons || selectedCustomer?.coupon_balance || 0} coupons</strong>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Adjustment Amount (+ to add, - to subtract) *
                  </label>
                  <input
                    type="number"
                    className="form-control"
                    value={adjustForm.change_amount}
                    onChange={(e) => setAdjustForm({ ...adjustForm, change_amount: parseInt(e.target.value, 10) || 0 })}
                    required
                    style={{ width: '100%', borderRadius: '8px' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Reason for Adjustment *
                  </label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. Lost coupon replacement, physical count correction"
                    value={adjustForm.reason}
                    onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })}
                    required
                    style={{ width: '100%', borderRadius: '8px' }}
                  />
                </div>
              </div>

              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" onClick={() => setShowAdjustModal(false)} className="btn btn-outline">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="btn btn-primary">
                  {saving ? 'Saving...' : 'Apply Adjustment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
