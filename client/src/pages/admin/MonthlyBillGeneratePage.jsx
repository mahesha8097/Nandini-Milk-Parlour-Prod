import React, { useState, useEffect, useMemo, useRef } from 'react';
import { api } from '../../api/client';
import html2canvas from 'html2canvas';
import { saveCanvasAsPdf } from '../../utils/invoicePdfHelper';
import { buildWhatsAppBillingMessage, openWhatsApp, isWhatsAppAllowedForCustomer } from '../../utils/whatsappMessageHelper';
import {
  RotateCcw,
  Printer,
  User,
  Plus,
  Minus,
  Edit3,
  Trash2,
  RefreshCw,
  MessageCircle,
  Download,
  Calendar,
  CheckCircle2,
  Check,
  CalendarDays,
  Sparkles,
  Search,
  X,
  FileSpreadsheet,
  Copy,
  FileText
} from 'lucide-react';
import Modal from '../../components/common/Modal';
import PreviousMonthExtrasBox from '../../components/common/PreviousMonthExtrasBox';
import { getLocalDateString } from '../../utils/dateUtils';
import { getCustomerMilkDeliveryCharge, formatCustomSlabsSummary } from '../../utils/deliveryChargeHelper';

export const DAYS_OF_WEEK = [
  { index: 0, label: 'Sun', short: 'S', fullName: 'Sunday' },
  { index: 1, label: 'Mon', short: 'M', fullName: 'Monday' },
  { index: 2, label: 'Tue', short: 'T', fullName: 'Tuesday' },
  { index: 3, label: 'Wed', short: 'W', fullName: 'Wednesday' },
  { index: 4, label: 'Thu', short: 'T', fullName: 'Thursday' },
  { index: 5, label: 'Fri', short: 'F', fullName: 'Friday' },
  { index: 6, label: 'Sat', short: 'S', fullName: 'Saturday' }
];

export const parseCustomDays = (customDays) => {
  if (!customDays) return null;
  if (Array.isArray(customDays)) {
    return customDays.map(Number).filter(n => !isNaN(n));
  }
  if (typeof customDays === 'string') {
    try {
      const parsed = JSON.parse(customDays);
      if (Array.isArray(parsed)) return parsed.map(Number).filter(n => !isNaN(n));
    } catch { /* ignore invalid JSON */ }

    const parts = customDays.split(',').map(s => s.trim().toUpperCase());
    const dayMap = {
      'SUN': 0, 'SUNDAY': 0, '0': 0,
      'MON': 1, 'MONDAY': 1, '1': 1,
      'TUE': 2, 'TUESDAY': 2, '2': 2,
      'WED': 3, 'WEDNESDAY': 3, '3': 3,
      'THU': 4, 'THURSDAY': 4, '4': 4,
      'FRI': 5, 'FRIDAY': 5, '5': 5,
      'SAT': 6, 'SATURDAY': 6, '6': 6
    };
    const indices = [];
    parts.forEach(p => {
      if (dayMap[p] !== undefined) indices.push(dayMap[p]);
    });
    return indices.length > 0 ? indices : null;
  }
  return null;
};

