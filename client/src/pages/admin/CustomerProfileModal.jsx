import React, { useState, useEffect, useMemo } from 'react';
import { api } from '../../api/client';
import Modal from '../../components/common/Modal';
import EmptyState from '../../components/common/EmptyState';
import BillInvoiceModal from './BillInvoiceModal';
import ProductPacketImage from '../../components/ProductPacketImage';
import CustomerSubscriptionsManager from '../../components/subscription/CustomerSubscriptionsManager';
import MonthlyBillGeneratePage from './MonthlyBillGeneratePage';
import {
  User,
  Phone,
  MapPin,
  Truck,
  PlusCircle,
  Calendar,
  CreditCard,
  Receipt,
  FileText,
  Clock,
  Trash2,
  Edit2,
  RotateCcw,
  Eye,
  RefreshCw,
  AlertCircle,
  CheckCircle,
  CheckCircle2,
  Minus,
  Plus,
  Play,
  Pause,
  Sliders,
  Ticket,
  Info,
  Zap,
  Power,
  Smartphone,
  Copy,
  Shield
} from 'lucide-react';
import { getLocalDateString } from '../../utils/dateUtils';

export default function CustomerProfileModal({
  customerId,
  isOpen,
  onClose,
  onRefreshList,
  initialTab = 'overview',
  onEditCustomer
}) {
  const formatMoney = (val) => {
    const n = Number(val);
    return isNaN(n) ? '0.00' : n.toFixed(2);
  };

  const [profile, setProfile] = useState(null);
  const [activeTab, setActiveTab] = useState(initialTab || 'overview'); // 'overview' | 'subscriptions' | 'coupons' | 'deliveries' | 'bills' | 'payments' | 'ledger'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [portalTokenOverride, setPortalTokenOverride] = useState('');
  const [portalLinkBusy, setPortalLinkBusy] = useState(false);
  const [portalCopyMsg, setPortalCopyMsg] = useState('');
  const [showArchivedBooks, setShowArchivedBooks] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab || 'overview');
      setPortalTokenOverride('');
      setPortalCopyMsg('');
    }
  }, [isOpen, initialTab]);

  const activePortalToken = portalTokenOverride || profile?.customer?.portal_token || '';
  const activePortalUrl = activePortalToken
    ? `${window.location.origin}/#orders?t=${encodeURIComponent(activePortalToken)}`
    : '';

  const handleCopyPortalLink = async () => {
    try {
      let url = activePortalUrl;
      if (!url) {
        setPortalLinkBusy(true);
        const res = await api.get(`/customers/${customerId}/portal-link`);
        if (res?.portal_token) {
          setPortalTokenOverride(res.portal_token);
          url = `${window.location.origin}/#orders?t=${encodeURIComponent(res.portal_token)}`;
        }
      }
      if (url && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        setPortalCopyMsg('Portal link copied!');
        setTimeout(() => setPortalCopyMsg(''), 2500);
      }
    } catch (err) {
      alert('Failed to get portal link: ' + err.message);
    } finally {
      setPortalLinkBusy(false);
    }
  };

  const handleRevokePortalLink = async () => {
    if (!window.confirm('Revoke existing Customer Portal link and generate a fresh one? Older links will stop working immediately.')) {
      return;
    }
    try {
      setPortalLinkBusy(true);
      const res = await api.post(`/customers/${customerId}/portal-link/revoke`, {});
      if (res?.portal_token) {
        setPortalTokenOverride(res.portal_token);
        setPortalCopyMsg('Previous link revoked — new secure link ready.');
        setTimeout(() => setPortalCopyMsg(''), 3500);
      }
    } catch (err) {
      alert('Failed to revoke link: ' + err.message);
    } finally {
      setPortalLinkBusy(false);
    }
  };

  // Default start date to 1st of current month
  const todayStr = getLocalDateString();
  const currentMonthFirstDay = `${todayStr.slice(0, 7)}-01`;

  // Subscription modal state
  const [showAddSub, setShowAddSub] = useState(false);
  const [editingSubId, setEditingSubId] = useState(null);
  const [products, setProducts] = useState([]);
  const [subItems, setSubItems] = useState([{ product_id: '', quantity: 1 }]);
  const [subForm, setSubForm] = useState({
    product_id: '',
    quantity: 1,
    frequency: 'DAILY',
    start_date: currentMonthFirstDay,
    end_date: ''
  });
  const [subError, setSubError] = useState('');
  const [subLoading, setSubLoading] = useState(false);

  // Bill management in profile
  const [selectedBillId, setSelectedBillId] = useState(null);
  const [billLoading, setBillLoading] = useState(false);
  const billGeneratingLockRef = React.useRef(false);
  const [billSuccessMsg, setBillSuccessMsg] = useState('');
  const [showBillGeneratorModal, setShowBillGeneratorModal] = useState(false);
  const currentMonthStr = todayStr.slice(0, 7);
  const [billingMonth, setBillingMonth] = useState(currentMonthStr);

  const monthOptions = React.useMemo(() => {
    const list = [];
    const today = new Date();
    for (let offset = -2; offset <= 2; offset++) {
      const d = new Date(today.getFullYear(), today.getMonth() + offset, 1);
      const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
      list.push({ value: val, label: `${label} (${val})` });
    }
    return list;
  }, []);

  // Auto-detect billing month if customer has active subscriptions in an upcoming month
  useEffect(() => {
    if (profile?.subscriptions && profile.subscriptions.length > 0) {
      const activeSubs = profile.subscriptions.filter(s => s.is_active === 1 || s.is_active === true);
      const hasCurrentSub = activeSubs.some(s => s.start_date <= `${currentMonthStr}-31` && (!s.end_date || s.end_date >= `${currentMonthStr}-01`));
      if (!hasCurrentSub && activeSubs.length > 0) {
        const nextSub = activeSubs.find(s => s.start_date && s.start_date.slice(0, 7) > currentMonthStr);
        if (nextSub && nextSub.start_date) {
          setBillingMonth(nextSub.start_date.slice(0, 7));
        }
      }
    }
  }, [profile, currentMonthStr]);

  // Coupon Book Management in Profile
  const [showIssueBook, setShowIssueBook] = useState(false);
  const [couponForm, setCouponForm] = useState({
    book_number: '',
    total_coupons: 30,
    price_paid: '',
    payment_method: 'CASH',
    issue_date: getLocalDateString(),
    notes: '',
    is_leftover: false
  });
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState('');

  const handleIssueBook = async (e) => {
    e.preventDefault();
    try {
      setCouponLoading(true);
      setCouponError('');
      await api.post('/coupons/issue', {
        customer_id: customerId,
        book_number: couponForm.book_number.trim() || undefined,
        total_coupons: parseInt(couponForm.total_coupons, 10),
        price_paid: couponForm.is_leftover ? 0 : parseFloat(couponForm.price_paid || 0),
        payment_method: couponForm.is_leftover ? 'PRE_APP_PHYSICAL' : couponForm.payment_method,
        issue_date: couponForm.issue_date,
        notes: couponForm.notes,
        is_leftover: couponForm.is_leftover
      });
      setShowIssueBook(false);
      setCouponForm({
        book_number: '',
        total_coupons: 30,
        price_paid: '',
        payment_method: 'CASH',
        issue_date: getLocalDateString(),
        notes: '',
        is_leftover: false
      });
      await fetchCustomerProfile();
      onRefreshList?.();
    } catch (err) {
      setCouponError(err.message || 'Failed to issue coupon book');
    } finally {
      setCouponLoading(false);
    }
  };

  // Weekly Billing States in Customer Profile
  const [showWeeklyModal, setShowWeeklyModal] = useState(false);
  const [weeklyDates, setWeeklyDates] = useState(() => {
    const today = new Date();
    const day = today.getDay(); // 0 is Sun, 1 is Mon
    const diffToMonday = (day + 6) % 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);

    return {
      startDate: monday.toISOString().slice(0, 10),
      endDate: sunday.toISOString().slice(0, 10),
      forceRegenerate: true
    };
  });
  const [weeklyBasis, setWeeklyBasis] = useState('DELIVERIES'); // 'DELIVERIES' or 'SUBSCRIPTION'
  const [weeklyGenerating, setWeeklyGenerating] = useState(false);

  const setWeeklyPreset = (type) => {
    const today = new Date();
    const day = today.getDay(); // 0 is Sun, 1 is Mon
    const diffToMonday = (day + 6) % 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - diffToMonday);

    if (type === 'this_week') {
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      setWeeklyDates(prev => ({
        ...prev,
        startDate: monday.toISOString().slice(0, 10),
        endDate: sunday.toISOString().slice(0, 10)
      }));
    } else if (type === 'last_week') {
      const prevMon = new Date(monday);
      prevMon.setDate(monday.getDate() - 7);
      const prevSun = new Date(prevMon);
      prevSun.setDate(prevMon.getDate() + 6);
      setWeeklyDates(prev => ({
        ...prev,
        startDate: prevMon.toISOString().slice(0, 10),
        endDate: prevSun.toISOString().slice(0, 10)
      }));
    } else if (type === 'two_weeks_ago') {
      const twoMon = new Date(monday);
      twoMon.setDate(monday.getDate() - 14);
      const twoSun = new Date(twoMon);
      twoSun.setDate(twoMon.getDate() + 6);
      setWeeklyDates(prev => ({
        ...prev,
        startDate: twoMon.toISOString().slice(0, 10),
        endDate: twoSun.toISOString().slice(0, 10)
      }));
    } else if (type === 'next_7_days') {
      const nextEnd = new Date(today);
      nextEnd.setDate(today.getDate() + 6);
      setWeeklyDates(prev => ({
        ...prev,
        startDate: today.toISOString().slice(0, 10),
        endDate: nextEnd.toISOString().slice(0, 10)
      }));
    }
  };

  // Preview stats for the selected period
  const periodDeliveryStats = useMemo(() => {
    if (!profile?.deliveries || !weeklyDates.startDate || !weeklyDates.endDate) return null;
    const start = weeklyDates.startDate;
    const end = weeklyDates.endDate;
    const matching = profile.deliveries.filter(d =>
      d.delivery_date >= start && d.delivery_date <= end && (d.status === 'DELIVERED' || Number(d.delivered_quantity) > 0)
    );
    const totalQty = matching.reduce((sum, d) => sum + (parseFloat(d.delivered_quantity) || 0), 0);
    const totalAmount = matching.reduce((sum, d) => sum + (parseFloat(d.total_price) || 0), 0);
    const uniqueDays = new Set(matching.map(d => d.delivery_date)).size;
    return {
      daysCount: uniqueDays,
      totalPkts: totalQty,
      estimatedTotal: totalAmount
    };
  }, [profile?.deliveries, weeklyDates.startDate, weeklyDates.endDate]);

  const [mergingBills, setMergingBills] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const handleToggleCustomerStatus = async () => {
    if (!profile?.customer) return;
    const cust = profile.customer;
    const isInactive = (cust.status || 'ACTIVE') === 'INACTIVE';
    const nextStatus = isInactive ? 'ACTIVE' : 'INACTIVE';
    const confirmMsg = isInactive
      ? `Activate "${cust.name}"?\n\nThey will return to ACTIVE status and resume daily deliveries.`
      : `Mark "${cust.name}" as INACTIVE?\n\nDaily deliveries and automatic monthly billing will stop, while keeping all past bills, payments, and history intact.`;
    if (!window.confirm(confirmMsg)) return;

    try {
      setTogglingStatus(true);
      await api.put(`/customers/${cust.id}`, { status: nextStatus });
      await fetchCustomerProfile();
      onRefreshList?.();
    } catch (err) {
      alert(err.message || 'Failed to update customer status');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleMergePendingBills = async () => {
    const pendingBills = (profile?.bills || []).filter(b => b.status === 'PENDING' || b.status === 'PARTIALLY_PAID');
    if (pendingBills.length < 2) {
      alert('At least two pending bills are required to merge into a single invoice.');
      return;
    }
    const totalPending = pendingBills.reduce((sum, b) => sum + (parseFloat(b.net_payable) || 0), 0);
    const billNums = pendingBills.map(b => b.bill_number).join(', ');
    if (!window.confirm(`Merge ${pendingBills.length} pending bills (${billNums}) into ONE single consolidated invoice of ₹${totalPending.toFixed(2)}?\n\nThis will combine all item lines and replace separate pending invoices with 1 unified invoice.`)) {
      return;
    }

    try {
      setMergingBills(true);
      const res = await api.post('/bills/merge-pending', {
        customerId,
        billIds: pendingBills.map(b => b.id)
      });
      alert(res.message || 'Bills successfully merged into a single invoice!');
      await fetchCustomerProfile();
      onRefreshList?.();
      const merged = res.mergedBill || res.bill;
      if (merged?.id) {
        setSelectedBillId(merged.id);
      }
    } catch (err) {
      alert(err.message || 'Failed to merge pending bills');
    } finally {
      setMergingBills(false);
    }
  };

  const handleGenerateWeeklyBill = async (e) => {
    if (e) e.preventDefault();
    if (!weeklyDates.startDate || !weeklyDates.endDate) {
      alert('Please select both start date and end date');
      return;
    }
    try {
      setWeeklyGenerating(true);
      const res = await api.post('/bills/generate-weekly', {
        customerId: customerId,
        customer_id: customerId,
        startDate: weeklyDates.startDate,
        endDate: weeklyDates.endDate,
        billingBasis: weeklyBasis,
        forceRegenerate: weeklyDates.forceRegenerate
      });
      alert(res.message || 'Weekly bill generated successfully!');
      setShowWeeklyModal(false);
      await fetchCustomerProfile();
      onRefreshList?.();
      if (res.bill?.id) {
        setSelectedBillId(res.bill.id);
      }
    } catch (err) {
      alert(err.message || 'Failed to generate weekly bill');
    } finally {
      setWeeklyGenerating(false);
    }
  };

  const fetchCustomerProfile = async () => {
    if (!customerId) return;
    try {
      setLoading(true);
      setError('');
      const data = await api.get(`/customers/${customerId}`);
      setProfile(data);
    } catch (err) {
      setError(err.message || 'Unable to load customer profile.');
    } finally {
      setLoading(false);
    }
  };

  const fetchProducts = async () => {
    try {
      const res = await api.get('/products');
      setProducts(res);
      if (res.length > 0) {
        if (!subForm.product_id) {
          setSubForm((prev) => ({ ...prev, product_id: res[0].id }));
        }
        setSubItems((prev) => prev.map(item => ({
          ...item,
          product_id: item.product_id || res[0].id
        })));
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (isOpen && customerId) {
      fetchCustomerProfile();
      fetchProducts();
    }
  }, [isOpen, customerId]);

  const handleOpenAddSub = () => {
    setEditingSubId(null);
    const defaultPid = products.length > 0 ? products[0].id : '';
    setSubItems([{ product_id: defaultPid, quantity: 1 }]);
    setSubForm({
      product_id: defaultPid,
      quantity: 1,
      frequency: 'DAILY',
      start_date: currentMonthFirstDay,
      end_date: ''
    });
    setSubError('');
    setShowAddSub(true);
  };

  const handleAddSubItem = () => {
    const defaultPid = products.length > 0 ? products[0].id : '';
    setSubItems([...subItems, { product_id: defaultPid, quantity: 1 }]);
  };

  const handleRemoveSubItem = (index) => {
    if (subItems.length <= 1) return;
    setSubItems(subItems.filter((_, i) => i !== index));
  };

  const handleSubItemChange = (index, field, value) => {
    const updated = [...subItems];
    updated[index] = { ...updated[index], [field]: value };
    setSubItems(updated);
  };

  const handleOpenEditSub = (sub) => {
    setEditingSubId(sub.id);
    setSubForm({
      product_id: sub.product_id,
      quantity: sub.quantity,
      frequency: sub.frequency || 'DAILY',
      start_date: sub.start_date || currentMonthFirstDay,
      end_date: sub.end_date || '',
      is_active: sub.is_active !== undefined ? sub.is_active : 1,
      product_name: sub.product_name,
      variant_label: sub.variant_label,
      selling_price: sub.selling_price,
      category: sub.category,
      image_url: sub.image_url
    });
    setSubError('');
    setShowAddSub(true);
  };

  const handleTogglePauseSubscription = async (sub) => {
    try {
      setSubLoading(true);
      await api.put(`/customers/${customerId}/subscriptions/${sub.id}`, {
        is_active: (sub.is_active === 1 || sub.is_active === true) ? 0 : 1
      });
      await fetchCustomerProfile();
      onRefreshList?.();
    } catch (err) {
      alert(err.message || 'Failed to update subscription status');
    } finally {
      setSubLoading(false);
    }
  };

  const handleSaveSubscription = async (e) => {
    e.preventDefault();
    try {
      setSubLoading(true);
      setSubError('');
      if (editingSubId) {
        await api.put(`/customers/${customerId}/subscriptions/${editingSubId}`, {
          product_id: subForm.product_id,
          quantity: parseInt(subForm.quantity) || 1,
          frequency: subForm.frequency || 'DAILY',
          start_date: subForm.start_date,
          end_date: subForm.end_date || null,
          is_active: subForm.is_active !== undefined ? subForm.is_active : 1
        });
      } else {
        const payload = subItems.length > 1
          ? {
            items: subItems.map(it => ({
              product_id: it.product_id,
              quantity: parseInt(it.quantity) || 1,
              start_date: subForm.start_date,
              frequency: 'DAILY'
            }))
          }
          : {
            product_id: subItems[0]?.product_id || subForm.product_id,
            quantity: parseInt(subItems[0]?.quantity || subForm.quantity) || 1,
            frequency: 'DAILY',
            start_date: subForm.start_date
          };
        await api.post(`/customers/${customerId}/subscriptions`, payload);
      }
      setShowAddSub(false);
      setEditingSubId(null);
      await fetchCustomerProfile();
      onRefreshList?.();
    } catch (err) {
      setSubError(err.message || 'Failed to save subscription');
    } finally {
      setSubLoading(false);
    }
  };

  const handleDeleteSubscription = async (subId) => {
    if (!window.confirm('Are you sure you want to remove this subscription? Past deliveries will remain intact.')) return;
    try {
      await api.delete(`/customers/${customerId}/subscriptions/${subId}`);
      await fetchCustomerProfile();
      onRefreshList?.();
    } catch (err) {
      alert(err.message || 'Failed to remove subscription');
    }
  };

  const handleGenerateOrRecalculateBill = async (targetMonth = null, basis = 'AUTO') => {
    if (billLoading || billGeneratingLockRef.current) return;
    billGeneratingLockRef.current = true;
    let monthToUse = targetMonth || billingMonth || currentMonthStr;

    let effBasis = basis;
    if (effBasis === 'AUTO' && customer.billing_type === 'PREPAID') {
      effBasis = 'SUBSCRIPTION';
    }

    // Intelligent check: if generating advance subscription bill for PREPAID customer,
    // and customer has an active subscription in an upcoming month (e.g. next month) but none in monthToUse:
    if (effBasis === 'SUBSCRIPTION' || customer.billing_type === 'PREPAID') {
      const activeSubs = (profile?.subscriptions || []).filter(s => s.is_active === 1 || s.is_active === true);
      const hasInMonth = activeSubs.some(s => s.start_date <= `${monthToUse}-31` && (!s.end_date || s.end_date >= `${monthToUse}-01`));
      if (!hasInMonth && activeSubs.length > 0) {
        const altSub = activeSubs.find(s => s.start_date);
        if (altSub && altSub.start_date) {
          monthToUse = altSub.start_date.slice(0, 7);
          setBillingMonth(monthToUse);
        }
      }
    }

    try {
      setBillLoading(true);
      setBillSuccessMsg('');
      const res = await api.post('/bills/generate-single', {
        customer_id: customerId,
        month: monthToUse,
        billingBasis: effBasis,
        forceRegenerate: true
      });
      const basisDesc = effBasis === 'DELIVERIES' ? 'for delivered milk' : (effBasis === 'SUBSCRIPTION' ? 'as full month advance' : '');
      setBillSuccessMsg(`Bill #${res.bill_number || res.id} calculated successfully ${basisDesc} for ${monthToUse}!`);
      await fetchCustomerProfile();
      onRefreshList?.();
      setTimeout(() => setBillSuccessMsg(''), 4000);
      if (res.id) {
        setSelectedBillId(res.id); // Open downloadable invoice immediately
      }
    } catch (err) {
      alert(err.message || 'Failed to generate/recalculate bill');
    } finally {
      setBillLoading(false);
      billGeneratingLockRef.current = false;
    }
  };

  const handleRecalculateSpecificBill = async (billId, basis = 'AUTO') => {
    if (billLoading || billGeneratingLockRef.current) return;
    billGeneratingLockRef.current = true;
    try {
      setBillLoading(true);
      const res = await api.post(`/bills/${billId}/regenerate`, { billingBasis: basis });
      alert(res.message || 'Bill recalculated successfully!');
      await fetchCustomerProfile();
      onRefreshList?.();
    } catch (err) {
      alert(err.message || 'Failed to recalculate bill');
    } finally {
      setBillLoading(false);
      billGeneratingLockRef.current = false;
    }
  };

  if (!isOpen) return null;

  const customer = profile?.customer || {};

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={customer.name ? `${customer.name} - Customer Profile` : 'Customer Profile'}
      maxWidth="100vw"
      backdropClassName="customer-profile-modal-backdrop"
      dialogClassName="customer-profile-modal-dialog"
    >
      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center' }}>Loading customer details...</div>
      ) : error ? (
        <div style={{ color: 'var(--accent-red)', padding: '20px' }}>{error}</div>
      ) : (
        <div>
          {/* Header Card with Quick Details */}
          <div style={{
            background: '#f8fafc',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-md)',
            padding: '16px',
            marginBottom: '20px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '12px'
          }}>
            <div>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-muted)' }}>CATEGORY, BILLING & STATUS</div>
              <div style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                <span
                  className="badge"
                  style={
                    (customer.status || 'ACTIVE') === 'INACTIVE'
                      ? { background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', fontWeight: '800' }
                      : { background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', fontWeight: '800' }
                  }
                >
                  {(customer.status || 'ACTIVE') === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'}
                </span>
                <span className={`badge ${customer.customer_category === 'HOUSE' ? 'badge-info' : 'badge-indigo'}`}>
                  {customer.customer_category === 'HOUSE' ? 'House' : 'Bulk / Hotel'}
                </span>
                {customer.billing_type === 'COUPON' ? (
                  <span className="badge" style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Ticket size={11} /> Coupon
                  </span>
                ) : customer.billing_type === 'WEEKLY' ? (
                  <span className="badge" style={{ background: '#e0e7ff', color: '#3730a3', border: '1px solid #c7d2fe' }}>
                    Weekly (Actual)
                  </span>
                ) : customer.billing_type === 'DAILY' ? (
                  <span className="badge" style={{ background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0' }}>
                    Daily Payment
                  </span>
                ) : (
                  <span className={`badge ${customer.billing_type === 'PREPAID' ? 'badge-success' : 'badge-warning'}`}>
                    {customer.billing_type === 'PREPAID' ? 'Prepaid (Advance)' : 'Postpaid'}
                  </span>
                )}
                {customer.delivery_charge_type === 'CUSTOM' && (
                  <span className="badge" style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', fontWeight: '800' }}>
                    🏷️ Special Del Rate
                  </span>
                )}
              </div>
            </div>

            <div>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-muted)' }}>CONTACT & ROUTE</div>
              <div style={{ fontSize: '0.875rem', fontWeight: '600', color: 'var(--text-primary)', marginTop: '4px' }}>
                {customer.phone}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Route: {customer.route || 'Not assigned'}</div>
            </div>

            <div>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#166534' }}>ADVANCE PAID</div>
              <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#16a34a', marginTop: '2px' }}>
                ₹{formatMoney(customer.advance_balance)}
              </div>
            </div>

            <div>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#0369a1' }}>DELIVERED MILK (THIS MONTH)</div>
              <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#0284c7', marginTop: '2px' }}>
                ₹{formatMoney(customer.delivered_milk_price)}
              </div>
              <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>
                {customer.delivered_days_count || 0} days ({customer.delivered_items_count || 0} packets)
              </div>
            </div>

            <div>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-muted)' }}>PENDING / NET BALANCE</div>
              {customer.billing_type === 'PREPAID' ? (
                <div>
                  <div style={{ fontSize: '1.25rem', fontWeight: '800', color: (Number(customer.advance_balance || 0) - Number(customer.delivered_milk_price || 0)) < 0 ? '#dc2626' : '#16a34a', marginTop: '2px' }}>
                    {(Number(customer.advance_balance || 0) - Number(customer.delivered_milk_price || 0)) < 0
                      ? `₹${formatMoney(Math.abs(Number(customer.advance_balance || 0) - Number(customer.delivered_milk_price || 0)))}`
                      : '₹0.00'}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: (Number(customer.advance_balance || 0) - Number(customer.delivered_milk_price || 0)) < 0 ? '#b91c1c' : '#15803d', fontWeight: '700', marginTop: '2px' }}>
                    {(Number(customer.advance_balance || 0) - Number(customer.delivered_milk_price || 0)) < 0
                      ? 'Advance Exhausted'
                      : `Rem. Adv: ₹${formatMoney(Number(customer.advance_balance || 0) - Number(customer.delivered_milk_price || 0))}`}
                  </div>
                </div>
              ) : customer.billing_type === 'COUPON' ? (
                <div>
                  <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#16a34a', marginTop: '2px' }}>
                    ₹0.00
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#d97706', fontWeight: '700', marginTop: '2px' }}>
                    Coupons Used
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ fontSize: '1.25rem', fontWeight: '800', color: (Number(customer.pending_balance) > 0 || Number(customer.delivered_milk_price) > 0) ? '#dc2626' : 'var(--text-primary)', marginTop: '2px' }}>
                    ₹{formatMoney(Number(customer.pending_balance) > 0 ? customer.pending_balance : customer.delivered_milk_price)}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>
                    Unbilled / Monthly Due
                  </div>
                </div>
              )}
            </div>

            {(customer.billing_type === 'COUPON' || (customer.coupon_balance !== undefined && customer.coupon_balance > 0)) && (
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#92400e' }}>COUPONS REMAINING</div>
                <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#d97706', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <Ticket size={18} /> {customer.coupon_balance || 0}
                  </span>
                  {customer.coupon_breakdown?.by_category && (
                    <span style={{ fontSize: '0.80rem', fontWeight: '700', color: '#475569' }}>
                      (🥛 Milk: {customer.coupon_breakdown.by_category.Milk || 0} • 🥣 Curd: {customer.coupon_breakdown.by_category.Curd || 0})
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Quick Action Bar */}
          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            marginBottom: '16px',
            padding: '10px 14px',
            background: '#f1f5f9',
            borderRadius: 'var(--radius-md)',
            alignItems: 'center'
          }}>
            {customer.billing_type === 'WEEKLY' && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('bills');
                  setShowWeeklyModal(true);
                }}
                className="btn btn-primary btn-sm"
                style={{
                  fontSize: '0.8rem',
                  fontWeight: '800',
                  background: 'linear-gradient(135deg, #4f46e5, #6366f1)',
                  borderColor: '#4338ca',
                  color: '#ffffff',
                  boxShadow: '0 2px 4px rgba(79, 70, 229, 0.25)'
                }}
                title="Generate weekly bill for this customer"
              >
                <Receipt size={14} /> 🗓️ Generate Weekly Bill
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowBillGeneratorModal(true)}
              className="btn btn-primary btn-sm"
              style={{
                fontSize: '0.8rem',
                fontWeight: '800',
                background: 'linear-gradient(135deg, #1e40af, #2563eb)',
                borderColor: '#1d4ed8',
                color: '#ffffff',
                boxShadow: '0 2px 4px rgba(37, 99, 235, 0.25)'
              }}
              title="Open monthly delivery calendar bill generator with day-of-week selection, combined delivery charges, and WhatsApp sharing"
            >
              <Receipt size={14} /> 🧾 Generate Monthly Bill (Calendar)
            </button>

            {customer.billing_type === 'PREPAID' && (
              <button
                type="button"
                onClick={() => handleGenerateOrRecalculateBill(billingMonth, 'SUBSCRIPTION')}
                disabled={billLoading}
                className="btn btn-sm"
                style={{
                  fontSize: '0.8rem',
                  fontWeight: '800',
                  background: 'linear-gradient(135deg, #059669, #10b981)',
                  borderColor: '#059669',
                  color: '#ffffff',
                  boxShadow: '0 2px 4px rgba(16, 185, 129, 0.25)'
                }}
                title="Calculate full month advance bill including past delivered days and advance scheduled deliveries"
              >
                <Calendar size={14} /> 📅 Full Month Advance Bill
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('subscriptions')}
              className={`btn btn-sm ${activeTab === 'subscriptions' ? 'btn-primary' : 'btn-outline'}`}
              style={{ fontSize: '0.8rem', fontWeight: '700' }}
            >
              <Calendar size={14} /> View Subscription ({profile.subscriptions?.length || 0})
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('subscriptions');
                handleOpenAddSub();
              }}
              className="btn btn-secondary btn-sm"
              style={{ fontSize: '0.8rem', fontWeight: '700', color: '#166534', borderColor: '#bbf7d0', background: '#dcfce7' }}
            >
              <PlusCircle size={14} /> Modify / Add Subscription
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('coupons');
                setShowIssueBook(true);
              }}
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.8rem', fontWeight: '700', color: '#92400e', borderColor: '#fde68a', background: '#fef3c7' }}
            >
              <Ticket size={14} /> Issue Coupon Book
            </button>

            <button
              type="button"
              onClick={handleToggleCustomerStatus}
              disabled={togglingStatus}
              className="btn btn-outline btn-sm"
              style={{
                fontSize: '0.8rem',
                fontWeight: '700',
                marginLeft: onEditCustomer ? 'auto' : undefined,
                color: (customer.status || 'ACTIVE') === 'INACTIVE' ? '#15803d' : '#b45309',
                borderColor: (customer.status || 'ACTIVE') === 'INACTIVE' ? '#86efac' : '#fde68a',
                background: (customer.status || 'ACTIVE') === 'INACTIVE' ? '#f0fdf4' : '#fffbeb'
              }}
            >
              <Power size={14} /> {(customer.status || 'ACTIVE') === 'INACTIVE' ? 'Activate Customer' : 'Mark Inactive'}
            </button>

            {onEditCustomer && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEditCustomer(customer);
                }}
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.8rem', fontWeight: '700' }}
              >
                <Edit2 size={14} /> Edit Customer Details
              </button>
            )}
          </div>

          {/* Navigation Tabs */}
          <div style={{ display: 'flex', borderBottom: '1px solid var(--border-color)', gap: '8px', marginBottom: '16px', overflowX: 'auto' }}>
            {[
              { id: 'overview', label: 'Overview', icon: User },
              { id: 'subscriptions', label: `Subscriptions (${profile.subscriptions?.length || 0})`, icon: Calendar },
              { id: 'coupons', label: `Coupons (${profile.coupon_books?.length || 0})`, icon: Ticket },
              { id: 'deliveries', label: `Deliveries (${profile.deliveries?.length || 0})`, icon: Truck },
              { id: 'bills', label: customer.billing_type === 'WEEKLY' ? `Weekly Bills (${profile.bills?.length || 0})` : `Monthly Bills (${profile.bills?.length || 0})`, icon: Receipt },
              { id: 'payments', label: `Payments (${profile.payments?.length || 0})`, icon: CreditCard },
              { id: 'ledger', label: 'Ledger History', icon: FileText }
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    border: 'none',
                    background: 'transparent',
                    borderBottom: isActive ? '2px solid var(--primary)' : '2px solid transparent',
                    color: isActive ? 'var(--primary)' : 'var(--text-secondary)',
                    fontWeight: isActive ? '700' : '500',
                    fontSize: '0.813rem',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  <Icon size={15} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* TAB: OVERVIEW */}
          {activeTab === 'overview' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="card" style={{ padding: '16px', borderColor: '#bae6fd', background: 'rgba(2, 132, 199, 0.04)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                  <h4 style={{ fontSize: '0.9rem', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Smartphone size={15} color="var(--primary)" />
                    Customer Self-Service Portal Link (Tokenized)
                  </h4>
                  {portalCopyMsg && (
                    <span className="badge badge-success" style={{ fontSize: '0.72rem' }}>{portalCopyMsg}</span>
                  )}
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: '0 0 10px 0' }}>
                  Share this secure personal link so the customer can view balances, calendar, pause/resume deliveries, and download invoices without logging in or exposing customer IDs.
                </p>
                {activePortalUrl && (
                  <div style={{
                    fontSize: '0.74rem',
                    fontFamily: 'monospace',
                    padding: '6px 10px',
                    borderRadius: '6px',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border-color)',
                    marginBottom: '10px',
                    wordBreak: 'break-all',
                    color: 'var(--text-secondary)'
                  }}>
                    {activePortalUrl}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={portalLinkBusy}
                    onClick={handleCopyPortalLink}
                  >
                    <Copy size={13} />
                    {activePortalUrl ? 'Copy Secure Portal Link' : 'Generate & Copy Link'}
                  </button>
                  {activePortalUrl && (
                    <a
                      href={activePortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm btn-outline"
                      style={{ textDecoration: 'none' }}
                    >
                      <Eye size={13} />
                      Preview Portal
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    disabled={portalLinkBusy}
                    onClick={handleRevokePortalLink}
                    style={{ color: '#dc2626', borderColor: '#dc2626' }}
                  >
                    <Shield size={13} />
                    Revoke & Regenerate
                  </button>
                </div>
              </div>
              <div className="card" style={{ padding: '16px' }}>
                <h4 style={{ fontSize: '0.9rem', marginBottom: '8px' }}>Delivery Address</h4>
                <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>{customer.address}</p>
              </div>
              <div className="card" style={{ padding: '16px' }}>
                <h4 style={{ fontSize: '0.9rem', marginBottom: '8px' }}>Assigned Delivery Boy</h4>
                <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                  {customer.delivery_boy_name ? `${customer.delivery_boy_name} (${customer.delivery_boy_phone || 'No phone'})` : 'None assigned'}
                </p>
              </div>
              {customer.notes && (
                <div className="card" style={{ padding: '16px' }}>
                  <h4 style={{ fontSize: '0.9rem', marginBottom: '8px' }}>Customer Notes</h4>
                  <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>{customer.notes}</p>
                </div>
              )}
            </div>
          )}

          {/* TAB: SUBSCRIPTIONS */}
          {activeTab === 'subscriptions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <CustomerSubscriptionsManager
                customerId={customerId}
                customerName={customer.name}
                subscriptions={profile.subscriptions || []}
                products={products}
                onOpenMonthlyBill={() => setShowBillGeneratorModal(true)}
                onRefresh={async () => {
                  await fetchCustomerProfile();
                  onRefreshList?.();
                }}
              />

              {profile.subscriptions?.length > 0 && customer.billing_type === 'PREPAID' && (
                <div style={{ marginTop: '8px', padding: '12px 14px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ fontSize: '0.8rem', color: '#166534' }}>
                    <strong>Monthly Bill Sync:</strong> Changed subscription start date to 1st of month? Recalculate bill to apply full month.
                  </div>
                  <button
                    onClick={() => handleGenerateOrRecalculateBill()}
                    className="btn btn-primary btn-sm"
                    disabled={billLoading}
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    <RotateCcw size={14} />
                    {billLoading ? 'Recalculating...' : 'Recalculate Monthly Bill'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB: COUPONS */}
          {activeTab === 'coupons' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Legacy physical coupons banner */}
              {(profile.coupon_books || []).length === 0 && customer.billing_type === 'COUPON' && (
                <div style={{
                  padding: '12px 16px',
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: 'var(--radius-md)',
                  fontSize: '0.82rem',
                  color: '#1e40af',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px'
                }}>
                  <Info size={18} style={{ flexShrink: 0, marginTop: '2px', color: '#2563eb' }} />
                  <div>
                    <strong>Pre-issued Physical Coupons (Active):</strong>
                    <div style={{ margin: '4px 0 0 0', lineHeight: '1.4' }}>
                      This customer has already taken physical coupons offline. Their daily milk requirement will continue to be delivered normally through the website without billing or payment deductions. Payment calculation and digital coupon tracking will begin when their <strong>next coupon book</strong> is issued below.
                    </div>
                  </div>
                </div>
              )}

              {/* Top Overview Cards */}
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: '12px'
              }}>
                <div className="card" style={{ padding: '14px', background: '#fffbeb', border: '1px solid #fde68a' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: '700', color: '#92400e', textTransform: 'uppercase' }}>Active Leftover Coupons</div>
                  <div style={{ fontSize: (profile.coupon_books || []).length === 0 && !customer.coupon_balance ? '1.1rem' : '1.6rem', fontWeight: '800', color: '#b45309', marginTop: '4px' }}>
                    {(profile.coupon_books || []).length === 0 && !customer.coupon_balance ? 'Physical Coupons' : (customer.coupon_balance || 0)}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#78350f', marginTop: '2px' }}>
                    {(profile.coupon_books || []).length === 0 && !customer.coupon_balance ? 'Delivered without deduction until next book' : 'Coupons ready for milk packets'}
                  </div>
                </div>

                <div className="card" style={{ padding: '14px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: '700', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Active Books</div>
                  <div style={{ fontSize: '1.6rem', fontWeight: '800', color: 'var(--primary)', marginTop: '4px' }}>
                    {(profile.coupon_books || []).filter(b => b.status === 'ACTIVE').length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>Currently in use</div>
                </div>

                <div className="card" style={{ padding: '14px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: '700', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Total Books Issued</div>
                  <div style={{ fontSize: '1.6rem', fontWeight: '800', color: '#475569', marginTop: '4px' }}>
                    {(profile.coupon_books || []).length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>All-time books given</div>
                </div>
              </div>

              {/* Action Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <h4 style={{ fontSize: '0.92rem', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Ticket size={16} color="#d97706" />
                  Coupon Books Given to Customer
                </h4>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setCouponForm({
                        book_number: `PHYSICAL-${customerId}-${Math.floor(100 + Math.random() * 900)}`,
                        total_coupons: 15,
                        price_paid: '0',
                        payment_method: 'CASH',
                        issue_date: getLocalDateString(),
                        notes: 'Existing physical coupons held prior to app onboarding',
                        is_leftover: true
                      });
                      setShowIssueBook(true);
                    }}
                    className="btn btn-secondary btn-sm"
                    style={{ background: '#0284c7', borderColor: '#0369a1', color: '#fff', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                    title="Record physical coupons customer held prior to creating app (₹0 price, normal delivery deduction)"
                  >
                    <Ticket size={14} /> Record Leftover (₹0)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (showIssueBook && !couponForm.is_leftover) {
                        setShowIssueBook(false);
                      } else {
                        setCouponForm({
                          book_number: '',
                          total_coupons: 30,
                          price_paid: '',
                          payment_method: 'CASH',
                          issue_date: getLocalDateString(),
                          notes: '',
                          is_leftover: false
                        });
                        setShowIssueBook(true);
                      }
                    }}
                    className="btn btn-primary btn-sm"
                    style={{ background: '#d97706', borderColor: '#b45309', fontSize: '0.8rem' }}
                  >
                    <PlusCircle size={14} /> {showIssueBook && !couponForm.is_leftover ? 'Close Form' : 'Issue New Coupon Book'}
                  </button>
                </div>
              </div>

              {/* Issue New Coupon Book Form */}
              {showIssueBook && (
                <div className="card" style={{ padding: '16px', background: couponForm.is_leftover ? '#f0fdf4' : '#fffbeb', border: couponForm.is_leftover ? '1px solid #86efac' : '1px solid #fde68a' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h4 style={{ fontSize: '0.9rem', color: couponForm.is_leftover ? '#14532d' : '#92400e', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Ticket size={16} />
                      {couponForm.is_leftover ? 'Record Leftover Physical Coupons (Held Before App)' : 'Issue New Coupon Book (Advance Payment)'}
                    </h4>

                    {/* Mode Toggle */}
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <button
                        type="button"
                        onClick={() => setCouponForm({ ...couponForm, is_leftover: false, price_paid: '' })}
                        style={{
                          padding: '3px 8px',
                          borderRadius: '4px',
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          border: 'none',
                          cursor: 'pointer',
                          background: !couponForm.is_leftover ? '#d97706' : '#e2e8f0',
                          color: !couponForm.is_leftover ? '#fff' : 'var(--text-muted)'
                        }}
                      >
                        📘 Standard Book
                      </button>
                      <button
                        type="button"
                        onClick={() => setCouponForm({
                          ...couponForm,
                          is_leftover: true,
                          price_paid: '0',
                          book_number: couponForm.book_number || `PHYSICAL-${customerId}-${Math.floor(100 + Math.random() * 900)}`,
                          notes: couponForm.notes || 'Existing physical coupons held prior to app onboarding'
                        })}
                        style={{
                          padding: '3px 8px',
                          borderRadius: '4px',
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          border: 'none',
                          cursor: 'pointer',
                          background: couponForm.is_leftover ? '#0284c7' : '#e2e8f0',
                          color: couponForm.is_leftover ? '#fff' : 'var(--text-muted)'
                        }}
                      >
                        🎟️ Leftover (₹0)
                      </button>
                    </div>
                  </div>

                  {couponError && (
                    <div style={{ padding: '8px 12px', background: '#fee2e2', color: '#991b1b', borderRadius: '6px', fontSize: '0.8rem', marginBottom: '12px' }}>
                      {couponError}
                    </div>
                  )}

                  <form onSubmit={handleIssueBook}>
                    <div className="form-row">
                      <div className="form-group">
                        <label className="form-label">{couponForm.is_leftover ? 'Physical Serial / Book # (Optional)' : 'Book Number / Serial (Optional)'}</label>
                        <input
                          type="text"
                          className="form-input"
                          placeholder={couponForm.is_leftover ? 'e.g. PHYSICAL-001' : 'e.g. BK-2026-001'}
                          value={couponForm.book_number}
                          onChange={(e) => setCouponForm({ ...couponForm, book_number: e.target.value })}
                        />
                      </div>

                      <div className="form-group">
                        <label className="form-label">{couponForm.is_leftover ? 'Number of Remaining Physical Coupons Held *' : 'Total Coupons in Book *'}</label>
                        <input
                          type="number"
                          min="1"
                          required
                          className="form-input"
                          placeholder={couponForm.is_leftover ? 'e.g. 15' : 'e.g. 30 or 60'}
                          value={couponForm.total_coupons}
                          onChange={(e) => setCouponForm({ ...couponForm, total_coupons: e.target.value })}
                        />
                      </div>
                    </div>

                    {/* Quick Presets */}
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Quick Presets:</span>
                      {(couponForm.is_leftover ? [5, 10, 15, 20, 25, 30] : [30, 50, 60, 100]).map((num) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => setCouponForm({ ...couponForm, total_coupons: num })}
                          style={{
                            padding: '2px 8px',
                            borderRadius: '4px',
                            fontSize: '0.72rem',
                            border: '1px solid #cbd5e1',
                            background: parseInt(couponForm.total_coupons, 10) === num ? (couponForm.is_leftover ? '#0284c7' : '#d97706') : '#fff',
                            color: parseInt(couponForm.total_coupons, 10) === num ? '#fff' : 'var(--text-secondary)',
                            cursor: 'pointer'
                          }}
                        >
                          {num} coupons
                        </button>
                      ))}
                    </div>

                    {couponForm.is_leftover ? (
                      <div style={{ padding: '12px', background: '#dcfce7', border: '1px solid #86efac', borderRadius: '8px', fontSize: '0.8rem', color: '#166534', marginBottom: '12px' }}>
                        <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                          <CheckCircle size={15} color="#16a34a" />
                          <span>Price: ₹0.00 (No payment charged)</span>
                        </div>
                        <div style={{ fontSize: '0.74rem', color: '#15803d', lineHeight: '1.4' }}>
                          Already paid offline before app creation. <strong>No payment receipt or customer ledger entry is created</strong>.
                          These {couponForm.total_coupons || 0} coupons will credit directly to active balance and deduct normally on daily milk deliveries until exhausted.
                        </div>
                      </div>
                    ) : (
                      <div className="form-row">
                        <div className="form-group">
                          <label className="form-label">Advance Price Paid (₹)</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input"
                            placeholder="0.00"
                            value={couponForm.price_paid}
                            onChange={(e) => setCouponForm({ ...couponForm, price_paid: e.target.value })}
                          />
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                            Recorded automatically in customer payments & ledger
                          </div>
                        </div>

                        <div className="form-group">
                          <label className="form-label">Payment Method</label>
                          <select
                            className="form-select"
                            value={couponForm.payment_method}
                            onChange={(e) => setCouponForm({ ...couponForm, payment_method: e.target.value })}
                          >
                            <option value="CASH">Cash</option>
                            <option value="UPI">UPI / GPay / PhonePe</option>
                            <option value="BANK_TRANSFER">Bank Transfer</option>
                            <option value="ONLINE">Online</option>
                          </select>
                        </div>

                        <div className="form-group">
                          <label className="form-label">Issue Date *</label>
                          <input
                            type="date"
                            required
                            className="form-input"
                            value={couponForm.issue_date}
                            onChange={(e) => setCouponForm({ ...couponForm, issue_date: e.target.value })}
                          />
                        </div>
                      </div>
                    )}

                    <div className="form-group">
                      <label className="form-label">Notes (Optional)</label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="Any remarks about this coupon book..."
                        value={couponForm.notes}
                        onChange={(e) => setCouponForm({ ...couponForm, notes: e.target.value })}
                      />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                      <button
                        type="button"
                        onClick={() => setShowIssueBook(false)}
                        className="btn btn-outline btn-sm"
                        disabled={couponLoading}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm"
                        style={{
                          background: couponForm.is_leftover ? '#0284c7' : '#d97706',
                          borderColor: couponForm.is_leftover ? '#0369a1' : '#b45309'
                        }}
                        disabled={couponLoading}
                      >
                        {couponLoading
                          ? 'Saving...'
                          : couponForm.is_leftover
                            ? `Record ${couponForm.total_coupons || 0} Leftover Coupons (₹0)`
                            : 'Issue Book & Add Coupons'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* Coupon Books List */}
              {(!profile.coupon_books || profile.coupon_books.length === 0) ? (
                <EmptyState
                  icon={Ticket}
                  title="No coupon books issued yet"
                  description="When customer takes a new coupon book, click 'Issue New Coupon Book' or 'Record Leftover (₹0)' to credit coupons."
                  action={
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setCouponForm({
                            book_number: `PHYSICAL-${customerId}-${Math.floor(100 + Math.random() * 900)}`,
                            total_coupons: 15,
                            price_paid: '0',
                            payment_method: 'CASH',
                            issue_date: getLocalDateString(),
                            notes: 'Existing physical coupons held prior to app onboarding',
                            is_leftover: true
                          });
                          setShowIssueBook(true);
                        }}
                        className="btn btn-secondary btn-sm"
                        style={{ background: '#0284c7', borderColor: '#0369a1', color: '#fff' }}
                      >
                        <Ticket size={14} /> Record Leftover (₹0)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCouponForm({
                            book_number: '',
                            total_coupons: 30,
                            price_paid: '',
                            payment_method: 'CASH',
                            issue_date: getLocalDateString(),
                            notes: '',
                            is_leftover: false
                          });
                          setShowIssueBook(true);
                        }}
                        className="btn btn-primary btn-sm"
                        style={{ background: '#d97706', borderColor: '#b45309' }}
                      >
                        <PlusCircle size={14} /> Issue First Coupon Book
                      </button>
                    </div>
                  }
                />
              ) : (() => {
                const allCustBooks = profile.coupon_books || [];
                const archivedCount = allCustBooks.filter((b) => Boolean(b.is_archived)).length;
                const displayedCustBooks = showArchivedBooks ? allCustBooks : allCustBooks.filter((b) => !b.is_archived);
                return (
                  <>
                    {archivedCount > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', padding: '6px 10px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '0.78rem' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {showArchivedBooks
                            ? `Showing all ${allCustBooks.length} books (including ${archivedCount} archived exhausted book${archivedCount > 1 ? 's' : ''})`
                            : `Hiding ${archivedCount} exhausted book${archivedCount > 1 ? 's' : ''} (>7 days after renewal)`}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowArchivedBooks((v) => !v)}
                          className="btn btn-outline btn-sm"
                          style={{ padding: '3px 9px', fontSize: '0.74rem' }}
                        >
                          {showArchivedBooks ? 'Hide Archived' : `Show Archived (${archivedCount})`}
                        </button>
                      </div>
                    )}
                    <div className="table-container desktop-only">
                      <table className="custom-table">
                        <thead>
                          <tr>
                            <th>Book #</th>
                            <th>Issue Date</th>
                            <th>Total Coupons</th>
                            <th>Used</th>
                            <th>Remaining</th>
                            <th>Price Paid</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {displayedCustBooks.map((b) => (
                            <tr key={b.id}>
                              <td style={{ fontWeight: '700', color: 'var(--primary)' }}>
                                {b.book_number}
                                {b.notes && (
                                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: '400' }}>
                                    {b.notes}
                                  </div>
                                )}
                              </td>
                              <td>{b.issue_date}</td>
                              <td><span style={{ fontWeight: '700' }}>{b.total_coupons}</span></td>
                              <td style={{ color: '#dc2626', fontWeight: '700' }}>{b.used_coupons}</td>
                              <td>
                                <span style={{
                                  fontWeight: '800',
                                  color: b.remaining_coupons > 0 ? '#16a34a' : 'var(--text-muted)',
                                  background: b.remaining_coupons > 0 ? '#f0fdf4' : '#f1f5f9',
                                  padding: '2px 8px',
                                  borderRadius: '6px'
                                }}>
                                  {b.remaining_coupons} left
                                </span>
                              </td>
                              <td style={{ fontWeight: '700' }}>
                                {(!b.price_paid || parseFloat(b.price_paid) === 0) ? (
                                  <span style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '3px',
                                    padding: '2px 6px',
                                    borderRadius: '4px',
                                    fontSize: '0.75rem',
                                    fontWeight: '600',
                                    background: '#ecfdf5',
                                    color: '#047857',
                                    border: '1px solid #a7f3d0'
                                  }}>
                                    🎟️ Pre-App (₹0)
                                  </span>
                                ) : (
                                  `₹${parseFloat(b.price_paid).toFixed(2)}`
                                )}
                              </td>
                              <td>
                                <span className={`badge ${b.status === 'ACTIVE' ? 'badge-success' : 'badge-gray'}`}>
                                  {b.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="mobile-only mobile-card-list">
                      {displayedCustBooks.map((b) => (
                        <div key={b.id} className="mobile-data-card" style={{ padding: '12px' }}>
                          <div className="mobile-card-header">
                            <div>
                              <span style={{ fontWeight: '800', color: 'var(--primary)', fontFamily: 'monospace', fontSize: '0.82rem' }}>{b.book_number}</span>
                              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Issued: {b.issue_date}</div>
                            </div>
                            <span className={`badge ${b.status === 'ACTIVE' ? 'badge-success' : 'badge-gray'}`}>
                              {b.status}
                            </span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px', background: '#f8fafc', borderRadius: '8px', fontSize: '0.8rem', marginTop: '6px' }}>
                            <div>Total: <strong>{b.total_coupons}</strong></div>
                            <div style={{ color: '#dc2626' }}>Used: <strong>{b.used_coupons}</strong></div>
                            <div style={{ color: '#166534' }}>Left: <strong>{b.remaining_coupons}</strong></div>
                            <div>Paid: <strong>{(!b.price_paid || parseFloat(b.price_paid) === 0) ? '₹0 (Pre-App)' : `₹${parseFloat(b.price_paid).toFixed(2)}`}</strong></div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                );
              })()}

              {/* Coupon Usage / Deduction History */}
              {profile.coupon_transactions && profile.coupon_transactions.length > 0 && (
                <div style={{ marginTop: '8px' }}>
                  <h4 style={{ fontSize: '0.88rem', marginBottom: '8px', color: 'var(--text-secondary)' }}>
                    Recent Coupon Transactions & Delivery Deductions
                  </h4>
                  <div className="table-container desktop-only">
                    <table className="custom-table">
                      <thead>
                        <tr>
                          <th>Date / Time</th>
                          <th>Type</th>
                          <th>Coupons</th>
                          <th>Balance After</th>
                          <th>Book #</th>
                          <th>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.coupon_transactions.map((tx) => (
                          <tr key={tx.id}>
                            <td style={{ fontSize: '0.78rem' }}>{(tx.created_at || '').slice(0, 16).replace('T', ' ')}</td>
                            <td>
                              <span className={`badge ${tx.transaction_type === 'ISSUE_BOOK' ? 'badge-success' : tx.transaction_type === 'DELIVERY_DEDUCTION' ? 'badge-warning' : 'badge-info'}`}>
                                {tx.transaction_type.replace('_', ' ')}
                              </span>
                            </td>
                            <td style={{ fontWeight: '800', color: tx.coupons_count > 0 ? '#16a34a' : '#dc2626' }}>
                              {tx.coupons_count > 0 ? `+${tx.coupons_count}` : tx.coupons_count}
                            </td>
                            <td style={{ fontWeight: '700' }}>{tx.balance_after}</td>
                            <td>{tx.book_number || '-'}</td>
                            <td style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{tx.notes || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="mobile-only mobile-card-list">
                    {profile.coupon_transactions.slice(0, 15).map((tx) => (
                      <div key={tx.id} className="mobile-data-card" style={{ padding: '10px' }}>
                        <div className="mobile-card-header">
                          <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                            {(tx.created_at || '').slice(0, 16).replace('T', ' ')}
                          </span>
                          <span style={{ fontWeight: '800', color: tx.coupons_count > 0 ? '#16a34a' : '#dc2626' }}>
                            {tx.coupons_count > 0 ? `+${tx.coupons_count}` : tx.coupons_count}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.78rem', display: 'flex', justifyContent: 'space-between', marginTop: '2px' }}>
                          <span>{tx.transaction_type.replace('_', ' ')}</span>
                          <span>Balance: <strong>{tx.balance_after}</strong></span>
                        </div>
                        {tx.notes && <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>{tx.notes}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: DELIVERIES */}
          {activeTab === 'deliveries' && (
            <div>
              {profile.deliveries?.length === 0 ? (
                <EmptyState title="No delivery records found" description="Deliveries recorded by delivery boy will appear here." />
              ) : (
                <>
                  <div className="table-container desktop-only">
                    <table className="custom-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Product</th>
                          <th>Qty</th>
                          <th>Product Amount</th>
                          <th>Del Charge</th>
                          <th>Total</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.deliveries.map((d) => (
                          <tr key={d.id}>
                            <td style={{ fontWeight: '600' }}>{d.delivery_date}</td>
                            <td>{d.product_name_snapshot} ({d.variant_snapshot})</td>
                            <td>{d.quantity}</td>
                            <td>₹{formatMoney(d.total_product_amount)}</td>
                            <td>₹{formatMoney(d.delivery_charge_snapshot)}</td>
                            <td style={{ fontWeight: '700' }}>₹{formatMoney(d.total_amount)}</td>
                            <td>
                              <span className={`badge ${d.status === 'DELIVERED' ? 'badge-success' : d.status === 'SKIPPED' ? 'badge-warning' : 'badge-info'}`}>
                                {d.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="mobile-only mobile-card-list">
                    {profile.deliveries.map((d) => (
                      <div key={d.id} className="mobile-data-card" style={{ padding: '12px' }}>
                        <div className="mobile-card-header">
                          <span style={{ fontWeight: '700', fontSize: '0.85rem' }}>{d.delivery_date}</span>
                          <span className={`badge ${d.status === 'DELIVERED' ? 'badge-success' : d.status === 'SKIPPED' ? 'badge-warning' : 'badge-info'}`}>
                            {d.status}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.813rem', color: 'var(--text-secondary)' }}>
                          {d.product_name_snapshot} ({d.variant_snapshot}) × {d.quantity} pkt
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--text-muted)', borderTop: '1px dashed #e2e8f0', paddingTop: '6px' }}>
                          <span>Product: ₹{formatMoney(d.total_product_amount)}</span>
                          <span>Del: ₹{formatMoney(d.delivery_charge_snapshot)}</span>
                          <span style={{ fontWeight: '800', color: 'var(--text-primary)' }}>Total: ₹{formatMoney(d.total_amount)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB: BILLS */}
          {activeTab === 'bills' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <h4 style={{ fontSize: '0.9rem', margin: 0 }}>
                    {customer.billing_type === 'WEEKLY' ? 'Weekly Invoices & Bills' : 'Monthly Invoices & Bills'}
                  </h4>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#f8fafc', padding: '3px 8px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: '700' }}>Month:</span>
                    <select
                      value={billingMonth}
                      onChange={(e) => setBillingMonth(e.target.value)}
                      style={{
                        padding: '2px 6px',
                        fontSize: '0.8rem',
                        fontWeight: '700',
                        border: '1px solid #cbd5e1',
                        borderRadius: '4px',
                        background: 'white',
                        cursor: 'pointer',
                        color: '#0054a6'
                      }}
                      title="Target billing month for advance or delivered milk bill"
                    >
                      {monthOptions.map(m => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setShowWeeklyModal(true)}
                    className="btn btn-sm"
                    style={{
                      background: 'linear-gradient(135deg, #4f46e5, #6366f1)',
                      borderColor: '#4338ca',
                      color: '#ffffff',
                      fontWeight: '800',
                      boxShadow: '0 2px 4px rgba(79, 70, 229, 0.25)'
                    }}
                    title="Generate a weekly bill for delivered milk or scheduled days in a specific date range"
                  >
                    <Receipt size={14} />
                    🗓️ Generate Weekly Bill
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBillGeneratorModal(true)}
                    className="btn btn-primary btn-sm"
                    style={{
                      background: 'linear-gradient(135deg, #1e40af, #2563eb)',
                      borderColor: '#1d4ed8',
                      fontWeight: '800',
                      boxShadow: '0 2px 4px rgba(37, 99, 235, 0.25)'
                    }}
                    title="Interactive calendar bill generator with custom days, WhatsApp & 1-Sheet print"
                  >
                    <Receipt size={14} />
                    🧾 Interactive Calendar Bill Generator
                  </button>
                  <button
                    onClick={() => handleGenerateOrRecalculateBill(billingMonth, 'DELIVERIES')}
                    className="btn btn-outline btn-sm"
                    disabled={billLoading}
                    style={{ color: '#16a34a', borderColor: '#bbf7d0', fontWeight: '700' }}
                    title="Generate bill based on milk actually DELIVERED till today and deduct from advance"
                  >
                    <Truck size={14} />
                    {billLoading ? 'Processing...' : 'Bill Delivered Milk (Till Today)'}
                  </button>
                  <button
                    onClick={() => handleGenerateOrRecalculateBill(billingMonth, 'SUBSCRIPTION')}
                    className="btn btn-outline btn-sm"
                    disabled={billLoading}
                    style={{ fontSize: '0.8rem', fontWeight: '700' }}
                    title="Generate bill for all scheduled days of the full month in advance"
                  >
                    <Calendar size={14} />
                    Full Month Advance Bill
                  </button>
                </div>
              </div>

              {billSuccessMsg && (
                <div style={{ padding: '8px 12px', background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0', borderRadius: '6px', fontSize: '0.813rem', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <CheckCircle2 size={16} /> {billSuccessMsg}
                </div>
              )}

              {/* Multiple Pending Bills Merge Banner */}
              {profile.bills?.filter(b => b.status === 'PENDING' || b.status === 'PARTIALLY_PAID').length > 1 && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '12px 16px',
                  background: 'linear-gradient(135deg, #fef3c7 0%, #fffbeb 100%)',
                  border: '1.5px solid #f59e0b',
                  borderRadius: '10px',
                  marginBottom: '16px',
                  flexWrap: 'wrap',
                  gap: '12px',
                  boxShadow: '0 2px 6px rgba(245, 158, 11, 0.15)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '50%',
                      background: '#fde68a',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#b45309'
                    }}>
                      <Zap size={20} />
                    </div>
                    <div>
                      <div style={{ fontWeight: '800', color: '#92400e', fontSize: '0.92rem' }}>
                        Merge Multiple Pending Bills into 1 Single Invoice
                      </div>
                      <div style={{ fontSize: '0.8rem', color: '#b45309' }}>
                        Customer has {profile.bills.filter(b => b.status === 'PENDING' || b.status === 'PARTIALLY_PAID').length} separate pending bills totaling{' '}
                        <strong>
                          ₹{profile.bills
                            .filter(b => b.status === 'PENDING' || b.status === 'PARTIALLY_PAID')
                            .reduce((sum, b) => sum + (parseFloat(b.net_payable) || 0), 0)
                            .toFixed(2)}
                        </strong>. Merge all into 1 single invoice to send directly to the customer.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleMergePendingBills}
                    disabled={mergingBills}
                    className="btn btn-sm"
                    style={{
                      background: 'linear-gradient(135deg, #d97706, #b45309)',
                      color: '#ffffff',
                      border: 'none',
                      fontWeight: '800',
                      padding: '8px 16px',
                      borderRadius: '6px',
                      boxShadow: '0 2px 4px rgba(180, 83, 9, 0.3)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    <Zap size={15} />
                    {mergingBills ? 'Merging Bills...' : 'Merge into 1 Single Invoice'}
                  </button>
                </div>
              )}

              {profile.bills?.length === 0 ? (
                <EmptyState
                  title={customer.billing_type === 'WEEKLY' ? 'No weekly bills generated' : 'No monthly bills generated'}
                  description={customer.billing_type === 'WEEKLY'
                    ? "Click 'Generate Weekly Bill' to calculate delivered milk or scheduled days for the week and generate invoice."
                    : "Click 'Bill Delivered Milk (Till Today)' to calculate delivered milk against customer advance, or 'Full Month Advance Bill' for scheduled days."}
                  action={
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => setShowWeeklyModal(true)}
                        className="btn btn-primary btn-sm"
                        style={{ background: 'linear-gradient(135deg, #4f46e5, #6366f1)', borderColor: '#4338ca', fontWeight: '800' }}
                      >
                        <Receipt size={14} /> 🗓️ Generate Weekly Bill
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowBillGeneratorModal(true)}
                        className="btn btn-outline btn-sm"
                        style={{ fontWeight: '700' }}
                      >
                        <Receipt size={14} /> 🧾 Interactive Calendar
                      </button>
                      <button onClick={() => handleGenerateOrRecalculateBill(billingMonth, 'DELIVERIES')} className="btn btn-outline btn-sm" disabled={billLoading} style={{ color: '#16a34a', borderColor: '#bbf7d0' }}>
                        <Truck size={14} /> Bill Delivered Milk (Till Today)
                      </button>
                      <button onClick={() => handleGenerateOrRecalculateBill(billingMonth, 'SUBSCRIPTION')} className="btn btn-outline btn-sm" disabled={billLoading}>
                        <Calendar size={14} /> Full Month Advance
                      </button>
                    </div>
                  }
                />
              ) : (
                <>
                  <div className="table-container desktop-only">
                    <table className="custom-table">
                      <thead>
                        <tr>
                          <th>Bill #</th>
                          <th>Period</th>
                          <th>Type</th>
                          <th>Gross</th>
                          <th>Adv Used</th>
                          <th>Net Payable</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.bills.map((b) => (
                          <tr key={b.id}>
                            <td style={{ fontWeight: '700', color: 'var(--primary)' }}>{b.bill_number}</td>
                            <td>
                              {b.billing_type === 'WEEKLY' && b.start_date && b.end_date
                                ? `${b.start_date.slice(5)} to ${b.end_date.slice(5)}`
                                : b.billing_month}
                            </td>
                            <td>
                              {b.notes?.includes('Delivered Milk') || (b.total_deliveries_count > 0 && b.total_deliveries_count < 28) ? (
                                <span className="badge" style={{ background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                  <Truck size={11} /> Delivered ({b.total_deliveries_count || 'Actual'} pkts)
                                </span>
                              ) : b.billing_type === 'WEEKLY' ? (
                                <span className="badge" style={{ background: '#e0e7ff', color: '#3730a3', border: '1px solid #c7d2fe' }}>
                                  Weekly ({b.start_date && b.end_date ? `${b.start_date.slice(5)} to ${b.end_date.slice(5)}` : 'Actual'})
                                </span>
                              ) : b.billing_type === 'COUPON' ? (
                                <span className="badge" style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a' }}>
                                  Coupon
                                </span>
                              ) : (
                                <span className="badge badge-gray">{b.billing_type === 'PREPAID' ? 'Full Month Advance' : b.billing_type}</span>
                              )}
                            </td>
                            <td>₹{formatMoney(b.gross_amount)}</td>
                            <td style={{ color: '#16a34a' }}>₹{formatMoney(b.advance_adjusted)}</td>
                            <td style={{ fontWeight: '800' }}>₹{formatMoney(b.net_payable)}</td>
                            <td>
                              <span className={`badge ${b.status === 'PAID' || b.status === 'ADVANCE_PAID' ? 'badge-success' : b.status === 'PARTIALLY_PAID' ? 'badge-warning' : 'badge-danger'}`}>
                                {b.status}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <button
                                  onClick={() => setSelectedBillId(b.id)}
                                  className="btn btn-outline btn-sm"
                                  style={{ padding: '4px 8px' }}
                                  title="View & Print Invoice"
                                >
                                  <Eye size={13} />
                                </button>
                                {b.billing_type === 'WEEKLY' ? (
                                  <button
                                    onClick={() => handleRecalculateSpecificBill(b.id, 'AUTO')}
                                    className="btn btn-outline btn-sm"
                                    style={{ padding: '4px 8px', color: '#4f46e5', borderColor: '#c7d2fe' }}
                                    title="Recalculate Weekly Bill"
                                    disabled={billLoading}
                                  >
                                    <RotateCcw size={13} />
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      onClick={() => handleRecalculateSpecificBill(b.id, 'DELIVERIES')}
                                      className="btn btn-outline btn-sm"
                                      style={{ padding: '4px 8px', color: '#16a34a', borderColor: '#bbf7d0' }}
                                      title="Recalculate as Delivered Milk Till Today (deduct delivered milk from advance)"
                                      disabled={billLoading}
                                    >
                                      <Truck size={13} />
                                    </button>
                                    <button
                                      onClick={() => handleRecalculateSpecificBill(b.id, 'SUBSCRIPTION')}
                                      className="btn btn-outline btn-sm"
                                      style={{ padding: '4px 8px' }}
                                      title="Recalculate as Full Month Advance Bill"
                                      disabled={billLoading}
                                    >
                                      <RotateCcw size={13} />
                                    </button>
                                  </>
                                )}
                                <button
                                  onClick={async () => {
                                    if (!window.confirm(`Are you sure you want to permanently delete Bill #${b.bill_number}? The customer's advance and pending balances will be restored.`)) return;
                                    try {
                                      await api.delete(`/bills/${b.id}`);
                                      await fetchCustomerProfile();
                                      onRefreshList?.();
                                    } catch (err) {
                                      alert(err.message || 'Failed to delete bill');
                                    }
                                  }}
                                  className="btn btn-outline btn-sm"
                                  style={{ padding: '4px 8px', color: '#dc2626', borderColor: '#fecaca' }}
                                  title="Delete Bill"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="mobile-only mobile-card-list">
                    {profile.bills.map((b) => (
                      <div key={b.id} className="mobile-data-card" style={{ padding: '12px' }}>
                        <div className="mobile-card-header">
                          <div>
                            <span style={{ fontWeight: '800', color: 'var(--primary)', fontFamily: 'monospace', fontSize: '0.78rem' }}>{b.bill_number}</span>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                              {b.billing_type === 'WEEKLY' ? `Weekly: ${b.start_date || ''} - ${b.end_date || ''}` : `Month: ${b.billing_month}`}
                            </div>
                          </div>
                          <span className={`badge ${b.status === 'PAID' || b.status === 'ADVANCE_PAID' ? 'badge-success' : b.status === 'PARTIALLY_PAID' ? 'badge-warning' : 'badge-danger'}`}>
                            {b.status}
                          </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px', background: '#f8fafc', borderRadius: '8px', fontSize: '0.8rem' }}>
                          <div>Gross: <strong>₹{formatMoney(b.gross_amount)}</strong></div>
                          <div style={{ color: '#16a34a' }}>Adv: <strong>₹{formatMoney(b.advance_adjusted)}</strong></div>
                          <div style={{ color: Number(b.net_payable) > 0 ? '#dc2626' : '#16a34a' }}>Net: <strong>₹{formatMoney(b.net_payable)}</strong></div>
                        </div>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => setSelectedBillId(b.id)}
                            className="btn btn-primary btn-sm"
                            style={{ flex: 1, minHeight: '34px', fontSize: '0.78rem' }}
                          >
                            <Eye size={13} /> View Invoice
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRecalculateSpecificBill(b.id, 'DELIVERIES')}
                            className="btn btn-outline btn-sm"
                            style={{ minHeight: '34px', padding: '4px 10px', color: '#16a34a', borderColor: '#bbf7d0', fontWeight: '700' }}
                            title="Recalculate as Delivered Milk Till Today"
                            disabled={billLoading}
                          >
                            <Truck size={13} /> Till Today
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB: PAYMENTS */}
          {activeTab === 'payments' && (
            <div>
              {profile.payments?.length === 0 ? (
                <EmptyState title="No payments recorded" description="Payment transactions recorded will appear here." />
              ) : (
                <>
                  <div className="table-container desktop-only">
                    <table className="custom-table">
                      <thead>
                        <tr>
                          <th>Receipt #</th>
                          <th>Date</th>
                          <th>Type</th>
                          <th>Method</th>
                          <th>Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.payments.map((p) => (
                          <tr key={p.id}>
                            <td style={{ fontWeight: '700', color: 'var(--primary)' }}>{p.receipt_number}</td>
                            <td>{p.payment_date}</td>
                            <td>{p.payment_type === 'ADVANCE_PAYMENT' ? 'Advance' : 'Postpaid'}</td>
                            <td><span className="badge badge-gray">{p.payment_method}</span></td>
                            <td style={{ fontWeight: '800', color: '#16a34a' }}>₹{formatMoney(p.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="mobile-only mobile-card-list">
                    {profile.payments.map((p) => (
                      <div key={p.id} className="mobile-data-card" style={{ padding: '12px' }}>
                        <div className="mobile-card-header">
                          <div>
                            <span style={{ fontWeight: '800', color: 'var(--primary)', fontFamily: 'monospace', fontSize: '0.78rem' }}>{p.receipt_number}</span>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{p.payment_date} • {p.payment_method}</div>
                          </div>
                          <span style={{ fontWeight: '800', fontSize: '1.05rem', color: '#16a34a' }}>₹{formatMoney(p.amount)}</span>
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          Type: {p.payment_type === 'ADVANCE_PAYMENT' ? 'Advance Payment' : 'Postpaid Settlement'}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB: LEDGER */}
          {activeTab === 'ledger' && (
            <div>
              {profile.ledger?.length === 0 ? (
                <EmptyState title="No ledger records yet" description="Ledger entries are created automatically on each transaction." />
              ) : (
                <>
                  <div className="table-container desktop-only">
                    <table className="custom-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Transaction</th>
                          <th>Debit (+)</th>
                          <th>Credit (-)</th>
                          <th>Adv Balance</th>
                          <th>Pending Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.ledger.map((l) => (
                          <tr key={l.id}>
                            <td>{l.transaction_date}</td>
                            <td>
                              <div style={{ fontWeight: '600', fontSize: '0.813rem' }}>{l.transaction_type}</div>
                              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{l.description}</div>
                            </td>
                            <td style={{ color: Number(l.debit) > 0 ? '#dc2626' : 'inherit', fontWeight: Number(l.debit) > 0 ? '700' : 'normal' }}>
                              {Number(l.debit) > 0 ? `₹${formatMoney(l.debit)}` : '-'}
                            </td>
                            <td style={{ color: Number(l.credit) > 0 ? '#16a34a' : 'inherit', fontWeight: Number(l.credit) > 0 ? '700' : 'normal' }}>
                              {Number(l.credit) > 0 ? `₹${formatMoney(l.credit)}` : '-'}
                            </td>
                            <td style={{ fontWeight: '700', color: '#16a34a' }}>₹{formatMoney(l.advance_balance_after)}</td>
                            <td style={{ fontWeight: '700', color: Number(l.pending_balance_after) > 0 ? '#dc2626' : 'inherit' }}>
                              ₹{formatMoney(l.pending_balance_after)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="mobile-only mobile-card-list">
                    {profile.ledger.map((l) => (
                      <div key={l.id} className="mobile-data-card" style={{ padding: '12px' }}>
                        <div className="mobile-card-header">
                          <div>
                            <span style={{ fontWeight: '700', fontSize: '0.85rem' }}>{l.transaction_type}</span>
                            <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{l.transaction_date}</div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            {Number(l.debit) > 0 && <span style={{ color: '#dc2626', fontWeight: '800' }}>₹{formatMoney(l.debit)}</span>}
                            {Number(l.credit) > 0 && <span style={{ color: '#16a34a', fontWeight: '800' }}>₹{formatMoney(l.credit)}</span>}
                          </div>
                        </div>
                        {l.description && <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{l.description}</div>}
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', borderTop: '1px dashed #e2e8f0', paddingTop: '6px', marginTop: '2px' }}>
                          <span>Adv Bal: <strong style={{ color: '#16a34a' }}>₹{formatMoney(l.advance_balance_after)}</strong></span>
                          <span>Pending: <strong style={{ color: Number(l.pending_balance_after) > 0 ? '#dc2626' : 'var(--text-primary)' }}>₹{formatMoney(l.pending_balance_after)}</strong></span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Bill Invoice Modal */}
          {selectedBillId && (
            <BillInvoiceModal
              billId={selectedBillId}
              isOpen={Boolean(selectedBillId)}
              onClose={() => setSelectedBillId(null)}
              onRecalculate={fetchCustomerProfile}
            />
          )}

          {/* Interactive Monthly Bill Generator Modal */}
          {showBillGeneratorModal && (
            <Modal
              isOpen={showBillGeneratorModal}
              onClose={() => {
                setShowBillGeneratorModal(false);
                fetchCustomerProfile();
                onRefreshList?.();
              }}
              title={`🧾 Monthly Bill Generator — ${customer.name || 'Customer'}`}
              maxWidth="1100px"
            >
              <MonthlyBillGeneratePage
                initialCustomerId={customerId}
                onClose={() => {
                  setShowBillGeneratorModal(false);
                  fetchCustomerProfile();
                  onRefreshList?.();
                }}
                isModal={true}
              />
            </Modal>
          )}

          {/* Weekly Bill Generator Modal */}
          {showWeeklyModal && (
            <Modal
              isOpen={showWeeklyModal}
              onClose={() => setShowWeeklyModal(false)}
              title={`🗓️ Weekly & Custom Selection Bill — ${customer.name || 'Customer'}`}
              maxWidth="540px"
            >
              <form onSubmit={handleGenerateWeeklyBill} style={{ display: 'flex', flexDirection: 'column', gap: '14px', padding: '4px' }}>
                <div style={{ background: '#e0e7ff', padding: '10px 14px', borderRadius: '8px', fontSize: '0.82rem', color: '#3730a3', lineHeight: '1.4' }}>
                  <strong>Single Weekly Invoice:</strong> Select your billing days (e.g., Monday to Sunday). Cross-month dates are automatically merged into <strong>1 single invoice</strong> (<code>WB-YYYYMMDD-XXXX</code>) so you don't need multiple bills.
                </div>

                {/* Presets */}
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: '700', color: 'var(--text-secondary)', display: 'block', marginBottom: '6px' }}>
                    QUICK PRESETS (MONDAY – SUNDAY)
                  </label>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setWeeklyPreset('this_week')}
                      className="btn btn-outline btn-sm"
                      style={{ fontSize: '0.76rem', padding: '4px 8px', borderColor: '#818cf8', color: '#4338ca' }}
                    >
                      🗓️ This Week (Mon–Sun)
                    </button>
                    <button
                      type="button"
                      onClick={() => setWeeklyPreset('last_week')}
                      className="btn btn-outline btn-sm"
                      style={{ fontSize: '0.76rem', padding: '4px 8px' }}
                    >
                      ⏮️ Last Week (Mon–Sun)
                    </button>
                    <button
                      type="button"
                      onClick={() => setWeeklyPreset('two_weeks_ago')}
                      className="btn btn-outline btn-sm"
                      style={{ fontSize: '0.76rem', padding: '4px 8px' }}
                    >
                      ⏮️ 2 Weeks Ago (Mon–Sun)
                    </button>
                    <button
                      type="button"
                      onClick={() => setWeeklyPreset('next_7_days')}
                      className="btn btn-outline btn-sm"
                      style={{ fontSize: '0.76rem', padding: '4px 8px' }}
                    >
                      7 Days from Today
                    </button>
                  </div>
                </div>

                {/* Date range inputs */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Billing Start Date (Mon)</label>
                    <input
                      type="date"
                      className="form-control"
                      value={weeklyDates.startDate}
                      onChange={(e) => setWeeklyDates(prev => ({ ...prev, startDate: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Billing End Date (Sun)</label>
                    <input
                      type="date"
                      className="form-control"
                      value={weeklyDates.endDate}
                      onChange={(e) => setWeeklyDates(prev => ({ ...prev, endDate: e.target.value }))}
                      required
                    />
                  </div>
                </div>

                {/* Live Preview Stats */}
                {periodDeliveryStats && periodDeliveryStats.daysCount > 0 && (
                  <div style={{
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '0.82rem'
                  }}>
                    <div>
                      <div style={{ fontWeight: '700', color: '#166534' }}>
                        📦 Delivered Milk Found in Selection:
                      </div>
                      <div style={{ color: '#15803d', fontSize: '0.78rem' }}>
                        {periodDeliveryStats.daysCount} active days • {periodDeliveryStats.totalPkts} packets
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '0.75rem', color: '#166534' }}>Estimated Amount</div>
                      <strong style={{ fontSize: '0.98rem', color: '#166534' }}>₹{formatMoney(periodDeliveryStats.estimatedTotal)}</strong>
                    </div>
                  </div>
                )}

                {/* Calculation basis */}
                <div className="form-group" style={{ margin: 0 }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Calculation Basis</label>
                  <div style={{ display: 'flex', gap: '14px', marginTop: '4px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', cursor: 'pointer' }}>
                      <input
                        type="radio"
                        name="weeklyBasis"
                        value="DELIVERIES"
                        checked={weeklyBasis === 'DELIVERIES'}
                        onChange={() => setWeeklyBasis('DELIVERIES')}
                      />
                      Delivered Milk (Actual)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', cursor: 'pointer' }}>
                      <input
                        type="radio"
                        name="weeklyBasis"
                        value="SUBSCRIPTION"
                        checked={weeklyBasis === 'SUBSCRIPTION'}
                        onChange={() => setWeeklyBasis('SUBSCRIPTION')}
                      />
                      Scheduled Days (Advance)
                    </label>
                  </div>
                </div>

                {/* Force regenerate */}
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', cursor: 'pointer', marginTop: '2px' }}>
                  <input
                    type="checkbox"
                    checked={weeklyDates.forceRegenerate}
                    onChange={(e) => setWeeklyDates(prev => ({ ...prev, forceRegenerate: e.target.checked }))}
                  />
                  <span>Recalculate & overwrite if a weekly bill already exists for this period</span>
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                  <button
                    type="button"
                    onClick={() => setShowWeeklyModal(false)}
                    className="btn btn-outline btn-sm"
                    disabled={weeklyGenerating}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={weeklyGenerating}
                    style={{ background: 'linear-gradient(135deg, #4f46e5, #6366f1)', borderColor: '#4338ca', fontWeight: '800' }}
                  >
                    {weeklyGenerating ? 'Generating...' : '🗓️ Generate Single Weekly Invoice'}
                  </button>
                </div>
              </form>
            </Modal>
          )}
        </div>
      )}
    </Modal>
  );
}
