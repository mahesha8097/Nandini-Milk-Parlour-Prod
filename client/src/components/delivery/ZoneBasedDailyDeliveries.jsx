import React, { useState, useEffect, useMemo, useDeferredValue, useRef } from 'react';
import { api } from '../../api/client';
import Modal from '../common/Modal';
import EmptyState from '../common/EmptyState';
import CustomerSearchSelect from '../common/CustomerSearchSelect';
import ProductPacketImage from '../ProductPacketImage';
import DeliveryCorrectionModal from './DeliveryCorrectionModal';
import SkipConfirmModal from './SkipConfirmModal';
import {
  Truck,
  CheckCircle2,
  Clock,
  XCircle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Search,
  Building2,
  Phone,
  Edit3,
  RotateCcw,
  PlusCircle,
  Plus,
  Minus,
  Package,
  ShoppingBag,
  Sparkles,
  MapPin,
  ArrowLeft,
  ArrowRight,
  Filter,
  Check,
  AlertCircle,
  AlertTriangle,
  Bell,
  ExternalLink,
  FileText,
  Layers,
  Home,
  CheckCheck,
  UserPlus,
  Trash2,
  RefreshCw,
  Wallet,
  Ticket,
  Route as RouteIcon
} from 'lucide-react';
import { getLocalDateString, formatDisplayDate } from '../../utils/dateUtils';
import { generateGoogleCalendarPauseUrl, generateGoogleCalendarResumeUrl } from '../../utils/calendarUtils';
import { buildWhatsAppBillingMessage, buildWhatsAppUrl, openWhatsApp, isWhatsAppAllowedForCustomer } from '../../utils/whatsappMessageHelper';
import { compareCustomersByFlatAndBlock, compareZonesByOrder } from '../../utils/flatSort';

function createDailyPaymentIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `dpay_${crypto.randomUUID()}`;
  }
  return `dpay_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

// Architectural SVG thumbnails for zone types
function ZoneBuildingThumbnail({ name = '', index = 0 }) {
  const lower = name.toLowerCase();
  const colors = [
    { bg: '#eff6ff', stroke: '#2563eb', accent: '#3b82f6', fill: '#dbeafe' },
    { bg: '#fef3c7', stroke: '#d97706', accent: '#f59e0b', fill: '#fef9c3' },
    { bg: '#f0fdf4', stroke: '#16a34a', accent: '#22c55e', fill: '#dcfce7' },
    { bg: '#faf5ff', stroke: '#7c3aed', accent: '#8b5cf6', fill: '#f3e8ff' },
    { bg: '#fff1f2', stroke: '#e11d48', accent: '#f43f5e', fill: '#ffe4e6' },
    { bg: '#f0fdfa', stroke: '#0d9488', accent: '#14b8a6', fill: '#ccfbf1' }
  ];
  const color = colors[index % colors.length];

  if (lower.includes('villa') || lower.includes('green view')) {
    return (
      <div style={{ width: '64px', height: '64px', borderRadius: '10px', background: color.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, border: `1.5px solid ${color.fill}` }}>
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
          <path d="M6 22L20 8L34 22H30V32H10V22H6Z" fill={color.fill} stroke={color.stroke} strokeWidth="2" strokeLinejoin="round"/>
          <rect x="16" y="24" width="8" height="8" rx="1" fill={color.stroke}/>
          <rect x="12" y="16" width="4" height="4" rx="0.5" fill={color.accent}/>
          <rect x="24" y="16" width="4" height="4" rx="0.5" fill={color.accent}/>
        </svg>
      </div>
    );
  }

  if (lower.includes('house') || lower.includes('independent')) {
    return (
      <div style={{ width: '64px', height: '64px', borderRadius: '10px', background: color.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, border: `1.5px solid ${color.fill}` }}>
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
          <path d="M8 20L20 10L32 20V32H8V20Z" fill={color.fill} stroke={color.stroke} strokeWidth="2" strokeLinejoin="round"/>
          <path d="M17 32V22H23V32" fill={color.stroke}/>
          <circle cx="20" cy="16" r="2" fill={color.accent}/>
        </svg>
      </div>
    );
  }

  // Apartment High-Rise Default
  return (
    <div style={{ width: '64px', height: '64px', borderRadius: '10px', background: color.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, border: `1.5px solid ${color.fill}` }}>
      <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
        <rect x="10" y="8" width="20" height="26" rx="2" fill={color.fill} stroke={color.stroke} strokeWidth="2"/>
        <rect x="14" y="12" width="3" height="3" rx="0.5" fill={color.stroke}/>
        <rect x="23" y="12" width="3" height="3" rx="0.5" fill={color.stroke}/>
        <rect x="14" y="18" width="3" height="3" rx="0.5" fill={color.stroke}/>
        <rect x="23" y="18" width="3" height="3" rx="0.5" fill={color.stroke}/>
        <rect x="14" y="24" width="3" height="3" rx="0.5" fill={color.stroke}/>
        <rect x="23" y="24" width="3" height="3" rx="0.5" fill={color.stroke}/>
        <rect x="17" y="28" width="6" height="6" fill={color.accent}/>
      </svg>
    </div>
  );
}

export default function ZoneBasedDailyDeliveries({ userRole = 'ADMIN', currentUserId = null }) {
  // Core state
  const [deliveries, setDeliveries] = useState([]);
  const [zones, setZones] = useState([]);
  const [products, setProducts] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [deliveryBoys, setDeliveryBoys] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [selectedRouteId, setSelectedRouteId] = useState('ALL');
  const [selectedDate, setSelectedDate] = useState(getLocalDateString());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toastMessage, setToastMessage] = useState('');

  // Zone selection & filtering state (persisted in localStorage across page reloads)
  const [selectedZoneKey, setSelectedZoneKey] = useState(() => {
    try {
      return localStorage.getItem('nandini_selected_zone_key') || null;
    } catch {
      return null;
    }
  });
  // Level 3: Individual Customer Selection state
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [zoneSearchQuery, setZoneSearchQuery] = useState('');
  const deferredZoneSearch = useDeferredValue(zoneSearchQuery);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const deferredCustomerSearch = useDeferredValue(customerSearchQuery);
  const [routeSortOrder, setRouteSortOrder] = useState('ROUTE_ORDER'); // 'ROUTE_ORDER' | 'NAME' | 'PENDING'
  const [selectedRouteFilter, setSelectedRouteFilter] = useState('ALL');
  const [customerStatusFilter, setCustomerStatusFilter] = useState('ALL'); // 'ALL' | 'PENDING' | 'DELIVERED' | 'SPECIAL' | 'SKIPPED'
  const [customerCategoryTab, setCustomerCategoryTab] = useState('ALL'); // 'ALL' | 'HOUSE' | 'BULK'
  const [dboyFilter, setDboyFilter] = useState('');

  // Modals state
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingDelivery, setEditingDelivery] = useState(null);
  const [editForm, setEditForm] = useState({ product_id: '', quantity: 1, reason: '' });
  const [editError, setEditError] = useState('');
  const [submittingEdit, setSubmittingEdit] = useState(false);

  // Extra product modal (Modern Select Products multi-item stepper)
  const [isExtraModalOpen, setIsExtraModalOpen] = useState(false);
  const [selectedExtraCustomer, setSelectedExtraCustomer] = useState(null);
  const [extraForm, setExtraForm] = useState({ customer_id: '', delivery_date: getLocalDateString(), notes: '' });
  const [extraQuantities, setExtraQuantities] = useState({});
  const [extraSearchTerm, setExtraSearchTerm] = useState('');
  const [isExtraSearchOpen, setIsExtraSearchOpen] = useState(false);
  const [extraCategoryFilter, setExtraCategoryFilter] = useState('ALL');
  const [extraDeliveryOnly, setExtraDeliveryOnly] = useState(true);
  const [extraError, setExtraError] = useState('');
  const [submittingExtra, setSubmittingExtra] = useState(false);

  // Correction modal
  const [isCorrectionOpen, setIsCorrectionOpen] = useState(false);
  const [selectedCorrectionDelivery, setSelectedCorrectionDelivery] = useState(null);

  // Skip modal
  const [isSkipOpen, setIsSkipOpen] = useState(false);
  const [selectedSkipTarget, setSelectedSkipTarget] = useState(null);

  // Bulk modal
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [bulkModalCustomer, setBulkModalCustomer] = useState(null);
  const [bulkItems, setBulkItems] = useState([]);
  const [newBulkProductId, setNewBulkProductId] = useState('');
  const [newBulkQuantity, setNewBulkQuantity] = useState(10);
  const [bulkModalError, setBulkModalError] = useState('');
  const [submittingBulk, setSubmittingBulk] = useState(false);

  // Add Zone modal state
  const [showAddZoneModal, setShowAddZoneModal] = useState(false);
  const [showManageZonesModal, setShowManageZonesModal] = useState(false);
  const [newZoneData, setNewZoneData] = useState({
    name: '',
    address: '',
    route_order: '',
    route_id: '',
    position_type: 'LAST',
    reference_zone_id: ''
  });
  const [zoneSubmitting, setZoneSubmitting] = useState(false);

  // Edit Zone modal state
  const [showEditZoneModal, setShowEditZoneModal] = useState(false);
  const [editingZoneData, setEditingZoneData] = useState({
    id: null,
    name: '',
    address: '',
    route_order: '',
    route_id: '',
    position_type: 'KEEP',
    reference_zone_id: ''
  });
  const [editZoneSubmitting, setEditZoneSubmitting] = useState(false);

  // Assign Customer to Zone modal state
  const [showAssignCustomerModal, setShowAssignCustomerModal] = useState(false);
  const [assignCustomerData, setAssignCustomerData] = useState({ customer_id: '', flat_no: '' });
  const [allCustomersList, setAllCustomersList] = useState([]);
  const [assigningCustomer, setAssigningCustomer] = useState(false);

  // Delivery Calendar & Vacation Notifications state
  const [calendarNotifs, setCalendarNotifs] = useState({ pausedToday: [], resumingTomorrow: [] });
  const [showQuickVacationModal, setShowQuickVacationModal] = useState(false);
  const [quickVacationCustomer, setQuickVacationCustomer] = useState(null);
  const [vacationForm, setVacationForm] = useState({
    start_date: '',
    end_date: '',
    reason: 'Going out of station',
    notes: '',
    syncGcal: true
  });
  const [vacationSubmitting, setVacationSubmitting] = useState(false);
  const [vacationError, setVacationError] = useState('');

  // Daily / Spot Payment Recorder State
  const [isDailyPaymentModalOpen, setIsDailyPaymentModalOpen] = useState(false);
  const [paymentModalCustomer, setPaymentModalCustomer] = useState(null);
  const [paymentModalData, setPaymentModalData] = useState({
    amount: '',
    payment_method: 'CASH',
    reference_number: '',
    notes: '',
    mark_delivered: true
  });
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [paymentModalError, setPaymentModalError] = useState('');
  const [dailyPaymentIdempotencyKey, setDailyPaymentIdempotencyKey] = useState(() => createDailyPaymentIdempotencyKey());
  const dailyPaymentLockRef = useRef(false);

  // Issue / Handover Coupon Book Modal State (Delivery Boy & Admin)
  const [isCouponModalOpen, setIsCouponModalOpen] = useState(false);
  const [couponModalCustomer, setCouponModalCustomer] = useState(null);
  const [couponModalData, setCouponModalData] = useState({
    product_id: '',
    book_number: '',
    total_coupons: 50,
    price_paid: '',
    payment_method: 'CASH',
    reference_number: '',
    notes: '',
    mark_delivered: true
  });
  const [submittingCoupon, setSubmittingCoupon] = useState(false);
  const [couponModalError, setCouponModalError] = useState('');

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(''), 4000);
  };

  const handleOpenQuickVacation = (customer) => {
    const sDate = selectedDate || getLocalDateString();
    setQuickVacationCustomer(customer);
    setVacationForm({
      start_date: sDate,
      end_date: sDate,
      reason: 'Going out of station',
      notes: '',
      syncGcal: true
    });
    setVacationError('');
    setShowQuickVacationModal(true);
  };

  const handleSubmitQuickVacation = async (e) => {
    e.preventDefault();
    if (!quickVacationCustomer || !vacationForm.start_date || !vacationForm.end_date) return;
    try {
      setVacationSubmitting(true);
      setVacationError('');
      const res = await api.post('/calendar/vacations', {
        customer_id: quickVacationCustomer.customer_id,
        start_date: vacationForm.start_date,
        end_date: vacationForm.end_date,
        reason: vacationForm.reason,
        notes: vacationForm.notes
      });

      setShowQuickVacationModal(false);
      showToast(`Milk paused for ${quickVacationCustomer.customer_name} (${vacationForm.start_date} to ${vacationForm.end_date}). Delivery boy notified!`);

      // Open Google Calendar link in new tab if sync requested
      if (vacationForm.syncGcal && res?.gcal_url) {
        window.open(res.gcal_url, '_blank');
      }

      await fetchData(true);
    } catch (err) {
      console.error('Vacation schedule error:', err);
      setVacationError(err.message || 'Failed to schedule vacation pause');
    } finally {
      setVacationSubmitting(false);
    }
  };

  // Helper to change active selected zone and store in localStorage
  const handleSelectZone = (key) => {
    setSelectedZoneKey(key);
    setSelectedCustomerId(null);
    try {
      if (key) {
        localStorage.setItem('nandini_selected_zone_key', String(key));
      } else {
        localStorage.removeItem('nandini_selected_zone_key');
      }
    } catch {
      // Ignore storage errors
    }
  };

  const handleOpenAddZone = () => {
    const initialRouteId = selectedRouteId && selectedRouteId !== 'ALL' && selectedRouteId !== 'UNASSIGNED'
      ? String(selectedRouteId)
      : (selectedRouteFilter && selectedRouteFilter !== 'ALL' && selectedRouteFilter !== 'UNASSIGNED' ? String(selectedRouteFilter) : '');
    setNewZoneData({
      name: '',
      address: '',
      route_order: '',
      route_id: initialRouteId,
      position_type: 'LAST',
      reference_zone_id: ''
    });
    setShowAddZoneModal(true);
  };

  const handleCreateZone = async (e) => {
    e.preventDefault();
    if (!newZoneData.name.trim()) return;
    if ((newZoneData.position_type === 'BEFORE' || newZoneData.position_type === 'AFTER') && !newZoneData.reference_zone_id) {
      alert(`Please select which existing zone to place "${newZoneData.name.trim()}" ${newZoneData.position_type.toLowerCase()}.`);
      return;
    }
    try {
      setZoneSubmitting(true);
      const payload = {
        name: newZoneData.name.trim(),
        address: newZoneData.address?.trim() || '',
        route_id: newZoneData.route_id ? parseInt(newZoneData.route_id, 10) : null,
        position_type: newZoneData.position_type || 'LAST'
      };
      if (newZoneData.position_type === 'BEFORE' || newZoneData.position_type === 'AFTER') {
        payload.reference_zone_id = parseInt(newZoneData.reference_zone_id, 10);
      }
      const created = await api.post('/zones', payload);
      const freshZones = await api.get('/zones');
      setZones(freshZones || []);
      const newKey = `zone_${created.id}`;
      handleSelectZone(newKey);
      setShowAddZoneModal(false);
      setNewZoneData({ name: '', address: '', route_order: '', route_id: '', position_type: 'LAST', reference_zone_id: '' });
      showToast(`Zone "${created.name}" created and saved successfully!`);
      await fetchData();
    } catch (err) {
      alert(err.message || 'Failed to create zone');
    } finally {
      setZoneSubmitting(false);
    }
  };

  const handleDeleteZone = async (zoneId, zoneName, e) => {
    if (e) e.stopPropagation();
    if (!window.confirm(`Are you sure you want to delete zone "${zoneName}"?\nCustomers in this zone will be safely unassigned.`)) {
      return;
    }
    try {
      await api.delete(`/zones/${zoneId}`);
      const freshZones = await api.get('/zones');
      setZones(freshZones || []);
      if (selectedZoneKey === `zone_${zoneId}` || String(selectedZoneKey) === String(zoneId)) {
        handleSelectZone(null);
      }
      showToast(`Zone "${zoneName}" deleted successfully.`);
      await fetchData();
    } catch (err) {
      alert(err.message || 'Failed to delete zone');
    }
  };

  const handleOpenEditZone = (zone, e) => {
    if (e) e.stopPropagation();
    setEditingZoneData({
      id: zone.id,
      name: zone.name || '',
      address: zone.address || '',
      route_order: zone.route_order !== undefined && zone.route_order !== null ? zone.route_order : '',
      route_id: zone.route_id ? String(zone.route_id) : '',
      position_type: 'KEEP',
      reference_zone_id: ''
    });
    setShowEditZoneModal(true);
  };

  const handleUpdateZone = async (e) => {
    e.preventDefault();
    if (!editingZoneData.name.trim()) return;
    if ((editingZoneData.position_type === 'BEFORE' || editingZoneData.position_type === 'AFTER') && !editingZoneData.reference_zone_id) {
      alert(`Please select which existing zone to place "${editingZoneData.name.trim()}" ${editingZoneData.position_type.toLowerCase()}.`);
      return;
    }
    try {
      setEditZoneSubmitting(true);
      const payload = {
        name: editingZoneData.name.trim(),
        address: editingZoneData.address?.trim() || '',
        route_id: editingZoneData.route_id ? parseInt(editingZoneData.route_id, 10) : null
      };
      if (editingZoneData.position_type && editingZoneData.position_type !== 'KEEP') {
        payload.position_type = editingZoneData.position_type;
        if (editingZoneData.position_type === 'BEFORE' || editingZoneData.position_type === 'AFTER') {
          payload.reference_zone_id = parseInt(editingZoneData.reference_zone_id, 10);
        }
      } else if (editingZoneData.route_order !== '' && editingZoneData.route_order !== null && editingZoneData.route_order !== undefined) {
        payload.route_order = parseInt(editingZoneData.route_order, 10) || 0;
      }
      const updated = await api.put(`/zones/${editingZoneData.id}`, payload);
      const freshZones = await api.get('/zones');
      setZones(freshZones || []);
      setShowEditZoneModal(false);
      showToast(`Zone "${updated.name}" updated successfully!`);
      await fetchData();
    } catch (err) {
      alert(err.message || 'Failed to update zone');
    } finally {
      setEditZoneSubmitting(false);
    }
  };

  const handleOpenAssignCustomerModal = async () => {
    try {
      const res = await api.get('/customers');
      setAllCustomersList(res || []);
      setAssignCustomerData({ customer_id: res?.[0]?.id || '', flat_no: '' });
      setShowAssignCustomerModal(true);
    } catch (err) {
      console.error('Failed to load customers:', err);
    }
  };

  const handleAssignCustomerToZone = async (e) => {
    e.preventDefault();
    if (!assignCustomerData.customer_id || !activeZone?.id) return;
    try {
      setAssigningCustomer(true);
      await api.put(`/customers/${assignCustomerData.customer_id}`, {
        zone_id: activeZone.id,
        flat_no: assignCustomerData.flat_no.trim() || null
      });
      setShowAssignCustomerModal(false);
      setAssignCustomerData({ customer_id: '', flat_no: '' });
      await fetchData();
      showToast('Customer assigned to zone successfully!');
    } catch (err) {
      alert(err.message || 'Failed to assign customer to zone');
    } finally {
      setAssigningCustomer(false);
    }
  };

  // ----------------------------------------------------
  // DATA FETCHING (optimized for speed & silent background sync)
  // ----------------------------------------------------
  const refreshDeliveriesOnly = async () => {
    try {
      const params = { date: selectedDate };
      if (userRole === 'DELIVERY_BOY' && currentUserId) {
        params.delivery_boy_id = currentUserId;
      } else if (dboyFilter) {
        params.delivery_boy_id = dboyFilter;
      }
      const [dels, notifs] = await Promise.all([
        api.get('/deliveries', { params }).catch(() => []),
        api.get('/calendar/notifications', { params: { date: selectedDate } }).catch(() => null)
      ]);
      if (Array.isArray(dels)) {
        setDeliveries(dels);
      }
      if (notifs) {
        setCalendarNotifs(notifs);
      }
    } catch (err) {
      console.error('Silent deliveries refresh notice:', err);
    }
  };

  const fetchData = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setError('');

      const params = { date: selectedDate };
      if (userRole === 'DELIVERY_BOY' && currentUserId) {
        params.delivery_boy_id = currentUserId;
      } else if (dboyFilter) {
        params.delivery_boy_id = dboyFilter;
      }

      // If master collections (zones, products, customers) are already loaded in memory,
      // only re-fetch deliveries and notifications on date changes to avoid redundant network roundtrips.
      const hasMasterData = zones.length > 0 && products.length > 0 && customers.length > 0;

      if (hasMasterData) {
        const [dels, notifs] = await Promise.all([
          api.get('/deliveries', { params }).catch((err) => {
            console.error('Deliveries fetch notice:', err);
            return [];
          }),
          api.get('/calendar/notifications', { params: { date: selectedDate } }).catch(() => null)
        ]);
        setDeliveries(dels || []);
        if (notifs) setCalendarNotifs(notifs);
      } else {
        const [dels, zoneList, prods, custs, dboys, routeList, notifs] = await Promise.all([
          api.get('/deliveries', { params }).catch((err) => {
            console.error('Deliveries fetch notice:', err);
            return [];
          }),
          api.get('/zones').catch(() => []),
          api.get('/products').catch(() => []),
          api.get('/customers').catch(() => []),
          userRole === 'ADMIN' ? api.get('/delivery-boys').catch(() => []) : Promise.resolve([]),
          api.get('/routes').catch(() => []),
          api.get('/calendar/notifications', { params: { date: selectedDate } }).catch(() => null)
        ]);

        setDeliveries(dels || []);
        setZones(zoneList || []);
        setProducts(prods || []);
        setCustomers(custs || []);
        setDeliveryBoys(dboys || []);
        setRoutes(routeList || []);
        if (notifs) setCalendarNotifs(notifs);

        if (userRole === 'DELIVERY_BOY') {
          if (routeList && routeList.length > 0) {
            setSelectedRouteId(prev => {
              if (prev === 'ALL' || prev === 'NONE' || !routeList.some(r => String(r.id) === String(prev))) {
                return String(routeList[0].id);
              }
              return prev;
            });
          } else {
            setSelectedRouteId('NONE');
          }
        }
      }
    } catch (err) {
      console.error('Error fetching zone delivery data:', err);
      setError(err.message || 'Failed to load daily deliveries');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [selectedDate, dboyFilter]);

  useEffect(() => {
    if (userRole === 'DELIVERY_BOY' && selectedDate > getLocalDateString()) {
      setSelectedDate(getLocalDateString());
    }
  }, [userRole, selectedDate]);

  // Date controls
  const handlePrevDay = () => {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() - 1);
    setSelectedDate(d.toISOString().split('T')[0]);
  };

  const handleNextDay = () => {
    const today = getLocalDateString();
    if (userRole === 'DELIVERY_BOY' && selectedDate >= today) return;
    const d = new Date(selectedDate);
    d.setDate(d.getDate() + 1);
    setSelectedDate(d.toISOString().split('T')[0]);
  };

  const handleToday = () => {
    setSelectedDate(getLocalDateString());
  };

  // ----------------------------------------------------
  // ZONE GROUPING & AGGREGATION LOGIC
  // ----------------------------------------------------
  const zoneGroups = useMemo(() => {
    // Filter target zones based on active route in hierarchy
    let targetZones = zones;
    if (userRole === 'DELIVERY_BOY') {
      if (routes.length === 0) return [];
      const activeR = routes.find(r => String(r.id) === String(selectedRouteId)) || routes[0];
      if (!activeR) return [];
      targetZones = zones.filter(z => z.route_id === activeR.id);
    } else if (selectedRouteId !== 'ALL' && selectedRouteId !== '') {
      const rId = parseInt(selectedRouteId, 10);
      targetZones = zones.filter(z => z.route_id === rId);
    }

    // Map of zone key -> zone data + delivery items
    const map = new Map();

    // 1. Initialize known database zones
    for (const z of targetZones) {
      map.set(`zone_${z.id}`, {
        key: `zone_${z.id}`,
        id: z.id,
        name: z.name,
        address: z.address || 'Bangalore',
        route_order: z.route_order || 0,
        image_url: z.image_url,
        route_id: z.route_id,
        type: 'ZONE',
        deliveries: []
      });
    }

    // Special groups
    const unassignedGroup = {
      key: 'unassigned',
      id: null,
      name: 'Independent Houses / Unassigned',
      address: 'General Route Area',
      route_order: 999,
      type: 'UNASSIGNED',
      deliveries: []
    };

    // 2. Distribute deliveries into their zones
    for (const del of deliveries) {
      if (del.zone_id && map.has(`zone_${del.zone_id}`)) {
        map.get(`zone_${del.zone_id}`).deliveries.push(del);
      } else if (del.zone_name) {
        // Match by zone_name if zone_id didn't match directly
        let found = false;
        for (const [k, zObj] of map.entries()) {
          if (zObj.name.toLowerCase() === del.zone_name.toLowerCase()) {
            zObj.deliveries.push(del);
            found = true;
            break;
          }
        }
        if (!found) {
          unassignedGroup.deliveries.push(del);
        }
      } else {
        unassignedGroup.deliveries.push(del);
      }
    }

    const allGroups = Array.from(map.values());
    if (unassignedGroup.deliveries.length > 0) {
      allGroups.push(unassignedGroup);
    }

    // 3. Compute stats for each zone
    return allGroups.map((g) => {
      // Find mapped customers from customer database
      const mappedCustomers = customers.filter((c) => {
        if (g.type === 'UNASSIGNED') return !c.zone_id;
        return String(c.zone_id) === String(g.id) || (c.zone_name && g.name && c.zone_name.toLowerCase() === g.name.toLowerCase());
      });
      const assignedCustomersCount = mappedCustomers.length;

      // Group items by customer to count customer stops accurately
      const custMap = new Map();
      for (const d of g.deliveries) {
        if (!custMap.has(d.customer_id)) {
          custMap.set(d.customer_id, []);
        }
        custMap.get(d.customer_id).push(d);
      }

      let totalStops = custMap.size;
      let deliveredStops = 0;
      let skippedStops = 0;
      let pendingStops = 0;

      for (const [custId, items] of custMap.entries()) {
        const isBulk = items[0]?.customer_category === 'BULK_HOTEL';
        const validItems = items.filter((it) => !it.id?.toString().startsWith('bulk_empty_'));

        if (isBulk && items[0]?.id?.toString().startsWith('bulk_empty_')) {
          pendingStops++;
        } else if (validItems.length > 0 && validItems.every((it) => it.status === 'SKIPPED')) {
          skippedStops++;
        } else if (validItems.length > 0 && !validItems.some((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED')) {
          // All items handled (at least one delivered, others may be skipped)
          deliveredStops++;
        } else {
          pendingStops++;
        }
      }

      const totalItems = g.deliveries.length;
      const deliveredItems = g.deliveries.filter((d) => d.status === 'DELIVERED').length;
      const skippedItems = g.deliveries.filter((d) => d.status === 'SKIPPED').length;
      const pendingItems = totalItems - deliveredItems - skippedItems;
      const progressPercent = totalStops > 0 ? Math.round((deliveredStops / totalStops) * 100) : 0;
      const isCompleted = totalStops > 0 && (deliveredStops + skippedStops) === totalStops;

      return {
        ...g,
        totalStops,
        assignedCustomersCount,
        mappedCustomers,
        deliveredStops,
        skippedStops,
        pendingStops,
        totalItems,
        deliveredItems,
        skippedItems,
        pendingItems,
        progressPercent,
        isCompleted,
        customerGroups: Array.from(custMap.entries()).map(([cid, items]) => {
          const first = items[0] || {};
          const validItems = items.filter((it) => !it.id?.toString().startsWith('bulk_empty_'));

          let custStatus = 'PENDING';
          if (validItems.length > 0) {
            if (validItems.every((it) => it.status === 'SKIPPED')) {
              custStatus = 'SKIPPED';
            } else if (!validItems.some((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED')) {
              custStatus = 'DELIVERED';
            } else {
              custStatus = 'PENDING';
            }
          }

          const totalAmount = validItems.reduce((sum, it) => sum + (Number(it.total_amount) || 0), 0);
          const todayPayments = first.today_payments || [];
          const paidTodayAmount = first.paid_today_amount || (todayPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));

          return {
            customer_id: cid,
            customer_name: first.customer_name,
            customer_phone: first.customer_phone,
            customer_address: first.customer_address,
            customer_category: first.customer_category,
            billing_type: first.billing_type,
            customer_route: first.customer_route,
            customer_serial_no: first.customer_serial_no || first.serial_no || 0,
            flat_no: first.flat_no || '',
            coupon_balance: first.coupon_balance !== undefined && first.coupon_balance !== null
              ? Number(first.coupon_balance)
              : (Number(customers.find((c) => String(c.id) === String(cid))?.coupon_balance) || 0),
            coupon_breakdown: first.customer_coupon_breakdown || customers.find((c) => String(c.id) === String(cid))?.coupon_breakdown || {
              total: Number(first.coupon_balance || 0),
              by_category: { Milk: Number(first.coupon_balance || 0), Curd: 0 },
              by_product: {},
              books: []
            },
            items: validItems,
            rawItems: items,
            hasSpecialInstructions: items.some((it) => it.requirement_reason || (it.requirement_type && it.requirement_type !== 'NORMAL')),
            specialInstructions: items.find((it) => it.requirement_reason)?.requirement_reason || '',
            status: custStatus,
            totalAmount,
            todayPayments,
            paidTodayAmount,
            isPaidToday: paidTodayAmount >= totalAmount && totalAmount > 0
          };
        })
      };
    });
  }, [zones, deliveries, customers, selectedRouteId, userRole, routes]);

  // Overall route summary metrics
  const routeSummary = useMemo(() => {
    let totalScheduled = 0;
    let deliveredCount = 0;
    let pendingCount = 0;
    let skippedCount = 0;
    let totalZones = zoneGroups.length;
    let completedZones = 0;

    for (const g of zoneGroups) {
      totalScheduled += g.totalStops;
      deliveredCount += g.deliveredStops;
      pendingCount += g.pendingStops;
      skippedCount += g.skippedStops;
      if (g.isCompleted && g.totalStops > 0) {
        completedZones++;
      }
    }

    const overallPercent = totalScheduled > 0 ? Math.round((deliveredCount / totalScheduled) * 100) : 0;
    return {
      totalScheduled,
      deliveredCount,
      pendingCount,
      skippedCount,
      totalZones,
      completedZones,
      overallPercent
    };
  }, [zoneGroups]);

  // Filtered & Sorted Zone Cards
  const displayedZones = useMemo(() => {
    let list = [...zoneGroups];

    if (deferredZoneSearch.trim()) {
      const q = deferredZoneSearch.toLowerCase();
      list = list.filter((z) => z.name.toLowerCase().includes(q) || z.address.toLowerCase().includes(q));
    }

    if (routeSortOrder === 'ROUTE_ORDER') {
      list.sort(compareZonesByOrder);
    } else if (routeSortOrder === 'NAME') {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else if (routeSortOrder === 'PENDING') {
      list.sort((a, b) => b.pendingStops - a.pendingStops);
    }

    return list;
  }, [zoneGroups, deferredZoneSearch, routeSortOrder]);

  // Active Selected Zone (Level 2)
  const activeZone = useMemo(() => {
    if (selectedZoneKey) {
      const match = zoneGroups.find((z) => z.key === selectedZoneKey || String(z.id) === String(selectedZoneKey));
      if (match) return match;
    }
    return null;
  }, [selectedZoneKey, zoneGroups]);

  // Active Selected Customer (Level 3)
  const activeCustomer = useMemo(() => {
    if (!activeZone || !selectedCustomerId) return null;
    return activeZone.customerGroups.find((c) => String(c.customer_id) === String(selectedCustomerId)) || null;
  }, [activeZone, selectedCustomerId]);

  const houseCount = useMemo(() => {
    if (!activeZone) return 0;
    return activeZone.customerGroups.filter((c) => c.customer_category !== 'BULK_HOTEL').length;
  }, [activeZone]);

  const bulkCount = useMemo(() => {
    if (!activeZone) return 0;
    return activeZone.customerGroups.filter((c) => c.customer_category === 'BULK_HOTEL').length;
  }, [activeZone]);

  // Customers in the active zone filtered by search, category, and status
  const activeZoneCustomers = useMemo(() => {
    if (!activeZone) return [];
    let list = [...activeZone.customerGroups];

    // Customer Category Filtering (House vs Bulk)
    if (customerCategoryTab === 'HOUSE') {
      list = list.filter((c) => c.customer_category !== 'BULK_HOTEL');
    } else if (customerCategoryTab === 'BULK') {
      list = list.filter((c) => c.customer_category === 'BULK_HOTEL');
    }

    // Status filtering
    if (customerStatusFilter === 'PENDING') {
      list = list.filter((c) => c.status === 'PENDING');
    } else if (customerStatusFilter === 'DELIVERED') {
      list = list.filter((c) => c.status === 'DELIVERED');
    } else if (customerStatusFilter === 'SKIPPED') {
      list = list.filter((c) => c.status === 'SKIPPED');
    } else if (customerStatusFilter === 'SPECIAL') {
      list = list.filter((c) => c.hasSpecialInstructions);
    }

    // Search query by name, flat_no, phone, or address
    if (deferredCustomerSearch.trim()) {
      const q = deferredCustomerSearch.toLowerCase().trim();
      list = list.filter((c) =>
        c.customer_name?.toLowerCase().includes(q) ||
        c.flat_no?.toLowerCase().includes(q) ||
        c.customer_phone?.includes(q) ||
        c.customer_address?.toLowerCase().includes(q)
      );
    }

    // Sort by Block & Flat Number (with serial_no & name as tie-breakers)
    list.sort(compareCustomersByFlatAndBlock);

    return list;
  }, [activeZone, customerCategoryTab, customerStatusFilter, deferredCustomerSearch]);

  // Natural delivery queue for customers in the active zone (sorted by Block & Flat Number)
  const zoneDeliveryQueue = useMemo(() => {
    if (!activeZone) return [];
    let list = [...activeZone.customerGroups];
    list.sort(compareCustomersByFlatAndBlock);
    return list;
  }, [activeZone]);

  const currentCustomerIndex = useMemo(() => {
    if (!selectedCustomerId || zoneDeliveryQueue.length === 0) return -1;
    return zoneDeliveryQueue.findIndex((c) => String(c.customer_id) === String(selectedCustomerId));
  }, [selectedCustomerId, zoneDeliveryQueue]);

  const prevCustomer = useMemo(() => {
    if (currentCustomerIndex > 0) {
      return zoneDeliveryQueue[currentCustomerIndex - 1];
    }
    return null;
  }, [currentCustomerIndex, zoneDeliveryQueue]);

  const nextCustomer = useMemo(() => {
    if (currentCustomerIndex >= 0 && currentCustomerIndex < zoneDeliveryQueue.length - 1) {
      return zoneDeliveryQueue[currentCustomerIndex + 1];
    }
    return null;
  }, [currentCustomerIndex, zoneDeliveryQueue]);

  const isLastCustomerInZone = useMemo(() => {
    return currentCustomerIndex >= 0 && currentCustomerIndex === zoneDeliveryQueue.length - 1;
  }, [currentCustomerIndex, zoneDeliveryQueue]);

  // Current zone index and next zone in sequence
  const currentZoneIndex = useMemo(() => {
    if (!activeZone || displayedZones.length === 0) return -1;
    return displayedZones.findIndex((z) => z.key === activeZone.key || String(z.id) === String(activeZone.id));
  }, [activeZone, displayedZones]);

  const nextZone = useMemo(() => {
    if (currentZoneIndex >= 0 && currentZoneIndex < displayedZones.length - 1) {
      return displayedZones[currentZoneIndex + 1];
    }
    return null;
  }, [currentZoneIndex, displayedZones]);

  // ----------------------------------------------------
  // ACTION HANDLERS (with instant optimistic UI updates)
  // ----------------------------------------------------
  // Helper: Merge authoritative server delivery rows into local state without full-day re-fetch
  const mergeDeliveriesIntoState = (serverRows, customerIdFilter = null, targetDateFilter = null) => {
    if (!Array.isArray(serverRows) || serverRows.length === 0) return;
    setDeliveries((prev) => {
      const serverById = new Map(serverRows.map((r) => [r.id, r]));
      const next = [];
      const seenIds = new Set();

      for (const existing of prev) {
        if (serverById.has(existing.id)) {
          next.push({ ...existing, ...serverById.get(existing.id) });
          seenIds.add(existing.id);
        } else if (
          customerIdFilter &&
          targetDateFilter &&
          String(existing.customer_id) === String(customerIdFilter) &&
          existing.delivery_date === targetDateFilter &&
          String(existing.id || '').startsWith('opt-extra-')
        ) {
          // Drop temporary optimistic row now that authoritative server rows arrived
          continue;
        } else {
          next.push(existing);
          if (existing.id) seenIds.add(existing.id);
        }
      }

      for (const row of serverRows) {
        if (!seenIds.has(row.id)) {
          next.push(row);
        }
      }
      return next;
    });
  };

  // Mark delivery DELIVERED (0ms optimistic update, zero redundant full-day refresh)
  const handleMarkDelivered = async (deliveryId) => {
    // 1. Instant optimistic update (0ms UI latency)
    setDeliveries((prev) =>
      prev.map((d) =>
        d.id === deliveryId
          ? { ...d, status: 'DELIVERED', delivered_at: new Date().toISOString() }
          : d
      )
    );

    try {
      const updated = await api.put(`/deliveries/${deliveryId}/status`, { status: 'DELIVERED' });
      showToast('Delivery marked as DELIVERED!');
      if (updated && updated.id) {
        setDeliveries((prev) =>
          prev.map((d) => (d.id === deliveryId ? { ...d, ...updated } : d))
        );
      } else {
        refreshDeliveriesOnly();
      }
    } catch (err) {
      // Revert on error
      setDeliveries((prev) =>
        prev.map((d) =>
          d.id === deliveryId ? { ...d, status: 'PENDING', delivered_at: null } : d
        )
      );
      alert(err.message || 'Failed to update delivery');
    }
  };

  // Revert delivery to PENDING
  const handleRevertPending = async (deliveryId) => {
    // 1. Instant optimistic update
    setDeliveries((prev) =>
      prev.map((d) =>
        d.id === deliveryId ? { ...d, status: 'PENDING', delivered_at: null } : d
      )
    );

    try {
      const updated = await api.put(`/deliveries/${deliveryId}/status`, { status: 'PENDING' });
      showToast('Delivery reverted to Pending.');
      if (updated && updated.id) {
        setDeliveries((prev) =>
          prev.map((d) => (d.id === deliveryId ? { ...d, ...updated } : d))
        );
      } else {
        refreshDeliveriesOnly();
      }
    } catch (err) {
      setDeliveries((prev) =>
        prev.map((d) =>
          d.id === deliveryId
            ? { ...d, status: 'DELIVERED', delivered_at: new Date().toISOString() }
            : d
        )
      );
      alert(err.message || 'Failed to revert delivery');
    }
  };

  // Revert all deliveries for a customer to PENDING
  const handleRevertCustomer = async (cust) => {
    if (!cust || !cust.items || cust.items.length === 0) return;
    const itemsToRevert = cust.items.filter((it) => it.status !== 'PENDING');
    if (itemsToRevert.length === 0) return;

    const idsToRevert = itemsToRevert.map((it) => it.id);
    const idSet = new Set(idsToRevert);
    const prevSnapshot = deliveries;

    // Instant optimistic update
    setDeliveries((prev) =>
      prev.map((d) => (idSet.has(d.id) ? { ...d, status: 'PENDING', delivered_at: null } : d))
    );
    showToast(`Reverted deliveries for ${cust.customer_name || 'customer'} to Pending.`);

    try {
      if (idsToRevert.length === 1) {
        const updated = await api.put(`/deliveries/${idsToRevert[0]}/status`, { status: 'PENDING' });
        if (updated && updated.id) {
          mergeDeliveriesIntoState([updated]);
        }
      } else {
        const res = await api.post('/deliveries/bulk-status', {
          deliveryIds: idsToRevert,
          status: 'PENDING'
        });
        if (res?.updatedDeliveries?.length) {
          mergeDeliveriesIntoState(res.updatedDeliveries);
        }
      }
    } catch (err) {
      setDeliveries(prevSnapshot);
      alert(err.message || 'Failed to revert deliveries');
    }
  };

  // ----------------------------------------------------
  // DAILY / SPOT PAYMENT RECORDER HANDLERS
  // ----------------------------------------------------
  const handleOpenDailyPaymentModal = (cust, isEdit = false) => {
    if (!cust) return;
    const totalScheduledAmt = cust.totalAmount !== undefined 
      ? cust.totalAmount 
      : (cust.items || []).reduce((sum, it) => sum + (Number(it.total_amount) || 0), 0);
    const initialAmt = isEdit && cust.paidTodayAmount > 0 
      ? Number(cust.paidTodayAmount).toFixed(2) 
      : (totalScheduledAmt > 0 ? Number(totalScheduledAmt).toFixed(2) : '');
    const existingPay = cust.todayPayments && cust.todayPayments.length > 0 ? cust.todayPayments[0] : null;

    setPaymentModalCustomer(cust);
    const whatsappAllowed = isWhatsAppAllowedForCustomer(cust);
    setDailyPaymentIdempotencyKey(createDailyPaymentIdempotencyKey());
    setPaymentModalData({
      amount: initialAmt,
      payment_method: existingPay?.payment_method || 'CASH',
      reference_number: existingPay?.reference_number || '',
      notes: existingPay?.notes || '',
      mark_delivered: cust.status !== 'DELIVERED',
      send_whatsapp: whatsappAllowed && Boolean(cust.customer_phone || cust.phone)
    });
    setPaymentModalError('');
    setIsDailyPaymentModalOpen(true);
  };

  const handleSaveDailyPayment = async (e) => {
    if (e) e.preventDefault();
    if (!paymentModalCustomer || dailyPaymentLockRef.current || submittingPayment) return;

    const numAmt = parseFloat(paymentModalData.amount);
    if (isNaN(numAmt) || numAmt <= 0) {
      setPaymentModalError('Please enter a valid positive payment amount.');
      return;
    }

    const submissionKey = dailyPaymentIdempotencyKey || createDailyPaymentIdempotencyKey();
    if (!dailyPaymentIdempotencyKey) {
      setDailyPaymentIdempotencyKey(submissionKey);
    }

    try {
      dailyPaymentLockRef.current = true;
      setSubmittingPayment(true);
      setPaymentModalError('');

      const payload = {
        customer_id: paymentModalCustomer.customer_id,
        delivery_date: selectedDate,
        amount: numAmt,
        payment_method: paymentModalData.payment_method || 'CASH',
        reference_number: paymentModalData.reference_number || '',
        notes: paymentModalData.notes || '',
        mark_delivered: paymentModalData.mark_delivered,
        idempotency_key: submissionKey
      };

      const res = await api.post('/deliveries/record-payment', payload);
      setIsDailyPaymentModalOpen(false);
      setDailyPaymentIdempotencyKey(createDailyPaymentIdempotencyKey());
      showToast(res?.message || `Payment of ₹${numAmt.toFixed(2)} recorded in payment recorder!`);

      const phone = paymentModalCustomer.customer_phone || paymentModalCustomer.phone;
      if (isWhatsAppAllowedForCustomer(paymentModalCustomer) && paymentModalData.send_whatsapp && phone) {
        const msg = buildWhatsAppBillingMessage({
          billingScheme: paymentModalCustomer.billing_type || 'DAILY',
          customer: {
            id: paymentModalCustomer.customer_id,
            name: paymentModalCustomer.customer_name,
            flat_no: paymentModalCustomer.flat_no,
            address: paymentModalCustomer.customer_address,
            phone: phone
          },
          payment: {
            receipt_number: res.payment?.receipt_number || res.payment?.receiptNumber || `REC-${selectedDate.replace(/-/g, '')}-${paymentModalCustomer.customer_id}`,
            amount: numAmt,
            delivery_amount: numAmt,
            payment_date: selectedDate,
            payment_method: payload.payment_method,
            status: 'Paid ✓'
          }
        });
        openWhatsApp(phone, msg);
      }

      await refreshDeliveriesOnly();
    } catch (err) {
      setPaymentModalError(err.message || 'Failed to record daily payment.');
    } finally {
      dailyPaymentLockRef.current = false;
      setSubmittingPayment(false);
    }
  };

  const handleDeliverWithoutPayment = async () => {
    if (!paymentModalCustomer) return;
    try {
      setSubmittingPayment(true);
      setIsDailyPaymentModalOpen(false);
      if (paymentModalCustomer.items && paymentModalCustomer.items.length === 1) {
        await api.put(`/deliveries/${paymentModalCustomer.items[0].id}/status`, { status: 'DELIVERED' });
      } else {
        await api.post('/deliveries/bulk-status', {
          deliveryIds: (paymentModalCustomer.items || []).map(it => it.id),
          status: 'DELIVERED'
        });
      }
      showToast(`Delivered to ${paymentModalCustomer.customer_name} (Payment Pending).`);
      await refreshDeliveriesOnly();
    } catch (err) {
      alert(err.message || 'Failed to mark delivery');
    } finally {
      setSubmittingPayment(false);
    }
  };

  // Helper to calculate coupon price based on product and count
  const calculateModalCouponPrice = (prod, total) => {
    const qty = parseInt(total, 10) || 0;
    if (!prod || qty <= 0) return '0.00';
    const unitPrice = parseFloat(prod.selling_price || 25);
    let delCharge = 0;
    if (prod.delivery_charge_type === 'FIXED_PER_UNIT') {
      delCharge = parseFloat(prod.fixed_delivery_charge || 0);
    } else if (prod.delivery_charge_type !== 'NONE') {
      let vol = prod.unit_volume_litres;
      if (!vol || vol <= 0) {
        if (prod.variant_label?.toLowerCase().includes('500')) vol = 0.5;
        else if (prod.variant_label?.toLowerCase().includes('1')) vol = 1.0;
        else vol = 0.5;
      }
      delCharge = parseFloat((vol * 3.0).toFixed(2));
    }
    return (qty * (unitPrice + delCharge)).toFixed(2);
  };

  // Helper to calculate custom or standard delivery charges for an item/volume
  const getDeliveryChargeForVolume = (customer, totalLitres, isCoupon = false) => {
    if (!customer || customer.customer_category === 'BULK_HOTEL') return { charge: 0, valid: true };
    if (totalLitres <= 0) return { charge: 0, valid: true };

    if (customer.delivery_charge_type === 'CUSTOM') {
      let slabs = customer.custom_delivery_charges;
      if (typeof slabs === 'string') {
        try { slabs = JSON.parse(slabs); } catch (e) { slabs = null; }
      }
      const slabsList = [];
      if (Array.isArray(slabs)) {
        for (const item of slabs) {
          if (!item) continue;
          let vol = parseFloat(item.volume !== undefined ? item.volume : (item.litres !== undefined ? item.litres : item.qty));
          if (vol >= 50) vol = vol / 1000;
          const charge = parseFloat(item.charge !== undefined ? item.charge : (item.rate !== undefined ? item.rate : item.price));
          if (!isNaN(vol) && !isNaN(charge) && vol > 0) slabsList.push({ volume: vol, charge });
        }
      } else if (typeof slabs === 'object' && slabs !== null) {
        for (const [key, val] of Object.entries(slabs)) {
          let vol = parseFloat(key);
          if (vol >= 50) vol = vol / 1000;
          const charge = parseFloat(val);
          if (!isNaN(vol) && !isNaN(charge) && vol > 0) slabsList.push({ volume: vol, charge });
        }
      }
      const roundedLitres = parseFloat(Number(totalLitres).toFixed(3));
      const matchingSlab = slabsList.find(s => Math.abs(s.volume - roundedLitres) < 0.01);
      if (matchingSlab) {
        return { charge: parseFloat(matchingSlab.charge.toFixed(2)), valid: true };
      }
      const volLabel = roundedLitres >= 1.0 ? `${roundedLitres} litre(s)` : `${Math.round(roundedLitres * 1000)} ml`;
      return {
        charge: null,
        valid: false,
        error: `No custom delivery charge slab configured for ${volLabel} for this custom discounted customer. Please configure this slab in Edit Customer or adjust quantity.`
      };
    }

    // Standard calculation
    if (isCoupon) {
      return { charge: parseFloat((totalLitres * 3.0).toFixed(2)), valid: true };
    }
    if (totalLitres <= 0.5) {
      return { charge: 2.0, valid: true };
    }
    return { charge: parseFloat((totalLitres * 3.0).toFixed(2)), valid: true };
  };

  // Open Issue / Handover Coupon Book Modal
  const handleOpenIssueCouponModal = (cust) => {
    if (!cust) return;
    const cid = cust.customer_id || cust.id;
    const fullCust = customers.find((c) => String(c.id) === String(cid)) || cust;

    // Pre-select milk product: match customer's scheduled item or first coupon-eligible milk product
    const scheduledMilk = (cust.items || []).find((it) => {
      const p = products.find((prod) => prod.id === it.product_id);
      return p && (p.is_coupon_eligible === 1 || p.category === 'Milk' || p.category === 'MILK');
    });
    const defaultProduct = scheduledMilk
      ? products.find((p) => p.id === scheduledMilk.product_id)
      : products.find((p) => p.is_coupon_eligible === 1 || p.category === 'Milk' || p.category === 'MILK') || products[0];

    const prodId = defaultProduct ? String(defaultProduct.id) : '';
    const prodPrefix = defaultProduct ? (defaultProduct.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
    const defaultBookNo = `BK-${prodPrefix}-${cid}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`;
    const defaultTotal = 50;
    const defaultPrice = calculateModalCouponPrice(defaultProduct, defaultTotal);

    setCouponModalCustomer({
      ...fullCust,
      customer_id: cid,
      customer_name: fullCust.customer_name || fullCust.name,
      flat_no: fullCust.flat_no,
      coupon_balance: fullCust.coupon_balance ?? cust.coupon_balance ?? 0,
      items: cust.items || []
    });

    setCouponModalData({
      product_id: prodId,
      book_number: defaultBookNo,
      total_coupons: defaultTotal,
      price_paid: defaultPrice,
      payment_method: 'CASH',
      reference_number: '',
      notes: '',
      mark_delivered: (cust.items || []).some((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED')
    });
    setCouponModalError('');
    setIsCouponModalOpen(true);
  };

  const handleCouponProductChange = (newProdId) => {
    const prod = products.find((p) => String(p.id) === String(newProdId));
    const total = parseInt(couponModalData.total_coupons, 10) || 0;
    const newPrice = calculateModalCouponPrice(prod, total);
    const prodPrefix = prod ? (prod.name.toLowerCase().includes('special') ? 'SM' : 'TM') : 'CPN';
    const cid = couponModalCustomer?.customer_id || '001';
    const newBookNo = (couponModalData.book_number && couponModalData.book_number.startsWith('BK-'))
      ? `BK-${prodPrefix}-${cid}-${new Date().toISOString().slice(5, 7)}${Math.floor(100 + Math.random() * 900)}`
      : couponModalData.book_number;

    setCouponModalData({
      ...couponModalData,
      product_id: newProdId,
      price_paid: couponModalData.payment_method === 'PAY_LATER' ? '0' : newPrice,
      book_number: newBookNo
    });
  };

  const handleCouponTotalChange = (newTotal) => {
    const total = parseInt(newTotal, 10) || 0;
    const prod = products.find((p) => String(p.id) === String(couponModalData.product_id));
    const newPrice = calculateModalCouponPrice(prod, total);

    setCouponModalData({
      ...couponModalData,
      total_coupons: total,
      price_paid: couponModalData.payment_method === 'PAY_LATER' ? '0' : newPrice
    });
  };

  const handleSubmitIssueCoupon = async (e) => {
    if (e) e.preventDefault();
    if (!couponModalCustomer) return;

    const totalCoupons = parseInt(couponModalData.total_coupons, 10);
    if (isNaN(totalCoupons) || totalCoupons <= 0) {
      setCouponModalError('Please enter a valid positive number of coupons.');
      return;
    }

    try {
      setSubmittingCoupon(true);
      setCouponModalError('');

      const isPayLater = couponModalData.payment_method === 'PAY_LATER';
      const paidAmt = isPayLater ? 0 : (parseFloat(couponModalData.price_paid) || 0);

      const payload = {
        customer_id: couponModalCustomer.customer_id,
        product_id: couponModalData.product_id ? parseInt(couponModalData.product_id, 10) : null,
        book_number: couponModalData.book_number?.trim() || undefined,
        total_coupons: totalCoupons,
        price_paid: paidAmt,
        payment_method: isPayLater ? 'CASH' : couponModalData.payment_method,
        issue_date: selectedDate || getLocalDateString(),
        notes: couponModalData.notes 
          ? `${couponModalData.notes} (Handed over during delivery)`
          : `Handed over by delivery boy at doorstep`.trim()
      };

      const res = await api.post('/coupons/issue', payload);

      // If requested, mark today's pending items as DELIVERED now
      if (couponModalData.mark_delivered && couponModalCustomer.items?.length > 0) {
        const pendingItems = couponModalCustomer.items.filter((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED');
        if (pendingItems.length > 0) {
          await api.post('/deliveries/bulk-status', {
            deliveryIds: pendingItems.map((it) => it.id),
            status: 'DELIVERED'
          });
        }
      }

      setIsCouponModalOpen(false);
      showToast(res.message || `Coupon Book #${res.book?.book_number || ''} issued successfully!`);

      // Update customers in state with new coupon balance and COUPON billing type
      setCustomers((prev) =>
        prev.map((c) =>
          String(c.id) === String(couponModalCustomer.customer_id)
            ? { ...c, coupon_balance: res.newCouponBalance, billing_type: 'COUPON' }
            : c
        )
      );

      await refreshDeliveriesOnly();
    } catch (err) {
      console.error('Handover coupon error:', err);
      setCouponModalError(err.message || 'Failed to issue coupon book.');
    } finally {
      setSubmittingCoupon(false);
    }
  };

  // Group delivery handler (for multi-product stops)
  const handleDeliverCustomerGroup = async (group) => {
    if (group.customer_category === 'BULK_HOTEL') {
      handleDeliverBulkGroup(group);
      return;
    }

    // For Daily Payment customers, if payment not recorded yet, open payment recorder to enter amount
    if (group.billing_type === 'DAILY' && (!group.paidTodayAmount || group.paidTodayAmount <= 0)) {
      handleOpenDailyPaymentModal(group);
      return;
    }

    const pendingItems = group.items.filter((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED');
    if (pendingItems.length === 0) return;

    const pendingIds = new Set(pendingItems.map((it) => it.id));
    // 1. Instant optimistic update for all items in group
    setDeliveries((prev) =>
      prev.map((d) =>
        pendingIds.has(d.id)
          ? { ...d, status: 'DELIVERED', delivered_at: new Date().toISOString() }
          : d
      )
    );
    showToast(`Delivered to ${group.customer_name} (${group.flat_no || ''})!`);

    try {
      const res = await api.post('/deliveries/bulk-status', {
        deliveryIds: pendingItems.map((it) => it.id),
        status: 'DELIVERED'
      });
      if (res?.updatedDeliveries?.length) {
        mergeDeliveriesIntoState(res.updatedDeliveries);
      }
    } catch (err) {
      // Revert on error
      setDeliveries((prev) =>
        prev.map((d) =>
          pendingIds.has(d.id) ? { ...d, status: 'PENDING', delivered_at: null } : d
        )
      );
      alert(err.message || 'Failed to mark group delivered');
    }
  };

  // Single item delivery handler
  const handleDeliverSingleItem = async (item, customerName) => {
    // If daily payment customer, open payment recorder to enter amount paid
    if (activeCustomer?.billing_type === 'DAILY' && (!activeCustomer.paidTodayAmount || activeCustomer.paidTodayAmount <= 0)) {
      handleOpenDailyPaymentModal(activeCustomer);
      return;
    }

    // 1. Instant optimistic update
    setDeliveries((prev) =>
      prev.map((d) =>
        d.id === item.id
          ? { ...d, status: 'DELIVERED', delivered_at: new Date().toISOString() }
          : d
      )
    );
    showToast(`Marked ${item.product_name_snapshot} delivered to ${customerName}!`);

    try {
      const updated = await api.put(`/deliveries/${item.id}/status`, { status: 'DELIVERED' });
      if (updated && updated.id) {
        mergeDeliveriesIntoState([updated]);
      }
    } catch (err) {
      setDeliveries((prev) =>
        prev.map((d) => (d.id === item.id ? { ...d, status: 'PENDING', delivered_at: null } : d))
      );
      alert(err.message || 'Failed to mark item delivered');
    }
  };

  // Move to next zone after finishing current zone
  const handleDoneAndMoveToNextZone = (targetZone = null) => {
    const nextZ = targetZone || nextZone;
    if (nextZ) {
      setSelectedZoneKey(nextZ.key);
      try {
        localStorage.setItem('nandini_selected_zone_key', nextZ.key);
      } catch {}

      // If next zone has customers, automatically open its first customer!
      if (nextZ.customerGroups && nextZ.customerGroups.length > 0) {
        const sortedNextCusts = [...nextZ.customerGroups].sort(compareCustomersByFlatAndBlock);
        const firstCust = sortedNextCusts[0];
        setSelectedCustomerId(firstCust.customer_id);
        showToast(`✓ Done with ${activeZone?.name || 'zone'}! Now in ${nextZ.name} — First customer: ${firstCust.customer_name} (${firstCust.flat_no || ''})`);
      } else {
        setSelectedCustomerId(null);
        showToast(`✓ Done with ${activeZone?.name || 'zone'}! Moved to ${nextZ.name}`);
      }
    } else {
      setSelectedCustomerId(null);
      setSelectedZoneKey(null);
      try {
        localStorage.removeItem('nandini_selected_zone_key');
      } catch {}
      showToast('🎉 All deliveries across all zones completed! Great work!');
    }
  };

  // One-click Deliver single item & immediately jump to next customer or next zone (0ms transition)
  const handleDeliverSingleItemAndGoNext = (item, customerName) => {
    if (activeCustomer?.billing_type === 'DAILY' && (!activeCustomer.paidTodayAmount || activeCustomer.paidTodayAmount <= 0)) {
      handleOpenDailyPaymentModal(activeCustomer);
      return;
    }
    handleDeliverSingleItem(item, customerName);
    if (nextCustomer) {
      setSelectedCustomerId(nextCustomer.customer_id);
    } else {
      handleDoneAndMoveToNextZone();
    }
  };

  // One-click Deliver customer group & jump to next customer or next zone (0ms transition)
  const handleDeliverCustomerGroupAndGoNext = (group) => {
    if (group?.billing_type === 'DAILY' && (!group.paidTodayAmount || group.paidTodayAmount <= 0)) {
      handleOpenDailyPaymentModal(group);
      return;
    }
    handleDeliverCustomerGroup(group);
    if (nextCustomer) {
      setSelectedCustomerId(nextCustomer.customer_id);
    } else {
      handleDoneAndMoveToNextZone();
    }
  };

  // Open Edit Quantity Modal
  const handleOpenEdit = (item) => {
    setEditError('');
    setEditingDelivery(item);
    const initialQty = item.status === 'SKIPPED' ? 0 : (item.quantity ?? 1);
    const rawReason = item.requirement_reason || item.notes || '';
    const cleanReason = rawReason.replace(/^(Temporary (Change|Skip)|Customer Requirement|Requirement):\s*/i, '').trim();
    setEditForm({
      product_id: item.product_id,
      quantity: initialQty,
      reason: cleanReason
    });
    setIsEditModalOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!editingDelivery) return;
    const targetQty = parseInt(editForm.quantity, 10);
    if (isNaN(targetQty) || targetQty < 0) {
      setEditError('Quantity must be 0 (to skip) or a positive number.');
      return;
    }

    const currentDel = editingDelivery;
    const baseProductId = currentDel.subscription_product_id || currentDel.req_base_product_id || currentDel.product_id;
    const targetProdId = editForm.product_id ? parseInt(editForm.product_id, 10) : baseProductId;
    const targetProd = products.find(p => p.id === targetProdId);

    const custObj = customers.find(c => String(c.id) === String(currentDel.customer_id)) || currentDel;
    let unitVol = targetProd?.unit_volume_litres;
    if (!unitVol || unitVol <= 0) {
      if (targetProd?.variant_label?.toLowerCase().includes('500')) unitVol = 0.5;
      else if (targetProd?.variant_label?.toLowerCase().includes('1')) unitVol = 1.0;
      else unitVol = 0.5;
    }
    const totalLitres = parseFloat((targetQty * unitVol).toFixed(3));
    const isMilk = (targetProd?.category && targetProd.category.trim().toLowerCase() === 'milk') || targetProd?.delivery_charge_type === 'MILK_RULE';

    let optimisticDelCharge = 0;
    if (isMilk) {
      const calcResult = getDeliveryChargeForVolume(custObj, totalLitres, custObj.billing_type === 'COUPON');
      if (!calcResult.valid) {
        setEditError(calcResult.error);
        return;
      }
      optimisticDelCharge = targetQty === 0 ? 0 : calcResult.charge;
    } else if (targetProd?.delivery_charge_type === 'FIXED_PER_UNIT') {
      optimisticDelCharge = targetQty === 0 ? 0 : parseFloat(((targetProd.fixed_delivery_charge || 0) * targetQty).toFixed(2));
    } else {
      optimisticDelCharge = 0;
    }

    const payload = {
      delivery_id: currentDel.id,
      customer_id: currentDel.customer_id,
      product_id: baseProductId,
      target_product_id: targetProdId,
      delivery_date: selectedDate,
      quantity: targetQty,
      reason: editForm.reason
    };

    // 1. INSTANT OPTIMISTIC UI: Close modal immediately (no waiting on "Saving...")
    setIsEditModalOpen(false);
    setSubmittingEdit(false);

    // Optimistically update delivery item in local state with calculated totals
    setDeliveries(prev => prev.map(d => {
      if (d.id === currentDel.id || (d.customer_id === currentDel.customer_id && (d.product_id === baseProductId || d.product_id === targetProdId) && d.delivery_date === selectedDate)) {
        const isSkipped = targetQty === 0;
        const newStatus = isSkipped ? 'SKIPPED' : (d.status === 'SKIPPED' ? 'PENDING' : d.status);
        const unitPrice = targetProd ? targetProd.selling_price : (d.unit_price_snapshot || 0);
        const prodTotal = isSkipped ? 0 : parseFloat((unitPrice * targetQty).toFixed(2));
        const delCharge = isSkipped ? 0 : optimisticDelCharge;
        return {
          ...d,
          product_id: targetProdId,
          product_name_snapshot: targetProd ? targetProd.name : d.product_name_snapshot,
          category_snapshot: targetProd ? targetProd.category : d.category_snapshot,
          variant_snapshot: targetProd ? targetProd.variant_label : d.variant_snapshot,
          quantity: isSkipped ? (d.subscription_quantity || d.quantity) : targetQty,
          unit_price_snapshot: unitPrice,
          status: newStatus,
          total_product_amount: prodTotal,
          delivery_charge_snapshot: delCharge,
          total_amount: parseFloat((prodTotal + delCharge).toFixed(2)),
          notes: editForm.reason || (isSkipped ? 'Temporary Skip: Customer requested skip today' : (targetQty !== d.subscription_quantity ? 'Temporary quantity change' : '')),
          req_required_quantity: targetQty,
          requirement_type: isSkipped ? 'SKIP_DELIVERY' : 'CHANGE_QUANTITY'
        };
      }
      return d;
    }));

    const toastMsg = targetQty === 0
      ? 'Delivery marked as skipped for today'
      : `Today's quantity updated to ${targetQty} packet(s)`;
    showToast(toastMsg);

    // 2. Background fast server save & seamless reconciliation
    try {
      const res = await api.post('/deliveries/temporary-change', payload);
      if (res && res.delivery) {
        setDeliveries(prev => prev.map(d => (d.id === res.delivery.id ? { ...d, ...res.delivery } : d)));
      }
    } catch (err) {
      console.error('Save edit error:', err);
      showToast(err.message || "Failed to update today's delivery. Reverting...", 'error');
      refreshDeliveriesOnly();
    }
  };

  // Open Extra Product Modal (Select Products Modern Multi-Item Flow)
  const handleOpenExtra = (target = null) => {
    setExtraError('');
    setExtraSearchTerm('');
    setIsExtraSearchOpen(false);
    setExtraCategoryFilter('ALL');
    setExtraDeliveryOnly(true);
    setExtraQuantities({});

    if (target) {
      const custId = target.customer_id || target.id;
      const matchedCust = customers.find((c) => c.id === custId) || {
        id: custId,
        name: target.customer_name || target.name,
        address: target.customer_address || target.address,
        flat_no: target.flat_no || ''
      };
      setSelectedExtraCustomer(matchedCust);
      setExtraForm({
        customer_id: custId ? custId.toString() : '',
        delivery_date: selectedDate,
        notes: ''
      });
    } else {
      setSelectedExtraCustomer(null);
      setExtraForm({
        customer_id: customers.length > 0 ? customers[0].id.toString() : '',
        delivery_date: selectedDate,
        notes: ''
      });
    }
    setIsExtraModalOpen(true);
  };

  const handleIncrementExtra = (productId) => {
    setExtraQuantities((prev) => ({
      ...prev,
      [productId]: (prev[productId] || 0) + 1
    }));
  };

  const handleDecrementExtra = (productId) => {
    setExtraQuantities((prev) => {
      const current = prev[productId] || 0;
      if (current <= 1) {
        const next = { ...prev };
        delete next[productId];
        return next;
      }
      return { ...prev, [productId]: current - 1 };
    });
  };

  const handleSetExtraQuantity = (productId, rawVal) => {
    if (rawVal === '' || rawVal === null || rawVal === undefined) {
      setExtraQuantities((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      return;
    }
    const cleanStr = String(rawVal).replace(/[^0-9]/g, '');
    if (!cleanStr) {
      setExtraQuantities((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      return;
    }
    const parsed = parseInt(cleanStr, 10);
    setExtraQuantities((prev) => {
      if (isNaN(parsed) || parsed <= 0) {
        const next = { ...prev };
        delete next[productId];
        return next;
      }
      return {
        ...prev,
        [productId]: Math.min(999, parsed)
      };
    });
  };

  const submitExtraItems = async (selectedItems) => {
    if (!extraForm.customer_id) {
      setExtraError('Please select a customer first.');
      return;
    }
    if (!Array.isArray(selectedItems) || selectedItems.length === 0) {
      setExtraError('Please select at least one product with quantity greater than 0.');
      return;
    }

    const custIdNum = parseInt(extraForm.customer_id, 10);
    const targetDate = extraForm.delivery_date || selectedDate;
    const targetCust = selectedExtraCustomer || customers.find((c) => Number(c.id) === custIdNum) || {};
    const prevSnapshot = deliveries;

    // 1. INSTANT OPTIMISTIC UPDATE (0ms UI latency): update local state & close modal immediately
    if (targetDate === selectedDate) {
      setDeliveries((prev) => {
        const next = [...prev];
        for (const it of selectedItems) {
          const prod = products.find((p) => Number(p.id) === Number(it.product_id));
          if (!prod) continue;
          const existingIdx = next.findIndex(
            (d) => Number(d.customer_id) === custIdNum && Number(d.product_id) === Number(it.product_id) && d.delivery_date === targetDate
          );

          if (existingIdx >= 0) {
            const ex = next[existingIdx];
            const newQty = (ex.status === 'SKIPPED' && Number(ex.quantity) === 0) ? it.quantity : (Number(ex.quantity || 0) + it.quantity);
            const unitPrice = Number(ex.unit_price_snapshot || prod.selling_price || 0);
            const prodTotal = parseFloat((unitPrice * newQty).toFixed(2));
            const delCharge = Number(ex.delivery_charge_snapshot || 0);
            next[existingIdx] = {
              ...ex,
              quantity: newQty,
              total_product_amount: prodTotal,
              total_amount: parseFloat((prodTotal + delCharge).toFixed(2)),
              status: 'DELIVERED',
              notes: ex.notes ? `${ex.notes} [+${it.quantity} extra]` : `+${it.quantity} extra`
            };
          } else {
            const unitPrice = Number(prod.selling_price || 0);
            const prodTotal = parseFloat((unitPrice * it.quantity).toFixed(2));
            const isBulk = targetCust.customer_category === 'BULK_HOTEL';
            let delCharge = 0;
            if (!isBulk) {
              if (prod.delivery_charge_type === 'FIXED_PER_UNIT') {
                delCharge = parseFloat((Number(prod.fixed_delivery_charge || 0) * it.quantity).toFixed(2));
              } else if (prod.delivery_charge_type !== 'NONE') {
                const vol = Number(prod.unit_volume_litres || 0.5) * it.quantity;
                const calc = getDeliveryChargeForVolume(targetCust, vol, targetCust.billing_type === 'COUPON');
                delCharge = calc.valid ? calc.charge : 0;
              }
            }
            next.push({
              id: `opt-extra-${custIdNum}-${prod.id}-${Date.now()}`,
              customer_id: custIdNum,
              customer_name: targetCust.name || targetCust.customer_name || 'Customer',
              customer_phone: targetCust.phone || '',
              customer_address: targetCust.address || '',
              flat_no: targetCust.flat_no || '',
              customer_route: targetCust.route || '',
              customer_category: targetCust.customer_category || 'HOUSE',
              billing_type: targetCust.billing_type || 'PREPAID',
              customer_serial_no: targetCust.serial_no || 0,
              zone_id: targetCust.zone_id || null,
              delivery_date: targetDate,
              product_id: prod.id,
              product_name_snapshot: prod.name,
              category_snapshot: prod.category,
              variant_snapshot: prod.variant_label,
              unit_volume_litres_snapshot: prod.unit_volume_litres,
              quantity: it.quantity,
              unit_price_snapshot: unitPrice,
              total_product_amount: prodTotal,
              delivery_charge_snapshot: delCharge,
              total_amount: parseFloat((prodTotal + delCharge).toFixed(2)),
              status: 'DELIVERED',
              product_image_url: prod.image_url || '',
              notes: extraForm.notes ? `Extra product: ${extraForm.notes}` : 'Extra product requested on delivery'
            });
          }
        }
        return next;
      });
    }

    const totalAddedUnits = selectedItems.reduce((s, it) => s + it.quantity, 0);
    setIsExtraModalOpen(false);
    setSubmittingExtra(false);
    setExtraQuantities({});
    showToast(`Added ${totalAddedUnits} extra item(s)!`);

    // 2. Background sync with server (merges authoritative delivery rows & exact Milk-rule charges)
    try {
      const payload = {
        customer_id: custIdNum,
        items: selectedItems,
        delivery_date: targetDate,
        status: 'DELIVERED',
        notes: extraForm.notes || 'Customer requested extra item'
      };

      const res = await api.post('/deliveries/extra', payload);
      if (targetDate === selectedDate && Array.isArray(res?.deliveries) && res.deliveries.length > 0) {
        mergeDeliveriesIntoState(res.deliveries, custIdNum, targetDate);
      }
    } catch (err) {
      setDeliveries(prevSnapshot);
      showToast(err.message || 'Failed to add extra product(s). Reverted.', 'error');
      alert(err.message || 'Failed to add extra product(s).');
    }
  };

  // True 1-click instant add from any product card inside Extra Product modal
  const handleQuickAddExtra = (product) => {
    if (!product || submittingExtra) return;
    submitExtraItems([{ product_id: product.id, quantity: 1 }]);
  };

  const handleSaveExtra = async (e) => {
    if (e) e.preventDefault();
    const selectedItems = Object.entries(extraQuantities)
      .map(([pId, qty]) => ({ product_id: parseInt(pId, 10), quantity: qty }))
      .filter((it) => it.quantity > 0);
    await submitExtraItems(selectedItems);
  };

  // Skip Modal Confirmation
  const handleOpenSkip = (target) => {
    setSelectedSkipTarget(target);
    setIsSkipOpen(true);
  };

  const handleConfirmSkip = async ({ reason, applyToRemainingMonth }) => {
    if (!selectedSkipTarget) return;
    const itemsToSkip = selectedSkipTarget.items ? selectedSkipTarget.items : [selectedSkipTarget];
    const itemIds = new Set(itemsToSkip.map((it) => it.id));
    const prevSnapshot = deliveries;

    // 1. Instant optimistic update
    setDeliveries((prev) =>
      prev.map((d) =>
        itemIds.has(d.id)
          ? { ...d, status: 'SKIPPED', total_product_amount: 0, delivery_charge_snapshot: 0, total_amount: 0, notes: reason || 'Customer requested skip' }
          : d
      )
    );
    setIsSkipOpen(false);
    showToast(`Marked delivery as SKIPPED for ${selectedSkipTarget.customer_name || 'customer'}.`);

    try {
      const res = await api.post('/deliveries/bulk-status', {
        deliveryIds: itemsToSkip.map((it) => it.id),
        status: 'SKIPPED',
        notes: reason || 'Customer requested skip'
      });
      if (res?.updatedDeliveries?.length) {
        mergeDeliveriesIntoState(res.updatedDeliveries);
      }
    } catch (err) {
      setDeliveries(prevSnapshot);
      alert(err.message || 'Failed to skip delivery');
    }
  };

  // Correction Modal
  const handleOpenCorrection = (del) => {
    setSelectedCorrectionDelivery(del);
    setIsCorrectionOpen(true);
  };

  // Bulk Order Management
  const handleOpenBulkModal = (bulkGroup) => {
    setBulkModalError('');
    setBulkModalCustomer(bulkGroup);
    const initialItems = (bulkGroup.items || []).map((it) => ({
      product_id: it.product_id,
      product_name: it.product_name_snapshot,
      variant_label: it.variant_snapshot,
      selling_price: it.unit_price_snapshot,
      quantity: it.quantity
    }));
    setBulkItems(initialItems);
    setNewBulkProductId(products.length > 0 ? products[0].id.toString() : '');
    setNewBulkQuantity(10);
    setIsBulkModalOpen(true);
  };

  const handleAddProductToBulkList = () => {
    if (!newBulkProductId) {
      setBulkModalError('Please select a product.');
      return;
    }
    const pid = parseInt(newBulkProductId, 10);
    const qty = parseInt(newBulkQuantity, 10);
    if (isNaN(qty) || qty <= 0) {
      setBulkModalError('Please enter a valid quantity.');
      return;
    }
    const prodObj = products.find((p) => p.id === pid);
    if (!prodObj) return;

    setBulkItems((prev) => {
      const idx = prev.findIndex((it) => it.product_id === pid);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], quantity: updated[idx].quantity + qty };
        return updated;
      }
      return [...prev, { product_id: pid, product_name: prodObj.name, variant_label: prodObj.variant_label, selling_price: prodObj.selling_price, quantity: qty }];
    });
    setBulkModalError('');
  };

  const handleSaveBulkProducts = async () => {
    if (!bulkModalCustomer) return;
    try {
      setSubmittingBulk(true);
      setBulkModalError('');
      const payload = {
        customer_id: bulkModalCustomer.customer_id,
        delivery_date: selectedDate,
        items: bulkItems.map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
        notes: 'Bulk Daily Order'
      };
      await api.post('/deliveries/bulk-manage', payload);
      setIsBulkModalOpen(false);
      showToast(`Today's products saved for ${bulkModalCustomer.customer_name}.`);
      refreshDeliveriesOnly();
    } catch (err) {
      setBulkModalError(err.message || 'Failed to save bulk products.');
    } finally {
      setSubmittingBulk(false);
    }
  };

  const handleDeliverBulkGroup = async (group) => {
    if (!group.items || group.items.length === 0) {
      handleOpenBulkModal(group);
      return;
    }
    try {
      await api.post('/deliveries/bulk-deliver', {
        customer_id: group.customer_id,
        delivery_date: selectedDate
      });
      showToast(`Bulk delivery for ${group.customer_name} marked as DELIVERED.`);
      refreshDeliveriesOnly();
    } catch (err) {
      alert(err.message || 'Failed to mark bulk delivery as delivered.');
    }
  };

  // Helper formatting for timestamps
  const formatTime = (isoString) => {
    if (!isoString) return '';
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  return (
    <div className="zone-delivery-container" style={{ padding: activeCustomer ? '10px 10px calc(110px + env(safe-area-inset-bottom, 24px)) 10px' : '16px 14px calc(110px + env(safe-area-inset-bottom, 24px)) 14px', maxWidth: '1440px', margin: '0 auto', minHeight: '100vh', background: 'var(--bg-main)', boxSizing: 'border-box' }}>
      {/* Toast Notification */}
      {toastMessage && (
        <div style={{
          position: 'fixed',
          top: '24px',
          right: '24px',
          zIndex: 9999,
          background: '#1e293b',
          color: 'white',
          padding: '12px 20px',
          borderRadius: '8px',
          boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
          fontSize: '0.9rem',
          fontWeight: '700',
          display: 'flex',
          alignItems: 'center',
          gap: '8px'
        }}>
          <CheckCircle2 size={18} color="#22c55e" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* HEADER: Title, Date, Route Selector & Delivery Boy Filter */}
      {/* ========================================================================= */}
      {!activeCustomer && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', marginBottom: '20px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'var(--primary-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--primary)' }}>
                <Truck size={22} />
              </div>
              <div>
                <h1 style={{ fontSize: '1.5rem', fontWeight: '900', color: 'var(--text-primary)', margin: 0, letterSpacing: '-0.02em' }}>
                  Daily Delivery Route
                </h1>
                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: '600' }}>
                  {formatDisplayDate(selectedDate)}
                </div>
              </div>
            </div>
          </div>

          {/* Date Stepper Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--bg-card)', padding: '6px 10px', borderRadius: '10px', border: '1px solid var(--border-color)', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <button
              onClick={handlePrevDay}
              className="btn btn-outline btn-sm"
              style={{ padding: '6px 8px', borderRadius: '6px', border: 'none', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              title="Previous Day"
            >
              <ChevronLeft size={16} />
            </button>

            <input
              type="date"
              value={selectedDate}
              max={userRole === 'DELIVERY_BOY' ? getLocalDateString() : undefined}
              onChange={(e) => {
                const val = e.target.value;
                if (userRole === 'DELIVERY_BOY' && val > getLocalDateString()) return;
                setSelectedDate(val);
              }}
              style={{ border: 'none', fontWeight: '800', fontSize: '0.9rem', color: 'var(--text-primary)', outline: 'none', background: 'transparent', cursor: 'pointer' }}
            />

            {/* Next Day button: hidden for Delivery Boy when on today or future */}
            {(userRole !== 'DELIVERY_BOY' || selectedDate < getLocalDateString()) && (
              <button
                onClick={handleNextDay}
                className="btn btn-outline btn-sm"
                style={{ padding: '6px 8px', borderRadius: '6px', border: 'none', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                title="Next Day"
              >
                <ChevronRight size={16} />
              </button>
            )}

            {selectedDate !== getLocalDateString() && (
              <button
                onClick={handleToday}
                className="btn btn-sm"
                style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', fontWeight: '700', padding: '4px 10px', fontSize: '0.78rem', borderRadius: '6px' }}
              >
                Today
              </button>
            )}
          </div>

          {/* Admin Delivery Boy filter */}
          {userRole === 'ADMIN' && deliveryBoys.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: '700', color: '#64748b' }}>Delivery Boy:</span>
              <select
                className="form-select"
                value={dboyFilter}
                onChange={(e) => setDboyFilter(e.target.value)}
                style={{ padding: '6px 12px', fontSize: '0.85rem', fontWeight: '700', borderRadius: '8px', border: '1px solid #cbd5e1' }}
              >
                <option value="">All Delivery Boys</option>
                {deliveryBoys.map((b) => (
                  <option key={b.id} value={b.id}>{b.name} ({b.phone})</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* REAL-TIME DELIVERY CALENDAR & MILK VACATION NOTIFICATION BANNERS */}
      {/* ========================================================================= */}
      {/* 1. DO NOT DELIVER TODAY BANNER */}
      {!activeCustomer && calendarNotifs?.pausedToday?.length > 0 && (
        <div style={{
          background: '#fef2f2',
          border: '1.5px solid #fecaca',
          borderRadius: '14px',
          padding: '14px 18px',
          marginBottom: '18px',
          boxShadow: '0 2px 8px rgba(220,38,38,0.06)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ width: '34px', height: '34px', borderRadius: '50%', background: '#fee2e2', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#dc2626' }}>
                <AlertTriangle size={18} />
              </div>
              <div>
                <span style={{ fontWeight: '900', color: '#991b1b', fontSize: '0.96rem' }}>
                  ⛔ DO NOT DELIVER TODAY — {calendarNotifs.pausedToday.length} Customer{calendarNotifs.pausedToday.length > 1 ? 's' : ''} on Milk Vacation / Paused
                </span>
                <div style={{ fontSize: '0.8rem', color: '#b91c1c' }}>
                  These customer(s) requested milk pause. Daily deliveries for today are marked as skipped (₹0).
                </div>
              </div>
            </div>
            <span style={{ fontSize: '0.75rem', fontWeight: 800, background: '#fee2e2', color: '#991b1b', padding: '4px 10px', borderRadius: '999px', border: '1px solid #fca5a5' }}>
              {calendarNotifs.pausedToday.length} Paused
            </span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {calendarNotifs.pausedToday.map((p) => (
              <div
                key={p.id}
                style={{
                  background: 'white',
                  border: '1px solid #fca5a5',
                  borderRadius: '8px',
                  padding: '6px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '0.82rem'
                }}
              >
                <span style={{ fontWeight: 800, color: '#b91c1c' }}>
                  {p.flat_no ? `Flat ${p.flat_no} — ` : ''}{p.customer_name}
                </span>
                <span style={{ color: '#64748b', fontSize: '0.75rem' }}>
                  ({p.zone_name || 'Zone'} • {p.start_date} to {p.end_date})
                </span>
                {p.gcal_url && (
                  <a
                    href={p.gcal_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open Google Calendar Event"
                    style={{ color: '#2563eb', display: 'inline-flex', alignItems: 'center' }}
                  >
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. RESUMES TOMORROW (1-DAY PRIOR NOTIFICATION FOR AGENT & DELIVERY BOY) */}
      {!activeCustomer && calendarNotifs?.resumingTomorrow?.length > 0 && (
        <div style={{
          background: '#eff6ff',
          border: '1.5px solid #bfdbfe',
          borderRadius: '14px',
          padding: '14px 18px',
          marginBottom: '18px',
          boxShadow: '0 2px 8px rgba(37,99,235,0.06)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ width: '34px', height: '34px', borderRadius: '50%', background: '#dbeafe', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#1d4ed8' }}>
                <Bell size={18} />
              </div>
              <div>
                <span style={{ fontWeight: '900', color: '#1e40af', fontSize: '0.96rem' }}>
                  🔔 PRIOR NOTICE: {calendarNotifs.resumingTomorrow.length} Customer{calendarNotifs.resumingTomorrow.length > 1 ? 's' : ''} Resume Delivery Tomorrow ({formatDisplayDate(calendarNotifs.resumingTomorrow[0]?.resume_date)})
                </span>
                <div style={{ fontSize: '0.8rem', color: '#2563eb' }}>
                  Pause ends today. Procure required milk stock today and ensure delivery boy resumes supply tomorrow morning.
                </div>
              </div>
            </div>
            <span style={{ fontSize: '0.75rem', fontWeight: 800, background: '#dbeafe', color: '#1e40af', padding: '4px 10px', borderRadius: '999px', border: '1px solid #93c5fd' }}>
              Action Required Today
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px' }}>
            {calendarNotifs.resumingTomorrow.map((r) => (
              <div
                key={r.id}
                style={{
                  background: 'white',
                  border: '1px solid #bfdbfe',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.85rem' }}>
                    {r.flat_no ? `Flat ${r.flat_no} — ` : ''}{r.customer_name}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#2563eb', fontWeight: 700, marginTop: '2px' }}>
                    📦 {r.products_summary || 'Daily Milk'}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>
                    {r.zone_name} • {r.route_name}
                  </div>
                </div>

                {r.gcal_resume_url && (
                  <a
                    href={r.gcal_resume_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-outline btn-sm"
                    style={{
                      padding: '4px 8px',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      borderRadius: '6px',
                      color: '#1d4ed8',
                      borderColor: '#bfdbfe',
                      background: '#eff6ff',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      textDecoration: 'none',
                      whiteSpace: 'nowrap'
                    }}
                    title="Add reminder to Google Calendar (mobile notification)"
                  >
                    <Calendar size={12} />
                    <span>Google Cal</span>
                  </a>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Route Hierarchy Bar (Routes -> Zones -> Customers -> Daily Deliveries) */}
      {!activeZone && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
          marginBottom: '16px',
          padding: '10px 16px',
          background: '#ffffff',
          borderRadius: '12px',
          border: '1px solid #e2e8f0',
          boxShadow: '0 1px 3px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '800', fontSize: '0.825rem', color: '#1e293b' }}>
            <RouteIcon size={18} color="#2563eb" />
            <span>{userRole === 'DELIVERY_BOY' ? 'Assigned Route:' : 'Route:'}</span>
          </div>

          {userRole === 'DELIVERY_BOY' ? (
            routes.length === 0 ? (
              <span style={{ fontSize: '0.85rem', color: '#dc2626', fontWeight: '700' }}>
                No route assigned. Please contact your Admin.
              </span>
            ) : (
              routes.map(r => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setSelectedRouteId(String(r.id));
                    handleSelectZone(null);
                  }}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '999px',
                    fontSize: '0.825rem',
                    fontWeight: '700',
                    border: String(selectedRouteId) === String(r.id) ? '2px solid #2563eb' : '1px solid #cbd5e1',
                    background: String(selectedRouteId) === String(r.id) ? '#eff6ff' : '#f8fafc',
                    color: String(selectedRouteId) === String(r.id) ? '#1d4ed8' : '#475569',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <span>{r.name}</span>
                  <span style={{ fontSize: '0.725rem', background: '#dbeafe', color: '#1e40af', padding: '1px 6px', borderRadius: '999px' }}>
                    {r.zone_count || 0} zones
                  </span>
                </button>
              ))
            )
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setSelectedRouteId('ALL');
                  handleSelectZone(null);
                }}
                style={{
                  padding: '5px 12px',
                  borderRadius: '999px',
                  fontSize: '0.8rem',
                  fontWeight: '700',
                  border: selectedRouteId === 'ALL' ? '2px solid #2563eb' : '1px solid #cbd5e1',
                  background: selectedRouteId === 'ALL' ? '#eff6ff' : '#f8fafc',
                  color: selectedRouteId === 'ALL' ? '#1d4ed8' : '#475569',
                  cursor: 'pointer'
                }}
              >
                All Routes ({routes.length})
              </button>
              {routes.map(r => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setSelectedRouteId(String(r.id));
                    handleSelectZone(null);
                  }}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '999px',
                    fontSize: '0.8rem',
                    fontWeight: '700',
                    border: String(selectedRouteId) === String(r.id) ? '2px solid #2563eb' : '1px solid #cbd5e1',
                    background: String(selectedRouteId) === String(r.id) ? '#eff6ff' : '#f8fafc',
                    color: String(selectedRouteId) === String(r.id) ? '#1d4ed8' : '#475569',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <span>{r.name}</span>
                  <span style={{ fontSize: '0.725rem', background: '#dbeafe', color: '#1e40af', padding: '1px 6px', borderRadius: '999px' }}>
                    {r.zone_count || 0}
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUMMARY BANNER: Zone progress + 4 KPI Stat Counters (Level 1 Zones Screen ONLY) */}
      {/* ========================================================================= */}
      {!activeZone && (
        <div style={{
          background: 'var(--bg-card)',
          borderRadius: '14px',
          border: '1px solid var(--border-color)',
          padding: '16px 20px',
          marginBottom: '24px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.03)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '20px',
          alignItems: 'center'
        }}>
          {/* Left: Overall Zones Completion */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderRight: '1px solid var(--border-color)', paddingRight: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: '800', fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                {routeSummary.completedZones} of {routeSummary.totalZones} zones completed
              </span>
              <span style={{ fontWeight: '900', color: 'var(--primary)', fontSize: '0.95rem' }}>
                {routeSummary.overallPercent}%
              </span>
            </div>
            <div style={{ width: '100%', height: '10px', background: 'var(--bg-surface)', borderRadius: '999px', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${routeSummary.overallPercent}%`,
                  height: '100%',
                  background: routeSummary.overallPercent === 100 ? '#10b981' : 'var(--primary)',
                  borderRadius: '999px',
                  transition: 'width 0.4s ease'
                }}
              />
            </div>
          </div>

          {/* Right: 4 Metric Badges */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            {/* Total Scheduled */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 120px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'var(--primary-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--primary)' }}>
                <ShoppingBag size={20} />
              </div>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total</div>
                <div style={{ fontSize: '1.25rem', fontWeight: '900', color: 'var(--text-primary)' }}>{routeSummary.totalScheduled}</div>
              </div>
            </div>

            {/* Delivered */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 120px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'var(--secondary-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--secondary)' }}>
                <CheckCircle2 size={20} />
              </div>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Delivered</div>
                <div style={{ fontSize: '1.25rem', fontWeight: '900', color: 'var(--secondary)' }}>{routeSummary.deliveredCount}</div>
              </div>
            </div>

            {/* Pending */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 120px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'var(--accent-amber-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-amber)' }}>
                <Clock size={20} />
              </div>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Pending</div>
                <div style={{ fontSize: '1.25rem', fontWeight: '900', color: 'var(--accent-amber)' }}>{routeSummary.pendingCount}</div>
              </div>
            </div>

            {/* Skipped */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 120px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'var(--accent-red-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-red)' }}>
                <XCircle size={20} />
              </div>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Skipped</div>
                <div style={{ fontSize: '1.25rem', fontWeight: '900', color: 'var(--accent-red)' }}>{routeSummary.skippedCount}</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MAIN VIEW: EITHER APARTMENT ZONES LIST OR ACTIVE OPEN ZONE CUSTOMERS       */}
      {/* ========================================================================= */}
      {!activeZone ? (
        /* ---------------------------------------------------- */
        /* VIEW 1: APARTMENT / VILLA ZONES OVERVIEW LIST        */
        /* ---------------------------------------------------- */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
          {/* Header & Controls */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                background: 'var(--primary-light)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--primary)',
                flexShrink: 0
              }}>
                <MapPin size={18} />
              </div>
              <h2 style={{
                fontSize: '1.1rem',
                fontWeight: '900',
                color: 'var(--text-primary)',
                margin: 0,
                whiteSpace: 'nowrap'
              }}>
                Apartment / Villa Zones
              </h2>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginLeft: 'auto' }}>
              {userRole !== 'DELIVERY_BOY' && (
                <>
                  <button
                    type="button"
                    onClick={handleOpenAddZone}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '0.78rem',
                      fontWeight: '700',
                      padding: '6px 12px',
                      borderRadius: '8px',
                      border: 'none',
                      background: '#2563eb',
                      color: 'white',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap'
                    }}
                    title="Create a new apartment or villa community zone"
                  >
                    <PlusCircle size={14} /> Add Zone
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowManageZonesModal(true)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '0.78rem',
                      fontWeight: '700',
                      padding: '6px 10px',
                      borderRadius: '8px',
                      border: '1px solid #fecaca',
                      background: '#fef2f2',
                      color: '#dc2626',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap'
                    }}
                    title="Delete or manage unneeded zones"
                  >
                    <Trash2 size={14} /> Delete Zones
                  </button>
                </>
              )}

              <select
                value={routeSortOrder}
                onChange={(e) => setRouteSortOrder(e.target.value)}
                style={{
                  fontSize: '0.8rem',
                  fontWeight: '700',
                  padding: '6px 10px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-input)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  outline: 'none',
                  whiteSpace: 'nowrap'
                }}
              >
                <option value="ROUTE_ORDER">⇅ Route Order</option>
                <option value="NAME">Name (A-Z)</option>
                <option value="PENDING">Most Pending</option>
              </select>
            </div>
          </div>

          {/* Search Zones */}
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input
              type="text"
              placeholder="Search apartment, villa, zone..."
              value={zoneSearchQuery}
              onChange={(e) => setZoneSearchQuery(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 12px 8px 36px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
                fontWeight: '600',
                outline: 'none',
                background: 'var(--bg-input)',
                color: 'var(--text-primary)'
              }}
            />
          </div>

          {/* Zones Card Stack */}
          {displayedZones.length === 0 ? (
            userRole === 'DELIVERY_BOY' && routes.length === 0 ? (
              <div style={{
                background: 'white',
                padding: '48px 24px',
                textAlign: 'center',
                borderRadius: '16px',
                border: '1.5px dashed #cbd5e1',
                color: '#64748b'
              }}>
                <div style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: '50%',
                  background: '#eff6ff',
                  color: '#2563eb',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 16px'
                }}>
                  <RouteIcon size={28} />
                </div>
                <h3 style={{ margin: '0 0 6px 0', fontSize: '1.15rem', fontWeight: '800', color: '#0f172a' }}>
                  No route assigned. Please contact your Admin.
                </h3>
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#64748b' }}>
                  Once your Parlour Admin assigns you to a route, your assigned zones and daily customer deliveries will appear here.
                </p>
              </div>
            ) : userRole === 'DELIVERY_BOY' ? (
              <div style={{
                background: 'white',
                padding: '40px 24px',
                textAlign: 'center',
                borderRadius: '16px',
                border: '1.5px dashed #cbd5e1',
                color: '#64748b'
              }}>
                <Building2 size={36} color="#94a3b8" style={{ margin: '0 auto 12px' }} />
                <h3 style={{ margin: '0 0 6px 0', fontSize: '1.05rem', fontWeight: '800', color: '#0f172a' }}>
                  No zones in this route yet
                </h3>
                <p style={{ margin: 0, fontSize: '0.85rem', color: '#64748b' }}>
                  Your assigned route does not contain any zones yet. Please contact your Admin.
                </p>
              </div>
            ) : (
              <div style={{ background: 'var(--bg-card)', padding: '30px', textAlign: 'center', borderRadius: '12px', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>
                {zoneSearchQuery ? `No zones found matching "${zoneSearchQuery}".` : 'No zones found for this route.'}
              </div>
            )
          ) : (
            displayedZones.map((zone, idx) => {
              const isSelected = activeZone?.key === zone.key;
              return (
                <div
                  key={zone.key}
                  onClick={() => handleSelectZone(zone.key)}
                  style={{
                    background: 'white',
                    borderRadius: '14px',
                    border: isSelected ? '2px solid #f59e0b' : '1px solid #e2e8f0',
                    boxShadow: isSelected ? '0 4px 16px rgba(245, 158, 11, 0.15)' : '0 1px 4px rgba(0,0,0,0.03)',
                    padding: '14px 16px',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px'
                  }}
                >
                  {/* Top: Building Thumbnail + Full-Width Zone Info */}
                  <div style={{ display: 'flex', gap: '14px', alignItems: 'flex-start', width: '100%' }}>
                    {/* Building Thumbnail */}
                    <ZoneBuildingThumbnail name={zone.name} index={idx} />

                    {/* Zone Info */}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '3px' }}>
                        <span style={{
                          width: '22px',
                          height: '22px',
                          borderRadius: '999px',
                          background: isSelected ? '#f59e0b' : '#2563eb',
                          color: 'white',
                          fontSize: '0.72rem',
                          fontWeight: '900',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0
                        }}>
                          {zone.route_order || (idx + 1)}
                        </span>
                        <h3 style={{
                          fontSize: '1.05rem',
                          fontWeight: '800',
                          color: '#0f172a',
                          margin: 0,
                          lineHeight: 1.3
                        }}>
                          {zone.name}
                        </h3>
                      </div>

                      <div style={{
                        fontSize: '0.78rem',
                        color: '#64748b',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        marginTop: '2px'
                      }}>
                        {zone.address || 'General delivery area'}
                      </div>

                      <div style={{
                        fontSize: '0.78rem',
                        color: '#475569',
                        fontWeight: '700',
                        marginTop: '5px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap'
                      }}>
                        {zone.totalStops > 0 ? (
                          <>
                            <span>{zone.totalStops} deliveries</span>
                            {zone.assignedCustomersCount > 0 && (
                              <span style={{ color: '#64748b' }}>({zone.assignedCustomersCount} cust)</span>
                            )}
                            <span style={{ color: '#cbd5e1' }}>•</span>
                            <span style={{ color: '#16a34a' }}>{zone.deliveredStops} delivered</span>
                            <span style={{ color: '#cbd5e1' }}>•</span>
                            <span style={{ color: '#d97706' }}>{zone.pendingStops} pending</span>
                          </>
                        ) : zone.assignedCustomersCount > 0 ? (
                          <>
                            <span style={{ color: '#0f172a', fontWeight: '800' }}>{zone.assignedCustomersCount} customer{zone.assignedCustomersCount !== 1 ? 's' : ''} assigned</span>
                            <span style={{ color: '#cbd5e1' }}>•</span>
                            <span style={{ color: '#64748b' }}>0 deliveries for this date</span>
                          </>
                        ) : (
                          <span style={{ color: '#94a3b8' }}>0 customers assigned • 0 deliveries</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Bottom: Progress Bar + Action Buttons */}
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    paddingTop: '10px',
                    borderTop: '1px solid #f1f5f9',
                    flexWrap: 'wrap'
                  }}>
                    {/* Progress Bar */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 120px' }}>
                      <div style={{ flex: 1, height: '6px', background: '#f1f5f9', borderRadius: '999px', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${zone.progressPercent}%`,
                            height: '100%',
                            background: zone.progressPercent === 100 ? '#10b981' : isSelected ? '#f59e0b' : '#3b82f6',
                            borderRadius: '999px',
                            transition: 'width 0.3s ease'
                          }}
                        />
                      </div>
                      <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#64748b', minWidth: '32px' }}>
                        {zone.progressPercent}%
                      </span>
                    </div>

                    {/* Actions */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto', flexShrink: 0 }}>
                      {userRole !== 'DELIVERY_BOY' && zone.id && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => handleOpenEditZone(zone, e)}
                            style={{
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              border: '1px solid #bfdbfe',
                              padding: '6px 12px',
                              borderRadius: '8px',
                              fontSize: '0.78rem',
                              fontWeight: '700',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              cursor: 'pointer'
                            }}
                            title={`Edit Zone "${zone.name}"`}
                          >
                            <Edit3 size={13} />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => handleDeleteZone(zone.id, zone.name, e)}
                            style={{
                              background: '#fef2f2',
                              color: '#dc2626',
                              border: '1px solid #fecaca',
                              padding: '6px 12px',
                              borderRadius: '8px',
                              fontSize: '0.78rem',
                              fontWeight: '700',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              cursor: 'pointer'
                            }}
                            title={`Delete Zone "${zone.name}"`}
                          >
                            <Trash2 size={13} />
                            <span>Delete</span>
                          </button>
                        </>
                      )}

                      {zone.isCompleted && zone.totalStops > 0 ? (
                        <div style={{
                          background: '#dcfce7',
                          color: '#15803d',
                          padding: '6px 14px',
                          borderRadius: '8px',
                          fontSize: '0.78rem',
                          fontWeight: '800',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px',
                          whiteSpace: 'nowrap'
                        }}>
                          <Check size={14} /> Completed
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{
                            background: isSelected ? '#d97706' : '#2563eb',
                            borderColor: isSelected ? '#b45309' : '#1d4ed8',
                            fontSize: '0.78rem',
                            fontWeight: '800',
                            padding: '6px 14px',
                            borderRadius: '8px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          <span>Open Zone</span>
                          <ArrowRight size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : !activeCustomer ? (
        /* ------------------------------------------------------------------------- */
        /* LEVEL 2: DEDICATED CUSTOMER-ONLY LIST INSIDE SELECTED ZONE                */
        /* (Strict Rule: NO product details, images, rows, or delivery controls)     */
        /* ------------------------------------------------------------------------- */
        <div style={{
          background: 'white',
          borderRadius: '16px',
          border: '1px solid #e2e8f0',
          padding: '16px',
          boxShadow: '0 4px 20px rgba(0,0,0,0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
          width: '100%',
          maxWidth: '100%',
          boxSizing: 'border-box'
        }}>
          {/* Top Bar inside Active Zone */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <button
              type="button"
              onClick={() => handleSelectZone(null)}
              style={{
                background: '#eff6ff',
                border: '1.5px solid #bfdbfe',
                borderRadius: '8px',
                cursor: 'pointer',
                color: '#1d4ed8',
                fontWeight: '800',
                fontSize: '0.88rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 14px'
              }}
            >
              <ArrowLeft size={16} />
              <span>Back to All Zones</span>
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {userRole !== 'DELIVERY_BOY' && activeZone?.id && (
                <button
                  type="button"
                  onClick={handleOpenAssignCustomerModal}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '0.75rem',
                    fontWeight: '700',
                    padding: '5px 10px',
                    borderRadius: '6px',
                    border: '1px solid #93c5fd',
                    background: '#eff6ff',
                    color: '#1d4ed8',
                    cursor: 'pointer'
                  }}
                  title="Assign a customer to this apartment/zone"
                >
                  <UserPlus size={13} /> Assign Customer
                </button>
              )}

              {userRole !== 'DELIVERY_BOY' && activeZone?.id && (
                <button
                  type="button"
                  onClick={(e) => handleDeleteZone(activeZone.id, activeZone.name, e)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '0.75rem',
                    fontWeight: '700',
                    padding: '5px 8px',
                    borderRadius: '6px',
                    border: '1px solid #fecaca',
                    background: '#fef2f2',
                    color: '#dc2626',
                    cursor: 'pointer'
                  }}
                  title={`Delete Zone "${activeZone.name}"`}
                >
                  <Trash2 size={13} /> Delete Zone
                </button>
              )}

              <span style={{
                background: '#eff6ff',
                color: '#1d4ed8',
                border: '1px solid #bfdbfe',
                padding: '3px 10px',
                borderRadius: '999px',
                fontSize: '0.75rem',
                fontWeight: '800'
              }}>
                Route #{activeZone.route_order || 1}
              </span>
            </div>
          </div>

          {/* Zone Title & Location */}
          <div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: '900', color: '#0f172a', margin: '0 0 4px 0', wordBreak: 'break-word' }}>
              {activeZone.name}
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#64748b', fontSize: '0.82rem' }}>
              <MapPin size={13} color="#94a3b8" />
              <span>{activeZone.address}</span>
            </div>
          </div>

          {/* Compact Zone-Specific Completion Progress Bar & Counts */}
          <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #f1f5f9' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem', fontWeight: '800', marginBottom: '8px' }}>
              <span style={{ color: '#334155' }}>
                {activeZone.deliveredStops} of {activeZone.totalStops} deliveries completed
              </span>
              <span style={{ color: '#2563eb' }}>{activeZone.progressPercent}%</span>
            </div>
            <div style={{ width: '100%', height: '8px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden', marginBottom: '10px' }}>
              <div
                style={{
                  width: `${activeZone.progressPercent}%`,
                  height: '100%',
                  background: activeZone.progressPercent === 100 ? '#10b981' : '#2563eb',
                  borderRadius: '999px',
                  transition: 'width 0.3s ease'
                }}
              />
            </div>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '0.75rem', fontWeight: '700', color: '#64748b' }}>
              <span>Total: <strong style={{ color: '#0f172a' }}>{activeZone.totalStops}</strong></span>
              <span>• Delivered: <strong style={{ color: '#16a34a' }}>{activeZone.deliveredStops}</strong></span>
              <span>• Pending: <strong style={{ color: '#d97706' }}>{activeZone.pendingStops}</strong></span>
              {activeZone.skippedStops > 0 && <span>• Skipped: <strong style={{ color: '#dc2626' }}>{activeZone.skippedStops}</strong></span>}
            </div>
          </div>

          {/* Category Tabs: All, House Customers, Bulk Customers */}
          <div style={{ display: 'flex', gap: '8px', borderBottom: '2px solid #f1f5f9', paddingBottom: '4px', overflowX: 'auto' }}>
            <button
              type="button"
              onClick={() => setCustomerCategoryTab('ALL')}
              style={{
                background: 'none',
                border: 'none',
                fontWeight: 800,
                fontSize: '0.88rem',
                color: customerCategoryTab === 'ALL' ? '#2563eb' : '#64748b',
                borderBottom: customerCategoryTab === 'ALL' ? '2.5px solid #2563eb' : '2.5px solid transparent',
                padding: '4px 10px 8px 10px',
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              All Customers ({activeZone.totalStops})
            </button>
            <button
              type="button"
              onClick={() => setCustomerCategoryTab('HOUSE')}
              style={{
                background: 'none',
                border: 'none',
                fontWeight: 800,
                fontSize: '0.88rem',
                color: customerCategoryTab === 'HOUSE' ? '#2563eb' : '#64748b',
                borderBottom: customerCategoryTab === 'HOUSE' ? '2.5px solid #2563eb' : '2.5px solid transparent',
                padding: '4px 10px 8px 10px',
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              House Customers ({houseCount})
            </button>
            {bulkCount > 0 && (
              <button
                type="button"
                onClick={() => setCustomerCategoryTab('BULK')}
                style={{
                  background: 'none',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  color: customerCategoryTab === 'BULK' ? '#7c3aed' : '#64748b',
                  borderBottom: customerCategoryTab === 'BULK' ? '2.5px solid #7c3aed' : '2.5px solid transparent',
                  padding: '4px 10px 8px 10px',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                Bulk Customers ({bulkCount})
              </button>
            )}
          </div>

          {/* Search Customers in this Zone */}
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input
              type="text"
              placeholder="Search customer, flat no, or phone..."
              value={customerSearchQuery}
              onChange={(e) => setCustomerSearchQuery(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 14px 10px 38px',
                borderRadius: '10px',
                border: '1.5px solid #cbd5e1',
                fontSize: '0.88rem',
                fontWeight: '600',
                outline: 'none',
                background: '#f8fafc'
              }}
            />
          </div>

          {/* Filter Tabs / Pills */}
          <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
            <button
              onClick={() => setCustomerStatusFilter('ALL')}
              style={{
                padding: '6px 14px',
                borderRadius: '999px',
                fontSize: '0.8rem',
                fontWeight: '800',
                border: 'none',
                cursor: 'pointer',
                background: customerStatusFilter === 'ALL' ? '#1e293b' : '#f1f5f9',
                color: customerStatusFilter === 'ALL' ? 'white' : '#475569',
                whiteSpace: 'nowrap'
              }}
            >
              All ({activeZone.totalStops})
            </button>
            <button
              onClick={() => setCustomerStatusFilter('PENDING')}
              style={{
                padding: '6px 14px',
                borderRadius: '999px',
                fontSize: '0.8rem',
                fontWeight: '800',
                border: 'none',
                cursor: 'pointer',
                background: customerStatusFilter === 'PENDING' ? '#f59e0b' : '#fef3c7',
                color: customerStatusFilter === 'PENDING' ? 'white' : '#b45309',
                whiteSpace: 'nowrap'
              }}
            >
              Pending ({activeZone.pendingStops})
            </button>
            <button
              onClick={() => setCustomerStatusFilter('DELIVERED')}
              style={{
                padding: '6px 14px',
                borderRadius: '999px',
                fontSize: '0.8rem',
                fontWeight: '800',
                border: 'none',
                cursor: 'pointer',
                background: customerStatusFilter === 'DELIVERED' ? '#16a34a' : '#dcfce7',
                color: customerStatusFilter === 'DELIVERED' ? 'white' : '#15803d',
                whiteSpace: 'nowrap'
              }}
            >
              Delivered ({activeZone.deliveredStops})
            </button>
            {activeZone.customerGroups.some((c) => c.hasSpecialInstructions) && (
              <button
                onClick={() => setCustomerStatusFilter('SPECIAL')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '999px',
                  fontSize: '0.8rem',
                  fontWeight: '800',
                  border: 'none',
                  cursor: 'pointer',
                  background: customerStatusFilter === 'SPECIAL' ? '#7c3aed' : '#f3e8ff',
                  color: customerStatusFilter === 'SPECIAL' ? 'white' : '#6b21a8',
                  whiteSpace: 'nowrap'
                }}
              >
                Special Instructions
              </button>
            )}
            {activeZone.skippedStops > 0 && (
              <button
                onClick={() => setCustomerStatusFilter('SKIPPED')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '999px',
                  fontSize: '0.8rem',
                  fontWeight: '800',
                  border: 'none',
                  cursor: 'pointer',
                  background: customerStatusFilter === 'SKIPPED' ? '#dc2626' : '#fee2e2',
                  color: customerStatusFilter === 'SKIPPED' ? 'white' : '#b91c1c',
                  whiteSpace: 'nowrap'
                }}
              >
                Skipped ({activeZone.skippedStops})
              </button>
            )}
          </div>

          {/* Customer Cards List (Level 2: NO PRODUCT DETAILS) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {activeZone.customerGroups.length === 0 ? (
              activeZone.assignedCustomersCount > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', margin: '10px 0' }}>
                  <div style={{
                    padding: '18px 22px',
                    background: '#eff6ff',
                    borderRadius: '14px',
                    border: '1.5px solid #bfdbfe',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px'
                  }}>
                    <div>
                      <div style={{ fontSize: '1.05rem', fontWeight: '900', color: '#1e40af', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Building2 size={20} />
                        {activeZone.assignedCustomersCount} Resident{activeZone.assignedCustomersCount !== 1 ? 's' : ''} Assigned to {activeZone.name}
                      </div>
                      <p style={{ margin: '4px 0 0 0', fontSize: '0.85rem', color: '#3b82f6', fontWeight: '600' }}>
                        0 delivery records found for selected date ({formatDisplayDate(selectedDate)}). You can sync daily deliveries below.
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => fetchData(false)}
                        style={{
                          padding: '8px 16px',
                          borderRadius: '8px',
                          background: '#2563eb',
                          color: 'white',
                          border: 'none',
                          fontWeight: '800',
                          fontSize: '0.85rem',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px'
                        }}
                      >
                        <RefreshCw size={15} /> Refresh / Sync Deliveries
                      </button>
                      {userRole !== 'DELIVERY_BOY' && (
                        <button
                          type="button"
                          onClick={handleOpenAssignCustomerModal}
                          style={{
                            padding: '8px 14px',
                            borderRadius: '8px',
                            background: 'white',
                            color: '#1e40af',
                            border: '1px solid #93c5fd',
                            fontWeight: '800',
                            fontSize: '0.85rem',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px'
                          }}
                        >
                          <UserPlus size={15} /> Add Another Resident
                        </button>
                      )}
                    </div>
                  </div>

                  {/* List of Assigned Customers */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px' }}>
                    {(activeZone.mappedCustomers || []).map((c) => (
                      <div
                        key={c.id}
                        style={{
                          background: 'white',
                          borderRadius: '12px',
                          border: '1px solid #e2e8f0',
                          padding: '16px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <div>
                            {c.flat_no && (
                              <span style={{
                                display: 'inline-block',
                                background: '#f1f5f9',
                                color: '#0f172a',
                                fontWeight: '900',
                                fontSize: '0.75rem',
                                padding: '2px 8px',
                                borderRadius: '6px',
                                marginBottom: '4px'
                              }}>
                                Flat/Villa #{c.flat_no}
                              </span>
                            )}
                            <h4 style={{ margin: 0, fontSize: '0.98rem', fontWeight: '800', color: '#0f172a' }}>
                              {c.name}
                            </h4>
                          </div>
                          <span style={{
                            fontSize: '0.72rem',
                            fontWeight: '800',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: c.status === 'ACTIVE' ? '#dcfce7' : '#fee2e2',
                            color: c.status === 'ACTIVE' ? '#15803d' : '#b91c1c'
                          }}>
                            {c.status || 'ACTIVE'}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.8rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Phone size={13} color="#94a3b8" />
                          <span>{c.phone || 'No phone'}</span>
                        </div>
                        {c.address && (
                          <div style={{ fontSize: '0.78rem', color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.address}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div style={{
                  padding: '48px 24px',
                  textAlign: 'center',
                  background: '#f8fafc',
                  borderRadius: '16px',
                  border: '2px dashed #cbd5e1',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '12px',
                  margin: '10px 0'
                }}>
                  <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#2563eb' }}>
                    <Building2 size={30} />
                  </div>
                  <div style={{ fontSize: '1.15rem', fontWeight: '900', color: '#0f172a' }}>
                    "{activeZone.name}" is Saved & Ready!
                  </div>
                  <p style={{ margin: 0, fontSize: '0.88rem', color: '#64748b', maxWidth: '440px', lineHeight: 1.5 }}>
                    This apartment or villa community is saved in your database. No customers are currently assigned to it. Assign flats or villas to view deliveries here.
                  </p>
                  {userRole !== 'DELIVERY_BOY' && (
                    <button
                      type="button"
                      onClick={handleOpenAssignCustomerModal}
                      style={{
                        marginTop: '6px',
                        padding: '8px 18px',
                        borderRadius: '8px',
                        background: '#2563eb',
                        color: 'white',
                        border: 'none',
                        fontWeight: '800',
                        fontSize: '0.88rem',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        boxShadow: '0 2px 8px rgba(37,99,235,0.25)'
                      }}
                    >
                      <UserPlus size={16} /> Assign Customer to {activeZone.name}
                    </button>
                  )}
                </div>
              )
            ) : activeZoneCustomers.length === 0 ? (
              <div style={{ padding: '40px', textAlign: 'center', background: '#f8fafc', borderRadius: '12px', color: '#64748b' }}>
                No customer deliveries match the selected filters.
              </div>
            ) : (
              activeZoneCustomers.map((cust) => {
                const isDelivered = cust.status === 'DELIVERED';
                const isSkipped = cust.status === 'SKIPPED';
                const isBulk = cust.customer_category === 'BULK_HOTEL';

                return (
                  <div
                    key={cust.customer_id}
                    onClick={() => setSelectedCustomerId(cust.customer_id)}
                    style={{
                      background: 'white',
                      border: isDelivered ? '1.5px solid #bbf7d0' : isSkipped ? '1.5px solid #fecaca' : '1.5px solid #e2e8f0',
                      borderRadius: '14px',
                      padding: '16px',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.03)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {/* Top Row: Prominent Flat / House Badge + Customer Name + Category + Status */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        {/* Prominent Flat / House Badge */}
                        <span style={{
                          background: '#eff6ff',
                          color: '#1d4ed8',
                          border: '1.5px solid #bfdbfe',
                          fontSize: '0.88rem',
                          fontWeight: '900',
                          padding: '3px 10px',
                          borderRadius: '8px',
                          letterSpacing: '0.02em'
                        }}>
                          {cust.flat_no ? `${cust.flat_no.toLowerCase().includes('flat') || cust.flat_no.toLowerCase().includes('villa') ? '' : 'Flat '}${cust.flat_no}` : (cust.customer_address ? cust.customer_address.split(',')[0] : 'House')}
                        </span>

                        <h3 style={{ fontSize: '1.08rem', fontWeight: 900, color: '#0f172a', margin: 0 }}>
                          {cust.customer_name}
                        </h3>

                        {isBulk && (
                          <span style={{ background: '#f3e8ff', color: '#7c3aed', fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: '4px' }}>
                            Bulk Hotel
                          </span>
                        )}
                        {cust.billing_type === 'DAILY' && (
                          <span style={{ background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa', fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: '4px' }}>
                            Daily Pay
                          </span>
                        )}
                        {cust.billing_type === 'COUPON' && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                            <span style={{
                              background: (cust.coupon_balance || 0) <= 0 ? '#fef2f2' : '#ecfdf5',
                              color: (cust.coupon_balance || 0) <= 0 ? '#b91c1c' : '#047857',
                              border: (cust.coupon_balance || 0) <= 0 ? '1px solid #fecaca' : '1px solid #a7f3d0',
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              padding: '2px 8px',
                              borderRadius: '4px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}>
                              🎟️ {(cust.coupon_balance || 0) <= 0 ? '0 Coupons (Exhausted)' : `${cust.coupon_balance} total`}
                            </span>
                            {(cust.coupon_balance || 0) > 0 && cust.coupon_breakdown?.by_category && (
                              <>
                                <span style={{
                                  background: (cust.coupon_breakdown.by_category.Milk || 0) > 0 ? '#f0fdf4' : '#fef2f2',
                                  color: (cust.coupon_breakdown.by_category.Milk || 0) > 0 ? '#15803d' : '#b91c1c',
                                  border: (cust.coupon_breakdown.by_category.Milk || 0) > 0 ? '1px solid #bbf7d0' : '1px solid #fecaca',
                                  fontSize: '0.70rem',
                                  fontWeight: 800,
                                  padding: '2px 6px',
                                  borderRadius: '4px'
                                }}>
                                  🥛 Milk: {cust.coupon_breakdown.by_category.Milk || 0}
                                </span>
                                {(cust.coupon_breakdown.by_category.Curd !== undefined || cust.items.some(it => (it.category_snapshot || '').toLowerCase().includes('curd') || (it.product_name_snapshot || '').toLowerCase().includes('curd'))) && (
                                  <span style={{
                                    background: (cust.coupon_breakdown.by_category.Curd || 0) > 0 ? '#eff6ff' : '#fff7ed',
                                    color: (cust.coupon_breakdown.by_category.Curd || 0) > 0 ? '#1d4ed8' : '#c2410c',
                                    border: (cust.coupon_breakdown.by_category.Curd || 0) > 0 ? '1px solid #bfdbfe' : '1px solid #fed7aa',
                                    fontSize: '0.70rem',
                                    fontWeight: 800,
                                    padding: '2px 6px',
                                    borderRadius: '4px'
                                  }}>
                                    🥣 Curd: {cust.coupon_breakdown.by_category.Curd || 0}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Status & Payment Badges */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {/* Daily / Spot Payment Status Badge */}
                        {cust.paidTodayAmount > 0 ? (
                          <span
                            style={{
                              background: '#ecfdf5',
                              color: '#047857',
                              border: '1px solid #a7f3d0',
                              padding: '4px 10px',
                              borderRadius: '999px',
                              fontSize: '0.78rem',
                              fontWeight: 800,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                            title={`Paid to ${cust.todayPayments[0]?.recorded_by_name || 'Delivery Boy'} via ${cust.todayPayments[0]?.payment_method || 'Cash'}`}
                          >
                            <Wallet size={12} />
                            <span>Paid ₹{cust.paidTodayAmount.toFixed(2)} to {cust.todayPayments[0]?.recorded_by_name || 'Delivery Boy'}</span>
                          </span>
                        ) : cust.billing_type === 'DAILY' ? (
                          <span
                            style={{
                              background: '#fff7ed',
                              color: '#c2410c',
                              border: '1px solid #fed7aa',
                              padding: '4px 10px',
                              borderRadius: '999px',
                              fontSize: '0.78rem',
                              fontWeight: 800,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                          >
                            <Wallet size={12} />
                            <span>To Collect: ₹{cust.totalAmount?.toFixed(2) || '0.00'}</span>
                          </span>
                        ) : null}

                        {calendarNotifs?.pausedToday?.some(p => String(p.customer_id) === String(cust.customer_id)) ? (
                          <span style={{
                            background: '#fee2e2',
                            color: '#991b1b',
                            border: '1px solid #fecaca',
                            padding: '4px 10px',
                            borderRadius: '999px',
                            fontSize: '0.78rem',
                            fontWeight: 900,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}>
                            <AlertTriangle size={13} color="#dc2626" />
                            <span>⛔ Paused Today</span>
                          </span>
                        ) : isDelivered ? (
                          <span style={{
                            background: '#dcfce7',
                            color: '#15803d',
                            padding: '4px 12px',
                            borderRadius: '999px',
                            fontSize: '0.8rem',
                            fontWeight: 800,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}>
                            <Check size={14} /> Delivered
                          </span>
                        ) : isSkipped ? (
                          <span style={{
                            background: '#fee2e2',
                            color: '#b91c1c',
                            padding: '4px 12px',
                            borderRadius: '999px',
                            fontSize: '0.8rem',
                            fontWeight: 800,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}>
                            <XCircle size={14} /> Skipped
                          </span>
                        ) : (
                          <span style={{
                            background: '#fef3c7',
                            color: '#b45309',
                            padding: '4px 12px',
                            borderRadius: '999px',
                            fontSize: '0.8rem',
                            fontWeight: 800
                          }}>
                            Pending
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Address */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', color: '#64748b' }}>
                      <MapPin size={13} color="#94a3b8" style={{ flexShrink: 0 }} />
                      <span style={{ wordBreak: 'break-word' }}>{cust.customer_address}</span>
                    </div>

                    {/* Special Instruction alert pill on Level 2 (if any) */}
                    {cust.hasSpecialInstructions && (
                      <div style={{
                        background: '#fffbeb',
                        border: '1px solid #fde68a',
                        borderRadius: '8px',
                        padding: '6px 10px',
                        fontSize: '0.78rem',
                        color: '#b45309',
                        fontWeight: '700',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}>
                        <span>📝 {cust.specialInstructions || 'Special delivery instructions for today'}</span>
                      </div>
                    )}

                    {/* Scheduled Items Preview with individual Milk / Curd coupon counts */}
                    {cust.items && cust.items.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' }}>
                        {cust.items.map((it) => {
                          const isCurd = (it.category_snapshot || '').toLowerCase().includes('curd') || 
                                        (it.product_name_snapshot || '').toLowerCase().includes('curd');
                          const catName = isCurd ? 'Curd' : 'Milk';
                          const itBal = it.item_coupon_balance !== undefined 
                            ? it.item_coupon_balance 
                            : (cust.coupon_breakdown?.by_category?.[catName] ?? 0);
                          const isDelivered = it.status === 'DELIVERED';
                          const isSkipped = it.status === 'SKIPPED';

                          return (
                            <div
                              key={it.id || it.product_id}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                background: isDelivered ? '#f0fdf4' : isSkipped ? '#fef2f2' : 'var(--bg-main, #f8fafc)',
                                border: `1px solid ${isDelivered ? '#bbf7d0' : isSkipped ? '#fecaca' : 'var(--border-color, #e2e8f0)'}`,
                                borderRadius: '6px',
                                padding: '3px 8px',
                                fontSize: '0.76rem',
                                fontWeight: 700
                              }}
                            >
                              <span>{isCurd ? '🥣' : '🥛'} {it.quantity}x {it.product_name_snapshot || (isCurd ? 'Curd' : 'Milk')}</span>
                              {cust.billing_type === 'COUPON' && (
                                <span style={{
                                  background: itBal > 0 ? '#dcfce7' : '#fee2e2',
                                  color: itBal > 0 ? '#15803d' : '#b91c1c',
                                  border: `1px solid ${itBal > 0 ? '#86efac' : '#fca5a5'}`,
                                  padding: '1px 5px',
                                  borderRadius: '4px',
                                  fontSize: '0.70rem',
                                  fontWeight: 800
                                }}>
                                  🎟️ {itBal > 0 ? `${itBal} left` : '0 left!'}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Bottom Row: Products count badge + Call button + Action Buttons */}
                    <div style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      borderTop: '1px solid var(--border-color)',
                      paddingTop: '10px',
                      marginTop: '4px'
                    }}>
                      <div style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                        flexWrap: 'wrap'
                      }}>
                        <span style={{
                          background: 'var(--bg-main)',
                          color: 'var(--text-secondary)',
                          fontSize: '0.78rem',
                          fontWeight: '700',
                          padding: '4px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border-color)'
                        }}>
                          {cust.items.length} {cust.items.length === 1 ? 'product' : 'products'} scheduled
                        </span>
                        {cust.customer_phone && (
                          <a
                            href={`tel:${cust.customer_phone}`}
                            onClick={(e) => e.stopPropagation()}
                            className="btn btn-outline btn-sm"
                            style={{
                              padding: '5px 12px',
                              borderRadius: '8px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                              textDecoration: 'none',
                              color: '#2563eb',
                              borderColor: '#bfdbfe',
                              fontWeight: 700,
                              fontSize: '0.78rem'
                            }}
                          >
                            <Phone size={13} />
                            <span>Call</span>
                          </a>
                        )}
                      </div>

                      {/* Action buttons responsive grid with auto-fit so no button ever clips or overflows */}
                      <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))',
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box'
                      }}>
                        {cust.items.some((it) => it.status === 'DELIVERED' || it.status === 'SKIPPED') && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRevertCustomer(cust);
                            }}
                            className="btn btn-outline btn-sm"
                            style={{
                              width: '100%',
                              boxSizing: 'border-box',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '4px',
                              fontWeight: '700',
                              fontSize: '0.78rem',
                              padding: '7px 8px',
                              borderRadius: '8px',
                              borderColor: '#f59e0b',
                              color: '#d97706',
                              minHeight: '38px',
                              whiteSpace: 'nowrap'
                            }}
                            title="Revert all deliveries for this customer back to Pending"
                          >
                            <RotateCcw size={13} />
                            <span>Revert</span>
                          </button>
                        )}

                        {/* Daily / Spot Payment Action Button */}
                        {cust.billing_type === 'DAILY' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDailyPaymentModal(cust, cust.paidTodayAmount > 0);
                            }}
                            className="btn btn-sm"
                            style={{
                              width: '100%',
                              boxSizing: 'border-box',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '5px',
                              fontWeight: '800',
                              fontSize: '0.78rem',
                              padding: '7px 8px',
                              borderRadius: '8px',
                              background: cust.paidTodayAmount > 0 ? '#f0fdf4' : '#16a34a',
                              color: cust.paidTodayAmount > 0 ? '#15803d' : 'white',
                              border: cust.paidTodayAmount > 0 ? '1.5px solid #86efac' : 'none',
                              boxShadow: cust.paidTodayAmount > 0 ? 'none' : '0 2px 6px rgba(22, 163, 74, 0.25)',
                              minHeight: '38px',
                              whiteSpace: 'nowrap'
                            }}
                            title={cust.paidTodayAmount > 0 ? 'Payment recorded. Click to adjust or view.' : 'Collect payment at customer location'}
                          >
                            <Wallet size={13} />
                            <span>{cust.paidTodayAmount > 0 ? `Paid ₹${cust.paidTodayAmount.toFixed(2)} ✓` : `Collect ₹${cust.totalAmount?.toFixed(2) || '0.00'}`}</span>
                          </button>
                        )}

                        {/* Quick Coupon Book Action Button if coupons are exhausted */}
                        {cust.billing_type === 'COUPON' && (cust.coupon_balance || 0) <= 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenIssueCouponModal(cust);
                            }}
                            className="btn btn-sm"
                            style={{
                              width: '100%',
                              boxSizing: 'border-box',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '5px',
                              fontWeight: '800',
                              fontSize: '0.78rem',
                              padding: '7px 8px',
                              borderRadius: '8px',
                              background: '#fef2f2',
                              color: '#b91c1c',
                              border: '1.5px solid #fca5a5',
                              boxShadow: '0 2px 6px rgba(220, 38, 38, 0.2)',
                              minHeight: '38px',
                              whiteSpace: 'nowrap'
                            }}
                            title="Coupons exhausted! Hand over and record new coupon book"
                          >
                            <Ticket size={13} />
                            <span>Give Coupon Book</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedCustomerId(cust.customer_id);
                          }}
                          className="btn btn-primary btn-sm"
                          style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px',
                            fontWeight: '800',
                            fontSize: '0.82rem',
                            padding: '7px 12px',
                            borderRadius: '8px',
                            background: isDelivered ? '#15803d' : '#2563eb',
                            borderColor: isDelivered ? '#166534' : '#1d4ed8',
                            minHeight: '38px',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          <span>{isDelivered ? 'View Deliveries' : 'Open Customer'}</span>
                          <ArrowRight size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Bottom Zone Progress & Move to Next Zone Action */}
          <div style={{
            marginTop: '16px',
            padding: '16px 20px',
            background: activeZone.isCompleted ? '#f0fdf4' : '#f8fafc',
            border: activeZone.isCompleted ? '1.5px solid #86efac' : '1px solid #e2e8f0',
            borderRadius: '12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px'
          }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.95rem', color: activeZone.isCompleted ? '#166534' : '#1e293b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                {activeZone.isCompleted ? <CheckCheck size={20} color="#16a34a" /> : <Layers size={18} color="#2563eb" />}
                <span>{activeZone.isCompleted ? `All ${activeZone.totalStops} deliveries completed in ${activeZone.name}!` : `Zone: ${activeZone.name} (${activeZone.deliveredStops}/${activeZone.totalStops} completed)`}</span>
              </div>
              <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px' }}>
                {nextZone ? `Next Route Zone: ${nextZone.name} (${nextZone.totalStops || 0} stops scheduled)` : 'This is the final zone on the route.'}
              </div>
            </div>

            {nextZone ? (
              <button
                type="button"
                onClick={() => handleDoneAndMoveToNextZone()}
                className="btn btn-primary"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  fontWeight: 800,
                  padding: '10px 18px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #059669, #10b981)',
                  borderColor: '#059669',
                  boxShadow: '0 2px 8px rgba(16, 185, 129, 0.3)',
                  whiteSpace: 'normal',
                  lineHeight: 1.25,
                  textAlign: 'center',
                  minHeight: '44px'
                }}
              >
                <span>Done & Move to Next Zone: {nextZone.name}</span>
                <ArrowRight size={16} style={{ flexShrink: 0 }} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSelectedZoneKey(null)}
                className="btn btn-outline btn-sm"
                style={{ fontWeight: 700, minHeight: '38px', padding: '6px 14px' }}
              >
                Back to All Zones
              </button>
            )}
          </div>
        </div>
      ) : (
        /* ------------------------------------------------------------------------- */
        /* LEVEL 3: INDIVIDUAL CUSTOMER DELIVERY SCREEN                              */
        /* (Shows dedicated customer view with products, quantities & actions)       */
        /* ------------------------------------------------------------------------- */
        <div
          className="delivery-task-card"
          style={{
            background: 'var(--bg-card)',
            borderRadius: '20px',
            border: '1px solid var(--border-color)',
            padding: '16px 14px',
            boxShadow: '0 4px 25px rgba(0,0,0,0.06)',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            width: '100%',
            maxWidth: '680px',
            margin: '0 auto',
            boxSizing: 'border-box'
          }}
        >
          {/* 1. Sleek Mobile App Navigation Bar */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            paddingBottom: '12px',
            borderBottom: '1px solid var(--border-color)'
          }}>
            {/* Row 1: Back to Stops pill on left, Stop counter in center, Date on right */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setSelectedCustomerId(null)}
                style={{
                  background: 'var(--primary-light)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '10px',
                  color: 'var(--primary)',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '7px 12px',
                  cursor: 'pointer',
                  flexShrink: 0
                }}
              >
                <ArrowLeft size={16} />
                <span>All Stops</span>
              </button>

              {/* Center: Stop Pill with active counter */}
              {currentCustomerIndex >= 0 && (
                <div style={{
                  background: 'var(--bg-surface)',
                  border: '1.5px solid var(--border-color)',
                  padding: '4px 12px',
                  borderRadius: '999px',
                  fontSize: '0.82rem',
                  fontWeight: 800,
                  color: 'var(--text-primary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
                }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: 'var(--secondary)' }} />
                  <span>Stop {currentCustomerIndex + 1} of {zoneDeliveryQueue.length}</span>
                </div>
              )}

              {/* Right: Date Pill */}
              <div style={{
                fontSize: '0.82rem',
                color: 'var(--text-secondary)',
                fontWeight: 800,
                whiteSpace: 'nowrap',
                flexShrink: 0
              }}>
                {formatDisplayDate(selectedDate)}
              </div>
            </div>

            {/* Row 2: Zone context & Prev / Next quick stepper */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 800, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0, overflow: 'hidden' }}>
                <Building2 size={14} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                  {activeZone.name}
                </span>
              </div>

              {/* Prev & Next mini pill stepper */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                {prevCustomer && (
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerId(prevCustomer.customer_id)}
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '8px',
                      padding: '5px 10px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                    title={`Prev: ${prevCustomer.customer_name} (${prevCustomer.flat_no || ''})`}
                  >
                    <ChevronLeft size={14} />
                    <span>Prev</span>
                  </button>
                )}

                {nextCustomer && (
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerId(nextCustomer.customer_id)}
                    style={{
                      background: 'var(--primary-light)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '8px',
                      padding: '5px 12px',
                      fontSize: '0.78rem',
                      fontWeight: 800,
                      color: 'var(--primary)',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                    title={`Next: ${nextCustomer.customer_name} (${nextCustomer.flat_no || ''})`}
                  >
                    <span>Next</span>
                    <ChevronRight size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Active Pause Notice for This Customer (if paused today) */}
          {(() => {
            const activePause = calendarNotifs?.pausedToday?.find(
              (p) => String(p.customer_id) === String(activeCustomer.customer_id)
            );
            if (!activePause) return null;
            return (
              <div style={{
                background: '#fee2e2',
                border: '1px solid #fca5a5',
                borderRadius: '10px',
                padding: '8px 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                fontSize: '0.8rem',
                color: '#991b1b',
                fontWeight: 800
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <AlertTriangle size={16} color="#dc2626" style={{ flexShrink: 0 }} />
                  <span>⛔ MILK PAUSED TODAY ({activePause.start_date} to {activePause.end_date})</span>
                </div>
                {activePause.gcal_url && (
                  <a
                    href={activePause.gcal_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: '#b91c1c', display: 'inline-flex', alignItems: 'center', gap: '3px', textDecoration: 'none', fontSize: '0.74rem', fontWeight: 800 }}
                  >
                    <Calendar size={13} /> Cal
                  </a>
                )}
              </div>
            );
          })()}

          {/* 2. Customer Info & Quick Contact Card */}
          <div style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-color)',
            borderRadius: '16px',
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
          }}>
            {/* Top Row: Prominent Flat badge + Name + Status */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexWrap: 'wrap' }}>
                {activeCustomer.flat_no && (
                  <span style={{
                    background: 'linear-gradient(135deg, #1d4ed8, #2563eb)',
                    color: 'white',
                    fontSize: '0.92rem',
                    fontWeight: 900,
                    padding: '4px 12px',
                    borderRadius: '8px',
                    boxShadow: '0 2px 6px rgba(37,99,235,0.25)',
                    letterSpacing: '0.02em',
                    flexShrink: 0
                  }}>
                    {activeCustomer.flat_no.toLowerCase().includes('flat') || activeCustomer.flat_no.toLowerCase().includes('villa') ? '' : 'Flat '}{activeCustomer.flat_no}
                  </span>
                )}
                <h2 style={{ fontSize: '1.2rem', fontWeight: 900, color: 'var(--text-primary)', margin: 0, wordBreak: 'break-word', lineHeight: 1.3 }}>
                  {activeCustomer.customer_name}
                </h2>
                {((activeCustomer.delivery_charge_type === 'CUSTOM') || (customers.find(c => String(c.id) === String(activeCustomer.customer_id))?.delivery_charge_type === 'CUSTOM')) && (
                  <span style={{
                    background: '#fffbeb',
                    color: '#b45309',
                    border: '1px solid #fde68a',
                    borderRadius: '6px',
                    padding: '2px 8px',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px'
                  }}>
                    🏷️ Special Del Rate
                  </span>
                )}
              </div>

              {/* Status Pill */}
              <div style={{ flexShrink: 0 }}>
                {activeCustomer.status === 'DELIVERED' ? (
                  <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '4px 12px', borderRadius: '999px', fontSize: '0.8rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <Check size={14} strokeWidth={3} /> Delivered
                  </span>
                ) : activeCustomer.status === 'SKIPPED' ? (
                  <span style={{ background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', padding: '4px 12px', borderRadius: '999px', fontSize: '0.8rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <XCircle size={14} /> Skipped
                  </span>
                ) : (
                  <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', padding: '4px 12px', borderRadius: '999px', fontSize: '0.8rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <Clock size={13} /> Not Yet Marked
                  </span>
                )}
              </div>
            </div>

            {/* Quick Actions Row: Full-width Call Customer + Pause Milk */}
            <div style={{ display: 'grid', gridTemplateColumns: activeCustomer.customer_phone ? '1fr 1fr' : '1fr', gap: '10px' }}>
              {activeCustomer.customer_phone && (
                <a
                  href={`tel:${activeCustomer.customer_phone}`}
                  style={{
                    height: '40px',
                    borderRadius: '10px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    textDecoration: 'none',
                    color: '#1d4ed8',
                    border: '1.5px solid #bfdbfe',
                    background: '#eff6ff',
                    fontWeight: 800,
                    fontSize: '0.84rem'
                  }}
                  title="Call customer"
                >
                  <Phone size={15} />
                  <span>Call Customer</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => handleOpenQuickVacation(activeCustomer)}
                style={{
                  height: '40px',
                  borderRadius: '10px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  color: '#b45309',
                  border: '1.5px solid #fde68a',
                  background: '#fef3c7',
                  fontWeight: 800,
                  fontSize: '0.84rem',
                  cursor: 'pointer'
                }}
                title="Pause milk / vacation"
              >
                <Calendar size={15} />
                <span>Pause Milk</span>
              </button>
            </div>

            {/* Address */}
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', color: 'var(--text-secondary)', fontSize: '0.82rem', lineHeight: 1.4 }}>
              <MapPin size={14} color="#94a3b8" style={{ flexShrink: 0, marginTop: '2px' }} />
              <span style={{ wordBreak: 'break-word' }}>{activeCustomer.customer_address}</span>
            </div>

            {/* Special Instructions (if any) */}
            {activeCustomer.hasSpecialInstructions && activeCustomer.specialInstructions && (
              <div style={{
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '8px',
                padding: '8px 12px',
                fontSize: '0.8rem',
                color: '#b45309',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}>
                <AlertCircle size={15} color="#d97706" style={{ flexShrink: 0 }} />
                <span><strong>Note:</strong> {activeCustomer.specialInstructions}</span>
              </div>
            )}

            {/* Payment & Billing Strip */}
            <div style={{
              background: activeCustomer.paidTodayAmount > 0 ? '#f0fdf4' : (activeCustomer.billing_type === 'DAILY' ? '#fff7ed' : 'var(--bg-card)'),
              border: activeCustomer.paidTodayAmount > 0 ? '1px solid #86efac' : (activeCustomer.billing_type === 'DAILY' ? '1px solid #fdba74' : '1px solid var(--border-color)'),
              borderRadius: '10px',
              padding: '8px 12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
              fontSize: '0.82rem'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: '1 1 auto' }}>
                <Wallet size={16} color={activeCustomer.paidTodayAmount > 0 ? '#16a34a' : (activeCustomer.billing_type === 'DAILY' ? '#ea580c' : '#64748b')} style={{ flexShrink: 0 }} />
                {activeCustomer.paidTodayAmount > 0 ? (
                  <span style={{ color: '#15803d', fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    ✓ Paid: ₹{activeCustomer.paidTodayAmount.toFixed(2)} ({activeCustomer.todayPayments[0]?.payment_method || 'CASH'})
                  </span>
                ) : activeCustomer.billing_type === 'DAILY' ? (
                  <span style={{ color: '#c2410c', fontWeight: 800 }}>
                    💰 Due: ₹{activeCustomer.totalAmount?.toFixed(2) || '0.00'}
                  </span>
                ) : activeCustomer.billing_type === 'COUPON' ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{
                      color: (activeCustomer.coupon_balance || 0) > 0 ? '#047857' : '#dc2626',
                      fontWeight: 800,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}>
                      🎟️ {(activeCustomer.coupon_balance || 0) > 0
                        ? `Total: ${activeCustomer.coupon_balance} coupons`
                        : 'Coupons Exhausted (0 Bal)!'}
                    </span>
                    {(activeCustomer.coupon_balance || 0) > 0 && activeCustomer.coupon_breakdown?.by_category && (
                      <>
                        <span style={{
                          background: (activeCustomer.coupon_breakdown.by_category.Milk || 0) > 0 ? '#f0fdf4' : '#fef2f2',
                          color: (activeCustomer.coupon_breakdown.by_category.Milk || 0) > 0 ? '#15803d' : '#b91c1c',
                          border: (activeCustomer.coupon_breakdown.by_category.Milk || 0) > 0 ? '1px solid #bbf7d0' : '1px solid #fecaca',
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: '4px'
                        }}>
                          🥛 Milk: {activeCustomer.coupon_breakdown.by_category.Milk || 0}
                        </span>
                        {(activeCustomer.coupon_breakdown.by_category.Curd !== undefined || activeCustomer.items.some(it => (it.category_snapshot || '').toLowerCase().includes('curd') || (it.product_name_snapshot || '').toLowerCase().includes('curd'))) && (
                          <span style={{
                            background: (activeCustomer.coupon_breakdown.by_category.Curd || 0) > 0 ? '#eff6ff' : '#fff7ed',
                            color: (activeCustomer.coupon_breakdown.by_category.Curd || 0) > 0 ? '#1d4ed8' : '#c2410c',
                            border: (activeCustomer.coupon_breakdown.by_category.Curd || 0) > 0 ? '1px solid #bfdbfe' : '1px solid #fed7aa',
                            fontSize: '0.74rem',
                            fontWeight: 800,
                            padding: '2px 7px',
                            borderRadius: '4px'
                          }}>
                            🥣 Curd: {activeCustomer.coupon_breakdown.by_category.Curd || 0}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 700 }}>
                    📅 Monthly • Today: ₹{activeCustomer.totalAmount?.toFixed(2) || '0.00'}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                {activeCustomer.billing_type === 'COUPON' && (
                  <button
                    type="button"
                    onClick={() => handleOpenIssueCouponModal(activeCustomer)}
                    style={{
                      background: (activeCustomer.coupon_balance || 0) <= 0 ? '#dc2626' : '#047857',
                      color: 'white',
                      border: 'none',
                      fontWeight: 800,
                      fontSize: '0.78rem',
                      padding: '6px 12px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      minHeight: '34px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      boxShadow: (activeCustomer.coupon_balance || 0) <= 0 ? '0 2px 8px rgba(220, 38, 38, 0.35)' : 'none'
                    }}
                    title="Give & Add New Coupon Book to customer directly"
                  >
                    <Ticket size={14} />
                    <span>Give Book</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleOpenDailyPaymentModal(activeCustomer, activeCustomer.paidTodayAmount > 0)}
                  style={{
                    background: activeCustomer.paidTodayAmount > 0 ? '#059669' : '#16a34a',
                    color: 'white',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.78rem',
                    padding: '6px 14px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    minHeight: '34px'
                  }}
                >
                  {activeCustomer.paidTodayAmount > 0 ? 'Edit Pay' : 'Enter Pay'}
                </button>
              </div>
            </div>
          </div>

          {/* 3. Scheduled Products to Deliver */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{
              fontSize: '0.8rem',
              fontWeight: 800,
              color: 'var(--text-muted)',
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}>
              <ShoppingBag size={14} />
              <span>Items to Deliver ({activeCustomer.items.length})</span>
            </div>

            {activeCustomer.items.length === 0 ? (
              <div style={{ padding: '20px', textAlign: 'center', background: 'var(--bg-surface)', borderRadius: '12px', border: '1px dashed var(--border-color)', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                No products scheduled for today.
                <button
                  type="button"
                  onClick={() => handleOpenExtra(activeCustomer)}
                  style={{ marginLeft: '10px', background: 'var(--primary-light)', color: 'var(--primary)', border: '1px solid var(--border-color)', padding: '4px 10px', borderRadius: '6px', fontWeight: 800, cursor: 'pointer', fontSize: '0.8rem' }}
                >
                  Add Extra Product
                </button>
              </div>
            ) : (
              activeCustomer.items.map((item) => {
                const itemDelivered = item.status === 'DELIVERED';
                const itemSkipped = item.status === 'SKIPPED';
                const itemPending = !itemDelivered && !itemSkipped;

                return (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                      padding: '14px 16px',
                      background: itemDelivered ? '#f0fdf4' : itemSkipped ? '#fef2f2' : 'var(--bg-surface)',
                      borderRadius: '16px',
                      border: itemDelivered ? '2px solid #86efac' : itemSkipped ? '2px solid #fecaca' : '2px solid var(--border-color)',
                      boxShadow: itemDelivered ? '0 2px 10px rgba(34, 197, 94, 0.08)' : '0 2px 8px rgba(0,0,0,0.03)'
                    }}
                  >
                    {/* Top info row: Product thumbnail + Name (NO TRUNCATION) + Variant & Quantity */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <ProductPacketImage
                        product={item}
                        size={60}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{
                          fontWeight: 900,
                          fontSize: '1.08rem',
                          color: 'var(--text-primary)',
                          lineHeight: 1.35,
                          wordBreak: 'break-word'
                        }}>
                          {item.product_name_snapshot}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
                          {item.variant_snapshot && (
                            <span style={{
                              background: '#e0f2fe',
                              color: '#0369a1',
                              border: '1px solid #bae6fd',
                              borderRadius: '6px',
                              padding: '2px 8px',
                              fontSize: '0.78rem',
                              fontWeight: 800
                            }}>
                              {item.variant_snapshot}
                            </span>
                          )}
                          <span style={{
                            background: itemDelivered ? '#dcfce7' : '#f1f5f9',
                            color: itemDelivered ? '#15803d' : '#0f172a',
                            border: itemDelivered ? '1px solid #86efac' : '1px solid #cbd5e1',
                            borderRadius: '6px',
                            padding: '3px 10px',
                            fontSize: '0.9rem',
                            fontWeight: 900
                          }}>
                            Qty: {item.quantity} {item.quantity === 1 ? 'pkt' : 'pkts'}
                          </span>
                          {item.delivery_charge_snapshot !== undefined && item.delivery_charge_snapshot !== null && (
                            <span style={{
                              background: '#f8fafc',
                              color: '#475569',
                              border: '1px solid #cbd5e1',
                              borderRadius: '6px',
                              padding: '2px 8px',
                              fontSize: '0.78rem',
                              fontWeight: 800
                            }}>
                              🚚 Del: ₹{Number(item.delivery_charge_snapshot).toFixed(2)}
                            </span>
                          )}
                          {activeCustomer?.billing_type === 'COUPON' && (() => {
                            const isCurd = (item.category_snapshot || '').toLowerCase().includes('curd') || 
                                          (item.product_name_snapshot || '').toLowerCase().includes('curd');
                            const catName = isCurd ? 'Curd' : 'Milk';
                            const itBal = item.item_coupon_balance !== undefined 
                              ? item.item_coupon_balance 
                              : (activeCustomer.coupon_breakdown?.by_category?.[catName] ?? 0);
                            const isExhausted = itBal <= 0;

                            return (
                              <span style={{
                                background: isExhausted ? '#fef2f2' : (isCurd ? '#eff6ff' : '#ecfdf5'),
                                color: isExhausted ? '#b91c1c' : (isCurd ? '#1d4ed8' : '#047857'),
                                border: `1px solid ${isExhausted ? '#fecaca' : (isCurd ? '#bfdbfe' : '#a7f3d0')}`,
                                borderRadius: '6px',
                                padding: '2px 8px',
                                fontSize: '0.80rem',
                                fontWeight: 800,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px'
                              }}>
                                🎟️ {isExhausted ? `0 ${catName} coupons (Exhausted)` : `${itBal} ${catName} ${itBal === 1 ? 'coupon' : 'coupons'} left`}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                    </div>

                    {/* Bottom row: Deliver button or Delivered status + actions */}
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      paddingTop: '10px',
                      borderTop: `1px solid ${itemDelivered ? '#bbf7d0' : itemSkipped ? '#fecaca' : 'var(--border-color)'}`
                    }}>
                      {itemPending ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDeliverSingleItem(item, activeCustomer.customer_name)}
                            style={{
                              flex: 1,
                              background: 'linear-gradient(135deg, #15803d, #16a34a)',
                              color: 'white',
                              border: 'none',
                              borderRadius: '12px',
                              padding: '12px 18px',
                              fontSize: '0.95rem',
                              fontWeight: 900,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '8px',
                              boxShadow: '0 3px 10px rgba(22, 163, 74, 0.3)',
                              minHeight: '46px'
                            }}
                            title="Tap tick mark to mark this product delivered"
                          >
                            <Check size={20} strokeWidth={3} />
                            <span>Deliver ✓</span>
                          </button>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(item)}
                              style={{
                                background: 'var(--bg-surface)',
                                color: '#0284c7',
                                border: '1.5px solid #cbd5e1',
                                borderRadius: '8px',
                                padding: '8px 12px',
                                fontSize: '0.8rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                minHeight: '44px'
                              }}
                              title="Edit quantity"
                            >
                              <Edit3 size={14} />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenSkip({ ...activeCustomer, items: [item] })}
                              style={{
                                background: '#fff7ed',
                                color: '#c2410c',
                                border: '1.5px solid #fed7aa',
                                borderRadius: '8px',
                                padding: '8px 12px',
                                fontSize: '0.8rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                minHeight: '44px'
                              }}
                              title="Skip this item"
                            >
                              Skip
                            </button>
                          </div>
                        </>
                      ) : itemDelivered ? (
                        <>
                          <div style={{
                            background: '#dcfce7',
                            color: '#15803d',
                            border: '1.5px solid #86efac',
                            borderRadius: '10px',
                            padding: '7px 14px',
                            fontSize: '0.88rem',
                            fontWeight: 900,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            minHeight: '38px'
                          }}>
                            <CheckCircle2 size={18} color="#16a34a" style={{ flexShrink: 0 }} />
                            <span>Delivered</span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <button
                              type="button"
                              onClick={() => handleOpenCorrection(item)}
                              style={{
                                background: '#eff6ff',
                                color: '#1d4ed8',
                                border: '1px solid #bfdbfe',
                                borderRadius: '8px',
                                padding: '6px 12px',
                                fontSize: '0.8rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                minHeight: '38px',
                                whiteSpace: 'nowrap'
                              }}
                              title="Edit / Correct"
                            >
                              <Edit3 size={13} />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRevertPending(item.id)}
                              style={{
                                background: '#fffbeb',
                                color: '#d97706',
                                border: '1px solid #fde68a',
                                borderRadius: '8px',
                                padding: '6px 12px',
                                fontSize: '0.8rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                minHeight: '38px',
                                whiteSpace: 'nowrap'
                              }}
                              title="Revert back to Pending"
                            >
                              <RotateCcw size={13} />
                              <span>Revert</span>
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div style={{
                            color: '#dc2626',
                            fontSize: '0.85rem',
                            fontWeight: 900,
                            padding: '7px 14px',
                            background: '#fee2e2',
                            borderRadius: '10px',
                            border: '1px solid #fecaca',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            minHeight: '38px'
                          }}>
                            <span>⛔ Skipped</span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <button
                              type="button"
                              onClick={() => handleOpenCorrection(item)}
                              style={{
                                background: '#eff6ff',
                                color: '#1d4ed8',
                                border: '1px solid #bfdbfe',
                                borderRadius: '8px',
                                padding: '6px 12px',
                                fontSize: '0.8rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                minHeight: '38px',
                                whiteSpace: 'nowrap'
                              }}
                              title="Edit / Correct"
                            >
                              <Edit3 size={13} />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRevertPending(item.id)}
                              style={{
                                background: '#fffbeb',
                                color: '#d97706',
                                border: '1px solid #fde68a',
                                borderRadius: '8px',
                                padding: '6px 12px',
                                fontSize: '0.8rem',
                                fontWeight: 800,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                minHeight: '38px',
                                whiteSpace: 'nowrap'
                              }}
                              title="Revert back to Pending"
                            >
                              <RotateCcw size={13} />
                              <span>Revert</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* 4. Bottom Action Area: Tick confirmation, Not Yet Marked & Next */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '6px' }}>
            {activeCustomer.items.some((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED') ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {/* Not Yet Marked Guidance Banner */}
                <div style={{
                  padding: '12px 16px',
                  background: '#fffbeb',
                  border: '1.5px dashed #f59e0b',
                  borderRadius: '14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <Clock size={22} color="#d97706" style={{ flexShrink: 0 }} />
                    <div>
                      <div style={{ color: '#b45309', fontWeight: 900, fontSize: '0.96rem' }}>
                        Not Yet Marked
                      </div>
                      <div style={{ color: '#92400e', fontSize: '0.78rem', marginTop: '1px' }}>
                        Tap the green <strong>Deliver ✓</strong> button above to confirm delivery
                      </div>
                    </div>
                  </div>

                  {activeCustomer.items.filter((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED').length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleDeliverCustomerGroup(activeCustomer)}
                      style={{
                        background: 'linear-gradient(135deg, #15803d, #16a34a)',
                        color: 'white',
                        border: 'none',
                        borderRadius: '8px',
                        padding: '8px 14px',
                        fontSize: '0.82rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        whiteSpace: 'nowrap',
                        boxShadow: '0 2px 6px rgba(22, 163, 74, 0.25)'
                      }}
                      title="Mark all pending products for this customer delivered"
                    >
                      <Check size={15} strokeWidth={3} />
                      <span>Tick All</span>
                    </button>
                  )}
                </div>

                {/* Delivery boy can go to next customer to mark delivery */}
                {nextCustomer ? (
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerId(nextCustomer.customer_id)}
                    style={{
                      width: '100%',
                      background: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      border: '1.5px solid var(--border-color)',
                      borderRadius: '12px',
                      fontWeight: 800,
                      fontSize: '0.94rem',
                      padding: '12px 18px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      minHeight: '48px'
                    }}
                  >
                    <span>Go to Next Customer ({nextCustomer.flat_no ? (nextCustomer.flat_no.toLowerCase().includes('flat') || nextCustomer.flat_no.toLowerCase().includes('villa') ? nextCustomer.flat_no : `Flat ${nextCustomer.flat_no}`) : nextCustomer.customer_name}) ➔</span>
                    <ChevronRight size={18} />
                  </button>
                ) : nextZone ? (
                  <button
                    type="button"
                    onClick={() => handleDoneAndMoveToNextZone()}
                    style={{
                      width: '100%',
                      background: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      border: '1.5px solid var(--border-color)',
                      borderRadius: '12px',
                      fontWeight: 800,
                      fontSize: '0.94rem',
                      padding: '12px 18px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      minHeight: '48px'
                    }}
                  >
                    <span>Go to Next Zone ({nextZone.name}) ➔</span>
                    <ChevronRight size={18} />
                  </button>
                ) : null}
              </div>
            ) : nextCustomer ? (
              <button
                type="button"
                onClick={() => setSelectedCustomerId(nextCustomer.customer_id)}
                style={{
                  width: '100%',
                  background: 'linear-gradient(135deg, #1d4ed8, #2563eb)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '14px',
                  fontWeight: 900,
                  fontSize: '1.05rem',
                  padding: '14px 20px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 14px rgba(37, 99, 235, 0.35)',
                  minHeight: '52px'
                }}
              >
                <span>NEXT: {nextCustomer.flat_no ? (nextCustomer.flat_no.toLowerCase().includes('flat') || nextCustomer.flat_no.toLowerCase().includes('villa') ? nextCustomer.flat_no : `Flat ${nextCustomer.flat_no}`) : nextCustomer.customer_name} ➔</span>
                <ChevronRight size={20} />
              </button>
            ) : nextZone ? (
              <button
                type="button"
                onClick={() => handleDoneAndMoveToNextZone()}
                style={{
                  width: '100%',
                  background: 'linear-gradient(135deg, #059669, #10b981)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '14px',
                  fontWeight: 900,
                  fontSize: '0.98rem',
                  padding: '14px 18px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 14px rgba(16, 185, 129, 0.35)',
                  minHeight: '52px',
                  whiteSpace: 'normal',
                  lineHeight: 1.3,
                  textAlign: 'center'
                }}
              >
                <CheckCheck size={20} style={{ flexShrink: 0 }} />
                <span>DONE & MOVE TO NEXT ZONE ({nextZone.name}) ➔</span>
              </button>
            ) : (
              <div style={{
                padding: '16px 20px',
                background: '#dcfce7',
                color: '#15803d',
                borderRadius: '12px',
                fontWeight: 800,
                textAlign: 'center',
                fontSize: '0.98rem'
              }}>
                ✓ All Deliveries Completed for Today!
              </div>
            )}

            {/* Bottom Utilities Row: Extra Product, Skip, Revert */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '8px', paddingTop: '4px' }}>
              <button
                type="button"
                onClick={() => handleOpenExtra(activeCustomer.items[0] || activeCustomer)}
                style={{
                  background: '#fffbeb',
                  color: '#b45309',
                  border: '1.5px solid #fde68a',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  padding: '10px 10px',
                  borderRadius: '10px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  minHeight: '44px',
                  whiteSpace: 'nowrap'
                }}
              >
                <PlusCircle size={16} color="#d97706" style={{ flexShrink: 0 }} />
                <span>Extra Product</span>
              </button>

              {/* Delivery Person Key: Handover & Add New Coupon Book */}
              <button
                type="button"
                onClick={() => handleOpenIssueCouponModal(activeCustomer)}
                style={{
                  background: activeCustomer.billing_type === 'COUPON' && (activeCustomer.coupon_balance || 0) <= 0 ? '#fef2f2' : '#ecfdf5',
                  color: activeCustomer.billing_type === 'COUPON' && (activeCustomer.coupon_balance || 0) <= 0 ? '#b91c1c' : '#047857',
                  border: activeCustomer.billing_type === 'COUPON' && (activeCustomer.coupon_balance || 0) <= 0 ? '1.5px solid #fca5a5' : '1.5px solid #a7f3d0',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  padding: '10px 10px',
                  borderRadius: '10px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  minHeight: '44px',
                  whiteSpace: 'nowrap'
                }}
                title="Give & Record New Coupon Book directly while delivering"
              >
                <Ticket size={16} color={activeCustomer.billing_type === 'COUPON' && (activeCustomer.coupon_balance || 0) <= 0 ? '#dc2626' : '#059669'} style={{ flexShrink: 0 }} />
                <span>Coupon Book</span>
              </button>

              {activeCustomer.customer_category === 'BULK_HOTEL' && (
                <button
                  type="button"
                  onClick={() => handleOpenBulkModal(activeCustomer)}
                  style={{
                    background: '#f3e8ff',
                    color: '#7c3aed',
                    border: '1.5px solid #d8b4fe',
                    fontWeight: 800,
                    fontSize: '0.84rem',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    cursor: 'pointer',
                    minHeight: '44px'
                  }}
                >
                  Manage Products
                </button>
              )}

              {activeCustomer.items.some((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED') && (
                <button
                  type="button"
                  onClick={() => handleOpenSkip(activeCustomer)}
                  style={{
                    background: '#fff7ed',
                    color: '#c2410c',
                    border: '1.5px solid #fed7aa',
                    fontWeight: 800,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    minHeight: '44px'
                  }}
                >
                  Skip Customer
                </button>
              )}

              {activeCustomer.items.some((it) => it.status === 'DELIVERED' || it.status === 'SKIPPED') && (
                <button
                  type="button"
                  onClick={() => handleRevertCustomer(activeCustomer)}
                  style={{
                    background: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    border: '1.5px solid var(--border-color)',
                    fontWeight: 800,
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '10px 8px',
                    borderRadius: '10px',
                    minHeight: '44px',
                    whiteSpace: 'nowrap'
                  }}
                  title="Revert all items back to pending"
                >
                  <RotateCcw size={15} style={{ flexShrink: 0 }} />
                  <span>Revert to Pending</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* EDIT TODAY'S DELIVERY MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={isEditModalOpen}
        onClose={() => !submittingEdit && setIsEditModalOpen(false)}
        title="Edit Today's Quantity"
        maxWidth="480px"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {editError && (
            <div style={{ padding: '10px 14px', background: '#fee2e2', border: '1px solid #f87171', color: '#991b1b', borderRadius: 'var(--radius-md)', fontSize: '0.85rem', fontWeight: '600' }}>
              {editError}
            </div>
          )}

          {/* Customer info (Image 2 style) */}
          <div style={{ borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
            <div style={{ fontWeight: '900', fontSize: '1.1rem', color: '#0f172a' }}>
              {editingDelivery?.customer_name} {editingDelivery?.flat_no && `(${editingDelivery?.flat_no})`}
            </div>
            <div style={{ fontSize: '0.82rem', color: '#64748b', marginTop: '2px' }}>
              {editingDelivery?.customer_address || 'Customer'}
            </div>
          </div>

          {/* Product row with image and normal subscription info */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <ProductPacketImage
              category={editingDelivery?.category_snapshot}
              productName={editingDelivery?.product_name_snapshot}
              imageUrl={editingDelivery?.product_image_url}
              size={48}
            />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: '800', fontSize: '0.98rem', color: '#0f172a' }}>
                {editingDelivery?.product_name_snapshot}
              </div>
              <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px' }}>
                {editingDelivery?.variant_snapshot}
              </div>
            </div>
          </div>

          {/* Normal Subscription Display */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', fontSize: '0.9rem' }}>
            <span style={{ color: '#475569', fontWeight: '600' }}>Normal Subscription</span>
            <span style={{ fontWeight: '800', color: '#0f172a' }}>
              {editingDelivery?.subscription_quantity || 1} {(editingDelivery?.subscription_quantity || 1) === 1 ? 'packet/day' : 'packets/day'}
            </span>
          </div>

          {/* Product for Today (allows changing product variant if customer requested alternate for today) */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ fontWeight: '700', fontSize: '0.82rem', color: '#475569' }}>
              Selected Product for Today
            </label>
            <select
              className="form-input"
              value={editForm.product_id || ''}
              onChange={(e) => setEditForm((prev) => ({ ...prev, product_id: parseInt(e.target.value, 10) }))}
              style={{ fontWeight: '700', fontSize: '0.875rem', padding: '9px 12px' }}
            >
              {products.map((p) => {
                const regularPid = editingDelivery?.subscription_product_id || editingDelivery?.product_id;
                const isRegular = p.id === regularPid;
                return (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.variant_label}) — ₹{p.selling_price.toFixed(2)}{isRegular ? ' ★ Regular Subscription' : ''}
                  </option>
                );
              })}
            </select>
          </div>

          {/* Quantity Controls matching Image 2 */}
          <div className="form-group" style={{ margin: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <label className="form-label" style={{ fontWeight: '800', fontSize: '0.875rem', margin: 0 }}>
                Today's Quantity
              </label>
              <span style={{ color: parseInt(editForm.quantity, 10) === 0 ? '#ef4444' : '#2563eb', fontWeight: '800', fontSize: '0.82rem' }}>
                {parseInt(editForm.quantity, 10) === 0 ? '⚠ Skip for Today' : `${editForm.quantity} packet(s)`}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'center', margin: '8px 0' }}>
              <button
                type="button"
                onClick={() => setEditForm((prev) => ({ ...prev, quantity: Math.max(0, (parseInt(prev.quantity, 10) || 0) - 1) }))}
                style={{ width: '44px', height: '44px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem', fontWeight: '800' }}
              >
                <Minus size={18} />
              </button>
              <div style={{ display: 'flex', alignItems: 'center', border: '1.5px solid #cbd5e1', borderRadius: '8px', overflow: 'hidden', background: 'white' }}>
                <input
                  type="number"
                  min="0"
                  max="99"
                  className="form-input"
                  value={editForm.quantity}
                  onChange={(e) => setEditForm((prev) => ({ ...prev, quantity: e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                  style={{ textAlign: 'center', fontSize: '1.3rem', fontWeight: '900', width: '70px', height: '42px', border: 'none', outline: 'none' }}
                />
                <span style={{ paddingRight: '12px', fontSize: '0.85rem', color: '#64748b', fontWeight: '700' }}>
                  packets
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditForm((prev) => ({ ...prev, quantity: (parseInt(prev.quantity, 10) || 0) + 1 }))}
                style={{ width: '44px', height: '44px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem', fontWeight: '800' }}
              >
                <Plus size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap', marginTop: '6px' }}>
              <button
                type="button"
                onClick={() => setEditForm((prev) => ({ ...prev, quantity: 0, reason: prev.reason || 'Customer requested skip' }))}
                style={{ padding: '4px 10px', borderRadius: '4px', border: '1px solid #fca5a5', background: parseInt(editForm.quantity, 10) === 0 ? '#ef4444' : '#fff5f5', color: parseInt(editForm.quantity, 10) === 0 ? 'white' : '#b91c1c', fontSize: '0.75rem', fontWeight: '800', cursor: 'pointer' }}
              >
                0 (Skip Today)
              </button>
              {[1, 2, 3, 4, 5].map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setEditForm((prev) => ({ ...prev, quantity: q }))}
                  style={{ padding: '4px 12px', borderRadius: '4px', border: '1px solid #cbd5e1', background: parseInt(editForm.quantity, 10) === q ? '#2563eb' : 'white', color: parseInt(editForm.quantity, 10) === q ? 'white' : '#334155', fontSize: '0.78rem', fontWeight: '800', cursor: 'pointer' }}
                >
                  {q} pkt
                </button>
              ))}
            </div>
          </div>

          {/* Reason (optional) */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ fontWeight: '700', fontSize: '0.85rem' }}>
              Reason (optional)
            </label>
            <textarea
              className="form-input"
              rows="2"
              placeholder="e.g. Customer out of town, only 1 packet required today."
              value={editForm.reason}
              onChange={(e) => setEditForm({ ...editForm, reason: e.target.value })}
              style={{ fontSize: '0.85rem', resize: 'vertical' }}
            />
          </div>

          {/* Special Custom Delivery Charge live calculator & slab validation */}
          {(() => {
            const custObj = customers.find(c => String(c.id) === String(editingDelivery?.customer_id)) || editingDelivery;
            const isCustom = custObj?.delivery_charge_type === 'CUSTOM';
            if (!isCustom) return null;

            const targetProdId = editForm.product_id ? parseInt(editForm.product_id, 10) : editingDelivery?.product_id;
            const targetProd = products.find(p => p.id === targetProdId);
            const targetQty = parseInt(editForm.quantity, 10) || 0;
            let unitVol = targetProd?.unit_volume_litres;
            if (!unitVol || unitVol <= 0) {
              if (targetProd?.variant_label?.toLowerCase().includes('500')) unitVol = 0.5;
              else if (targetProd?.variant_label?.toLowerCase().includes('1')) unitVol = 1.0;
              else unitVol = 0.5;
            }
            const totalLitres = parseFloat((targetQty * unitVol).toFixed(3));
            const calc = getDeliveryChargeForVolume(custObj, totalLitres, custObj.billing_type === 'COUPON');

            return (
              <div style={{
                background: calc.valid ? '#fffbeb' : '#fef2f2',
                border: `1.5px solid ${calc.valid ? '#fcd34d' : '#f87171'}`,
                borderRadius: '8px',
                padding: '10px 12px',
                fontSize: '0.8rem',
                color: calc.valid ? '#92400e' : '#991b1b',
                lineHeight: 1.4
              }}>
                <div style={{ fontWeight: 800, marginBottom: '2px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span>🏷️ Special Discounted Customer</span>
                  {calc.valid ? (
                    <span style={{ background: '#dcfce7', color: '#166534', border: '1px solid #86efac', padding: '1px 6px', borderRadius: '4px', fontSize: '0.72rem' }}>
                      Valid Rate Configured ✓
                    </span>
                  ) : (
                    <span style={{ background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', padding: '1px 6px', borderRadius: '4px', fontSize: '0.72rem' }}>
                      Slab Warning
                    </span>
                  )}
                </div>
                {calc.valid ? (
                  <div>
                    Configured Delivery Charge for today's delivered volume ({totalLitres >= 1 ? `${totalLitres}L` : `${Math.round(totalLitres * 1000)}ml`}): <strong>₹{Number(calc.charge || 0).toFixed(2)}</strong>.
                  </div>
                ) : (
                  <div style={{ fontWeight: 700 }}>
                    ⚠️ {calc.error}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Explanatory rules note matching Image 2 */}
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px', fontSize: '0.76rem', color: '#64748b', lineHeight: 1.5 }}>
            <div>• Shows normal subscription ({editingDelivery?.subscription_quantity || 1} packets/day)</div>
            <div>• Does not change permanent subscription</div>
            <div>• Only applies to selected date ({formatDisplayDate(selectedDate)})</div>
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px', borderTop: '1px solid #f1f5f9', paddingTop: '12px' }}>
            <button
              type="button"
              onClick={() => {
                const target = editingDelivery;
                setIsEditModalOpen(false);
                handleOpenExtra(target);
              }}
              className="btn btn-sm"
              style={{ background: '#fffbeb', color: '#b45309', border: '1.5px solid #fde68a', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '6px' }}
            >
              <PlusCircle size={14} color="#d97706" />
              <span>Add Extra Product</span>
            </button>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button type="button" onClick={() => setIsEditModalOpen(false)} className="btn btn-outline" disabled={submittingEdit}>
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="btn btn-primary"
                style={{ fontWeight: '800', minWidth: '120px', background: '#2563eb', borderColor: '#1d4ed8' }}
                disabled={submittingEdit}
              >
                {submittingEdit ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* ========================================================================= */}
      {/* EXTRA PRODUCT MODAL */}
      {/* ========================================================================= */}
      {/* ========================================================================= */}
      {/* SELECT PRODUCTS (EXTRA PRODUCT) MODAL — NATIVE APP EXPERIENCE           */}
      {/* ========================================================================= */}
      <Modal
        isOpen={isExtraModalOpen}
        onClose={() => !submittingExtra && setIsExtraModalOpen(false)}
        hideHeader
        maxWidth="860px"
        backdropClassName="select-products-modal-backdrop"
        dialogClassName="select-products-modal-dialog"
        contentStyle={{ padding: 0, overflow: 'hidden', borderRadius: '24px' }}
        bodyStyle={{ padding: 0 }}
      >
        <div className="select-products-container">
          {/* Top App Header (Matches attached user design) */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-color)',
            background: 'var(--bg-card)',
            flexShrink: 0
          }}>
            <button
              type="button"
              onClick={() => !submittingExtra && setIsExtraModalOpen(false)}
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '12px',
                background: '#0284c7',
                color: 'white',
                border: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(2, 132, 199, 0.25)',
                flexShrink: 0
              }}
              title="Back"
            >
              <ArrowLeft size={20} strokeWidth={2.5} />
            </button>

            <div style={{ textAlign: 'center', flex: 1, padding: '0 12px' }}>
              <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 900, color: 'var(--text-primary)', letterSpacing: '-0.01em' }}>
                Select Products
              </h2>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                Choose items for today's delivery
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsExtraSearchOpen((prev) => !prev)}
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '12px',
                background: isExtraSearchOpen ? '#0369a1' : '#0284c7',
                color: 'white',
                border: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(2, 132, 199, 0.25)',
                flexShrink: 0
              }}
              title="Search products"
            >
              <Search size={20} strokeWidth={2.5} />
            </button>
          </div>

          {/* Customer Selection / Active Customer Banner */}
          {selectedExtraCustomer ? (
            <div style={{
              background: 'var(--bg-surface)',
              padding: '10px 18px',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexShrink: 0
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                <span style={{
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  border: '1px solid #bfdbfe',
                  fontWeight: 900,
                  padding: '2px 8px',
                  borderRadius: '6px',
                  fontSize: '0.78rem',
                  flexShrink: 0
                }}>
                  {selectedExtraCustomer.flat_no ? (selectedExtraCustomer.flat_no.toLowerCase().includes('flat') || selectedExtraCustomer.flat_no.toLowerCase().includes('villa') ? selectedExtraCustomer.flat_no : `Flat ${selectedExtraCustomer.flat_no}`) : 'Customer'}
                </span>
                <span style={{ fontWeight: 800, color: 'var(--text-primary)', fontSize: '0.9rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {selectedExtraCustomer.name}
                </span>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  ({selectedExtraCustomer.address || 'Customer'})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedExtraCustomer(null)}
                style={{
                  color: '#0284c7',
                  background: 'none',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.78rem',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  flexShrink: 0
                }}
              >
                Change Customer
              </button>
            </div>
          ) : (
            <div style={{ padding: '12px 18px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-color)', flexShrink: 0 }}>
              <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 800, marginBottom: '6px', color: 'var(--text-secondary)' }}>
                Select Customer for Extra Delivery *
              </label>
              <select
                className="form-select"
                value={extraForm.customer_id}
                onChange={(e) => {
                  const cust = customers.find((c) => c.id === parseInt(e.target.value, 10));
                  setSelectedExtraCustomer(cust || null);
                  setExtraForm((prev) => ({ ...prev, customer_id: e.target.value }));
                }}
                style={{ fontWeight: 800 }}
              >
                <option value="">Select Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.flat_no ? `[${c.flat_no}] ` : ''}{c.name} - {c.address}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Expandable Search Input Field */}
          {isExtraSearchOpen && (
            <div style={{ padding: '10px 18px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-color)', flexShrink: 0 }}>
              <div style={{ position: 'relative' }}>
                <Search size={16} color="#64748b" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  type="text"
                  placeholder="Search milk, curd, paneer, ghee..."
                  value={extraSearchTerm}
                  onChange={(e) => setExtraSearchTerm(e.target.value)}
                  autoFocus
                  style={{
                    width: '100%',
                    padding: '9px 36px 9px 36px',
                    borderRadius: '10px',
                    border: '1.5px solid #0284c7',
                    background: 'var(--bg-card)',
                    color: 'var(--text-primary)',
                    fontSize: '0.9rem',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
                {extraSearchTerm && (
                  <button
                    type="button"
                    onClick={() => setExtraSearchTerm('')}
                    style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontWeight: 800 }}
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Category Chips Bar */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            overflowX: 'auto',
            padding: '10px 18px',
            borderBottom: '1px solid var(--border-color)',
            background: 'var(--bg-card)',
            flexShrink: 0,
            scrollbarWidth: 'none'
          }}>
            {userRole === 'ADMIN' ? (
              <button
                type="button"
                onClick={() => setExtraDeliveryOnly(!extraDeliveryOnly)}
                style={{
                  padding: '6px 14px',
                  borderRadius: '999px',
                  border: extraDeliveryOnly ? '1.5px solid #16a34a' : '1px solid var(--border-color)',
                  background: extraDeliveryOnly ? '#f0fdf4' : 'var(--bg-surface)',
                  color: extraDeliveryOnly ? '#166534' : 'var(--text-secondary)',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
                title="Toggle between items configured for delivery vs all products in the shop"
              >
                {extraDeliveryOnly ? '🚚 Delivery Items' : '🏪 All Items'}
              </button>
            ) : (
              <div
                style={{
                  padding: '6px 12px',
                  borderRadius: '999px',
                  background: '#f0fdf4',
                  border: '1px solid #86efac',
                  color: '#166534',
                  fontWeight: 800,
                  fontSize: '0.76rem',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
              >
                🚚 Delivery Items
              </div>
            )}

            {[
              { key: 'ALL', label: 'All Products' },
              { key: 'CURD', label: '🥣 Curd' },
              { key: 'MILK', label: '🥛 Milk' },
              { key: 'GHEE', label: '🧈 Ghee / Butter' },
              { key: 'SWEETS', label: '🧀 Sweets / Paneer' }
            ].map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => setExtraCategoryFilter(cat.key)}
                style={{
                  padding: '6px 14px',
                  borderRadius: '999px',
                  border: extraCategoryFilter === cat.key ? '1.5px solid #0284c7' : '1px solid var(--border-color)',
                  background: extraCategoryFilter === cat.key ? '#eff6ff' : 'var(--bg-surface)',
                  color: extraCategoryFilter === cat.key ? '#0284c7' : 'var(--text-secondary)',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Validation Error Banner (if any) */}
          {extraError && (
            <div style={{
              margin: '10px 18px 0 18px',
              padding: '10px 14px',
              background: '#fee2e2',
              border: '1px solid #f87171',
              color: '#991b1b',
              borderRadius: '10px',
              fontSize: '0.85rem',
              fontWeight: 700,
              flexShrink: 0
            }}>
              {extraError}
            </div>
          )}

          {/* Main Product Cards Scroll Area */}
          <div className="select-products-scroll-area">
            {(() => {
              const filteredExtraProducts = products.filter((p) => {
                // Strictly enforce delivery visibility for delivery boys
                const isDeliveryItem = p.is_delivery_available !== 0 && p.is_delivery_available !== false && p.is_delivery_available !== '0';
                if (userRole === 'DELIVERY_BOY') {
                  if (!isDeliveryItem) return false;
                } else if (extraDeliveryOnly && !isDeliveryItem) {
                  return false;
                }

                const matchesSearch = !extraSearchTerm.trim() || 
                  p.name.toLowerCase().includes(extraSearchTerm.toLowerCase()) ||
                  (p.variant_label && p.variant_label.toLowerCase().includes(extraSearchTerm.toLowerCase())) ||
                  (p.category && p.category.toLowerCase().includes(extraSearchTerm.toLowerCase()));

                const matchesCategory = extraCategoryFilter === 'ALL' || 
                  (p.category && p.category.toUpperCase().includes(extraCategoryFilter)) ||
                  (extraCategoryFilter === 'MILK' && p.name.toLowerCase().includes('milk')) ||
                  (extraCategoryFilter === 'CURD' && (p.name.toLowerCase().includes('curd') || p.name.toLowerCase().includes('dahi') || p.name.toLowerCase().includes('mosaru'))) ||
                  (extraCategoryFilter === 'GHEE' && (p.name.toLowerCase().includes('ghee') || p.name.toLowerCase().includes('butter'))) ||
                  (extraCategoryFilter === 'SWEETS' && (p.name.toLowerCase().includes('paneer') || p.name.toLowerCase().includes('sweet') || p.name.toLowerCase().includes('peda')));

                return matchesSearch && matchesCategory;
              });

              if (filteredExtraProducts.length === 0) {
                return (
                  <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)' }}>
                    <ShoppingBag size={42} color="#94a3b8" style={{ marginBottom: '8px' }} />
                    <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-primary)' }}>No products found</div>
                    <div style={{ fontSize: '0.82rem', marginTop: '4px' }}>Try searching with a different keyword or category</div>
                  </div>
                );
              }

              return (
                <div className="select-products-card-grid">
                  {filteredExtraProducts.map((p) => {
                    const qty = extraQuantities[p.id] || 0;
                    const isSelected = qty > 0;

                    return (
                      <div
                        key={p.id}
                        className={`select-product-item-card ${isSelected ? 'selected' : ''}`}
                      >
                        {/* Product Packet / Cup Artwork */}
                        <ProductPacketImage
                          product={p}
                          size={56}
                          style={{
                            borderRadius: '12px',
                            border: isSelected ? '1.5px solid #38bdf8' : '1px solid var(--border-color)'
                          }}
                        />

                        {/* Product Name, Packaging & Price */}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{
                            fontWeight: 900,
                            fontSize: '0.98rem',
                            color: 'var(--text-primary)',
                            lineHeight: 1.3,
                            wordBreak: 'break-word'
                          }}>
                            {p.name}
                          </div>
                          <div style={{
                            fontSize: '0.78rem',
                            color: 'var(--text-secondary)',
                            marginTop: '3px',
                            fontWeight: 600
                          }}>
                            {p.variant_label || (p.unit_volume_litres ? `${p.unit_volume_litres} L` : '')}
                          </div>
                          <div style={{
                            color: '#0284c7',
                            fontWeight: 900,
                            fontSize: '1.08rem',
                            marginTop: '4px',
                            letterSpacing: '-0.02em'
                          }}>
                            ₹{Number(p.selling_price || 0).toFixed(2)}
                          </div>
                        </div>

                        {/* Stepper Quantity Control + One-Click Quick Add */}
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px', flexShrink: 0 }}>
                          <button
                            type="button"
                            onClick={() => handleQuickAddExtra(p)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: '8px',
                              border: 'none',
                              background: 'linear-gradient(135deg, #059669, #10b981)',
                              color: 'white',
                              fontWeight: 800,
                              fontSize: '0.76rem',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              boxShadow: '0 2px 6px rgba(16, 185, 129, 0.3)',
                              touchAction: 'manipulation',
                              whiteSpace: 'nowrap'
                            }}
                            title={`Instantly add 1 × ${p.name} in one click`}
                          >
                            ⚡ +1 Add
                          </button>
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            background: isSelected ? '#e0f2fe' : '#f1f5f9',
                            borderRadius: '12px',
                            padding: '3px',
                            gap: '6px',
                            border: isSelected ? '1px solid #bae6fd' : '1px solid transparent',
                            flexShrink: 0
                          }}>
                          <button
                            type="button"
                            onClick={() => handleDecrementExtra(p.id)}
                            disabled={qty === 0}
                            style={{
                              width: '32px',
                              height: '32px',
                              borderRadius: '8px',
                              border: 'none',
                              background: qty > 0 ? '#0284c7' : '#bae6fd',
                              color: qty > 0 ? 'white' : '#7dd3fc',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: qty > 0 ? 'pointer' : 'default',
                              transition: 'all 0.15s ease'
                            }}
                            title="Decrease"
                          >
                            <Minus size={16} strokeWidth={3} />
                          </button>

                          <input
                            type="number"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            min="0"
                            max="999"
                            className="extra-product-qty-input"
                            value={qty === 0 ? '' : qty}
                            placeholder="0"
                            onChange={(e) => handleSetExtraQuantity(p.id, e.target.value)}
                            onFocus={(e) => e.target.select()}
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              width: '38px',
                              height: '32px',
                              textAlign: 'center',
                              fontWeight: 900,
                              fontSize: '1.05rem',
                              color: qty > 0 ? '#0284c7' : 'var(--text-primary)',
                              background: 'transparent',
                              border: 'none',
                              outline: 'none',
                              padding: 0,
                              margin: 0
                            }}
                            aria-label={`Quantity for ${p.name}`}
                          />

                          <button
                            type="button"
                            onClick={() => handleIncrementExtra(p.id)}
                            style={{
                              width: '32px',
                              height: '32px',
                              borderRadius: '8px',
                              border: 'none',
                              background: '#0284c7',
                              color: 'white',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              boxShadow: '0 2px 6px rgba(2, 132, 199, 0.35)',
                              transition: 'all 0.15s ease'
                            }}
                            title="Increase"
                          >
                            <Plus size={16} strokeWidth={3} />
                          </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {/* Bottom Action Bar (Docked in flex layout with Safe Area padding) */}
          <div className="select-products-footer-bar">
            {(() => {
              const selectedEntries = Object.entries(extraQuantities).filter(([_, q]) => q > 0);
              const totalCount = selectedEntries.reduce((sum, [_, q]) => sum + q, 0);
              const totalAmount = selectedEntries.reduce((sum, [pId, q]) => {
                const prod = products.find((p) => p.id === parseInt(pId, 10));
                return sum + (prod ? prod.selling_price * q : 0);
              }, 0);

              return (
                <button
                  type="button"
                  disabled={totalCount === 0 || submittingExtra}
                  onClick={handleSaveExtra}
                  style={{
                    width: '100%',
                    background: totalCount > 0
                      ? 'linear-gradient(135deg, #0284c7, #0ea5e9)'
                      : '#94a3b8',
                    color: 'white',
                    border: 'none',
                    borderRadius: '16px',
                    padding: '14px 20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: totalCount > 0 ? 'pointer' : 'not-allowed',
                    boxShadow: totalCount > 0
                      ? '0 6px 20px rgba(2, 132, 199, 0.4)'
                      : 'none',
                    opacity: totalCount > 0 ? 1 : 0.65,
                    transition: 'all 0.2s ease',
                    minHeight: '52px',
                    touchAction: 'manipulation'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <Package size={22} style={{ flexShrink: 0 }} />
                    <span style={{ fontWeight: 800, fontSize: '0.98rem' }}>
                      {totalCount > 0
                        ? `${totalCount} ${totalCount === 1 ? 'product' : 'products'} selected`
                        : '0 products selected'}
                    </span>
                    {totalCount > 0 && (
                      <span style={{
                        background: 'rgba(255, 255, 255, 0.25)',
                        padding: '2px 8px',
                        borderRadius: '6px',
                        fontSize: '0.84rem',
                        fontWeight: 900
                      }}>
                        ₹{totalAmount.toFixed(2)}
                      </span>
                    )}
                  </div>

                  <div style={{
                    width: '1px',
                    height: '22px',
                    background: 'rgba(255, 255, 255, 0.4)',
                    margin: '0 8px'
                  }} />

                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 900, fontSize: '1rem' }}>
                    <span>{submittingExtra ? 'Adding...' : 'Continue'}</span>
                    <ChevronRight size={20} style={{ flexShrink: 0 }} />
                  </div>
                </button>
              );
            })()}
          </div>
        </div>
      </Modal>

      {/* ========================================================================= */}
      {/* BULK ORDER PRODUCT EDITOR MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={isBulkModalOpen}
        onClose={() => !submittingBulk && setIsBulkModalOpen(false)}
        title={`Manage Bulk Products — ${bulkModalCustomer?.customer_name || 'Bulk Order'}`}
        maxWidth="560px"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {bulkModalError && (
            <div style={{ padding: '10px 14px', background: '#fee2e2', border: '1px solid #f87171', color: '#991b1b', borderRadius: '8px', fontSize: '0.85rem', fontWeight: '600' }}>
              {bulkModalError}
            </div>
          )}

          <div style={{ background: '#faf5ff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e9d5ff' }}>
            <div style={{ fontWeight: '800', color: '#6d28d9', fontSize: '0.95rem' }}>
              {bulkModalCustomer?.customer_name} (Bulk Customer)
            </div>
            <div style={{ fontSize: '0.75rem', color: '#6b7280', marginTop: '2px' }}>
              📍 {bulkModalCustomer?.customer_address} • Delivery Date: {formatDisplayDate(selectedDate)}
            </div>
          </div>

          <div>
            <label className="form-label" style={{ fontWeight: '800', fontSize: '0.85rem', color: '#4c1d95', textTransform: 'uppercase' }}>
              Current Delivery Products ({bulkItems.length})
            </label>
            {bulkItems.length === 0 ? (
              <div style={{ padding: '16px', textAlign: 'center', background: '#f8fafc', borderRadius: '8px', color: '#64748b', fontSize: '0.85rem' }}>
                No products added yet for today. Use the form below to add daily products.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '200px', overflowY: 'auto' }}>
                {bulkItems.map((it) => (
                  <div
                    key={it.product_id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      background: '#f8fafc',
                      padding: '8px 12px',
                      borderRadius: '8px',
                      border: '1px solid #e2e8f0'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: '700', fontSize: '0.9rem' }}>{it.product_name} ({it.variant_label})</div>
                      <div style={{ fontSize: '0.75rem', color: '#64748b' }}>₹{it.selling_price} × {it.quantity} = ₹{(it.selling_price * it.quantity).toFixed(2)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBulkItems((prev) => prev.filter((x) => x.product_id !== it.product_id))}
                      className="btn btn-outline btn-sm"
                      style={{ color: '#dc2626', borderColor: '#fca5a5', padding: '3px 8px', fontSize: '0.75rem' }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ background: '#f5f3ff', border: '1.5px solid #ddd6fe', borderRadius: '8px', padding: '12px' }}>
            <div style={{ fontWeight: '700', fontSize: '0.85rem', color: '#5b21b6', marginBottom: '8px' }}>
              Add Product to Today's Order
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <select
                className="form-select"
                style={{ flex: 1, fontSize: '0.85rem' }}
                value={newBulkProductId}
                onChange={(e) => setNewBulkProductId(e.target.value)}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.variant_label}) • ₹{p.selling_price}</option>
                ))}
              </select>
              <input
                type="number"
                min="1"
                className="form-input"
                style={{ width: '80px', fontSize: '0.85rem', textAlign: 'center' }}
                value={newBulkQuantity}
                onChange={(e) => setNewBulkQuantity(parseInt(e.target.value, 10) || 1)}
              />
              <button
                type="button"
                onClick={handleAddProductToBulkList}
                className="btn btn-sm"
                style={{ background: '#7c3aed', color: 'white', fontWeight: '800' }}
              >
                Add
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#faf5ff', padding: '10px 14px', borderRadius: '8px' }}>
            <span style={{ fontWeight: '700', color: '#4c1d95', fontSize: '0.9rem' }}>
              Total: ₹{bulkItems.reduce((acc, it) => acc + (it.selling_price * it.quantity), 0).toFixed(2)}
            </span>
            <span style={{ color: '#059669', fontSize: '0.75rem', fontWeight: '700' }}>
              Delivery Charge: ₹0.00
            </span>
          </div>

          <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '6px' }}>
            <button type="button" onClick={() => setIsBulkModalOpen(false)} className="btn btn-outline" disabled={submittingBulk}>
              Cancel
            </button>
            <button type="button" onClick={handleSaveBulkProducts} className="btn btn-primary" style={{ background: '#7c3aed', borderColor: '#6d28d9', fontWeight: '800', minWidth: '150px' }} disabled={submittingBulk}>
              {submittingBulk ? 'Saving...' : 'Save Products'}
            </button>
          </div>
        </div>
      </Modal>

      {/* ========================================================================= */}
      {/* DELIVERY CORRECTION MODAL */}
      {/* ========================================================================= */}
      <DeliveryCorrectionModal
        isOpen={isCorrectionOpen}
        onClose={() => setIsCorrectionOpen(false)}
        delivery={selectedCorrectionDelivery}
        onSaveSuccess={(res) => {
          showToast(res?.message || 'Delivery corrected successfully!');
          if (res?.delivery) {
            setDeliveries(prev => prev.map(d => (d.id === res.delivery.id ? { ...d, ...res.delivery } : d)));
          } else {
            refreshDeliveriesOnly();
          }
        }}
      />

      {/* ========================================================================= */}
      {/* SKIP CONFIRMATION MODAL */}
      {/* ========================================================================= */}
      <SkipConfirmModal
        isOpen={isSkipOpen}
        onClose={() => setIsSkipOpen(false)}
        target={selectedSkipTarget}
        onConfirm={handleConfirmSkip}
      />

      {/* ========================================================================= */}
      {/* ADD NEW ZONE MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={showAddZoneModal}
        onClose={() => setShowAddZoneModal(false)}
        title="Add New Apartment / Villa Zone"
      >
        <form onSubmit={handleCreateZone}>
          <div className="form-group">
            <label className="form-label">Apartment / Community Name *</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Prestige Lakeside or Chaitanya Apartments"
              value={newZoneData.name}
              onChange={(e) => setNewZoneData({ ...newZoneData, name: e.target.value })}
              required
            />
          </div>

          <div className="form-group">
            <label className="form-label">Address / Landmark</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Varthur Main Road, Bangalore"
              value={newZoneData.address}
              onChange={(e) => setNewZoneData({ ...newZoneData, address: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Assigned Route</label>
            <select
              className="form-select"
              value={newZoneData.route_id}
              onChange={(e) => setNewZoneData({ ...newZoneData, route_id: e.target.value })}
            >
              <option value="">No Route Assigned (Assign Later)</option>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}{r.delivery_boy_name ? ` (${r.delivery_boy_name})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Sequence Position in Route</label>
            <select
              className="form-select"
              value={newZoneData.position_type}
              onChange={(e) => setNewZoneData({ ...newZoneData, position_type: e.target.value })}
            >
              <option value="LAST">At the End (Keep existing zones unchanged)</option>
              <option value="AFTER">After an Existing Zone...</option>
              <option value="BEFORE">Before an Existing Zone...</option>
              <option value="FIRST">At the Beginning (1st Stop)</option>
            </select>
          </div>

          {(newZoneData.position_type === 'AFTER' || newZoneData.position_type === 'BEFORE') && (
            <div className="form-group">
              <label className="form-label">
                {newZoneData.position_type === 'BEFORE' ? 'Place Before Which Zone? *' : 'Place After Which Zone? *'}
              </label>
              <select
                className="form-select"
                value={newZoneData.reference_zone_id}
                onChange={(e) => {
                  const refId = e.target.value;
                  const refZ = zones.find((z) => String(z.id) === String(refId));
                  setNewZoneData((prev) => ({
                    ...prev,
                    reference_zone_id: refId,
                    route_id: (!prev.route_id && refZ?.route_id) ? String(refZ.route_id) : prev.route_id
                  }));
                }}
                required
              >
                <option value="">Select existing zone...</option>
                {[...zones]
                  .filter((z) => !newZoneData.route_id || String(z.route_id || '') === String(newZoneData.route_id))
                  .sort(compareZonesByOrder)
                  .map((z) => (
                    <option key={z.id} value={z.id}>
                      Stop #{z.route_order || 1} — {z.name}{z.route_name ? ` (${z.route_name})` : ''}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
            <button
              type="button"
              onClick={() => setShowAddZoneModal(false)}
              className="btn btn-outline btn-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={zoneSubmitting}
            >
              {zoneSubmitting ? 'Creating...' : 'Create Zone'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ========================================================================= */}
      {/* EDIT ZONE MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={showEditZoneModal}
        onClose={() => setShowEditZoneModal(false)}
        title="Edit Apartment / Villa Zone"
      >
        <form onSubmit={handleUpdateZone}>
          <div className="form-group">
            <label className="form-label">Apartment / Community Name *</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Prestige Lakeside or Chaitanya Apartments"
              value={editingZoneData.name}
              onChange={(e) => setEditingZoneData({ ...editingZoneData, name: e.target.value })}
              required
            />
          </div>

          <div className="form-group">
            <label className="form-label">Address / Landmark</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Varthur Main Road, Bangalore"
              value={editingZoneData.address}
              onChange={(e) => setEditingZoneData({ ...editingZoneData, address: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Assigned Route</label>
            <select
              className="form-select"
              value={editingZoneData.route_id}
              onChange={(e) => setEditingZoneData({ ...editingZoneData, route_id: e.target.value })}
            >
              <option value="">No Route Assigned (Assign Later)</option>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}{r.delivery_boy_name ? ` (${r.delivery_boy_name})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Sequence Position in Route</label>
            <select
              className="form-select"
              value={editingZoneData.position_type}
              onChange={(e) => setEditingZoneData({ ...editingZoneData, position_type: e.target.value })}
            >
              <option value="KEEP">Keep Current Position (Stop #{editingZoneData.route_order || 1})</option>
              <option value="AFTER">Move After an Existing Zone...</option>
              <option value="BEFORE">Move Before an Existing Zone...</option>
              <option value="FIRST">Move to Beginning (1st Stop)</option>
              <option value="LAST">Move to End (Last Stop)</option>
            </select>
          </div>

          {(editingZoneData.position_type === 'AFTER' || editingZoneData.position_type === 'BEFORE') && (
            <div className="form-group">
              <label className="form-label">
                {editingZoneData.position_type === 'BEFORE' ? 'Move Before Which Zone? *' : 'Move After Which Zone? *'}
              </label>
              <select
                className="form-select"
                value={editingZoneData.reference_zone_id}
                onChange={(e) => {
                  const refId = e.target.value;
                  const refZ = zones.find((z) => String(z.id) === String(refId));
                  setEditingZoneData((prev) => ({
                    ...prev,
                    reference_zone_id: refId,
                    route_id: (!prev.route_id && refZ?.route_id) ? String(refZ.route_id) : prev.route_id
                  }));
                }}
                required
              >
                <option value="">Select existing zone...</option>
                {[...zones]
                  .filter((z) => z.id !== editingZoneData.id && (!editingZoneData.route_id || String(z.route_id || '') === String(editingZoneData.route_id)))
                  .sort(compareZonesByOrder)
                  .map((z) => (
                    <option key={z.id} value={z.id}>
                      Stop #{z.route_order || 1} — {z.name}{z.route_name ? ` (${z.route_name})` : ''}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
            <button
              type="button"
              onClick={() => setShowEditZoneModal(false)}
              className="btn btn-outline btn-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={editZoneSubmitting}
            >
              {editZoneSubmitting ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ========================================================================= */}
      {/* MANAGE & DELETE ZONES MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={showManageZonesModal}
        onClose={() => setShowManageZonesModal(false)}
        title="Manage & Delete Zones"
        maxWidth="600px"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ background: '#fef2f2', border: '1.5px solid #fecaca', borderRadius: '10px', padding: '12px 14px', fontSize: '0.82rem', color: '#991b1b', lineHeight: 1.45 }}>
            <strong style={{ display: 'block', marginBottom: '2px' }}>⚠️ Safe Zone Deletion Policy:</strong>
            Deleting an apartment or villa community zone will remove the zone and safely unassign its customers (moving them to Unassigned). No customer profiles, subscriptions, or delivery records will be deleted.
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '380px', overflowY: 'auto' }}>
            {zones.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', color: '#64748b', background: '#f8fafc', borderRadius: '8px' }}>
                No registered apartment or villa zones found.
              </div>
            ) : (
              zones.map((z) => (
                <div
                  key={z.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    padding: '12px 14px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '10px'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{
                        background: '#eff6ff',
                        color: '#1d4ed8',
                        padding: '2px 8px',
                        borderRadius: '6px',
                        fontSize: '0.72rem',
                        fontWeight: '800'
                      }}>
                        Route #{z.route_order || 1}
                      </span>
                      <span style={{ fontWeight: '800', fontSize: '0.95rem', color: '#0f172a' }}>
                        {z.name}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '3px' }}>
                      {z.address || 'Bangalore'} • <strong>{z.customer_count || 0} active customers</strong>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={(e) => {
                        setShowManageZonesModal(false);
                        handleOpenEditZone(z, e);
                      }}
                      className="btn btn-outline btn-sm"
                      style={{
                        color: '#1d4ed8',
                        borderColor: '#bfdbfe',
                        background: '#eff6ff',
                        fontWeight: '800',
                        fontSize: '0.78rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '6px 12px',
                        borderRadius: '8px',
                        whiteSpace: 'nowrap'
                      }}
                      title={`Edit details of "${z.name}"`}
                    >
                      <Edit3 size={14} />
                      <span>Edit</span>
                    </button>

                    <button
                      type="button"
                      onClick={async (e) => {
                        await handleDeleteZone(z.id, z.name, e);
                      }}
                      className="btn btn-outline btn-sm"
                      style={{
                        color: '#dc2626',
                        borderColor: '#fca5a5',
                        background: '#fee2e2',
                        fontWeight: '800',
                        fontSize: '0.78rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '6px 12px',
                        borderRadius: '8px',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      <Trash2 size={14} />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '10px', borderTop: '1px solid #e2e8f0' }}>
            <button
              type="button"
              onClick={() => setShowManageZonesModal(false)}
              className="btn btn-primary btn-sm"
              style={{ fontWeight: '800' }}
            >
              Done
            </button>
          </div>
        </div>
      </Modal>

      {/* ========================================================================= */}
      {/* ASSIGN CUSTOMER TO ZONE MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={showAssignCustomerModal}
        onClose={() => setShowAssignCustomerModal(false)}
        title={`Assign Customer to ${activeZone?.name || 'Zone'}`}
      >
        <form onSubmit={handleAssignCustomerToZone}>
          <div className="form-group">
            <label className="form-label">Select Customer *</label>
            <CustomerSearchSelect
              customers={allCustomersList}
              value={assignCustomerData.customer_id}
              onChange={(id, c) => setAssignCustomerData(prev => ({
                ...prev,
                customer_id: id ? String(id) : '',
                flat_no: c?.flat_no || prev.flat_no || ''
              }))}
              placeholder="Search by name, phone, flat or zone..."
              required
            />
          </div>

          <div className="form-group">
            <label className="form-label">Flat / House / Villa Number</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. A-102, Villa 36, Flat 405"
              value={assignCustomerData.flat_no}
              onChange={(e) => setAssignCustomerData({ ...assignCustomerData, flat_no: e.target.value })}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
            <button
              type="button"
              onClick={() => setShowAssignCustomerModal(false)}
              className="btn btn-outline btn-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={assigningCustomer || !assignCustomerData.customer_id}
            >
              {assigningCustomer ? 'Assigning...' : 'Assign to Zone'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ========================================================================= */}
      {/* QUICK PAUSE MILK / VACATION MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={showQuickVacationModal}
        onClose={() => setShowQuickVacationModal(false)}
        title={`Pause Milk Delivery: ${quickVacationCustomer?.customer_name || 'Customer'}`}
      >
        <form onSubmit={handleSubmitQuickVacation} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {vacationError && (
            <div style={{ padding: '8px 12px', background: '#fef2f2', color: '#b91c1c', borderRadius: '8px', fontSize: '0.85rem', fontWeight: 600 }}>
              {vacationError}
            </div>
          )}

          <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '0.85rem' }}>
            <div style={{ fontWeight: 800, color: '#0f172a' }}>
              {quickVacationCustomer?.flat_no ? `Flat ${quickVacationCustomer.flat_no} • ` : ''}{quickVacationCustomer?.customer_name}
            </div>
            <div style={{ color: '#64748b', marginTop: '2px', fontSize: '0.8rem' }}>
              Deliveries will be marked as <b>SKIPPED (₹0)</b> for these dates and the delivery boy will be instructed <b>NOT to deliver</b>.
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label className="form-label" style={{ fontSize: '0.82rem', fontWeight: 700 }}>Pause From (Start Date) *</label>
              <input
                type="date"
                className="form-input"
                required
                value={vacationForm.start_date}
                onChange={(e) => setVacationForm({ ...vacationForm, start_date: e.target.value })}
              />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label className="form-label" style={{ fontSize: '0.82rem', fontWeight: 700 }}>Pause Until (End Date) *</label>
              <input
                type="date"
                className="form-input"
                required
                value={vacationForm.end_date}
                min={vacationForm.start_date}
                onChange={(e) => setVacationForm({ ...vacationForm, end_date: e.target.value })}
              />
            </div>
          </div>

          {/* Quick preset buttons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b' }}>Quick:</span>
            {[
              { label: '1 Day', days: 1 },
              { label: '2 Days', days: 2 },
              { label: '3 Days', days: 3 },
              { label: '1 Week', days: 7 }
            ].map(preset => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  const s = vacationForm.start_date || selectedDate;
                  const d = new Date(s);
                  d.setDate(d.getDate() + preset.days - 1);
                  const endStr = d.toISOString().split('T')[0];
                  setVacationForm({ ...vacationForm, start_date: s, end_date: endStr });
                }}
                style={{
                  background: '#f1f5f9',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  padding: '3px 8px',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  color: '#334155'
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ fontSize: '0.82rem', fontWeight: 700 }}>Reason</label>
            <select
              className="form-select"
              value={vacationForm.reason}
              onChange={(e) => setVacationForm({ ...vacationForm, reason: e.target.value })}
            >
              <option value="Going out of station">Going out of station / Native</option>
              <option value="Excess milk remaining">Already have leftover milk</option>
              <option value="Function / Festival">Family function / Festival</option>
              <option value="Medical / Emergency">Medical / Emergency</option>
              <option value="Temporary pause">Temporary pause</option>
              <option value="Other">Other</option>
            </select>
          </div>

          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ fontSize: '0.82rem', fontWeight: 700 }}>Additional Note (Optional)</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Return expected Sunday morning"
              value={vacationForm.notes}
              onChange={(e) => setVacationForm({ ...vacationForm, notes: e.target.value })}
            />
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem', color: '#1e293b' }}>
            <input
              type="checkbox"
              checked={vacationForm.syncGcal}
              onChange={(e) => setVacationForm({ ...vacationForm, syncGcal: e.target.checked })}
            />
            <span style={{ fontWeight: 600 }}>Sync to Google Calendar (Mobile notification)</span>
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '10px' }}>
            <button
              type="button"
              onClick={() => setShowQuickVacationModal(false)}
              className="btn btn-outline btn-sm"
              style={{ fontWeight: 700 }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={vacationSubmitting}
              className="btn btn-danger btn-sm"
              style={{ fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#dc2626' }}
            >
              <CheckCircle2 size={15} />
              {vacationSubmitting ? 'Saving...' : 'Confirm Pause & Update Route'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ========================================================================= */}
      {/* DAILY / SPOT DELIVERY PAYMENT MODAL */}
      {/* ========================================================================= */}
      <Modal
        isOpen={isDailyPaymentModalOpen}
        onClose={() => !submittingPayment && setIsDailyPaymentModalOpen(false)}
        title="Payment Recorder — Spot Delivery Collection"
        maxWidth="500px"
      >
        <form onSubmit={handleSaveDailyPayment} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {paymentModalError && (
            <div style={{ padding: '10px 14px', background: '#fee2e2', border: '1px solid #f87171', color: '#991b1b', borderRadius: '8px', fontSize: '0.85rem', fontWeight: '600' }}>
              {paymentModalError}
            </div>
          )}

          {/* Customer & Stop Banner */}
          <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1.5px solid #e2e8f0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
              <div>
                <span style={{
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  border: '1px solid #bfdbfe',
                  fontSize: '0.78rem',
                  fontWeight: '800',
                  padding: '2px 8px',
                  borderRadius: '6px',
                  display: 'inline-block',
                  marginBottom: '4px'
                }}>
                  {paymentModalCustomer?.flat_no ? `${paymentModalCustomer.flat_no.toLowerCase().includes('flat') || paymentModalCustomer.flat_no.toLowerCase().includes('villa') ? '' : 'Flat '}${paymentModalCustomer.flat_no}` : 'House'}
                </span>
                <h4 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 900, color: '#0f172a' }}>
                  {paymentModalCustomer?.customer_name}
                </h4>
                <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '3px' }}>
                  {paymentModalCustomer?.customer_address}
                </div>
              </div>
              <span className="badge badge-warning" style={{ fontSize: '0.72rem', fontWeight: 800 }}>
                {paymentModalCustomer?.billing_type === 'DAILY' ? 'Daily Pay Customer' : 'Spot Payment'}
              </span>
            </div>

            {/* Itemized Order Breakdown */}
            <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed #cbd5e1' }}>
              <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '4px' }}>
                Today's Scheduled Deliveries
              </div>
              {(paymentModalCustomer?.items || []).map((it) => (
                <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', padding: '2px 0' }}>
                  <span>{it.quantity} x {it.product_name_snapshot} {it.variant_snapshot ? `(${it.variant_snapshot})` : ''}</span>
                  <span style={{ fontWeight: 700 }}>₹{Number(it.total_amount || 0).toFixed(2)}</span>
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem', fontWeight: 900, borderTop: '1px solid #e2e8f0', marginTop: '6px', paddingTop: '6px', color: '#0f172a' }}>
                <span>Total Expected:</span>
                <span style={{ color: '#16a34a' }}>₹{paymentModalCustomer?.totalAmount?.toFixed(2) || '0.00'}</span>
              </div>
            </div>
          </div>

          {/* Amount Paid Input with Quick Shortcuts */}
          <div className="form-group">
            <label className="form-label" style={{ fontWeight: 800 }}>
              Amount Paid to Delivery Boy (₹) *
            </label>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: 900, color: '#0f172a', fontSize: '1.1rem' }}>
                ₹
              </span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                autoFocus
                className="form-input"
                style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: 900, color: '#15803d' }}
                placeholder="e.g. 56.00"
                value={paymentModalData.amount}
                onChange={(e) => setPaymentModalData({ ...paymentModalData, amount: e.target.value })}
                required
              />
            </div>

            {/* Quick Amount Chips */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px' }}>
              {paymentModalCustomer?.totalAmount > 0 && (
                <button
                  type="button"
                  onClick={() => setPaymentModalData({ ...paymentModalData, amount: Number(paymentModalCustomer.totalAmount).toFixed(2) })}
                  style={{
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    color: '#166534',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.78rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  Exact ₹{Number(paymentModalCustomer.totalAmount).toFixed(2)}
                </button>
              )}
              {[50, 100, 200, 500].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setPaymentModalData({ ...paymentModalData, amount: amt.toFixed(2) })}
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    color: '#475569',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  ₹{amt}
                </button>
              ))}
            </div>
          </div>

          {/* Payment Method Selector */}
          <div className="form-group">
            <label className="form-label" style={{ fontWeight: 800 }}>Payment Method *</label>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setPaymentModalData({ ...paymentModalData, payment_method: 'CASH' })}
                style={{
                  flex: 1,
                  padding: '10px',
                  borderRadius: '8px',
                  border: paymentModalData.payment_method === 'CASH' ? '2px solid #16a34a' : '1.5px solid #cbd5e1',
                  background: paymentModalData.payment_method === 'CASH' ? '#f0fdf4' : 'white',
                  color: paymentModalData.payment_method === 'CASH' ? '#15803d' : '#475569',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px'
                }}
              >
                <span>💵 Cash</span>
              </button>
              <button
                type="button"
                onClick={() => setPaymentModalData({ ...paymentModalData, payment_method: 'UPI' })}
                style={{
                  flex: 1,
                  padding: '10px',
                  borderRadius: '8px',
                  border: paymentModalData.payment_method === 'UPI' ? '2px solid #2563eb' : '1.5px solid #cbd5e1',
                  background: paymentModalData.payment_method === 'UPI' ? '#eff6ff' : 'white',
                  color: paymentModalData.payment_method === 'UPI' ? '#1d4ed8' : '#475569',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px'
                }}
              >
                <span>📱 UPI / QR</span>
              </button>
            </div>
          </div>

          {/* UPI Reference (optional) */}
          {paymentModalData.payment_method === 'UPI' && (
            <div className="form-group">
              <label className="form-label">UPI Reference / Transaction ID (Optional)</label>
              <input
                type="text"
                className="form-input"
                placeholder="e.g. 329841892831"
                value={paymentModalData.reference_number}
                onChange={(e) => setPaymentModalData({ ...paymentModalData, reference_number: e.target.value })}
              />
            </div>
          )}

          {/* Notes (optional) */}
          <div className="form-group">
            <label className="form-label">Delivery Note (Optional)</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Paid cash at door to delivery boy"
              value={paymentModalData.notes}
              onChange={(e) => setPaymentModalData({ ...paymentModalData, notes: e.target.value })}
            />
          </div>

          {/* Checkbox: Mark as Delivered */}
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 700, color: '#334155' }}>
            <input
              type="checkbox"
              checked={paymentModalData.mark_delivered}
              onChange={(e) => setPaymentModalData({ ...paymentModalData, mark_delivered: e.target.checked })}
              style={{ width: '18px', height: '18px', accentColor: '#16a34a' }}
            />
            <span>Mark delivery items as DELIVERED now</span>
          </label>

          {/* Checkbox: Send WhatsApp Receipt (disabled for DAILY payment customers) */}
          {isWhatsAppAllowedForCustomer(paymentModalCustomer) && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 700, color: '#15803d' }}>
              <input
                type="checkbox"
                checked={paymentModalData.send_whatsapp}
                onChange={(e) => setPaymentModalData({ ...paymentModalData, send_whatsapp: e.target.checked })}
                style={{ width: '18px', height: '18px', accentColor: '#16a34a' }}
              />
              <span>📲 Send WhatsApp payment receipt to customer</span>
            </label>
          )}

          {/* Action Buttons */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '10px' }}>
            <button
              type="submit"
              disabled={submittingPayment}
              className="btn btn-primary"
              style={{
                background: '#16a34a',
                borderColor: '#16a34a',
                fontWeight: 900,
                fontSize: '0.96rem',
                padding: '12px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                whiteSpace: 'normal',
                textAlign: 'center',
                lineHeight: 1.25,
                width: '100%',
                borderRadius: '12px',
                minHeight: '48px',
                boxShadow: '0 2px 8px rgba(22, 163, 74, 0.3)'
              }}
            >
              <Wallet size={18} style={{ flexShrink: 0 }} />
              <span>{submittingPayment ? 'Recording Payment...' : `Confirm Payment: ₹${paymentModalData.amount || '0'}`}</span>
            </button>

            {paymentModalCustomer?.status !== 'DELIVERED' && (
              <button
                type="button"
                disabled={submittingPayment}
                onClick={handleDeliverWithoutPayment}
                className="btn btn-outline"
                style={{
                  fontSize: '0.84rem',
                  fontWeight: 700,
                  padding: '10px 14px',
                  borderColor: '#fdba74',
                  color: '#c2410c',
                  whiteSpace: 'normal',
                  textAlign: 'center',
                  lineHeight: 1.25,
                  borderRadius: '10px',
                  minHeight: '42px'
                }}
                title="Customer will pay later or was not home"
              >
                Mark Delivered Without Payment (Pay Later)
              </button>
            )}

            <button
              type="button"
              disabled={submittingPayment}
              onClick={() => setIsDailyPaymentModalOpen(false)}
              className="btn btn-outline"
              style={{ fontSize: '0.84rem', padding: '10px 14px', borderRadius: '10px', minHeight: '40px' }}
            >
              Cancel
            </button>
          </div>
        </form>
      </Modal>

      {/* 8. Hand Over / Issue Coupon Book Modal (For Delivery Person & Admin) */}
      <Modal
        isOpen={isCouponModalOpen}
        onClose={() => !submittingCoupon && setIsCouponModalOpen(false)}
        title="🎟️ Give New Coupon Book"
        maxWidth="500px"
      >
        <form onSubmit={handleSubmitIssueCoupon} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Customer & Current Balance Info Card */}
          <div style={{
            background: 'linear-gradient(135deg, #f0fdf4, #ecfdf5)',
            border: '1.5px solid #86efac',
            borderRadius: '12px',
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#15803d', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Customer
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 900, color: '#0f172a' }}>
                  {couponModalCustomer?.customer_name}
                </div>
                {couponModalCustomer?.flat_no && (
                  <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e3a8a' }}>
                    Flat / House: {couponModalCustomer.flat_no}
                  </div>
                )}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                  Current Balance
                </div>
                <div style={{
                  fontSize: '0.98rem',
                  fontWeight: 900,
                  color: (couponModalCustomer?.coupon_balance || 0) <= 0 ? '#dc2626' : '#15803d',
                  background: (couponModalCustomer?.coupon_balance || 0) <= 0 ? '#fef2f2' : '#dcfce7',
                  border: (couponModalCustomer?.coupon_balance || 0) <= 0 ? '1px solid #fecaca' : '1px solid #bbf7d0',
                  padding: '3px 8px',
                  borderRadius: '6px',
                  marginTop: '2px',
                  display: 'inline-block'
                }}>
                  {(couponModalCustomer?.coupon_balance || 0) <= 0 
                    ? '0 (Exhausted)' 
                    : `${couponModalCustomer?.coupon_balance} total` + (
                        couponModalCustomer?.coupon_breakdown?.by_category
                          ? ` (Milk: ${couponModalCustomer.coupon_breakdown.by_category.Milk || 0}, Curd: ${couponModalCustomer.coupon_breakdown.by_category.Curd || 0})`
                          : ''
                      )}
                </div>
              </div>
            </div>
          </div>

          {couponModalError && (
            <div style={{
              background: '#fef2f2',
              border: '1px solid #fca5a5',
              color: '#b91c1c',
              padding: '10px 12px',
              borderRadius: '8px',
              fontSize: '0.84rem',
              fontWeight: 700
            }}>
              {couponModalError}
            </div>
          )}

          {/* Product Selection */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" style={{ fontWeight: 800, fontSize: '0.85rem' }}>
              Select Product (Milk or Curd) *
            </label>
            <select
              className="form-input"
              style={{ fontWeight: 700, fontSize: '0.9rem' }}
              value={couponModalData.product_id}
              onChange={(e) => handleCouponProductChange(e.target.value)}
              required
            >
              <option value="">Select Product (Milk or Curd)</option>
              {products
                .filter((p) => p.is_coupon_eligible === 1 || p.category === 'Milk' || p.category === 'MILK' || p.category === 'Curd' || p.category === 'CURD' || p.name?.toLowerCase().includes('curd'))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.variant_label ? `(${p.variant_label})` : ''} — ₹{parseFloat(p.selling_price || 0).toFixed(2)}
                  </option>
                ))}
            </select>
          </div>

          {/* Book Number (Physical Booklet Number) */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" style={{ fontWeight: 800, fontSize: '0.85rem' }}>
              Coupon Book # (Booklet ID) *
            </label>
            <input
              type="text"
              className="form-input"
              style={{ fontWeight: 800, fontSize: '0.92rem', letterSpacing: '0.02em' }}
              placeholder="e.g. 1023 or BK-TM-665-1102"
              value={couponModalData.book_number}
              onChange={(e) => setCouponModalData({ ...couponModalData, book_number: e.target.value })}
              required
            />
            <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '3px' }}>
              Auto-generated. You can edit to match the serial number on the printed coupon booklet.
            </div>
          </div>

          {/* Total Coupons with Quick Preset Chips */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
              <label className="form-label" style={{ fontWeight: 800, fontSize: '0.85rem', marginBottom: 0 }}>
                Total Coupons in Book *
              </label>
              <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#0369a1' }}>
                Quick sizes:
              </span>
            </div>
            <div style={{ display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
              {[25, 30, 50, 60].map((count) => (
                <button
                  key={count}
                  type="button"
                  onClick={() => handleCouponTotalChange(count)}
                  style={{
                    flex: '1 1 auto',
                    padding: '6px 10px',
                    borderRadius: '8px',
                    fontSize: '0.82rem',
                    fontWeight: 800,
                    cursor: 'pointer',
                    border: couponModalData.total_coupons === count ? '2px solid #059669' : '1px solid #cbd5e1',
                    background: couponModalData.total_coupons === count ? '#ecfdf5' : 'white',
                    color: couponModalData.total_coupons === count ? '#047857' : '#475569'
                  }}
                >
                  {count} pkts
                </button>
              ))}
            </div>
            <input
              type="number"
              min="1"
              max="500"
              className="form-input"
              style={{ fontWeight: 800, fontSize: '0.95rem' }}
              value={couponModalData.total_coupons}
              onChange={(e) => handleCouponTotalChange(e.target.value)}
              required
            />
          </div>

          {/* Amount Collected & Payment Mode */}
          <div style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '12px',
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label style={{ fontSize: '0.82rem', fontWeight: 800, color: '#1e293b' }}>
                Payment for Coupon Book
              </label>
              <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#059669' }}>
                Book Price: ₹{couponModalData.price_paid || '0.00'}
              </span>
            </div>

            {/* Payment Method Selector Buttons */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
              <button
                type="button"
                onClick={() => setCouponModalData({ ...couponModalData, payment_method: 'CASH' })}
                style={{
                  padding: '8px 4px',
                  borderRadius: '8px',
                  border: couponModalData.payment_method === 'CASH' ? '2px solid #16a34a' : '1px solid #cbd5e1',
                  background: couponModalData.payment_method === 'CASH' ? '#f0fdf4' : 'white',
                  color: couponModalData.payment_method === 'CASH' ? '#15803d' : '#475569',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  textAlign: 'center'
                }}
              >
                💵 Cash
              </button>
              <button
                type="button"
                onClick={() => setCouponModalData({ ...couponModalData, payment_method: 'UPI' })}
                style={{
                  padding: '8px 4px',
                  borderRadius: '8px',
                  border: couponModalData.payment_method === 'UPI' ? '2px solid #2563eb' : '1px solid #cbd5e1',
                  background: couponModalData.payment_method === 'UPI' ? '#eff6ff' : 'white',
                  color: couponModalData.payment_method === 'UPI' ? '#1d4ed8' : '#475569',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  textAlign: 'center'
                }}
              >
                📱 UPI / QR
              </button>
              <button
                type="button"
                onClick={() => setCouponModalData({ ...couponModalData, payment_method: 'PAY_LATER', price_paid: '0' })}
                style={{
                  padding: '8px 4px',
                  borderRadius: '8px',
                  border: couponModalData.payment_method === 'PAY_LATER' ? '2px solid #d97706' : '1px solid #cbd5e1',
                  background: couponModalData.payment_method === 'PAY_LATER' ? '#fffbeb' : 'white',
                  color: couponModalData.payment_method === 'PAY_LATER' ? '#b45309' : '#475569',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  textAlign: 'center'
                }}
              >
                ⏳ Pay Later
              </button>
            </div>

            {/* Amount Paid input (if not Pay Later) */}
            {couponModalData.payment_method !== 'PAY_LATER' && (
              <div style={{ position: 'relative' }}>
                <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: 900, color: '#0f172a' }}>
                  ₹
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="form-input"
                  style={{ paddingLeft: '28px', fontSize: '1rem', fontWeight: 800, color: '#15803d' }}
                  placeholder="Amount collected"
                  value={couponModalData.price_paid}
                  onChange={(e) => setCouponModalData({ ...couponModalData, price_paid: e.target.value })}
                  required
                />
              </div>
            )}
          </div>

          {/* Auto-Recovery Notice */}
          <div style={{
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            borderRadius: '10px',
            padding: '10px 12px',
            fontSize: '0.78rem',
            color: '#1e40af',
            lineHeight: 1.4
          }}>
            ⚡ <strong>Instant Auto-Recovery:</strong> Any milk deliveries already marked while coupons were exhausted will be recovered into this book automatically.
          </div>

          {/* Checkbox: Mark today's delivery items as DELIVERED now */}
          {couponModalCustomer?.items?.some((it) => it.status !== 'DELIVERED' && it.status !== 'SKIPPED') && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 700, color: '#334155' }}>
              <input
                type="checkbox"
                checked={couponModalData.mark_delivered}
                onChange={(e) => setCouponModalData({ ...couponModalData, mark_delivered: e.target.checked })}
                style={{ width: '18px', height: '18px', accentColor: '#16a34a' }}
              />
              <span>Mark today's milk delivery as <strong>DELIVERED</strong> now</span>
            </label>
          )}

          {/* Action Buttons */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '4px' }}>
            <button
              type="submit"
              disabled={submittingCoupon}
              className="btn btn-primary"
              style={{
                background: '#16a34a',
                borderColor: '#16a34a',
                fontWeight: 900,
                fontSize: '0.98rem',
                padding: '12px 16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                borderRadius: '12px',
                minHeight: '48px',
                boxShadow: '0 2px 10px rgba(22, 163, 74, 0.25)'
              }}
            >
              <Ticket size={18} style={{ flexShrink: 0 }} />
              <span>{submittingCoupon ? 'Issuing Book...' : 'Confirm & Hand Over Book ➔'}</span>
            </button>
            <button
              type="button"
              disabled={submittingCoupon}
              onClick={() => setIsCouponModalOpen(false)}
              className="btn btn-outline"
              style={{ minHeight: '38px', borderRadius: '10px', fontSize: '0.84rem' }}
            >
              Cancel
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