export default function MonthlyBillGeneratePage({ initialCustomerId, onClose, isModal = false }) {
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [businessProfile, setBusinessProfile] = useState({});
  const [selectedCustomerId, setSelectedCustomerId] = useState(initialCustomerId ? String(initialCustomerId) : '');
  const [selectedMonth, setSelectedMonth] = useState(() => getLocalDateString().slice(0, 7)); // YYYY-MM
  const [defaultMonthDays, setDefaultMonthDays] = useState(31);
  const [items, setItems] = useState([]); // Array of { productId, productName, variantLabel, unitVolumeLitres, unitPrice, quantity, days, startDate, endDate, selectedDays }
  const [existingPaidAmount, setExistingPaidAmount] = useState(0);
  const [savedBillNumber, setSavedBillNumber] = useState(null);
  const [monthBills, setMonthBills] = useState([]);
  const [selectedBillId, setSelectedBillId] = useState(null);
  const [isAddonMode, setIsAddonMode] = useState(false);
  const [portalToken, setPortalToken] = useState('');
  const [previousMonthExtras, setPreviousMonthExtras] = useState(null);

  // Delivery Charge Calculation Rule Key: 'COMBINED_DAILY' (1L of two different milks = ₹3/day) or 'PER_PACKET' (₹2 per packet)
  const [deliveryRuleMode, setDeliveryRuleMode] = useState('COMBINED_DAILY');

  // Calendar Section Target Product: 'ALL' or specific product index string ('0', '1', ...)
  const [calendarTargetProduct, setCalendarTargetProduct] = useState('ALL');

  // Customer Search & Filter State
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [routeFilter, setRouteFilter] = useState('ALL');
  const dropdownRef = useRef(null);
  const searchInputRef = useRef(null);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsCustomerDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Calendar Modal State
  const [calendarModalOpen, setCalendarModalOpen] = useState(false);
  const [activeItemIndex, setActiveItemIndex] = useState(null);
  const [tempSelectedDays, setTempSelectedDays] = useState([]);
  const [tempStartDate, setTempStartDate] = useState('');
  const [tempEndDate, setTempEndDate] = useState('');

  // Day Delivery Edit Modal State (Custom products & quantities for specific date)
  const [dayEditModalOpen, setDayEditModalOpen] = useState(false);
  const [editingDayNum, setEditingDayNum] = useState(null);
  const [dayItemQuantities, setDayItemQuantities] = useState({});

  const [loading, setLoading] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [batchGenerating, setBatchGenerating] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [whatsappDirectUrl, setWhatsappDirectUrl] = useState('');
  const [whatsappModalOpen, setWhatsappModalOpen] = useState(false);
  const [copiedBlob, setCopiedBlob] = useState(null);
  const invoiceBlobRef = useRef(null);
  const cachedInvoiceKeyRef = useRef('');

  // Calculate days in month whenever selectedMonth changes
  useEffect(() => {
    if (selectedMonth) {
      const [year, month] = selectedMonth.split('-').map(Number);
      const totalDays = new Date(year, month, 0).getDate();
      setDefaultMonthDays(totalDays);
    }
  }, [selectedMonth]);

  // Load Customers, Products & Business Profile on mount
  useEffect(() => {
    loadInitialData();
  }, []);

  // Sync if initialCustomerId prop updates
  useEffect(() => {
    if (initialCustomerId && customers.length > 0) {
      const match = customers.find(c => String(c.id) === String(initialCustomerId));
      if (match && String(match.id) !== String(selectedCustomerId)) {
        handleSelectCustomer(match.id, customers, products);
      }
    }
  }, [initialCustomerId, customers]);

  const refreshCustomerDuesForMonth = (custId, month, billId = null, addonMode = false) => {
    setExistingPaidAmount(0);
    setPortalToken('');
    setPreviousMonthExtras(null);
    const params = new URLSearchParams({ month });
    if (billId) params.set('bill_id', billId);
    else if (addonMode) params.set('mode', 'addon');

    api.get(`/customers/${custId}/dues?${params.toString()}`)
      .then(res => {
        if (res) {
          if (res.portal_token) setPortalToken(res.portal_token);
          setPreviousMonthExtras(res.previous_month_extras || null);
          const freshAdv = Number(res.advance_for_month ?? res.advance_balance ?? res.surplus_advance ?? 0);
          const freshPending = Number(res.previous_due_for_month ?? res.total_unpaid_bills ?? 0);
          setExistingPaidAmount(Number(res.existing_paid_for_month || 0));
          setCustomers(prevCusts => prevCusts.map(c => {
            if (String(c.id) === String(custId)) {
              return {
                ...c,
                advance_balance: freshAdv,
                pending_balance: freshPending
              };
            }
            return c;
          }));
        }
      })
      .catch(() => { });
  };

  const getDaysArray = (count, start = 1) => {
    const arr = [];
    for (let i = start; i <= count; i++) {
      arr.push(i);
    }
    return arr;
  };

  const loadInitialData = async () => {
    try {
      setLoading(true);
      if (initialCustomerId) {
        // Fast path: load only the target customer + products immediately instead of waiting for all customers
        const [custDetailRes, prodRes, profileRes] = await Promise.all([
          api.get(`/customers/${initialCustomerId}?month=${selectedMonth}`),
          api.get('/products'),
          api.get('/profile').catch(() => ({}))
        ]);

        const prodList = prodRes || [];
        setProducts(prodList);
        setBusinessProfile(profileRes || {});

        if (custDetailRes?.customer) {
          const singleCust = {
            ...custDetailRes.customer,
            subscriptions: (custDetailRes.subscriptions || []).filter(s => Number(s.is_active) === 1)
          };
          setCustomers([singleCust]);
          const initialMonthBills = (custDetailRes.bills || []).filter(
            b => b.billing_month === selectedMonth && b.status !== 'CANCELLED'
          );
          handleSelectCustomer(singleCust.id, [singleCust], prodList, selectedMonth, initialMonthBills);

          // Load full customer list silently in background for customer switcher dropdown
          api.get('/customers')
            .then(allCusts => {
              if (Array.isArray(allCusts) && allCusts.length > 0) {
                setCustomers(prev => {
                  const freshSingle = prev.find(c => String(c.id) === String(singleCust.id));
                  return allCusts.map(c =>
                    (freshSingle && String(c.id) === String(singleCust.id))
                      ? { ...c, advance_balance: freshSingle.advance_balance, pending_balance: freshSingle.pending_balance }
                      : c
                  );
                });
              }
            })
            .catch(() => { });
          return;
        }
      }

      const [custRes, prodRes, profileRes] = await Promise.all([
        api.get('/customers'),
        api.get('/products'),
        api.get('/profile').catch(() => ({}))
      ]);

      setCustomers(custRes || []);
      setProducts(prodRes || []);
      setBusinessProfile(profileRes || {});

      if (custRes && custRes.length > 0) {
        const targetCust = initialCustomerId
          ? custRes.find(c => String(c.id) === String(initialCustomerId))
          : custRes[0];
        const targetId = targetCust ? targetCust.id : custRes[0].id;
        handleSelectCustomer(targetId, custRes, prodRes || []);
      }
    } catch (err) {
      console.error('Failed to load customers or products:', err);
    } finally {
      setLoading(false);
    }
  };

  const availableRoutes = useMemo(() => {
    const set = new Set();
    customers.forEach(c => {
      if (c.route && c.route.trim()) set.add(c.route.trim());
    });
    return Array.from(set).sort();
  }, [customers]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearchQuery.toLowerCase().trim();
    return customers.filter(c => {
      if (routeFilter !== 'ALL' && c.route !== routeFilter) return false;
      if (!q) return true;
      return (
        (c.name && c.name.toLowerCase().includes(q)) ||
        (c.phone && c.phone.includes(q)) ||
        (c.flat_no && c.flat_no.toLowerCase().includes(q)) ||
        (c.address && c.address.toLowerCase().includes(q)) ||
        (c.zone_name && c.zone_name.toLowerCase().includes(q)) ||
        (c.route && c.route.toLowerCase().includes(q))
      );
    });
  }, [customers, customerSearchQuery, routeFilter]);

  const calculateSubscriptionDaysForMonth = (sub, yearMonth = selectedMonth) => {
    const [year, month] = yearMonth.split('-').map(Number);
    const totalDaysInMonth = new Date(year, month, 0).getDate();
    const pad = (n) => String(n).padStart(2, '0');
    const monthStart = `${yearMonth}-01`;
    const monthEnd = `${yearMonth}-${pad(totalDaysInMonth)}`;

    const startDate = sub?.start_date ? sub.start_date.substring(0, 10) : null;
    const endDate = sub?.end_date && sub.end_date.trim() !== '' ? sub.end_date.substring(0, 10) : null;

    // 1. Subscription starts after the end of this month -> 0 days
    if (startDate && startDate > monthEnd) {
      return {
        days: 0,
        startDate: null,
        endDate: null,
        selectedDays: []
      };
    }

    // 2. Subscription ended before this month starts -> 0 days
    if (endDate && endDate < monthStart) {
      return {
        days: 0,
        startDate: null,
        endDate: null,
        selectedDays: []
      };
    }

    // 3. Determine active range in this month
    let startDay = 1;
    if (startDate && startDate > monthStart) {
      const parts = startDate.split('-');
      if (parts.length >= 3) {
        const parsed = parseInt(parts[2], 10);
        if (!isNaN(parsed)) startDay = parsed;
      }
    }

    let endDay = totalDaysInMonth;
    if (endDate && endDate < monthEnd) {
      const parts = endDate.split('-');
      if (parts.length >= 3) {
        const parsed = parseInt(parts[2], 10);
        if (!isNaN(parsed)) endDay = parsed;
      }
    }

    // 4. Support custom_days (e.g. Tuesday, Thursday, Saturday) or Alternate Days
    const customDows = (sub?.frequency === 'CUSTOM' || sub?.custom_days)
      ? parseCustomDays(sub.custom_days)
      : null;

    const selectedDays = [];
    if (startDay <= endDay && startDay <= totalDaysInMonth && endDay >= 1) {
      const actualStart = Math.max(1, startDay);
      const actualEnd = Math.min(totalDaysInMonth, endDay);
      for (let d = actualStart; d <= actualEnd; d++) {
        if (customDows && customDows.length > 0) {
          const dow = new Date(year, month - 1, d).getDay();
          if (customDows.includes(dow)) {
            selectedDays.push(d);
          }
        } else if (sub?.frequency === 'ALTERNATE_DAYS') {
          if ((d - actualStart) % 2 === 0) {
            selectedDays.push(d);
          }
        } else {
          selectedDays.push(d);
        }
      }
    }

    return {
      days: selectedDays.length,
      startDate: selectedDays.length > 0 ? `${yearMonth}-${pad(selectedDays[0])}` : null,
      endDate: selectedDays.length > 0 ? `${yearMonth}-${pad(selectedDays[selectedDays.length - 1])}` : null,
      selectedDays
    };
  };

  const calculateDefaultDaysForCustomer = (cust, yearMonth = selectedMonth) => {
    if (cust && cust.subscriptions && cust.subscriptions.length > 0) {
      return calculateSubscriptionDaysForMonth(cust.subscriptions[0], yearMonth);
    }
    const [year, month] = yearMonth.split('-').map(Number);
    const totalDaysInMonth = new Date(year, month, 0).getDate();
    const pad = (n) => String(n).padStart(2, '0');
    const allDays = [];
    for (let d = 1; d <= totalDaysInMonth; d++) allDays.push(d);
    return {
      days: totalDaysInMonth,
      startDate: `${yearMonth}-01`,
      endDate: `${yearMonth}-${pad(totalDaysInMonth)}`,
      selectedDays: allDays
    };
  };

  const mapCustomerSubscriptions = (subs, prodList, yearMonth) => {
    return (subs || []).map(s => {
      const prod = (prodList || []).find(p => String(p.id) === String(s.product_id)) || {};
      const itemDayInfo = calculateSubscriptionDaysForMonth(s, yearMonth);
      const chargeType = s.delivery_charge_type || prod.delivery_charge_type || 'MILK_RULE';
      const fixedCharge = s.fixed_delivery_charge !== undefined
        ? (Number(s.fixed_delivery_charge) || 0)
        : (prod.fixed_delivery_charge !== undefined ? (Number(prod.fixed_delivery_charge) || 0) : 0);

      return {
        productId: s.product_id,
        productName: s.product_name || prod.name || 'Milk Product',
        variantLabel: s.variant_label || prod.variant_label || 'Pkt',
        unitVolumeLitres: Number(prod.unit_volume_litres || s.unit_volume_litres) || 0.5,
        unitPrice: Number(s.selling_price ?? prod.selling_price) || 0,
        quantity: Number(s.quantity) || 1,
        category: s.category || prod.category || 'Milk',
        deliveryChargeType: chargeType,
        fixedDeliveryCharge: fixedCharge,
        days: itemDayInfo.days,
        startDate: itemDayInfo.startDate,
        endDate: itemDayInfo.endDate,
        selectedDays: itemDayInfo.selectedDays,
        dayQuantities: {}
      };
    });
  };

  const mapSavedBillItems = (parsedItems, cust, prodList, yearMonth) => {
    const pad = (n) => String(n).padStart(2, '0');
    return parsedItems.map((savedItem) => {
      const pId = savedItem.product_id || savedItem.productId;
      const matchedProd = (prodList || []).find(p => String(p.id) === String(pId)) || {};
      const matchedSub = (cust?.subscriptions || []).find(s => String(s.product_id) === String(pId)) || null;

      let itemDays = Array.isArray(savedItem.selectedDays) && savedItem.selectedDays.length > 0
        ? savedItem.selectedDays.map(Number)
        : (Array.isArray(savedItem.selected_days) && savedItem.selected_days.length > 0
          ? savedItem.selected_days.map(Number)
          : []);

      if (itemDays.length === 0 && Array.isArray(savedItem.activeDates) && savedItem.activeDates.length > 0) {
        itemDays = savedItem.activeDates
          .filter(dt => typeof dt === 'string' && dt.startsWith(`${yearMonth}-`))
          .map(dt => parseInt(dt.split('-')[2], 10))
          .filter(n => !isNaN(n))
          .sort((a, b) => a - b);
      }

      if (itemDays.length === 0 && matchedSub) {
        itemDays = calculateSubscriptionDaysForMonth(matchedSub, yearMonth).selectedDays;
      }

      const itemDayQtys = savedItem.dayQuantities || {};
      const chargeType = savedItem.delivery_charge_type
        || savedItem.deliveryChargeType
        || matchedSub?.delivery_charge_type
        || matchedProd.delivery_charge_type
        || 'MILK_RULE';
      const fixedCharge = Number(
        savedItem.fixed_delivery_charge
        ?? savedItem.fixedDeliveryCharge
        ?? matchedSub?.fixed_delivery_charge
        ?? matchedProd.fixed_delivery_charge
        ?? 0
      ) || 0;

      return {
        productId: pId,
        productName: savedItem.product_name || savedItem.productName || matchedProd.name || 'Milk Product',
        variantLabel: savedItem.variant_label || savedItem.variantLabel || matchedProd.variant_label || 'Pkt',
        unitVolumeLitres: Number(savedItem.unit_volume_litres || savedItem.unitVolumeLitres || matchedProd.unit_volume_litres || matchedSub?.unit_volume_litres) || 0.5,
        unitPrice: Number(savedItem.unit_price ?? savedItem.unitPrice ?? matchedProd.selling_price) || 0,
        quantity: Number(savedItem.quantity_per_day || savedItem.quantity) || 1,
        category: savedItem.category || matchedProd.category || 'Milk',
        deliveryChargeType: chargeType,
        fixedDeliveryCharge: fixedCharge,
        days: itemDays.length || savedItem.days_active_in_month || 0,
        startDate: savedItem.effective_start || (itemDays.length > 0 ? `${yearMonth}-${pad(itemDays[0])}` : null),
        endDate: savedItem.effective_end || (itemDays.length > 0 ? `${yearMonth}-${pad(itemDays[itemDays.length - 1])}` : null),
        selectedDays: itemDays,
        dayQuantities: itemDayQtys
      };
    });
  };

  const extractBillProductIds = (billRow) => {
    const ids = new Set();
    if (!billRow?.items_json) return ids;
    try {
      const parsed = typeof billRow.items_json === 'string' ? JSON.parse(billRow.items_json) : billRow.items_json;
      if (Array.isArray(parsed)) {
        parsed.forEach(it => {
          const pid = Number(it.product_id || it.productId);
          if (pid) ids.add(pid);
        });
      }
    } catch { /* ignore */ }
    return ids;
  };

  const applySelectedBillToEditor = (billRow, cust, prodList, yearMonth, allActiveBills = monthBills) => {
    if (!billRow) return;
    const addonFlag = billRow.billing_type === 'PREPAID_ADDON';
    setSelectedBillId(billRow.id);
    setSavedBillNumber(billRow.bill_number || null);
    setIsAddonMode(addonFlag);
    refreshCustomerDuesForMonth(cust.id, yearMonth, billRow.id, addonFlag);

    if (!billRow.items_json) return;
    try {
      const parsed = typeof billRow.items_json === 'string' ? JSON.parse(billRow.items_json) : billRow.items_json;
      if (!parsed) return;
      const pad = (n) => String(n).padStart(2, '0');
      if (Array.isArray(parsed) && parsed.length > 0) {
        const hasOnlyDelivered = parsed.every(it => it.is_delivered || it.frequency === 'DELIVERED');
        if (!hasOnlyDelivered) {
          const mappedFromBill = mapSavedBillItems(parsed, cust, prodList, yearMonth);
          // Only auto-append unbilled subscriptions onto primary bill when no add-on bill exists & primary bill isn't settled
          const hasAddonBills = allActiveBills.some(b => b.billing_type === 'PREPAID_ADDON');
          const primarySettled = Number(billRow.paid_amount || 0) > 0 || billRow.status === 'PAID' || billRow.status === 'ADVANCE_PAID';
          if (!addonFlag && !hasAddonBills && !primarySettled) {
            const billedProdIds = new Set();
            allActiveBills.forEach(b => extractBillProductIds(b).forEach(pid => billedProdIds.add(String(pid))));
            mappedFromBill.forEach(m => billedProdIds.add(String(m.productId)));
            const extraNewSubs = mapCustomerSubscriptions(
              (cust?.subscriptions || []).filter(s => !billedProdIds.has(String(s.product_id))),
              prodList,
              yearMonth
            );
            setItems([...mappedFromBill, ...extraNewSubs]);
          } else {
            setItems(mappedFromBill);
          }
        }
      } else if (parsed.selected_days && Array.isArray(parsed.selected_days)) {
        const savedDays = parsed.selected_days.map(Number);
        setItems(prev => prev.map((it) => ({
          ...it,
          days: savedDays.length,
          startDate: `${yearMonth}-${pad(savedDays[0])}`,
          endDate: `${yearMonth}-${pad(savedDays[savedDays.length - 1])}`,
          selectedDays: savedDays,
          dayQuantities: {}
        })));
      }
    } catch { /* ignore */ }
  };

  const loadCustomerMonthBills = (cust, prodList, yearMonth, preloadedMonthBills = null) => {
    setMonthBills([]);
    setSelectedBillId(null);
    setSavedBillNumber(null);
    setIsAddonMode(false);

    const handleLoadedBills = (billsList) => {
      const activeBills = (Array.isArray(billsList) ? billsList : []).filter(b => b.status !== 'CANCELLED');
      setMonthBills(activeBills);
      if (activeBills.length > 0) {
        const preferred =
          activeBills.find(b => b.billing_type === 'PREPAID_ADDON' && b.status !== 'PAID' && b.status !== 'ADVANCE_PAID') ||
          activeBills.find(b => b.status !== 'PAID' && b.status !== 'ADVANCE_PAID') ||
          activeBills[0];
        applySelectedBillToEditor(preferred, cust, prodList, yearMonth, activeBills);
      } else {
        refreshCustomerDuesForMonth(cust.id, yearMonth);
      }
    };

    if (Array.isArray(preloadedMonthBills)) {
      handleLoadedBills(preloadedMonthBills);
      return;
    }

    api.get(`/bills?customer_id=${cust.id}&month=${yearMonth}`)
      .then(res => {
        const bills = Array.isArray(res) ? res : (res?.data || []);
        handleLoadedBills(bills);
      })
      .catch(() => {
        refreshCustomerDuesForMonth(cust.id, yearMonth);
      });
  };

  const handleStartNewAddonBill = () => {
    if (!selectedCustomer) return;
    setSelectedBillId(null);
    setSavedBillNumber(null);
    setIsAddonMode(true);
    refreshCustomerDuesForMonth(selectedCustomer.id, selectedMonth, null, true);

    const alreadyBilledIds = new Set();
    monthBills.forEach(b => extractBillProductIds(b).forEach(pid => alreadyBilledIds.add(String(pid))));

    const unbilledSubs = (selectedCustomer.subscriptions || []).filter(s => !alreadyBilledIds.has(String(s.product_id)));
    if (unbilledSubs.length > 0) {
      setItems(mapCustomerSubscriptions(unbilledSubs, products, selectedMonth));
    } else if (products.length > 0) {
      const nonMilkSub = (selectedCustomer.subscriptions || []).find(s => (s.category || '').toLowerCase() !== 'milk');
      if (nonMilkSub) {
        setItems(mapCustomerSubscriptions([nonMilkSub], products, selectedMonth));
      } else {
        const curdOrOtherProd = products.find(p => (p.category || '').toLowerCase() !== 'milk') || products[0];
        const pad = (n) => String(n).padStart(2, '0');
        const allDays = getDaysArray(defaultMonthDays);
        setItems([{
          productId: curdOrOtherProd.id,
          productName: curdOrOtherProd.name,
          variantLabel: curdOrOtherProd.variant_label,
          unitVolumeLitres: Number(curdOrOtherProd.unit_volume_litres) || 0.5,
          unitPrice: Number(curdOrOtherProd.selling_price) || 0,
          quantity: 1,
          category: curdOrOtherProd.category || 'Curd',
          deliveryChargeType: curdOrOtherProd.delivery_charge_type || 'FIXED_PER_UNIT',
          fixedDeliveryCharge: Number(curdOrOtherProd.fixed_delivery_charge) || 0,
          days: defaultMonthDays,
          startDate: `${selectedMonth}-01`,
          endDate: `${selectedMonth}-${pad(defaultMonthDays)}`,
          selectedDays: allDays,
          dayQuantities: {}
        }]);
      }
    }
    setToastMsg('🆕 Creating a separate Add-on Advance Bill. Configure only the new product(s) & dates, then Save.');
    setTimeout(() => setToastMsg(''), 5000);
  };

  const handleSelectCustomer = (custId, custList = customers, prodList = products, targetMonth = selectedMonth, preloadedMonthBills = null) => {
    setSelectedCustomerId(custId);
    const cust = custList.find(c => String(c.id) === String(custId));
    if (!cust) return;

    const defaultDayInfo = calculateDefaultDaysForCustomer(cust, targetMonth);

    if (cust.subscriptions && cust.subscriptions.length > 0) {
      setItems(mapCustomerSubscriptions(cust.subscriptions, prodList, targetMonth));
    } else if (prodList.length > 0) {
      const firstProd = prodList[0];
      setItems([{
        productId: firstProd.id,
        productName: firstProd.name,
        variantLabel: firstProd.variant_label,
        unitVolumeLitres: Number(firstProd.unit_volume_litres) || 0.5,
        unitPrice: Number(firstProd.selling_price) || 0,
        quantity: 1,
        category: firstProd.category || 'Milk',
        deliveryChargeType: firstProd.delivery_charge_type || 'MILK_RULE',
        fixedDeliveryCharge: Number(firstProd.fixed_delivery_charge) || 0,
        days: defaultDayInfo.days,
        startDate: defaultDayInfo.startDate,
        endDate: defaultDayInfo.endDate,
        selectedDays: defaultDayInfo.selectedDays,
        dayQuantities: {}
      }]);
    }

    loadCustomerMonthBills(cust, prodList, targetMonth, preloadedMonthBills);
  };

  const handleMonthChange = (newMonth) => {
    setSelectedMonth(newMonth);
    const [year, month] = newMonth.split('-').map(Number);
    const totalDays = new Date(year, month, 0).getDate();
    setDefaultMonthDays(totalDays);

    const cust = customers.find(c => String(c.id) === String(selectedCustomerId));
    if (cust && cust.subscriptions && cust.subscriptions.length > 0) {
      setItems(mapCustomerSubscriptions(cust.subscriptions, products, newMonth));
    } else {
      const dayInfo = calculateDefaultDaysForCustomer(cust, newMonth);
      setItems(prev => prev.map(it => ({
        ...it,
        days: dayInfo.days,
        startDate: dayInfo.startDate,
        endDate: dayInfo.endDate,
        selectedDays: dayInfo.selectedDays,
        dayQuantities: {}
      })));
    }

    if (cust) {
      loadCustomerMonthBills(cust, products, newMonth);
    }
  };

  const handleResetToSubscriptions = () => {
    const cust = selectedCustomer;
    if (!cust) return;
    if (cust.subscriptions && cust.subscriptions.length > 0) {
      setItems(mapCustomerSubscriptions(cust.subscriptions, products, selectedMonth));
      setToastMsg('🔄 Loaded latest active subscriptions into calendar schedule!');
      setTimeout(() => setToastMsg(''), 4000);
    } else {
      setToastMsg('No active subscriptions found for this customer');
      setTimeout(() => setToastMsg(''), 3000);
    }
  };

  const handleAddItem = () => {
    if (products.length === 0) return;
    const firstProd = products[0];
    const [year, month] = selectedMonth.split('-').map(Number);
    const totalDays = new Date(year, month, 0).getDate();
    const allDays = getDaysArray(totalDays);
    const pad = (n) => String(n).padStart(2, '0');

    setItems(prev => [
      ...prev,
      {
        productId: firstProd.id,
        productName: firstProd.name,
        variantLabel: firstProd.variant_label,
        unitVolumeLitres: firstProd.unit_volume_litres || 0.5,
        unitPrice: firstProd.selling_price,
        quantity: 1,
        category: firstProd.category || 'Milk',
        deliveryChargeType: firstProd.delivery_charge_type || 'MILK_RULE',
        fixedDeliveryCharge: firstProd.fixed_delivery_charge !== undefined ? firstProd.fixed_delivery_charge : 0,
        days: totalDays,
        startDate: `${selectedMonth}-01`,
        endDate: `${selectedMonth}-${pad(totalDays)}`,
        selectedDays: allDays,
        dayQuantities: {}
      }
    ]);
  };

  const handleRemoveItem = (index) => {
    setItems(prev => prev.filter((_, idx) => idx !== index));
  };

  const handleItemProductChange = (index, prodId) => {
    const prod = products.find(p => String(p.id) === String(prodId));
    if (!prod) return;

    setItems(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      return {
        ...item,
        productId: prod.id,
        productName: prod.name,
        variantLabel: prod.variant_label,
        unitVolumeLitres: prod.unit_volume_litres || 0.5,
        unitPrice: prod.selling_price,
        category: prod.category || 'Milk',
        deliveryChargeType: prod.delivery_charge_type || 'MILK_RULE',
        fixedDeliveryCharge: prod.fixed_delivery_charge !== undefined ? prod.fixed_delivery_charge : 0
      };
    }));
  };

  const handleItemQtyChange = (index, qty) => {
    const num = Math.max(1, parseInt(qty) || 1);
    setItems(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      return { ...item, quantity: num };
    }));
  };

  const handleItemDaysDirectChange = (index, daysVal) => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const maxDays = new Date(year, month, 0).getDate();
    const parsed = parseInt(daysVal, 10);
    const num = isNaN(parsed) ? 0 : Math.max(0, Math.min(maxDays, parsed));
    const pad = (n) => String(n).padStart(2, '0');

    // Default to first N days
    const newSelectedDays = [];
    for (let d = 1; d <= num; d++) newSelectedDays.push(d);

    setItems(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      return {
        ...item,
        days: num,
        startDate: num > 0 ? `${selectedMonth}-01` : null,
        endDate: num > 0 ? `${selectedMonth}-${pad(num)}` : null,
        selectedDays: newSelectedDays
      };
    }));
  };

  // -------------------------------------------------------------
  // CALENDAR MODAL SELECTION LOGIC
  // -------------------------------------------------------------
  const handleOpenCalendarModal = (index) => {
    const item = items[index];
    if (!item) return;

    setActiveItemIndex(index);
    const itemDays = item.days !== undefined ? item.days : defaultMonthDays;
    setTempSelectedDays([...(item.selectedDays || getDaysArray(itemDays))]);
    setTempStartDate(item.startDate || `${selectedMonth}-01`);
    setTempEndDate(item.endDate || `${selectedMonth}-${String(defaultMonthDays).padStart(2, '0')}`);
    setCalendarModalOpen(true);
  };

  const toggleTempDay = (dayNumber) => {
    setTempSelectedDays(prev => {
      if (prev.includes(dayNumber)) {
        return prev.filter(d => d !== dayNumber);
      } else {
        return [...prev, dayNumber].sort((a, b) => a - b);
      }
    });
  };

  const applyRangeToTempDays = (start, end) => {
    if (!start || !end) return;
    const sParts = start.split('-');
    const eParts = end.split('-');
    const s = sParts.length >= 3 ? parseInt(sParts[2], 10) : NaN;
    const e = eParts.length >= 3 ? parseInt(eParts[2], 10) : NaN;
    if (isNaN(s) || isNaN(e) || s > e) return;

    const days = [];
    for (let d = s; d <= e; d++) {
      days.push(d);
    }
    setTempSelectedDays(days);
    setTempStartDate(start);
    setTempEndDate(end);
  };

  const setPresetDays = (presetType) => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const totalDays = new Date(year, month, 0).getDate();
    const pad = (n) => String(n).padStart(2, '0');

    if (presetType === 'FULL') {
      const all = getDaysArray(totalDays);
      setTempSelectedDays(all);
      setTempStartDate(`${selectedMonth}-01`);
      setTempEndDate(`${selectedMonth}-${pad(totalDays)}`);
    } else if (presetType === 'FIRST_HALF') {
      const first15 = getDaysArray(Math.min(15, totalDays));
      setTempSelectedDays(first15);
      setTempStartDate(`${selectedMonth}-01`);
      setTempEndDate(`${selectedMonth}-15`);
    } else if (presetType === 'SECOND_HALF') {
      const secondHalf = [];
      for (let d = 16; d <= totalDays; d++) secondHalf.push(d);
      setTempSelectedDays(secondHalf);
      setTempStartDate(`${selectedMonth}-16`);
      setTempEndDate(`${selectedMonth}-${pad(totalDays)}`);
    } else if (presetType === 'ODD') {
      const oddDays = [];
      for (let d = 1; d <= totalDays; d += 2) oddDays.push(d);
      setTempSelectedDays(oddDays);
    } else if (presetType === 'EVEN') {
      const evenDays = [];
      for (let d = 2; d <= totalDays; d += 2) evenDays.push(d);
      setTempSelectedDays(evenDays);
    } else if (presetType === 'TTS') {
      // Tuesday (2), Thursday (4), Saturday (6)
      const ttsDays = [];
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(year, month - 1, d).getDay();
        if (dow === 2 || dow === 4 || dow === 6) ttsDays.push(d);
      }
      setTempSelectedDays(ttsDays);
    } else if (presetType === 'MWF') {
      // Monday (1), Wednesday (3), Friday (5)
      const mwfDays = [];
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(year, month - 1, d).getDay();
        if (dow === 1 || dow === 3 || dow === 5) mwfDays.push(d);
      }
      setTempSelectedDays(mwfDays);
    } else if (presetType === 'MON_TO_SAT') {
      const msDays = [];
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(year, month - 1, d).getDay();
        if (dow >= 1 && dow <= 6) msDays.push(d);
      }
      setTempSelectedDays(msDays);
    } else if (presetType === 'WEEKDAYS') {
      const wdDays = [];
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(year, month - 1, d).getDay();
        if (dow >= 1 && dow <= 5) wdDays.push(d);
      }
      setTempSelectedDays(wdDays);
    } else if (presetType === 'WEEKENDS') {
      const weDays = [];
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(year, month - 1, d).getDay();
        if (dow === 0 || dow === 6) weDays.push(d);
      }
      setTempSelectedDays(weDays);
    } else if (presetType === 'CLEAR') {
      setTempSelectedDays([]);
    }
  };

  const toggleTempDayOfWeek = (dowIndex) => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const totalDays = new Date(year, month, 0).getDate();
    const targetDays = [];
    for (let d = 1; d <= totalDays; d++) {
      if (new Date(year, month - 1, d).getDay() === dowIndex) {
        targetDays.push(d);
      }
    }
    const currentSet = new Set(tempSelectedDays);
    const allPresent = targetDays.every(d => currentSet.has(d));
    if (allPresent) {
      targetDays.forEach(d => currentSet.delete(d));
    } else {
      targetDays.forEach(d => currentSet.add(d));
    }
    setTempSelectedDays(Array.from(currentSet).sort((a, b) => a - b));
  };

  const handleSaveCalendarSelection = (applyToAll = false) => {
    const count = tempSelectedDays.length;
    const sortedDays = [...tempSelectedDays].sort((a, b) => a - b);
    const pad = (n) => String(n).padStart(2, '0');
    const startStr = sortedDays.length > 0 ? `${selectedMonth}-${pad(sortedDays[0])}` : null;
    const endStr = sortedDays.length > 0 ? `${selectedMonth}-${pad(sortedDays[sortedDays.length - 1])}` : null;

    setItems(prev => prev.map((item, idx) => {
      if (applyToAll || idx === activeItemIndex) {
        return {
          ...item,
          days: count,
          startDate: startStr,
          endDate: endStr,
          selectedDays: sortedDays
        };
      }
      return item;
    }));

    setCalendarModalOpen(false);
  };

  // -------------------------------------------------------------
  // EXACT BUSINESS RULES DELIVERY CHARGE & ADVANCE CALCULATION
  // -------------------------------------------------------------
  const selectedCustomer = customers.find(c => String(c.id) === String(selectedCustomerId)) || null;
  const isBulkHotel = selectedCustomer?.customer_category === 'BULK_HOTEL';
  const isCustomRateCustomer = !isBulkHotel && selectedCustomer?.delivery_charge_type === 'CUSTOM';

  // Day-by-day delivery and milk calculation across the month
  // Correctly handles customers taking multiple different milks on the same day:
  // - Combined daily volume (e.g. 500ml Shubham + 500ml Special = 1.0L total milk) -> ₹3.00/day delivery charge!
  // - Also supports per-packet separate mode (₹2 each packet) via the selector key.
  // - Bulk / Hotel customers -> ₹0 delivery charges
  // - For days with no milk -> ₹0 billed (No Milk Required)
  // - Fully respects custom per-day quantities (dayQuantities[d])
  const dailyBreakdown = useMemo(() => {
    const daysInMonth = defaultMonthDays;
    const days = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const activeForDay = items
        .map((it, idx) => {
          let dayQty = 0;
          if (it.dayQuantities && it.dayQuantities[d] !== undefined) {
            dayQty = Math.max(0, parseInt(it.dayQuantities[d], 10) || 0);
          } else if ((it.selectedDays || []).includes(d)) {
            dayQty = Math.max(0, parseInt(it.quantity, 10) || 0);
          }
          return { ...it, originalIndex: idx, dayQty };
        })
        .filter(it => it.dayQty > 0);

      if (activeForDay.length === 0) {
        days.push({
          day: d,
          hasMilk: false,
          activeItems: [],
          totalLitres: 0,
          milkCost: 0,
          deliveryCharge: 0,
          dayTotal: 0,
          itemCharges: {}
        });
        continue;
      }

      let milkCost = 0;
      let totalLitres = 0;
      const milkItems = [];
      const otherItems = [];

      activeForDay.forEach(it => {
        const qty = it.dayQty;
        const unitPrice = parseFloat(it.unitPrice) || 0;
        milkCost += unitPrice * qty;

        const chargeType = it.deliveryChargeType || it.delivery_charge_type;
        const isMilkCat = Boolean(it.category && it.category.trim().toLowerCase() === 'milk');
        const isMilkRule = chargeType === 'MILK_RULE' || (!chargeType && isMilkCat);

        let vol = parseFloat(it.unitVolumeLitres) || 0;
        if (!vol || vol <= 0) {
          if (it.variantLabel && it.variantLabel.toLowerCase().includes('500')) vol = 0.5;
          else if (it.variantLabel && it.variantLabel.toLowerCase().includes('1')) vol = 1.0;
          else vol = 0.5;
        }

        if (isMilkRule) {
          milkItems.push({ ...it, qty, vol, itemLitres: vol * qty });
          totalLitres += vol * qty;
        } else {
          otherItems.push({ ...it, qty, vol, chargeType });
        }
      });

      let dayDeliveryCharge = 0;
      let dayValidationError = null;
      const itemCharges = {};

      if (isBulkHotel) {
        dayDeliveryCharge = 0;
        activeForDay.forEach(it => { itemCharges[it.originalIndex] = 0; });
      } else {
        if (milkItems.length > 0) {
          if (deliveryRuleMode === 'PER_PACKET' && !isCustomRateCustomer) {
            const isCouponCust = selectedCustomer?.billing_type === 'COUPON';
            milkItems.forEach(m => {
              const unitRate = isCouponCust ? (m.vol * 3.0) : (m.vol <= 0.5 ? 2.0 : (m.vol * 3.0));
              const charge = unitRate * m.qty;
              itemCharges[m.originalIndex] = parseFloat(charge.toFixed(2));
              dayDeliveryCharge += charge;
            });
          } else {
            const milkCalc = getCustomerMilkDeliveryCharge({
              customer: selectedCustomer,
              totalLitres,
              milkItems,
              deliveryRuleMode,
              isBulkHotel
            });
            if (!milkCalc.valid && milkCalc.error) {
              dayValidationError = milkCalc.error;
            }
            const milkGroupCharge = Number(milkCalc.charge || 0);
            dayDeliveryCharge += milkGroupCharge;

            // Distribute group charge proportionally across milk items
            let remainingMilkCharge = milkGroupCharge;
            milkItems.forEach((m, idx) => {
              if (idx === milkItems.length - 1) {
                itemCharges[m.originalIndex] = parseFloat(remainingMilkCharge.toFixed(2));
              } else {
                const share = totalLitres > 0
                  ? parseFloat(((m.itemLitres / totalLitres) * milkGroupCharge).toFixed(2))
                  : 0;
                itemCharges[m.originalIndex] = share;
                remainingMilkCharge -= share;
              }
            });
          }
        }

        // Other products
        otherItems.forEach(o => {
          let charge = 0;
          if (o.chargeType === 'FIXED_PER_UNIT') {
            const fixedPerUnit = parseFloat(o.fixedDeliveryCharge !== undefined ? o.fixedDeliveryCharge : o.fixed_delivery_charge) || 0;
            charge = parseFloat((fixedPerUnit * o.qty).toFixed(2));
          } else {
            charge = 0;
          }
          itemCharges[o.originalIndex] = charge;
          dayDeliveryCharge += charge;
        });
      }

      dayDeliveryCharge = parseFloat(dayDeliveryCharge.toFixed(2));
      milkCost = parseFloat(milkCost.toFixed(2));

      days.push({
        day: d,
        hasMilk: true,
        activeItems: activeForDay,
        totalLitres: parseFloat(totalLitres.toFixed(2)),
        milkCost,
        deliveryCharge: dayDeliveryCharge,
        dayTotal: parseFloat((milkCost + dayDeliveryCharge).toFixed(2)),
        validationError: dayValidationError,
        itemCharges
      });
    }

    return days;
  }, [items, defaultMonthDays, isBulkHotel, isCustomRateCustomer, selectedCustomer, deliveryRuleMode]);

  const customRateValidationError = useMemo(() => {
    const errDay = dailyBreakdown.find(d => d.validationError);
    return errDay ? errDay.validationError : null;
  }, [dailyBreakdown]);

  const calculatedItems = useMemo(() => {
    return items.map((item, idx) => {
      let totalQty = 0;
      const activeDays = [];
      const distinctQuantities = new Set();

      for (let d = 1; d <= defaultMonthDays; d++) {
        let dayQty = 0;
        if (item.dayQuantities && item.dayQuantities[d] !== undefined) {
          dayQty = Math.max(0, parseInt(item.dayQuantities[d], 10) || 0);
        } else if ((item.selectedDays || []).includes(d)) {
          dayQty = Math.max(0, parseInt(item.quantity, 10) || 0);
        }
        if (dayQty > 0) {
          activeDays.push(d);
          totalQty += dayQty;
          distinctQuantities.add(dayQty);
        }
      }

      const itemDays = activeDays.length;
      const unitPrice = parseFloat(item.unitPrice) || 0;
      const milkSubtotal = parseFloat((unitPrice * totalQty).toFixed(2));

      let deliveryChargeTotal = 0;
      dailyBreakdown.forEach(dayInfo => {
        if (dayInfo.hasMilk && dayInfo.itemCharges[idx] !== undefined) {
          deliveryChargeTotal += dayInfo.itemCharges[idx];
        }
      });
      deliveryChargeTotal = parseFloat(deliveryChargeTotal.toFixed(2));
      const lineTotal = parseFloat((milkSubtotal + deliveryChargeTotal).toFixed(2));
      const effectiveUnitPrice = totalQty > 0 ? parseFloat((lineTotal / totalQty).toFixed(2)) : unitPrice;
      const dailyDeliveryCharge = itemDays > 0 ? parseFloat((deliveryChargeTotal / itemDays).toFixed(2)) : 0;
      const isCustomDaily = distinctQuantities.size > 1;

      const itemOffDays = [];
      for (let d = 1; d <= defaultMonthDays; d++) {
        if (!activeDays.includes(d)) itemOffDays.push(d);
      }

      return {
        ...item,
        itemDays,
        selectedDays: activeDays,
        offDays: itemOffDays,
        off_days: itemOffDays,
        totalQty,
        milkSubtotal,
        dailyDeliveryCharge,
        deliveryChargeTotal,
        lineTotal,
        effectiveUnitPrice,
        isCustomDaily
      };
    });
  }, [items, defaultMonthDays, dailyBreakdown]);

  const totalMilkSubtotal = calculatedItems.reduce((acc, it) => acc + it.milkSubtotal, 0);
  const totalDeliveryCharges = calculatedItems.reduce((acc, it) => acc + it.deliveryChargeTotal, 0);
  const grossTotalBill = parseFloat((totalMilkSubtotal + totalDeliveryCharges).toFixed(2));

  // Calendar summary counts
  const scheduledMilkDaysCount = useMemo(() => {
    return dailyBreakdown.filter(d => d.hasMilk).length;
  }, [dailyBreakdown]);

  const noMilkDaysCount = Math.max(0, defaultMonthDays - scheduledMilkDaysCount);

  const monthDisplayTitle = useMemo(() => {
    if (!selectedMonth) return '';
    const [year, month] = selectedMonth.split('-').map(Number);
    return new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }, [selectedMonth]);

  const [yearNum, monthNum] = (selectedMonth || '2026-10').split('-').map(Number);
  const firstDayOfMonthOffset = new Date(yearNum, monthNum - 1, 1).getDay();

  // Handler to toggle an individual day on the calendar (Milk Taken <-> No Milk Required)
  const handleToggleCalendarDay = (dayNum) => {
    const pad = (n) => String(n).padStart(2, '0');
    setItems(prevItems => {
      const targetIndices = calendarTargetProduct === 'ALL'
        ? prevItems.map((_, i) => i)
        : [parseInt(calendarTargetProduct, 10)];

      const isCurrentlyActive = targetIndices.some(idx => {
        const item = prevItems[idx];
        if (!item) return false;
        if (item.dayQuantities && item.dayQuantities[dayNum] !== undefined) {
          return item.dayQuantities[dayNum] > 0;
        }
        return (item.selectedDays || []).includes(dayNum);
      });

      return prevItems.map((item, idx) => {
        if (!targetIndices.includes(idx)) return item;
        const currentDays = item.selectedDays || [];
        const currentDayQtyMap = { ...(item.dayQuantities || {}) };
        let newDays;
        if (isCurrentlyActive) {
          newDays = currentDays.filter(d => d !== dayNum);
          currentDayQtyMap[dayNum] = 0;
        } else {
          newDays = currentDays.includes(dayNum) ? currentDays : [...currentDays, dayNum].sort((a, b) => a - b);
          currentDayQtyMap[dayNum] = Math.max(1, parseInt(item.quantity, 10) || 1);
        }
        return {
          ...item,
          days: newDays.length,
          startDate: newDays.length > 0 ? `${selectedMonth}-${pad(newDays[0])}` : null,
          endDate: newDays.length > 0 ? `${selectedMonth}-${pad(newDays[newDays.length - 1])}` : null,
          selectedDays: newDays,
          dayQuantities: currentDayQtyMap
        };
      });
    });
  };

  // Active Day of Week calculation for the inline calendar
  const activeDowStatus = useMemo(() => {
    const relevantItems = calendarTargetProduct === 'ALL'
      ? items
      : (items[parseInt(calendarTargetProduct, 10)] ? [items[parseInt(calendarTargetProduct, 10)]] : []);

    if (relevantItems.length === 0) return {};

    const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
    const totalDays = defaultMonthDays;
    const status = {};

    for (let dow = 0; dow <= 6; dow++) {
      const monthDaysForDow = [];
      for (let d = 1; d <= totalDays; d++) {
        if (new Date(y, m - 1, d).getDay() === dow) {
          monthDaysForDow.push(d);
        }
      }

      if (monthDaysForDow.length === 0) {
        status[dow] = false;
        continue;
      }

      // Check if ALL monthDaysForDow are present in every relevant item
      const allIncluded = relevantItems.every(it => {
        return monthDaysForDow.every(d => {
          if (it.dayQuantities && it.dayQuantities[d] !== undefined) {
            return it.dayQuantities[d] > 0;
          }
          return (it.selectedDays || []).includes(d);
        });
      });

      status[dow] = allIncluded;
    }

    return status;
  }, [items, calendarTargetProduct, selectedMonth, defaultMonthDays]);

  // Handler to toggle an individual Day of Week (0=Sun, 1=Mon, ..., 6=Sat) across the month
  const handleToggleDayOfWeek = (dowIndex) => {
    const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
    const totalDays = defaultMonthDays;
    const pad = (n) => String(n).padStart(2, '0');

    const monthDaysForDow = [];
    for (let d = 1; d <= totalDays; d++) {
      if (new Date(y, m - 1, d).getDay() === dowIndex) {
        monthDaysForDow.push(d);
      }
    }

    const isCurrentlyActive = Boolean(activeDowStatus[dowIndex]);

    setItems(prevItems => {
      const targetIndices = calendarTargetProduct === 'ALL'
        ? prevItems.map((_, i) => i)
        : [parseInt(calendarTargetProduct, 10)];

      return prevItems.map((item, idx) => {
        if (!targetIndices.includes(idx)) return item;
        const currentSet = new Set(item.selectedDays || []);
        const currentDayQtyMap = { ...(item.dayQuantities || {}) };

        if (isCurrentlyActive) {
          // Remove this weekday from selection
          monthDaysForDow.forEach(d => {
            currentSet.delete(d);
            currentDayQtyMap[d] = 0;
          });
        } else {
          // Add this weekday to selection
          monthDaysForDow.forEach(d => {
            currentSet.add(d);
            currentDayQtyMap[d] = Math.max(1, parseInt(item.quantity, 10) || 1);
          });
        }

        const updated = Array.from(currentSet).sort((a, b) => a - b);
        return {
          ...item,
          days: updated.length,
          startDate: updated.length > 0 ? `${selectedMonth}-${pad(updated[0])}` : null,
          endDate: updated.length > 0 ? `${selectedMonth}-${pad(updated[updated.length - 1])}` : null,
          selectedDays: updated,
          dayQuantities: currentDayQtyMap
        };
      });
    });
  };

  // Handler for Calendar Presets
  const handleApplyCalendarPreset = (presetType) => {
    const pad = (n) => String(n).padStart(2, '0');
    const totalDays = defaultMonthDays;
    const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
    let targetDays = [];

    if (presetType === 'FULL') {
      for (let d = 1; d <= totalDays; d++) targetDays.push(d);
    } else if (presetType === 'ODD') {
      for (let d = 1; d <= totalDays; d += 2) targetDays.push(d);
    } else if (presetType === 'EVEN') {
      for (let d = 2; d <= totalDays; d += 2) targetDays.push(d);
    } else if (presetType === 'TTS') {
      // Tuesday (2), Thursday (4), Saturday (6)
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(y, m - 1, d).getDay();
        if (dow === 2 || dow === 4 || dow === 6) targetDays.push(d);
      }
    } else if (presetType === 'MWF') {
      // Monday (1), Wednesday (3), Friday (5)
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(y, m - 1, d).getDay();
        if (dow === 1 || dow === 3 || dow === 5) targetDays.push(d);
      }
    } else if (presetType === 'MON_TO_SAT') {
      // Monday to Saturday
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(y, m - 1, d).getDay();
        if (dow >= 1 && dow <= 6) targetDays.push(d);
      }
    } else if (presetType === 'WEEKDAYS') {
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(y, m - 1, d).getDay();
        if (dow >= 1 && dow <= 5) targetDays.push(d);
      }
    } else if (presetType === 'WEEKENDS') {
      // Saturday (6) and Sunday (0)
      for (let d = 1; d <= totalDays; d++) {
        const dow = new Date(y, m - 1, d).getDay();
        if (dow === 0 || dow === 6) targetDays.push(d);
      }
    } else if (presetType === 'CLEAR') {
      targetDays = [];
    }

    setItems(prevItems => {
      const targetIndices = calendarTargetProduct === 'ALL'
        ? prevItems.map((_, i) => i)
        : [parseInt(calendarTargetProduct, 10)];

      return prevItems.map((item, idx) => {
        if (!targetIndices.includes(idx)) return item;
        const targetSet = new Set(targetDays);
        const currentDayQtyMap = { ...(item.dayQuantities || {}) };
        for (let d = 1; d <= totalDays; d++) {
          if (targetSet.has(d)) {
            currentDayQtyMap[d] = Math.max(1, parseInt(item.quantity, 10) || 1);
          } else {
            currentDayQtyMap[d] = 0;
          }
        }
        return {
          ...item,
          days: targetDays.length,
          startDate: targetDays.length > 0 ? `${selectedMonth}-${pad(targetDays[0])}` : null,
          endDate: targetDays.length > 0 ? `${selectedMonth}-${pad(targetDays[targetDays.length - 1])}` : null,
          selectedDays: [...targetDays],
          dayQuantities: currentDayQtyMap
        };
      });
    });
  };

  // Day Delivery Edit Modal Handlers (Custom quantities per day)
  const handleOpenDayEditModal = (dayNum) => {
    setEditingDayNum(dayNum);
    const initialMap = {};
    items.forEach((it, idx) => {
      let qty = 0;
      if (it.dayQuantities && it.dayQuantities[dayNum] !== undefined) {
        qty = Math.max(0, parseInt(it.dayQuantities[dayNum], 10) || 0);
      } else if ((it.selectedDays || []).includes(dayNum)) {
        qty = Math.max(0, parseInt(it.quantity, 10) || 1);
      } else {
        qty = 0;
      }
      initialMap[idx] = qty;
    });
    setDayItemQuantities(initialMap);
    setDayEditModalOpen(true);
  };

  const handleSaveDayQuantities = (applyToDow = false) => {
    if (!editingDayNum) return;
    const pad = (n) => String(n).padStart(2, '0');
    const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
    const targetDow = new Date(y, m - 1, editingDayNum).getDay();

    const targetDays = applyToDow
      ? Array.from({ length: defaultMonthDays }, (_, i) => i + 1)
        .filter(d => new Date(y, m - 1, d).getDay() === targetDow)
      : [editingDayNum];

    setItems(prevItems => {
      return prevItems.map((item, idx) => {
        const newQty = Math.max(0, parseInt(dayItemQuantities[idx], 10) || 0);
        const updatedDayQuantities = { ...(item.dayQuantities || {}) };
        const currentDaysSet = new Set(item.selectedDays || []);

        targetDays.forEach(d => {
          updatedDayQuantities[d] = newQty;
          if (newQty > 0) {
            currentDaysSet.add(d);
          } else {
            currentDaysSet.delete(d);
          }
        });

        const sortedDays = Array.from(currentDaysSet).sort((a, b) => a - b);
        return {
          ...item,
          days: sortedDays.length,
          startDate: sortedDays.length > 0 ? `${selectedMonth}-${pad(sortedDays[0])}` : null,
          endDate: sortedDays.length > 0 ? `${selectedMonth}-${pad(sortedDays[sortedDays.length - 1])}` : null,
          selectedDays: sortedDays,
          dayQuantities: updatedDayQuantities
        };
      });
    });

    setDayEditModalOpen(false);
    setToastMsg(
      applyToDow
        ? `✅ Updated quantities for all ${DAYS_OF_WEEK.find(w => w.index === targetDow)?.fullName || 'matching'}s (${targetDays.length} days)`
        : `✅ Updated delivery quantities for Day ${editingDayNum}`
    );
    setTimeout(() => setToastMsg(''), 4000);
  };

  // Real-time calculation preview for the day currently being edited in the modal
  const editingDayPreview = useMemo(() => {
    if (!editingDayNum) return null;
    let milkCost = 0;
    let totalLitres = 0;
    let otherCharges = 0;
    const milkDayItems = [];

    items.forEach((it, idx) => {
      const qty = Math.max(0, parseInt(dayItemQuantities[idx], 10) || 0);
      if (qty <= 0) return;

      const unitPrice = parseFloat(it.unitPrice) || 0;
      milkCost += unitPrice * qty;

      const chargeType = it.deliveryChargeType || it.delivery_charge_type;
      const isMilkCat = Boolean(it.category && it.category.trim().toLowerCase() === 'milk');
      const isMilkRule = chargeType === 'MILK_RULE' || (!chargeType && isMilkCat);

      let vol = parseFloat(it.unitVolumeLitres) || 0;
      if (!vol || vol <= 0) {
        if (it.variantLabel && it.variantLabel.toLowerCase().includes('500')) vol = 0.5;
        else if (it.variantLabel && it.variantLabel.toLowerCase().includes('1')) vol = 1.0;
        else vol = 0.5;
      }

      if (isMilkRule) {
        totalLitres += vol * qty;
        milkDayItems.push({ ...it, qty, vol });
      } else if (chargeType === 'FIXED_PER_UNIT') {
        const fixed = parseFloat(it.fixedDeliveryCharge !== undefined ? it.fixedDeliveryCharge : it.fixed_delivery_charge) || 0;
        otherCharges += fixed * qty;
      }
    });

    const milkCalc = getCustomerMilkDeliveryCharge({
      customer: selectedCustomer,
      totalLitres,
      milkItems: milkDayItems,
      deliveryRuleMode,
      isBulkHotel
    });

    const delCharge = parseFloat((isBulkHotel ? 0 : (Number(milkCalc.charge || 0) + otherCharges)).toFixed(2));
    const delRuleExplanation = milkCalc.explanation || '';

    milkCost = parseFloat(milkCost.toFixed(2));
    const dayTotal = parseFloat((milkCost + delCharge).toFixed(2));

    return {
      totalLitres: parseFloat(totalLitres.toFixed(2)),
      milkCost,
      delCharge,
      delRuleExplanation,
      validationError: !milkCalc.valid ? milkCalc.error : null,
      dayTotal
    };
  }, [editingDayNum, dayItemQuantities, items, isBulkHotel, selectedCustomer, deliveryRuleMode]);

  // Advance adjustment for Prepaid / Advance Balance customers
  const customerAdvance = Number(selectedCustomer?.advance_balance || 0);
  const customerPending = Number(selectedCustomer?.pending_balance || 0);
  const isPrepaid = selectedCustomer?.billing_type === 'PREPAID';
  const advanceAdjusted = (isPrepaid || customerAdvance > 0)
    ? parseFloat(Math.min(customerAdvance, grossTotalBill).toFixed(2))
    : 0;
  const netPayable = parseFloat(Math.max(0, grossTotalBill - advanceAdjusted).toFixed(2));
  const remainingAdvance = parseFloat(Math.max(0, customerAdvance - advanceAdjusted).toFixed(2));
  const totalAmountToPay = Math.max(0, parseFloat((netPayable + (customerPending || 0) - existingPaidAmount).toFixed(2)));
  const isFullySettled = totalAmountToPay === 0 && grossTotalBill > 0;
  const isPartiallySettled = (advanceAdjusted > 0 || existingPaidAmount > 0) && totalAmountToPay > 0;
  const invoiceStatus = isFullySettled
    ? (existingPaidAmount > 0 ? 'PAID' : (advanceAdjusted > 0 ? 'ADVANCE_PAID' : 'PAID'))
    : (isPartiallySettled ? 'PARTIALLY_PAID' : 'PENDING');


  // Invoice Number & Meta
  const invoiceNumber = savedBillNumber || `NB-${selectedMonth.replace('-', '')}-${selectedCustomer ? selectedCustomer.id.toString().padStart(4, '0') : '0001'}`;
  const currentDateStr = getLocalDateString();
  const currentTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const handleGenerateAllPrepaidAdvance = async () => {
    const confirmMsg = `One-Tap Generate Advance Bills for ALL active PREPAID customers for ${selectedMonth}?\n\n• Respects subscriptions, start dates, and Special Discount delivery rates\n• Automatically deducts existing wallet advances\n• Preserves any ${selectedMonth} bills already created`;
    if (!window.confirm(confirmMsg)) return;
    try {
      setBatchGenerating(true);
      const res = await api.post('/bills/generate-advance-monthly', {
        month: selectedMonth,
        prepaidOnly: true,
        forceRegenerate: false
      });
      const s = res?.summary || {};
      const errSuffix = Array.isArray(s.errors) && s.errors.length > 0 ? ` (${s.errors.length} warning(s))` : '';
      setToastMsg(`⚡ ${res?.message || `Prepaid advance bills generated for ${selectedMonth}`}${errSuffix}`);
      setTimeout(() => setToastMsg(''), 7000);
      if (selectedCustomer) {
        loadCustomerMonthBills(selectedCustomer, products, selectedMonth);
      }
    } catch (err) {
      alert('Failed to generate prepaid advance bills: ' + (err.message || 'Unknown error'));
    } finally {
      setBatchGenerating(false);
    }
  };

  // -------------------------------------------------------------
  // SAVE ADVANCE BILL & DELIVERY SCHEDULE HANDLER
  // -------------------------------------------------------------
  const handleSaveBillAndSchedule = async (silent = false) => {
    if (!selectedCustomer) return false;
    if (customRateValidationError) {
      if (!silent) {
        alert(customRateValidationError);
      }
      return false;
    }
    try {
      setSavingSchedule(true);
      const allSelectedDays = new Set();
      const allOffDays = new Set();
      for (let d = 1; d <= defaultMonthDays; d++) {
        const dayInfo = dailyBreakdown.find(day => day.day === d);
        if (dayInfo && dayInfo.hasMilk) allSelectedDays.add(d);
        else allOffDays.add(d);
      }

      const payload = {
        bill_id: selectedBillId || undefined,
        billing_type: isAddonMode ? 'PREPAID_ADDON' : (selectedCustomer.billing_type || 'PREPAID'),
        customer_id: selectedCustomer.id,
        billing_month: selectedMonth,
        selected_days: Array.from(allSelectedDays).sort((a, b) => a - b),
        off_days: Array.from(allOffDays).sort((a, b) => a - b),
        items: calculatedItems,
        gross_amount: grossTotalBill,
        product_subtotal: totalMilkSubtotal,
        delivery_charges_total: totalDeliveryCharges,
        advance_adjusted: advanceAdjusted,
        net_payable: netPayable,
        previous_due: customerPending || 0,
        notes: `${isAddonMode ? 'Add-on Advance Bill' : 'Monthly Advance Bill'} (${selectedMonth}, ${scheduledMilkDaysCount} active days scheduled${noMilkDaysCount > 0 ? `, ${noMilkDaysCount} days off` : ''})`
      };

      const saveRes = await api.post('/bills/save-advance-schedule', payload);
      if (saveRes?.bill?.bill_number) {
        setSavedBillNumber(saveRes.bill.bill_number);
      }
      if (saveRes?.bill?.id) {
        setSelectedBillId(saveRes.bill.id);
        setMonthBills(prev => {
          const withoutSaved = prev.filter(b => Number(b.id) !== Number(saveRes.bill.id) && b.status !== 'CANCELLED');
          return [saveRes.bill, ...withoutSaved];
        });
      }
      if (saveRes?.customer) {
        setCustomers(prevCusts => prevCusts.map(c =>
          String(c.id) === String(saveRes.customer.id)
            ? { ...c, advance_balance: saveRes.customer.advance_balance, pending_balance: saveRes.customer.pending_balance }
            : c
        ));
      }
      if (!silent) {
        setToastMsg(`✅ Saved! ${scheduledMilkDaysCount} milk days scheduled (₹${grossTotalBill.toFixed(2)}). Delivery schedule updated.`);
        setTimeout(() => setToastMsg(''), 5000);
      }
      return true;
    } catch (err) {
      console.error('Failed to save bill schedule:', err);
      if (!silent) {
        alert('Failed to save bill schedule: ' + (err.message || 'Unknown error'));
      }
      return false;
    } finally {
      setSavingSchedule(false);
    }
  };

  // -------------------------------------------------------------
  // PRINT 1-SHEET INVOICE HANDLER
  // -------------------------------------------------------------
  const handlePrint = () => {
    handleSaveBillAndSchedule(true);
    const printElement = document.getElementById('printable-invoice-content');
    if (!printElement) return;

    let printIframe = document.getElementById('print-invoice-iframe');
    if (printIframe) printIframe.remove();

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
          <title>Invoice - ${invoiceNumber}</title>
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

    setTimeout(() => {
      printIframe.contentWindow.focus();
      printIframe.contentWindow.print();
    }, 350);
  };

  // -------------------------------------------------------------
  // REUSABLE INVOICE CANVAS & PRE-CAPTURE
  // -------------------------------------------------------------
  const renderInvoiceCanvas = async () => {
    const invoiceElement = document.getElementById('printable-invoice-content');
    if (!invoiceElement || typeof html2canvas === 'undefined') return null;

    const scrollParent = invoiceElement.closest('.invoice-scroll-container') || invoiceElement.closest('.invoice-preview-wrapper');
    const prevScrollLeft = scrollParent ? scrollParent.scrollLeft : 0;
    if (scrollParent) scrollParent.scrollLeft = 0;

    const prevWidth = invoiceElement.style.width;
    const prevMinWidth = invoiceElement.style.minWidth;
    const prevMaxWidth = invoiceElement.style.maxWidth;
    invoiceElement.style.width = '800px';
    invoiceElement.style.minWidth = '800px';
    invoiceElement.style.maxWidth = '800px';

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
          const sc = clonedDoc.querySelector('.invoice-scroll-container') || clonedDoc.querySelector('.invoice-preview-wrapper');
          if (sc) {
            sc.scrollLeft = 0;
            sc.style.overflow = 'visible';
          }
        }
      });
      return canvas;
    } finally {
      invoiceElement.style.width = prevWidth;
      invoiceElement.style.minWidth = prevMinWidth;
      invoiceElement.style.maxWidth = prevMaxWidth;
      if (scrollParent) scrollParent.scrollLeft = prevScrollLeft;
    }
  };

  const getInvoiceKey = () => {
    if (!selectedCustomer || items.length === 0) return '';
    const itemsSignature = items.map(i => `${i.product_id || i.productId}_${i.quantity || i.quantity_per_day}_${i.days || i.itemDays}`).join(',');
    const extrasAmt = Number(previousMonthExtras?.totalExtraAmount || 0);
    return `${selectedCustomerId}_${selectedMonth}_${invoiceNumber}_${grossTotalBill}_${advanceAdjusted}_${customerPending}_${extrasAmt}_${items.length}_${itemsSignature}`;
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

  // Pre-render invoice preview to clipboard blob only during browser idle time so clicks & scrolling never freeze
  // Reset cached invoice blob whenever invoice state changes (captured on demand in ~100ms via ignoreElements)
  useEffect(() => {
    invoiceBlobRef.current = null;
    cachedInvoiceKeyRef.current = '';
    setCopiedBlob(null);

    if (!selectedCustomer || items.length === 0) {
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
        idleHandle = window.requestIdleCallback(runCapture, { timeout: 2000 });
      } else {
        runCapture();
      }
    }, 1100);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
      if (idleHandle !== null && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
      }
    };
  }, [selectedCustomerId, items, selectedMonth, grossTotalBill, advanceAdjusted, customerPending, invoiceNumber]);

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

  // -------------------------------------------------------------
  // SHARE WHATSAPP CALCULATION WITH INVOICE PICTURE
  // -------------------------------------------------------------
  const handleShareWhatsApp = async () => {
    if (!selectedCustomer) return;
    if (!isWhatsAppAllowedForCustomer(selectedCustomer)) {
      alert('WhatsApp messages are disabled for Daily Payment customers.');
      return;
    }

    // Save bill and schedule in background without blocking WhatsApp launch
    handleSaveBillAndSchedule(true).catch(e => console.warn('Background save bill note:', e));

    const phone = selectedCustomer.phone || '';
    if (!phone) {
      alert('Customer does not have a phone number');
      return;
    }

    let cleanPhone = String(phone).replace(/[^0-9]/g, '').replace(/^0+/, '');
    if (cleanPhone.length === 10) {
      cleanPhone = `91${cleanPhone}`;
    }
    const phoneFormatted = cleanPhone;

    if (!phoneFormatted || phoneFormatted.length < 10) {
      alert(`Customer phone number (${phone}) is invalid.`);
      return;
    }

    const hostOrigin = (window.location.origin && !window.location.origin.includes('localhost'))
      ? window.location.origin
      : 'https://nandini-milk-parlour-prod.vercel.app';
    const statementUrl = portalToken
      ? `${hostOrigin}/#orders?t=${encodeURIComponent(portalToken)}&m=${selectedMonth}${invoiceNumber ? `&inv=${encodeURIComponent(invoiceNumber)}` : ''}`
      : `${hostOrigin}/#orders?c=${selectedCustomer.id}&m=${selectedMonth}${selectedBillId ? `&b=${selectedBillId}` : ''}`;

    const totalToPay = totalAmountToPay;

    const fullMsg = buildWhatsAppBillingMessage({
      billingScheme: selectedCustomer.billing_type || 'PREPAID',
      customer: {
        id: selectedCustomer.id,
        name: selectedCustomer.name,
        flat_no: selectedCustomer.flat_no,
        address: selectedCustomer.address,
        advance_balance: remainingAdvance,
        remaining_advance: remainingAdvance,
        coupon_balance: selectedCustomer.coupon_balance || 0
      },
      bill: {
        bill_number: invoiceNumber,
        billing_month: selectedMonth,
        gross_amount: grossTotalBill,
        advance_adjusted: advanceAdjusted,
        paid_amount: existingPaidAmount > 0 ? existingPaidAmount : advanceAdjusted,
        previous_due: customerPending,
        net_payable: totalToPay
      },
      profile: businessProfile,
      statementUrl,
      previousMonthExtras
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

  const handleDownloadImage = async () => {
    const invoiceElement = document.getElementById('printable-invoice-content');
    if (!invoiceElement) return;
    await handleSaveBillAndSchedule(true);

    try {
      setCapturing(true);
      const currentKey = getInvoiceKey();
      let blob = (invoiceBlobRef.current && cachedInvoiceKeyRef.current === currentKey)
        ? invoiceBlobRef.current
        : await getInvoiceBlob(true);
      setCapturing(false);
      if (blob) {
        const fileName = `Invoice_${invoiceNumber}.png`;
        const downloadUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);
      }
    } catch (err) {
      setCapturing(false);
      console.error('Download error:', err);
      alert('Could not download image: ' + err.message);
    }
  };

  const handleDownloadPdf = async () => {
    const invoiceElement = document.getElementById('printable-invoice-content');
    if (!invoiceElement || capturing) return;
    await handleSaveBillAndSchedule(true);
    try {
      setCapturing(true);
      const canvas = await renderInvoiceCanvas();
      if (!canvas) throw new Error('Could not capture invoice.');
      const invPart = (invoiceNumber || 'bill').replace(/[^a-zA-Z0-9._-]+/g, '_');
      const custPart = (selectedCustomer?.name || '').replace(/[^a-zA-Z0-9._-]+/g, '_');
      const fileName = custPart ? `Invoice_${invPart}_${custPart}.pdf` : `Invoice_${invPart}.pdf`;
      const savedName = saveCanvasAsPdf(canvas, fileName);
      setToastMsg(`📄 Downloaded ${savedName}!`);
      setTimeout(() => setToastMsg(''), 4000);
    } catch (err) {
      console.error('Download PDF error:', err);
      alert('Could not download PDF: ' + err.message);
    } finally {
      setCapturing(false);
    }
  };

  const handleExportMonthlyExcel = async () => {
    try {
      setLoading(true);
      const targetMonth = selectedMonth || getLocalDateString().slice(0, 7);
      const blob = await api.getBlob(`/reports/monthly-billing-sheet?month=${targetMonth}`);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Nandini_Customer_Monthly_Billing_and_Payments_${targetMonth}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setToastMsg(`Downloaded monthly billing Excel sheet for ${targetMonth}!`);
      setTimeout(() => setToastMsg(''), 4000);
    } catch (err) {
      alert(err.message || 'Failed to download monthly billing Excel sheet');
    } finally {
      setLoading(false);
    }
  };

  // Calendar Grid Helper for Modal
  const renderCalendarDaysGrid = () => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const firstDayIndex = new Date(year, month - 1, 1).getDay(); // 0 = Sun, 1 = Mon ...
    const totalDays = new Date(year, month, 0).getDate();

    const blanks = Array.from({ length: firstDayIndex });
    const dayNumbers = Array.from({ length: totalDays }, (_, i) => i + 1);

    const weekDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    return (
      <div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '4px', textAlign: 'center', marginBottom: '6px' }}>
          {weekDays.map(wd => (
            <div key={wd} style={{ fontSize: '0.75rem', fontWeight: '800', color: wd === 'Sun' ? '#dc2626' : '#64748b' }}>
              {wd}
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '4px' }}>
          {blanks.map((_, i) => (
            <div key={`blank-${i}`} style={{ height: '38px', background: 'transparent' }} />
          ))}
          {dayNumbers.map(d => {
            const isSelected = tempSelectedDays.includes(d);
            return (
              <button
                key={d}
                type="button"
                onClick={() => toggleTempDay(d)}
                style={{
                  height: '38px',
                  borderRadius: '6px',
                  border: isSelected ? '2px solid #0054a6' : '1px solid #e2e8f0',
                  background: isSelected ? '#0054a6' : '#ffffff',
                  color: isSelected ? '#ffffff' : '#1e293b',
                  fontWeight: isSelected ? '800' : '600',
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  transition: 'all 0.15s ease'
                }}
              >
                {d}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const activeItem = activeItemIndex !== null ? items[activeItemIndex] : null;

  return (
    <div className="page-wrapper" style={isModal ? { padding: '10px 0', maxWidth: '100%' } : {}}>
      {/* Optional Modal Return / Close Header */}
      {onClose && (
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '14px',
          padding: '10px 16px',
          background: '#f8fafc',
          borderRadius: '8px',
          border: '1.5px solid #cbd5e1'
        }}>
          <div style={{ fontWeight: 800, fontSize: '0.92rem', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>🧾 Monthly Bill Generator — {selectedCustomer?.name || 'Customer'}</span>
            <span style={{ fontSize: '0.75rem', color: '#16a34a', fontWeight: '700', background: '#dcfce7', padding: '2px 8px', borderRadius: '4px' }}>
              Direct From Customer Edit
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-outline btn-sm"
            style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 10px' }}
          >
            <X size={15} /> Close & Return to Customer
          </button>
        </div>
      )}

      {/* Top Customer / Requirement Control Bar */}
      <div className="card" style={{ marginBottom: '20px', padding: '16px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1.6fr) minmax(180px, 1fr) minmax(120px, 0.8fr) auto', gap: '14px', alignItems: 'flex-start' }}>
          {/* Searchable Customer Selector */}
          <div ref={dropdownRef} style={{ position: 'relative' }}>
            <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: '800', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <User size={15} color="#2563eb" /> Select Customer:
              </span>
              {selectedCustomer && (
                <span style={{ fontSize: '0.72rem', color: '#16a34a', fontWeight: '700' }}>
                  ✓ {selectedCustomer.name}
                </span>
              )}
            </label>

            {/* Search Input + Route Filter */}
            <div style={{ display: 'flex', gap: '6px' }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <Search size={15} color="#94a3b8" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  ref={searchInputRef}
                  type="text"
                  className="form-input"
                  placeholder="Search name, phone, flat, route..."
                  value={customerSearchQuery}
                  onChange={(e) => {
                    setCustomerSearchQuery(e.target.value);
                    setIsCustomerDropdownOpen(true);
                  }}
                  onFocus={() => setIsCustomerDropdownOpen(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (filteredCustomers.length > 0) {
                        handleSelectCustomer(filteredCustomers[0].id);
                        setIsCustomerDropdownOpen(false);
                        setCustomerSearchQuery('');
                      }
                    } else if (e.key === 'Escape') {
                      setIsCustomerDropdownOpen(false);
                    }
                  }}
                  style={{ paddingLeft: '32px', fontSize: '0.85rem', fontWeight: '600' }}
                />
                {customerSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setCustomerSearchQuery('')}
                    style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px' }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {availableRoutes.length > 0 && (
                <select
                  className="form-select"
                  value={routeFilter}
                  onChange={(e) => setRouteFilter(e.target.value)}
                  style={{ width: 'auto', fontSize: '0.8rem', fontWeight: '700', padding: '6px 10px', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  title="Filter by route"
                >
                  <option value="ALL">All Routes ({availableRoutes.length})</option>
                  {availableRoutes.map(r => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              )}
            </div>

            {/* Dropdown Results List */}
            {isCustomerDropdownOpen && (
              <div style={{
                position: 'absolute',
                top: '100%',
                left: 0,
                right: 0,
                zIndex: 1000,
                background: 'var(--bg-card)',
                borderRadius: '10px',
                border: '1.5px solid var(--border-color)',
                boxShadow: '0 10px 25px rgba(0,0,0,0.4)',
                maxHeight: '320px',
                overflowY: 'auto',
                marginTop: '4px'
              }}>
                <div style={{ padding: '8px 12px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-color)', fontSize: '0.75rem', fontWeight: '800', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Found {filteredCustomers.length} of {customers.length} customers</span>
                  <button
                    type="button"
                    onClick={() => setIsCustomerDropdownOpen(false)}
                    style={{ background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: '800', fontSize: '0.75rem' }}
                  >
                    Close ✕
                  </button>
                </div>

                {filteredCustomers.length === 0 ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                    No customers found matching "{customerSearchQuery}"
                  </div>
                ) : (
                  filteredCustomers.map(c => {
                    const isSelected = String(c.id) === String(selectedCustomerId);
                    return (
                      <div
                        key={c.id}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectCustomer(c.id);
                          setIsCustomerDropdownOpen(false);
                          setCustomerSearchQuery('');
                        }}
                        onClick={(e) => {
                          e.preventDefault();
                          handleSelectCustomer(c.id);
                          setIsCustomerDropdownOpen(false);
                          setCustomerSearchQuery('');
                        }}
                        style={{
                          padding: '10px 14px',
                          borderBottom: '1px solid var(--border-color)',
                          cursor: 'pointer',
                          userSelect: 'none',
                          background: isSelected ? 'var(--primary-light)' : 'var(--bg-card)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          transition: 'background 0.1s'
                        }}
                        onMouseEnter={(e) => { if (!isSelected) e.currentTarget.style.background = 'var(--bg-table-hover)'; }}
                        onMouseLeave={(e) => { if (!isSelected) e.currentTarget.style.background = isSelected ? 'var(--primary-light)' : 'var(--bg-card)'; }}
                      >
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            {c.flat_no && (
                              <span style={{ background: '#2563eb', color: 'white', fontSize: '0.72rem', fontWeight: '900', padding: '1px 6px', borderRadius: '4px' }}>
                                Flat {c.flat_no}
                              </span>
                            )}
                            <span style={{ fontWeight: '800', fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                              {c.name}
                            </span>
                            {c.customer_category === 'BULK_HOTEL' && (
                              <span style={{ background: 'rgba(168, 85, 247, 0.2)', color: '#c084fc', fontSize: '0.7rem', fontWeight: '800', padding: '1px 6px', borderRadius: '4px', border: '1px solid rgba(168, 85, 247, 0.4)' }}>
                                Bulk Hotel
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                            📞 {c.phone || 'No phone'} • 📍 {c.zone_name || 'No Zone'} ({c.route || 'General'})
                          </div>
                        </div>

                        <div style={{ textAlign: 'right', flexShrink: 0 }}>
                          <span style={{
                            fontSize: '0.72rem',
                            fontWeight: '800',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: c.billing_type === 'PREPAID' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(245, 158, 11, 0.2)',
                            color: c.billing_type === 'PREPAID' ? '#34d399' : '#fbbf24',
                            border: `1px solid ${c.billing_type === 'PREPAID' ? 'rgba(16, 185, 129, 0.4)' : 'rgba(245, 158, 11, 0.4)'}`
                          }}>
                            {c.billing_type || 'POSTPAID'}
                          </span>
                          {isSelected && (
                            <div style={{ fontSize: '0.72rem', color: 'var(--primary)', fontWeight: '900', marginTop: '2px' }}>
                              ✓ Selected
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* Currently Selected Customer Info Badge */}
            {selectedCustomer && (
              <div style={{
                marginTop: '6px',
                padding: '6px 10px',
                background: 'var(--primary-light)',
                border: '1px solid var(--border-color)',
                borderRadius: '6px',
                fontSize: '0.78rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                color: 'var(--text-primary)'
              }}>
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong style={{ color: 'var(--primary)' }}>{selectedCustomer.name}</strong>
                  {selectedCustomer.flat_no ? ` [Flat ${selectedCustomer.flat_no}]` : ''} • {selectedCustomer.phone || 'No phone'} • Route: {selectedCustomer.route || 'General'}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsCustomerDropdownOpen(true);
                    setTimeout(() => {
                      if (searchInputRef.current) searchInputRef.current.focus();
                    }, 50);
                  }}
                  style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', color: 'var(--text-primary)', borderRadius: '4px', padding: '2px 8px', fontSize: '0.72rem', fontWeight: '700', cursor: 'pointer', flexShrink: 0 }}
                >
                  Change
                </button>
              </div>
            )}
          </div>

          <div>
            <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: '800' }}>Billing Month:</label>
            <input
              type="month"
              className="form-input"
              value={selectedMonth}
              onChange={(e) => handleMonthChange(e.target.value)}
              style={{ fontWeight: '700' }}
            />
          </div>

          <div>
            <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: '800' }}>Month Total Days:</label>
            <input
              type="number"
              disabled
              className="form-input"
              value={defaultMonthDays}
              style={{ fontWeight: '700', background: '#f1f5f9', color: '#475569' }}
            />
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {!onClose && (
              <button
                type="button"
                onClick={handleGenerateAllPrepaidAdvance}
                className="btn btn-sm"
                disabled={batchGenerating || loading}
                style={{ background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)', color: '#fff', fontWeight: 800, border: 'none', display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 12px' }}
                title="One-tap generate monthly advance bills for ALL active Prepaid customers for the selected month"
              >
                <Sparkles size={15} /> {batchGenerating ? 'Generating All...' : `Generate All Prepaid (${selectedMonth})`}
              </button>
            )}
            <button
              type="button"
              onClick={handleExportMonthlyExcel}
              className="btn btn-outline btn-sm"
              style={{ background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', color: '#fff', fontWeight: 800, border: 'none', display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 12px' }}
              title="Download Complete Monthly Billing & Payments Master Excel Sheet for this Month"
            >
              <FileSpreadsheet size={15} /> Export Month Excel
            </button>
            <button
              type="button"
              onClick={handleResetToSubscriptions}
              className="btn btn-outline btn-sm"
              style={{ fontWeight: 800, color: '#2563eb', borderColor: '#bfdbfe', background: '#eff6ff', display: 'flex', alignItems: 'center', gap: '5px' }}
              title="Reload latest active subscriptions and re-project full month scheduled days"
            >
              <RotateCcw size={14} /> Reload Subscriptions
            </button>
            <button onClick={handleAddItem} className="btn btn-outline btn-sm">
              <Plus size={15} /> Add Product
            </button>
            <button onClick={loadInitialData} className="btn btn-outline btn-sm" disabled={loading} title="Reload Data">
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
            </button>
          </div>
        </div>

        {/* Monthly Bills Switcher & Separate Add-on Invoice Creator */}
        {selectedCustomer && (monthBills.length > 0 || isAddonMode) && (
          <div style={{
            marginTop: '12px',
            padding: '10px 12px',
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            borderRadius: '8px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#475569' }}>
                {selectedMonth} Invoices:
              </span>
              {monthBills.map(b => {
                const active = !isAddonMode ? (b.id === selectedBillId) : (b.id === selectedBillId);
                const unpaid = Math.max(0, Number(b.net_payable || 0) - Number(b.paid_amount || 0));
                const isBAddon = b.billing_type === 'PREPAID_ADDON';
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => applySelectedBillToEditor(b, selectedCustomer, products, selectedMonth, monthBills)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      fontSize: '0.75rem',
                      fontWeight: '800',
                      cursor: 'pointer',
                      border: active ? '2px solid #2563eb' : '1px solid #cbd5e1',
                      background: active ? '#eff6ff' : '#ffffff',
                      color: active ? '#1d4ed8' : '#334155',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px'
                    }}
                  >
                    <span>{b.bill_number}</span>
                    <span style={{
                      fontSize: '0.68rem',
                      padding: '1px 5px',
                      borderRadius: '4px',
                      background: isBAddon ? '#ede9fe' : '#e2e8f0',
                      color: isBAddon ? '#5b21b6' : '#475569'
                    }}>
                      {isBAddon ? 'Add-on' : 'Monthly'}
                    </span>
                    <span style={{ color: unpaid > 0 ? '#dc2626' : '#16a34a' }}>
                      {unpaid > 0 ? `₹${unpaid.toFixed(0)} Due` : 'PAID'}
                    </span>
                  </button>
                );
              })}
              {isAddonMode && !selectedBillId && (
                <span style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  fontSize: '0.75rem',
                  fontWeight: '800',
                  background: '#ede9fe',
                  color: '#5b21b6',
                  border: '2px solid #7c3aed'
                }}>
                  New Add-on Invoice (Unsaved)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleStartNewAddonBill}
              className="btn btn-outline btn-sm"
              style={{ fontWeight: '800', color: '#6d28d9', borderColor: '#c4b5fd', background: '#f5f3ff', fontSize: '0.75rem' }}
              title="Generate a separate advance invoice for a mid-month add-on subscription without mixing it into the main monthly bill"
            >
              + New Add-on Advance Bill
            </button>
          </div>
        )}

        {/* Product Items Quick Edit Bar with Date / Days & Calendar Picker */}
        <div style={{ marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '10px', borderTop: '1px solid #e2e8f0', paddingTop: '14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Daily Milk Items (Configure Qty & Days / Calendar per Product):
            </span>
            {/* Delivery Charge Calculation Selector Key */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              padding: '4px 10px',
              flexWrap: 'wrap'
            }}>
              <span style={{ fontSize: '0.74rem', fontWeight: '800', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Sparkles size={13} color="#0054a6" /> Delivery Charge Rule:
              </span>
              {isCustomRateCustomer ? (
                <span style={{
                  fontSize: '0.74rem',
                  fontWeight: '800',
                  color: '#92400e',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  padding: '2px 8px',
                  borderRadius: '4px'
                }}>
                  🏷️ Special Discounted Rate Active ({formatCustomSlabsSummary(selectedCustomer?.custom_delivery_charges)})
                </span>
              ) : (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.74rem', fontWeight: '700', cursor: 'pointer', color: deliveryRuleMode === 'COMBINED_DAILY' ? '#0054a6' : 'var(--text-secondary)' }} title="When customer takes multiple milk packets (e.g. 2 x 500ml of different milks = 1L), delivery charge is ₹3/day total">
                    <input
                      type="radio"
                      name="deliveryRuleMode"
                      value="COMBINED_DAILY"
                      checked={deliveryRuleMode === 'COMBINED_DAILY'}
                      onChange={() => setDeliveryRuleMode('COMBINED_DAILY')}
                    />
                    <span>Combined Litres (1L = ₹3/day) <strong style={{ color: '#16a34a' }}>✓ Default</strong></span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.74rem', fontWeight: '700', cursor: 'pointer', color: deliveryRuleMode === 'PER_PACKET' ? '#0054a6' : 'var(--text-secondary)' }} title="Charge ₹2 separately on every single packet">
                    <input
                      type="radio"
                      name="deliveryRuleMode"
                      value="PER_PACKET"
                      checked={deliveryRuleMode === 'PER_PACKET'}
                      onChange={() => setDeliveryRuleMode('PER_PACKET')}
                    />
                    <span>Separate Per Packet (₹2 each)</span>
                  </label>
                </>
              )}
            </div>
          </div>

          {customRateValidationError && (
            <div style={{
              marginBottom: '12px',
              padding: '10px 14px',
              background: '#fef2f2',
              border: '1.5px solid #fca5a5',
              borderRadius: '8px',
              color: '#991b1b',
              fontSize: '0.82rem',
              fontWeight: '700'
            }}>
              ⚠️ {customRateValidationError}
            </div>
          )}

          {items.map((item, idx) => {
            const calculated = calculatedItems[idx] || {};
            const itemDays = item.days !== undefined ? item.days : defaultMonthDays;

            return (
              <div
                key={idx}
                className="bill-gen-product-card"
                style={{
                  background: '#f8fafc',
                  padding: '12px 14px',
                  borderRadius: '10px',
                  border: '1px solid #e2e8f0',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px'
                }}
              >
                {/* Row 1: Product Selection & Delete Button */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
                  <div style={{ flex: 1 }}>
                    <select
                      className="form-select"
                      style={{ fontSize: '0.85rem', fontWeight: '700', padding: '6px 10px', width: '100%' }}
                      value={item.productId}
                      onChange={(e) => handleItemProductChange(idx, e.target.value)}
                    >
                      {['Milk', 'Curd', 'Ghee', 'Sweets'].map(cat => {
                        const prodsInCat = products.filter(p => (p.category || '').toLowerCase() === cat.toLowerCase());
                        if (prodsInCat.length === 0) return null;
                        return (
                          <optgroup key={cat} label={`${cat} Products (${prodsInCat.length})`}>
                            {prodsInCat.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.variant_label}) — MRP ₹{p.selling_price}
                              </option>
                            ))}
                          </optgroup>
                        );
                      })}
                      {products.filter(p => !['milk', 'curd', 'ghee', 'sweets'].includes((p.category || '').toLowerCase())).length > 0 && (
                        <optgroup label="Other Products">
                          {products.filter(p => !['milk', 'curd', 'ghee', 'sweets'].includes((p.category || '').toLowerCase())).map(p => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.variant_label}) — MRP ₹{p.selling_price}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                  {items.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveItem(idx)}
                      className="btn btn-outline btn-sm"
                      style={{ padding: '6px 9px', color: '#dc2626', borderColor: '#fecaca', background: '#fef2f2', flexShrink: 0 }}
                      title="Remove Product Item"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>

                {/* Row 2: Controls & Total Badge */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: '700', color: '#475569' }}>Qty:</span>
                      <input
                        type="number"
                        min="1"
                        className="form-input"
                        style={{ width: '52px', padding: '4px 6px', textAlign: 'center', fontWeight: '800' }}
                        value={item.quantity}
                        onChange={(e) => handleItemQtyChange(idx, e.target.value)}
                      />
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: '700', color: '#475569' }}>Days:</span>
                      <input
                        type="number"
                        min="0"
                        max={defaultMonthDays}
                        className="form-input"
                        style={{ width: '52px', padding: '4px 6px', textAlign: 'center', fontWeight: '800', color: '#0054a6', borderColor: '#93c5fd' }}
                        value={itemDays}
                        onChange={(e) => handleItemDaysDirectChange(idx, e.target.value)}
                        title={`Enter number of days (0-${defaultMonthDays}) for this product`}
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => handleOpenCalendarModal(idx)}
                      className="btn btn-outline btn-sm"
                      style={{
                        padding: '4px 8px',
                        fontSize: '0.75rem',
                        fontWeight: '700',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        background: '#eff6ff',
                        borderColor: '#93c5fd',
                        color: '#1d4ed8'
                      }}
                      title="Pick specific date range or toggle calendar days for this product"
                    >
                      <Calendar size={13} color="#1d4ed8" />
                      <span>{itemDays}d (Schedule)</span>
                    </button>
                  </div>

                  <div style={{
                    fontSize: '0.8rem',
                    fontWeight: '800',
                    background: '#e0f2fe',
                    color: '#0369a1',
                    padding: '4px 10px',
                    borderRadius: '6px',
                    whiteSpace: 'nowrap'
                  }}>
                    Total: {item.quantity * itemDays} {item.variantLabel} (₹{(calculated.lineTotal || 0).toFixed(2)})
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Interactive Calendar Selection Modal */}
      <Modal
        isOpen={calendarModalOpen}
        onClose={() => setCalendarModalOpen(false)}
        title={activeItem ? `🗓️ Delivery Days Schedule — ${activeItem.productName}` : 'Select Delivery Days'}
        maxWidth="520px"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Preset Quick Chips */}
          <div>
            <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>Quick Presets:</span>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px', background: '#ecfdf5', borderColor: '#10b981', color: '#047857', fontWeight: '800' }}
                onClick={() => setPresetDays('TTS')}
              >
                🥛 Tue, Thu, Sat
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px', background: '#eff6ff', borderColor: '#3b82f6', color: '#1d4ed8', fontWeight: '800' }}
                onClick={() => setPresetDays('MWF')}
              >
                🥛 Mon, Wed, Fri
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('MON_TO_SAT')}
              >
                Mon – Sat
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('WEEKDAYS')}
              >
                Weekdays
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('WEEKENDS')}
              >
                Weekends
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('FULL')}
              >
                Full Month ({defaultMonthDays}d)
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('FIRST_HALF')}
              >
                1st – 15th
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('SECOND_HALF')}
              >
                16th – End
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('ODD')}
              >
                Alt (Odd)
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                onClick={() => setPresetDays('EVEN')}
              >
                Alt (Even)
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.72rem', padding: '3px 8px', color: '#dc2626', borderColor: '#fecaca' }}
                onClick={() => setPresetDays('CLEAR')}
              >
                Clear All
              </button>
            </div>
          </div>

          {/* Day of Week Toggle in Modal */}
          <div style={{ background: '#f1f5f9', padding: '8px 12px', borderRadius: '6px' }}>
            <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
              Select by Day of Week:
            </span>
            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
              {DAYS_OF_WEEK.map((dow) => {
                const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
                const totalDays = defaultMonthDays;
                const dowsInMonth = [];
                for (let d = 1; d <= totalDays; d++) {
                  if (new Date(y, m - 1, d).getDay() === dow.index) dowsInMonth.push(d);
                }
                const isActive = dowsInMonth.length > 0 && dowsInMonth.every(d => tempSelectedDays.includes(d));
                return (
                  <button
                    key={dow.index}
                    type="button"
                    onClick={() => toggleTempDayOfWeek(dow.index)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: '5px',
                      fontSize: '0.72rem',
                      fontWeight: '800',
                      cursor: 'pointer',
                      border: isActive ? '1.5px solid #059669' : '1px solid #cbd5e1',
                      background: isActive ? '#10b981' : '#ffffff',
                      color: isActive ? '#ffffff' : '#334155'
                    }}
                  >
                    {isActive ? '✓ ' : ''}{dow.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Date Range Selection Box */}
          <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
            <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '6px' }}>
              Select Date Range:
            </span>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <div style={{ flex: 1 }}>
                <input
                  type="date"
                  className="form-input"
                  style={{ fontSize: '0.8rem', padding: '4px 8px' }}
                  value={tempStartDate}
                  onChange={(e) => setTempStartDate(e.target.value)}
                />
              </div>
              <span style={{ fontSize: '0.8rem', fontWeight: '700', color: '#64748b' }}>to</span>
              <div style={{ flex: 1 }}>
                <input
                  type="date"
                  className="form-input"
                  style={{ fontSize: '0.8rem', padding: '4px 8px' }}
                  value={tempEndDate}
                  onChange={(e) => setTempEndDate(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                onClick={() => applyRangeToTempDays(tempStartDate, tempEndDate)}
              >
                Apply Range
              </button>
            </div>
          </div>

          {/* Interactive Month Grid */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>
                Toggle Individual Days ({selectedMonth}):
              </span>
              <span style={{ fontSize: '0.78rem', fontWeight: '800', color: '#0054a6' }}>
                {tempSelectedDays.length} Days Selected
              </span>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              {renderCalendarDaysGrid()}
            </div>
          </div>

          {/* Summary Box */}
          <div style={{ padding: '10px', background: '#ecfdf5', borderRadius: '6px', border: '1px solid #a7f3d0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.82rem', fontWeight: '700', color: '#065f46' }}>
              Total Selected: <strong>{tempSelectedDays.length} Days</strong>
            </span>
            {activeItem && (
              <span style={{ fontSize: '0.82rem', fontWeight: '700', color: '#065f46' }}>
                Total Quantity: <strong>{activeItem.quantity * (tempSelectedDays.length || 1)} {activeItem.variantLabel}</strong>
              </span>
            )}
          </div>

          {/* Modal Action Buttons */}
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '6px' }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setCalendarModalOpen(false)}
            >
              Cancel
            </button>
            {items.length > 1 && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ color: '#0284c7', borderColor: '#7dd3fc' }}
                onClick={() => handleSaveCalendarSelection(true)}
              >
                Apply to All Products
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => handleSaveCalendarSelection(false)}
            >
              <Check size={14} /> Apply to This Product
            </button>
          </div>
        </div>
      </Modal>

      {/* WhatsApp Guidance Modal */}
      <Modal
        isOpen={whatsappModalOpen}
        onClose={() => setWhatsappModalOpen(false)}
        title="💬 WhatsApp Invoice Sent & Ready"
        maxWidth="480px"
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
                  } catch {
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
                    const file = new File([copiedBlob], `Invoice_${invoiceNumber}.png`, { type: 'image/png' });
                    await navigator.share({
                      title: `Invoice ${invoiceNumber}`,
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
      </Modal>

      {/* Day Delivery Edit Modal (Custom quantities & products per specific day) */}
      <Modal
        isOpen={dayEditModalOpen}
        onClose={() => setDayEditModalOpen(false)}
        title={editingDayNum ? `Edit Delivery — Day ${editingDayNum}` : 'Edit Delivery'}
        maxWidth="580px"
      >
        {editingDayNum && (
          <div>
            {/* Modal Header Subtitle */}
            {(() => {
              const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
              const dateObj = new Date(y, m - 1, editingDayNum);
              const dowObj = DAYS_OF_WEEK.find(w => w.index === dateObj.getDay());
              const dayName = dowObj?.fullName || 'Day';
              const monthTitle = dateObj.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
              const matchingDays = Array.from({ length: defaultMonthDays }, (_, i) => i + 1)
                .filter(d => new Date(y, m - 1, d).getDay() === dateObj.getDay());

              return (
                <div style={{ marginBottom: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                      📅 <strong>{dayName}</strong>, {editingDayNum} {monthTitle}
                    </div>
                    <span className="badge" style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', fontSize: '0.72rem', fontWeight: '700' }}>
                      {matchingDays.length} {dayName}s in this month
                    </span>
                  </div>
                  <p style={{ margin: '6px 0 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                    Set exact product quantities for this date. Delivery charges are calculated dynamically based on the day's volume.
                  </p>
                </div>
              );
            })()}

            {/* Products List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
              {items.map((it, idx) => {
                const currentQty = dayItemQuantities[idx] ?? 0;
                const unitPrice = parseFloat(it.unitPrice) || 0;
                const lineTotal = unitPrice * currentQty;

                return (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '12px 14px',
                      borderRadius: '8px',
                      border: currentQty > 0 ? '1.5px solid #10b981' : '1px solid var(--border-color)',
                      background: currentQty > 0 ? 'rgba(16, 185, 129, 0.04)' : 'var(--bg-card)',
                      flexWrap: 'wrap',
                      gap: '12px'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: '800', fontSize: '0.9rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>{it.productName}</span>
                        <span className="badge" style={{ fontSize: '0.68rem', padding: '2px 6px', background: '#f1f5f9', color: '#475569' }}>
                          {it.variantLabel}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                        ₹{unitPrice.toFixed(2)} / pkt • Subtotal: <strong style={{ color: currentQty > 0 ? '#059669' : 'inherit' }}>₹{lineTotal.toFixed(2)}</strong>
                      </div>
                    </div>

                    {/* Stepper + Quick Chips */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid #cbd5e1', borderRadius: '6px', background: 'white' }}>
                        <button
                          type="button"
                          onClick={() => setDayItemQuantities(prev => ({
                            ...prev,
                            [idx]: Math.max(0, (prev[idx] ?? 0) - 1)
                          }))}
                          style={{
                            padding: '6px 10px',
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            color: currentQty > 0 ? '#0f172a' : '#cbd5e1',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                          disabled={currentQty <= 0}
                          title="Decrease quantity"
                        >
                          <Minus size={14} />
                        </button>
                        <input
                          type="number"
                          min="0"
                          max="99"
                          value={currentQty}
                          onChange={(e) => {
                            const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                            setDayItemQuantities(prev => ({ ...prev, [idx]: val }));
                          }}
                          style={{
                            width: '44px',
                            textAlign: 'center',
                            border: 'none',
                            borderLeft: '1px solid #e2e8f0',
                            borderRight: '1px solid #e2e8f0',
                            fontSize: '0.9rem',
                            fontWeight: '800',
                            color: currentQty > 0 ? '#059669' : '#64748b',
                            padding: '4px 0'
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setDayItemQuantities(prev => ({
                            ...prev,
                            [idx]: (prev[idx] ?? 0) + 1
                          }))}
                          style={{
                            padding: '6px 10px',
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            color: '#0f172a',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                          title="Increase quantity"
                        >
                          <Plus size={14} />
                        </button>
                      </div>

                      {/* Quick Chips */}
                      <div style={{ display: 'flex', gap: '3px' }}>
                        {[0, 1, 2, 3].map(chipVal => (
                          <button
                            key={chipVal}
                            type="button"
                            onClick={() => setDayItemQuantities(prev => ({ ...prev, [idx]: chipVal }))}
                            style={{
                              padding: '3px 7px',
                              fontSize: '0.7rem',
                              fontWeight: '700',
                              borderRadius: '4px',
                              border: currentQty === chipVal ? '1px solid #0054a6' : '1px solid #e2e8f0',
                              background: currentQty === chipVal ? '#0054a6' : '#ffffff',
                              color: currentQty === chipVal ? '#ffffff' : '#64748b',
                              cursor: 'pointer'
                            }}
                          >
                            {chipVal === 0 ? 'Off' : chipVal}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Live Day Preview Box */}
            {editingDayPreview && (
              <div style={{
                background: editingDayPreview.dayTotal > 0
                  ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(0, 84, 166, 0.06) 100%)'
                  : '#f8fafc',
                border: editingDayPreview.dayTotal > 0 ? '1px solid #a7f3d0' : '1px dashed #cbd5e1',
                borderRadius: '8px',
                padding: '12px 14px',
                marginBottom: '18px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <span style={{ fontSize: '0.8rem', fontWeight: '800', color: 'var(--text-primary)' }}>
                    Day {editingDayNum} Calculation Preview:
                  </span>
                  <span style={{
                    fontSize: '0.72rem',
                    fontWeight: '800',
                    color: editingDayPreview.dayTotal > 0 ? '#059669' : '#64748b',
                    background: editingDayPreview.dayTotal > 0 ? '#ecfdf5' : '#f1f5f9',
                    padding: '2px 8px',
                    borderRadius: '999px'
                  }}>
                    {editingDayPreview.dayTotal > 0 ? `${editingDayPreview.totalLitres}L Scheduled` : 'No Milk Required'}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', fontSize: '0.78rem' }}>
                  <div>
                    <div style={{ color: 'var(--text-muted)' }}>Milk Cost:</div>
                    <div style={{ fontWeight: '800', color: '#0f172a' }}>₹{editingDayPreview.milkCost.toFixed(2)}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)' }}>Delivery Charge:</div>
                    <div style={{ fontWeight: '800', color: editingDayPreview.delCharge > 0 ? '#0054a6' : '#64748b' }}>
                      ₹{editingDayPreview.delCharge.toFixed(2)}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ color: 'var(--text-muted)' }}>Day Total:</div>
                    <div style={{ fontWeight: '900', fontSize: '0.92rem', color: editingDayPreview.dayTotal > 0 ? '#059669' : '#64748b' }}>
                      ₹{editingDayPreview.dayTotal.toFixed(2)}
                    </div>
                  </div>
                </div>

                <div style={{ marginTop: '6px', fontSize: '0.7rem', color: '#64748b', fontStyle: 'italic' }}>
                  Rule: {editingDayPreview.delRuleExplanation}
                </div>
              </div>
            )}

            {/* Modal Actions */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  const zeroed = {};
                  items.forEach((_, i) => { zeroed[i] = 0; });
                  setDayItemQuantities(zeroed);
                }}
                style={{ fontSize: '0.75rem', color: '#ef4444', borderColor: '#fca5a5' }}
              >
                Mark Day as No Milk (0 pkts)
              </button>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setDayEditModalOpen(false)}
                >
                  Cancel
                </button>

                {(() => {
                  const [y, m] = (selectedMonth || '2026-10').split('-').map(Number);
                  const dateObj = new Date(y, m - 1, editingDayNum);
                  const dayName = DAYS_OF_WEEK.find(w => w.index === dateObj.getDay())?.fullName || 'Day';
                  const matchingDays = Array.from({ length: defaultMonthDays }, (_, i) => i + 1)
                    .filter(d => new Date(y, m - 1, d).getDay() === dateObj.getDay());

                  return (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => handleSaveDayQuantities(true)}
                      style={{ background: '#eff6ff', borderColor: '#3b82f6', color: '#1d4ed8', fontWeight: '800' }}
                      title={`Apply these quantities to all ${matchingDays.length} ${dayName}s in this month`}
                    >
                      Apply to all {matchingDays.length} {dayName}s
                    </button>
                  );
                })()}

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleSaveDayQuantities(false)}
                  style={{ fontWeight: '800' }}
                >
                  Save Day {editingDayNum}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Toast Notification Banner */}
      {(toastMsg || whatsappDirectUrl) && (
        <div style={{
          marginBottom: '14px',
          padding: '10px 16px',
          background: '#ecfdf5',
          border: '1px solid #6ee7b7',
          borderRadius: '6px',
          color: '#065f46',
          fontWeight: '700',
          fontSize: '0.82rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          boxShadow: '0 2px 8px rgba(16,185,129,0.15)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle2 size={18} color="#059669" />
            <span>{toastMsg}</span>
          </div>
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
                padding: '6px 12px',
                cursor: 'pointer',
                textDecoration: 'none'
              }}
              title="Direct link to open customer chat on WhatsApp"
            >
              <MessageCircle size={15} /> Open WhatsApp Chat
            </a>
          )}
        </div>
      )}

      {/* CALENDAR SECTION: Interactive Month Grid & Advance Calculation */}
      <div className="card" style={{ marginBottom: '20px', padding: '16px' }}>
        {/* Calendar Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CalendarDays size={20} color="#0054a6" />
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: '900', color: 'var(--text-primary)' }}>
                Monthly Delivery Schedule & Calendar — {monthDisplayTitle}
              </h3>
            </div>
            <p style={{ margin: '3px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              Click any day to toggle between <strong>Milk Taken</strong> and <strong>No Milk Required</strong>. Advance calculates based on active milk days.
            </p>
          </div>

          {/* Schedule Status Badges */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{
              background: 'rgba(16, 185, 129, 0.12)',
              color: '#059669',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '0.75rem',
              fontWeight: '800',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px'
            }}>
              🥛 {scheduledMilkDaysCount} Milk Days Scheduled
            </span>
            <span style={{
              background: 'rgba(239, 68, 68, 0.08)',
              color: '#dc2626',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '0.75rem',
              fontWeight: '800',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px'
            }}>
              🚫 {noMilkDaysCount} Days: No Milk Required
            </span>
            <span style={{
              background: 'rgba(0, 84, 166, 0.1)',
              color: '#0054a6',
              border: '1px solid rgba(0, 84, 166, 0.25)',
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '0.75rem',
              fontWeight: '800',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px'
            }}>
              💰 Advance: ₹{grossTotalBill.toFixed(2)}
            </span>
          </div>
        </div>

        {/* Advance Summary Highlight Banner */}
        <div style={{
          marginBottom: '14px',
          padding: '10px 14px',
          background: 'linear-gradient(135deg, rgba(0, 84, 166, 0.06) 0%, rgba(16, 185, 129, 0.08) 100%)',
          border: '1px solid #93c5fd',
          borderRadius: '8px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle2 size={16} color="#059669" />
            <span style={{ fontSize: '0.82rem', fontWeight: '700', color: 'var(--text-primary)' }}>
              Advance calculated for <strong>{scheduledMilkDaysCount} active milk days</strong>. Remaining <strong>{noMilkDaysCount} days marked as "No Milk Required" (₹0)</strong>.
            </span>
          </div>
          <div style={{ fontSize: '0.8rem', fontWeight: '800', color: '#0054a6' }}>
            Milk Subtotal: ₹{totalMilkSubtotal.toFixed(2)} + Delivery: ₹{totalDeliveryCharges.toFixed(2)} = ₹{grossTotalBill.toFixed(2)}
          </div>
        </div>

        {/* Toolbar: Target Selector & Quick Presets */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          padding: '10px 12px',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: '8px',
          marginBottom: '14px'
        }}>
          {/* Target Product Selector if multiple products */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '0.75rem', fontWeight: '800', color: 'var(--text-secondary)' }}>Schedule Days For:</span>
            <select
              className="form-select"
              value={calendarTargetProduct}
              onChange={(e) => setCalendarTargetProduct(e.target.value)}
              style={{ fontSize: '0.78rem', fontWeight: '700', padding: '4px 8px', width: 'auto' }}
            >
              <option value="ALL">All Products ({items.length})</option>
              {items.map((it, idx) => (
                <option key={idx} value={String(idx)}>
                  Only: {it.productName} ({it.variantLabel})
                </option>
              ))}
            </select>
          </div>

          {/* Quick Presets */}
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: '0.72rem', fontWeight: '800', color: 'var(--text-secondary)' }}>Quick Patterns:</span>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 9px', background: '#ecfdf5', borderColor: '#10b981', color: '#047857', fontWeight: '800' }}
              onClick={() => handleApplyCalendarPreset('TTS')}
              title="Automatically mark all Tuesdays, Thursdays, Saturdays of the month"
            >
              🥛 Tue, Thu, Sat (TTS)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 9px', background: '#eff6ff', borderColor: '#3b82f6', color: '#1d4ed8', fontWeight: '800' }}
              onClick={() => handleApplyCalendarPreset('MWF')}
              title="Automatically mark all Mondays, Wednesdays, Fridays of the month"
            >
              🥛 Mon, Wed, Fri (MWF)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px', fontWeight: '700' }}
              onClick={() => handleApplyCalendarPreset('MON_TO_SAT')}
              title="Mark Monday through Saturday (6 Days/week)"
            >
              Mon – Sat
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px', fontWeight: '700' }}
              onClick={() => handleApplyCalendarPreset('WEEKDAYS')}
              title="Mark Monday to Friday only"
            >
              Weekdays (M-F)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px', fontWeight: '700' }}
              onClick={() => handleApplyCalendarPreset('WEEKENDS')}
              title="Mark Saturday and Sunday only"
            >
              Weekends (Sat+Sun)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px' }}
              onClick={() => handleApplyCalendarPreset('FULL')}
              title="Mark all days of the month as milk taken"
            >
              All Days ({defaultMonthDays}d)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px' }}
              onClick={() => handleApplyCalendarPreset('ODD')}
              title="Mark alternate days (1, 3, 5, 7...)"
            >
              Alt (Odd)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px' }}
              onClick={() => handleApplyCalendarPreset('EVEN')}
              title="Mark alternate days (2, 4, 6, 8...)"
            >
              Alt (Even)
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              style={{ fontSize: '0.72rem', padding: '3px 8px', color: '#dc2626', borderColor: '#fecaca', fontWeight: '700' }}
              onClick={() => handleApplyCalendarPreset('CLEAR')}
              title="Mark all days as No Milk Required"
            >
              All No Milk
            </button>
          </div>
        </div>

        {/* Dedicated Day-of-Week Selection Bar */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
          padding: '8px 12px',
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: '8px',
          marginBottom: '14px'
        }}>
          <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#334155', display: 'flex', alignItems: 'center', gap: '4px' }}>
            🗓️ Select by Days of Week:
          </span>
          <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
            {DAYS_OF_WEEK.map((dow) => {
              const isActive = Boolean(activeDowStatus[dow.index]);
              return (
                <button
                  key={dow.index}
                  type="button"
                  onClick={() => handleToggleDayOfWeek(dow.index)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: '6px',
                    fontSize: '0.75rem',
                    fontWeight: '800',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    border: isActive ? '1.5px solid #059669' : '1px solid #cbd5e1',
                    background: isActive ? '#10b981' : '#ffffff',
                    color: isActive ? '#ffffff' : '#475569',
                    boxShadow: isActive ? '0 2px 4px rgba(16,185,129,0.25)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                  title={`Click to automatically toggle all ${dow.fullName}s in this month`}
                >
                  <span>{isActive ? '✓' : ''}</span>
                  <span>{dow.label}</span>
                </button>
              );
            })}
          </div>
          <div style={{ marginLeft: 'auto', fontStyle: 'italic', fontSize: '0.72rem', color: '#64748b' }}>
            💡 Click any day of the week (e.g. Tue, Thu, Sat) to automatically select all those days across the month.
          </div>
        </div>

        {/* Calendar Grid */}
        <div style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: '10px',
          padding: '12px',
          overflowX: 'auto'
        }}>
          {/* Weekday Labels Header */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(7, minmax(105px, 1fr))',
            gap: '6px',
            textAlign: 'center',
            marginBottom: '8px'
          }}>
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((wd, i) => (
              <div key={wd} style={{
                fontSize: '0.75rem',
                fontWeight: '900',
                padding: '4px',
                color: i === 0 ? '#ef4444' : 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.05em'
              }}>
                {wd}
              </div>
            ))}
          </div>

          {/* Days Grid */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(7, minmax(105px, 1fr))',
            gap: '6px'
          }}>
            {/* Blank cells for start offset */}
            {Array.from({ length: firstDayOfMonthOffset }).map((_, i) => (
              <div key={`blank-${i}`} style={{ minHeight: '68px', opacity: 0.15 }} />
            ))}

            {/* Days of Month */}
            {dailyBreakdown.map((dayInfo) => {
              const d = dayInfo.day;
              const hasMilk = dayInfo.hasMilk;
              const isSunday = new Date(yearNum, monthNum - 1, d).getDay() === 0;

              return (
                <div
                  key={d}
                  onClick={() => handleOpenDayEditModal(d)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleOpenDayEditModal(d); }}
                  title={hasMilk
                    ? `Day ${d}: Milk Taken (₹${dayInfo.dayTotal.toFixed(2)}). Click to customize products/quantities.`
                    : `Day ${d}: No Milk Required. Click to set products & delivery.`
                  }
                  style={{
                    minHeight: '74px',
                    padding: '6px 8px',
                    borderRadius: '8px',
                    border: hasMilk
                      ? '1.5px solid #10b981'
                      : '1px dashed var(--border-color)',
                    background: hasMilk
                      ? 'rgba(16, 185, 129, 0.08)'
                      : 'var(--bg-card)',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    alignItems: 'stretch',
                    textAlign: 'left',
                    transition: 'all 0.15s ease',
                    boxShadow: hasMilk ? '0 1px 3px rgba(16, 185, 129, 0.15)' : 'none'
                  }}
                >
                  {/* Top row: Day number + quick toggle badge */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                    <span style={{
                      fontSize: '0.85rem',
                      fontWeight: '900',
                      color: isSunday ? '#ef4444' : (hasMilk ? '#059669' : 'var(--text-muted)')
                    }}>
                      {d}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleCalendarDay(d);
                      }}
                      title={hasMilk ? 'Click to mark OFF (No Milk)' : 'Click to turn ON milk'}
                      style={{
                        fontSize: '0.64rem',
                        fontWeight: '800',
                        padding: '1px 5px',
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        background: hasMilk ? '#10b981' : '#f1f5f9',
                        color: hasMilk ? '#ffffff' : '#64748b'
                      }}
                    >
                      {hasMilk ? '🥛 MILK' : '🚫 OFF'}
                    </button>
                  </div>

                  {/* Middle: Milk info or No Milk Required */}
                  <div style={{ margin: '3px 0', fontSize: '0.7rem', lineHeight: '1.25' }}>
                    {hasMilk ? (
                      <div>
                        <div style={{ fontWeight: '700', color: '#047857', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>{dayInfo.totalLitres > 0 ? `${dayInfo.totalLitres}L Milk` : 'Milk Taken'}</span>
                          <span style={{ fontSize: '0.62rem', color: '#0284c7', display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                            <Edit3 size={10} /> Edit
                          </span>
                        </div>
                        <div style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>
                          {isBulkHotel ? '₹0 Del' : (dayInfo.deliveryCharge > 0 ? `Del: ₹${dayInfo.deliveryCharge}` : 'Del: ₹0')}
                        </div>
                      </div>
                    ) : (
                      <div style={{ color: '#94a3b8', fontStyle: 'italic', fontSize: '0.68rem', fontWeight: '600' }}>
                        No milk required
                      </div>
                    )}
                  </div>

                  {/* Bottom: Cost */}
                  <div style={{ fontSize: '0.72rem', fontWeight: '800', textAlign: 'right', color: hasMilk ? '#0054a6' : 'var(--text-muted)' }}>
                    {hasMilk ? `₹${dayInfo.dayTotal.toFixed(0)}` : '₹0'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Legend */}
        <div style={{ display: 'flex', gap: '16px', alignItems: 'center', marginTop: '10px', fontSize: '0.74rem', color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: 'rgba(16, 185, 129, 0.2)', border: '1.5px solid #10b981' }}></span>
            <span><strong>Milk Taken</strong> (Included in advance bill calculation)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: 'var(--bg-card)', border: '1px dashed var(--border-color)' }}></span>
            <span><strong>No Milk Required</strong> (₹0 billed — excluded from advance bill)</span>
          </div>
          <div style={{ marginLeft: 'auto', fontStyle: 'italic', fontSize: '0.72rem' }}>
            💡 Click any day card to edit products and quantities. Click 🥛 MILK / 🚫 OFF to quickly toggle.
          </div>
        </div>
      </div>

      {/* ACTION BAR: Print & Share */}
      <div className="bill-gen-actions-bar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
        <h2 style={{ fontSize: '1rem', fontWeight: '800', margin: 0, color: 'var(--text-primary)' }}>
          Invoice Preview — {invoiceNumber}
        </h2>
        <div className="btn-group" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => handleSaveBillAndSchedule(false)}
            className="btn btn-sm"
            disabled={savingSchedule || !selectedCustomer}
            style={{
              background: '#059669',
              color: '#ffffff',
              borderColor: '#047857',
              fontWeight: '800',
              padding: '8px 14px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}
            title="Save monthly advance bill and update delivery calendar"
          >
            <Check size={16} /> {savingSchedule ? 'Saving Schedule...' : 'Save Bill & Delivery Schedule'}
          </button>
          <button
            type="button"
            onClick={handleCopyInvoicePicture}
            className="btn btn-outline btn-sm"
            disabled={capturing || !selectedCustomer}
            style={{ fontWeight: '700', padding: '8px 12px' }}
            title="Copy invoice picture to clipboard to paste directly in WhatsApp (Ctrl + V)"
          >
            <Copy size={15} /> Copy Picture
          </button>
          <button
            onClick={handleDownloadImage}
            className="btn btn-outline btn-sm"
            disabled={capturing || !selectedCustomer}
            style={{ fontWeight: '700', padding: '8px 12px' }}
            title="Download Invoice as PNG Picture"
          >
            <Download size={15} /> {capturing ? 'Processing...' : 'Download Picture'}
          </button>
          <button
            onClick={handleDownloadPdf}
            className="btn btn-sm"
            disabled={capturing || !selectedCustomer}
            style={{ background: '#dc2626', color: 'white', borderColor: '#b91c1c', fontWeight: '800', padding: '8px 12px' }}
            title="Download Invoice directly as PDF file in 1 click"
          >
            <FileText size={15} /> {capturing ? 'Saving PDF...' : 'Download PDF'}
          </button>
          {isWhatsAppAllowedForCustomer(selectedCustomer) && (
            <button
              onClick={handleShareWhatsApp}
              className="btn btn-sm"
              style={{ background: '#25D366', color: 'white', borderColor: '#22c55e', fontWeight: '800', padding: '8px 12px' }}
              disabled={!selectedCustomer}
              title="Send invoice details and link directly to customer WhatsApp"
            >
              <MessageCircle size={15} /> Send on WhatsApp
            </button>
          )}
          <button onClick={handlePrint} className="btn btn-primary btn-sm btn-print-action" style={{ fontWeight: '800', padding: '8px 12px' }} disabled={!selectedCustomer}>
            <Printer size={15} /> Print Bill (1 Sheet)
          </button>
        </div>
      </div>

      {/* EXACT IDENTICAL INVOICE SHEET (Matches BillInvoiceModal) */}
      <div className="invoice-preview-wrapper" style={{ width: '100%', marginBottom: '24px' }}>
        <div id="printable-invoice-content" className="invoice-sheet" style={{
          width: '100%',
          maxWidth: '850px',
          background: 'white',
          border: '1px solid #cbd5e1',
          borderRadius: 'var(--radius-md)',
          padding: '24px 28px',
          color: '#1e293b',
          fontSize: '0.813rem',
          lineHeight: '1.4',
          boxShadow: '0 4px 12px rgba(0,0,0,0.05)',
          margin: '0 auto',
          boxSizing: 'border-box'
        }}>
          {/* Top Heading */}
          <div style={{ textAlign: 'center', marginBottom: '12px', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
            <span style={{ fontSize: '1.15rem', fontWeight: '800', letterSpacing: '0.12em', color: '#0054a6', textTransform: 'uppercase' }}>
              INVOICE
            </span>
          </div>

          {/* Business Header & Invoice Meta */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: '12px', borderBottom: '2px solid #0054a6', marginBottom: '14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '1 1 auto', minWidth: 0, paddingRight: '16px' }}>
              {(businessProfile.invoice_logo || businessProfile.business_logo) ? (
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
                    src={businessProfile.invoice_logo || businessProfile.business_logo}
                    alt="Business Logo"
                    crossOrigin="anonymous"
                    style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                  />
                </div>
              ) : null}
              <div>
                <h1 style={{ fontSize: '1.25rem', fontWeight: '900', color: '#0054a6', margin: 0, textTransform: 'uppercase' }}>
                  {businessProfile.invoice_business_name || businessProfile.business_name || 'NANDINI MILK PARLOUR'}
                </h1>
                <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '3px' }}>
                  {businessProfile.address && `${businessProfile.address}, `}{businessProfile.state || 'Karnataka'} {businessProfile.pincode && `- ${businessProfile.pincode}`}
                </div>
                <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                  {businessProfile.phone && `Phone: ${businessProfile.phone}`} {businessProfile.email && ` | Email: ${businessProfile.email}`}
                </div>
              </div>
            </div>

            <div style={{ textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}>
              <div style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a' }}>
                Invoice No: <span style={{ color: '#0054a6' }}>{invoiceNumber}</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '2px' }}>
                Date: <strong>{currentDateStr}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Time: <strong>{currentTimeStr}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Month: <strong>{selectedMonth}</strong>
              </div>
              <div style={{ marginTop: '4px' }}>
                <span
                  className={`badge ${isFullySettled ? 'badge-success' : (isPartiallySettled ? 'badge-warning' : 'badge-danger')}`}
                  style={{
                    fontSize: '0.7rem',
                    padding: '3px 8px',
                    fontWeight: '800',
                    background: isFullySettled ? '#ecfdf5' : (isPartiallySettled ? '#fffbeb' : '#fef2f2'),
                    color: isFullySettled ? '#059669' : (isPartiallySettled ? '#d97706' : '#dc2626'),
                    border: `1px solid ${isFullySettled ? '#a7f3d0' : (isPartiallySettled ? '#fde68a' : '#fecaca')}`
                  }}
                >
                  {invoiceStatus}
                </span>
              </div>
            </div>
          </div>

          {/* Customer & Delivery Information */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', padding: '10px 12px', background: '#f8fafc', borderRadius: '6px', border: '1px solid #e2e8f0', marginBottom: '14px' }}>
            <div>
              <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>BILL TO:</div>
              <div style={{ fontSize: '0.9rem', fontWeight: '800', color: '#0f172a', marginTop: '2px' }}>{selectedCustomer?.name || 'Customer'}</div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>Contact: {selectedCustomer?.phone || 'N/A'}</div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>Address: {selectedCustomer?.address || 'N/A'}</div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>DELIVERY DETAILS:</div>
              <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '2px' }}>
                Route: <strong>{selectedCustomer?.route || '3rd cross'}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Category: <strong>{selectedCustomer?.customer_category === 'BULK_HOTEL' ? 'Bulk / Commercial' : 'Household'}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Plan: <strong>{isAddonMode ? 'Prepaid (Add-on Advance)' : 'Prepaid (Advance)'}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Schedule: <strong style={{ color: '#0054a6' }}>{scheduledMilkDaysCount} Scheduled Days</strong>
              </div>
            </div>
          </div>

          {/* Product Item Table */}
          <div className="invoice-table-wrapper" style={{ marginBottom: '14px', width: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', minWidth: '540px' }}>
              <thead>
                <tr style={{ background: '#f1f5f9', borderTop: '1px solid #cbd5e1', borderBottom: '2px solid #cbd5e1' }}>
                  <th style={{ padding: '6px 8px', textAlign: 'center', width: '36px' }}>#</th>
                  <th style={{ padding: '6px 8px', textAlign: 'left' }}>ITEM NAME</th>
                  <th style={{ padding: '6px 8px', textAlign: 'center', width: '80px' }}>QUANTITY</th>
                  <th style={{ padding: '6px 8px', textAlign: 'center', width: '75px' }}>UNIT</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right', width: '85px' }}>MRP (₹)</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right', width: '85px' }}>PRICE (₹)</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right', width: '100px' }}>AMOUNT (₹)</th>
                </tr>
              </thead>
              <tbody>
                {calculatedItems.map((item, idx) => {
                  return (
                    <tr key={idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                      <td style={{ padding: '6px 8px', textAlign: 'center', color: '#64748b' }}>{idx + 1}</td>
                      <td style={{ padding: '6px 8px', fontWeight: '600' }}>
                        {item.productName}
                        <span style={{ fontSize: '0.72rem', color: '#64748b', marginLeft: '6px', fontWeight: 'normal' }}>
                          {item.isCustomDaily
                            ? `(${item.itemDays} scheduled days, ${item.totalQty} total pkts)`
                            : `(${item.itemDays} days @ ${item.quantity}/day)`}
                        </span>
                      </td>
                      <td style={{ padding: '6px 8px', textAlign: 'center', fontWeight: '700' }}>{item.totalQty}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'center', color: '#64748b' }}>{item.variantLabel}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>{(Number(item.unitPrice) || 0).toFixed(2)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: '600' }}>{(Number(item.unitPrice) || 0).toFixed(2)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: '700' }}>{(Number(item.milkSubtotal) || 0).toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Schedule Note on Invoice if customer has off-days */}
          {noMilkDaysCount > 0 && (
            <div style={{
              marginTop: '-4px',
              marginBottom: '12px',
              padding: '6px 10px',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '4px',
              fontSize: '0.74rem',
              color: '#475569'
            }}>
              🗓️ <strong>Delivery Schedule:</strong> Milk scheduled on <strong>{scheduledMilkDaysCount} days</strong>. Remaining <strong>{noMilkDaysCount} days: No milk required (₹0)</strong>.
            </div>
          )}

          {/* Previous Month Extra Products Breakdown (if any) */}
          <PreviousMonthExtrasBox extrasData={previousMonthExtras} previousDue={customerPending} />

          {/* Bill Summary Breakdown Card */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '14px' }}>
            <div style={{ width: '310px', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '12px 14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '4px' }}>
                <span style={{ color: '#64748b' }}>{calculatedItems.some(it => (it.category || '').toLowerCase() !== 'milk') ? 'Sub Total (Products):' : 'Sub Total (Milk):'}</span>
                <span style={{ fontWeight: '600' }}>₹{totalMilkSubtotal.toFixed(2)}</span>
              </div>

              {totalDeliveryCharges > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '4px', color: '#0369a1' }}>
                  <span>Delivery Charges:</span>
                  <span style={{ fontWeight: '600' }}>₹{totalDeliveryCharges.toFixed(2)}</span>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '3px' }}>
                <span style={{ color: '#64748b' }}>Round Off:</span>
                <span style={{ fontWeight: '600' }}>₹0.00</span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', fontWeight: '800', borderTop: '1px solid #cbd5e1', paddingTop: '4px', marginBottom: '4px', color: '#0f172a' }}>
                <span>This Month Bill:</span>
                <span>₹{grossTotalBill.toFixed(2)}</span>
              </div>

              {advanceAdjusted > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#16a34a', marginBottom: '3px' }}>
                  <span>Deducted from Advance:</span>
                  <span style={{ fontWeight: '700' }}>- ₹{advanceAdjusted.toFixed(2)}</span>
                </div>
              )}

              {customerPending > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#dc2626', marginBottom: '3px', fontWeight: '600' }}>
                  <span>Previous Pending Due:</span>
                  <span style={{ fontWeight: '700' }}>+ ₹{customerPending.toFixed(2)}</span>
                </div>
              )}

              {existingPaidAmount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#16a34a', marginBottom: '3px', fontWeight: '600' }}>
                  <span>Amount Already Paid:</span>
                  <span style={{ fontWeight: '700' }}>- ₹{existingPaidAmount.toFixed(2)}</span>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: totalAmountToPay > 0 ? '#0054a6' : '#15803d', borderTop: '1px solid #cbd5e1', paddingTop: '4px', marginTop: '3px', fontWeight: '900' }}>
                <span>Total Amount to Pay:</span>
                <span>₹{totalAmountToPay.toFixed(2)}</span>
              </div>

              {remainingAdvance > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontWeight: '800', borderTop: '1px solid #e2e8f0', paddingTop: '4px', marginTop: '3px', color: '#15803d' }}>
                  <span>Remaining Advance Balance:</span>
                  <span>₹{remainingAdvance.toFixed(2)}</span>
                </div>
              )}
            </div>
          </div>

          {/* Advance Deduction Banner if applicable */}
          {advanceAdjusted > 0 && (
            <div style={{ marginBottom: '14px', padding: '10px 14px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '6px', fontSize: '0.78rem', color: '#065f46', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <span><strong>Advance Settled:</strong> ₹{advanceAdjusted.toFixed(2)} for monthly milk has been deducted from advance deposit.</span>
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
                Gpay / PhonePe / Paytm: <strong style={{ color: '#0054a6' }}>{businessProfile.upi_phone || '7022754524'}</strong>
              </div>
              {businessProfile.upi_id && (
                <div style={{ fontSize: '0.78rem', marginTop: '2px' }}>
                  UPI ID: <strong style={{ color: '#0054a6' }}>{businessProfile.upi_id}</strong>
                </div>
              )}
              {businessProfile.upi_qr && (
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
                      src={businessProfile.upi_qr}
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
              {!businessProfile.upi_qr && (
                <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '3px' }}>
                  Accepted: UPI • Cash • Bank Transfer
                </div>
              )}
            </div>

            {/* Right: Authorized Signature */}
            <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center' }}>
              {businessProfile.signature ? (
                <div style={{ height: '44px', marginBottom: '2px', display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
                  <img
                    src={businessProfile.signature}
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
                <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{businessProfile.invoice_business_name || businessProfile.business_name || 'Nandini Milk Parlour'}</div>
              </div>
            </div>
          </div>

          {/* Bottom Customer-Friendly Quote */}
          <div style={{ textAlign: 'center', borderTop: '1px solid #e2e8f0', paddingTop: '10px' }}>
            <p style={{ margin: 0, fontSize: '0.75rem', color: '#64748b', fontStyle: 'italic' }}>
              "Thank you for choosing Nandini Milk Parlour — Freshness delivered with care."
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
