import React, { useState, useEffect, useMemo } from 'react';
import { api } from '../../api/client';
import { getLocalDateString } from '../../utils/dateUtils';
import { useBackHandler } from '../../utils/backNavigation';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Minus,
  Save,
  CheckCircle2,
  Search,
  ArrowLeft,
  Edit3,
  ChevronRight as ChevronRightIcon,
  X
} from 'lucide-react';

const formatINR = (val) => {
  const num = Number(val || 0);
  if (num < 0) {
    return `-₹${Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const formatUnits = (val) => {
  const num = Number(val || 0);
  return num % 1 === 0 ? num.toString() : num.toFixed(1);
};

const MONTH_NAMES_SHORT = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'
];

const WEEKDAY_NAMES = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
];

export default function DailyIndentPage() {
  const todayStr = getLocalDateString();
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [activeMonthStr, setActiveMonthStr] = useState(todayStr.substring(0, 7)); // 'YYYY-MM'

  // View Navigation: 'CALENDAR' | 'DETAILS' | 'EDIT'
  const [viewMode, setViewMode] = useState('CALENDAR');
  useBackHandler(viewMode !== 'CALENDAR', () => setViewMode('CALENDAR'));
  useBackHandler(viewMode === 'EDIT', () => setViewMode('DETAILS'));

  // Currently selected route & shift
  const [selectedRoute, setSelectedRoute] = useState(null); // { id, name, incharge_name }
  const [selectedShift, setSelectedShift] = useState('AM'); // 'AM' | 'PM'

  // Data states
  const [calendarData, setCalendarData] = useState(null);
  const [dailySummary, setDailySummary] = useState(null);
  const [activeRoutes, setActiveRoutes] = useState([]);
  const [, setCurrentIndent] = useState(null);
  const [indentItems, setIndentItems] = useState([]);

  // Search & Filter states across views
  const [routeSearchQuery, setRouteSearchQuery] = useState('');
  const [detailsSearchQuery, setDetailsSearchQuery] = useState('');
  const [detailsCategoryFilter, setDetailsCategoryFilter] = useState('ALL');
  const [profitViewTab, setProfitViewTab] = useState('DAY'); // 'DAY' | 'MONTH'
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [supplierName, setSupplierName] = useState('KMF / Nandini Mother Dairy');
  const [notes, setNotes] = useState('');

  // Loading & notification
  const [, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 4000);
  };

  // Month navigation: < NOV 2026 >
  const changeMonth = (delta) => {
    const [year, month] = activeMonthStr.split('-').map(Number);
    const d = new Date(Date.UTC(year, month - 1 + delta, 1));
    const nextY = d.getUTCFullYear();
    const nextM = String(d.getUTCMonth() + 1).padStart(2, '0');
    const newMonthStr = `${nextY}-${nextM}`;
    setActiveMonthStr(newMonthStr);

    if (!selectedDate.startsWith(newMonthStr)) {
      setSelectedDate(`${newMonthStr}-01`);
    }
  };

  // Fetch Calendar and Daily Summary
  const fetchCalendar = async (month = activeMonthStr) => {
    try {
      const res = await api.get(`/indents/calendar?month=${month}`);
      if (res) {
        setCalendarData(res);
        if (res.activeRoutes && res.activeRoutes.length > 0) {
          setActiveRoutes(res.activeRoutes);
          if (!selectedRoute) {
            setSelectedRoute(res.activeRoutes[0]);
          }
        }
      }
    } catch (err) {
      console.error('Error fetching calendar:', err);
    }
  };

  const fetchDailySummary = async (date = selectedDate) => {
    try {
      const res = await api.get(`/indents/daily-summary?date=${date}`);
      if (res) {
        setDailySummary(res);
      }
    } catch (err) {
      console.error('Error fetching daily summary:', err);
    }
  };

  useEffect(() => {
    setLoading(true);
    Promise.all([fetchCalendar(activeMonthStr), fetchDailySummary(selectedDate)]).finally(() => {
      setLoading(false);
    });
  }, [activeMonthStr, selectedDate]);

  // Resolve configured route for the selected shift (e.g. AM -> 151, PM -> 144)
  const resolveRouteForShift = (targetShift, fallbackRoute = selectedRoute) => {
    const normShift = (targetShift || 'AM').toUpperCase() === 'PM' ? 'PM' : 'AM';
    const routesPool = activeRoutes.length > 0 ? activeRoutes : (calendarData?.activeRoutes || []);
    const shiftRoute = routesPool.find((r) => (r.shift || '').toUpperCase() === normShift);
    return shiftRoute || fallbackRoute || null;
  };

  // Open Route & Shift Details
  const handleOpenRouteIndent = async (route, shift, mode = 'DETAILS') => {
    const targetRoute = resolveRouteForShift(shift, route);
    if (!targetRoute) return;
    setSelectedRoute(targetRoute);
    setSelectedShift(shift);
    setLoading(true);

    try {
      const res = await api.get(`/indents?date=${selectedDate}&route_id=${targetRoute.id}&shift=${shift}`);
      if (res) {
        setCurrentIndent(res.indent || {});
        if (res.indent?.route_id) {
          setSelectedRoute((prev) => ({
            ...(prev || {}),
            id: res.indent.route_id,
            name: res.indent.route_name || prev?.name || String(res.indent.route_id)
          }));
        }
        setInvoiceNo(res.indent?.invoice_no || '');
        setSupplierName(res.indent?.supplier_name || 'KMF / Nandini Mother Dairy');
        setNotes(res.indent?.notes || '');

        const rawItems = res.items || [];
        setIndentItems(
          rawItems.map((it, idx) => {
            const p = Number(it.purchase_price || 0);
            const s = Number(it.selling_price || 0);
            return {
              _uid: it.id ? `db_${it.id}` : `prod_${it.product_id || it.item_code || 'item'}_${idx}`,
              id: it.id || null,
              product_id: it.product_id || null,
              product_name: it.product_name || 'Milk Product',
              item_code: it.item_code || '',
              category: it.category || 'Milk',
              unit_label: it.unit_label || '500 ml',
              opening_stock: Number(it.opening_stock || 0),
              inward_qty: Number(it.inward_qty || 0),
              purchase_price: p,
              selling_price: s,
              margin_per_unit: Number((s - p).toFixed(2)),
              closing_stock: Number(it.closing_stock || 0),
              damaged_qty: Number(it.damaged_qty || 0),
              missing_qty: Number(it.missing_qty || 0),
              notes: it.notes || ''
            };
          })
        );
      }
      setViewMode(mode);
    } catch (err) {
      showToast(err.message || 'Failed to load route indent details');
    } finally {
      setLoading(false);
    }
  };

  // Quantity modification handlers for Edit mode — strictly match by unique row _uid
  const handleUpdateItemQty = (targetItem, val) => {
    setIndentItems((prev) => {
      const numVal = Math.max(0, isNaN(val) ? 0 : Number(val));
      return prev.map((item) => {
        const isMatch = item._uid ? item._uid === targetItem._uid : item === targetItem;
        return isMatch ? { ...item, inward_qty: numVal } : item;
      });
    });
  };

  const handleAdjustItemQty = (targetItem, delta) => {
    setIndentItems((prev) => {
      return prev.map((item) => {
        const isMatch = item._uid ? item._uid === targetItem._uid : item === targetItem;
        if (isMatch) {
          const cur = Number(item.inward_qty || 0);
          const nextVal = Math.max(0, cur + delta);
          return { ...item, inward_qty: nextVal };
        }
        return item;
      });
    });
  };

  // Calculated Real-Time Totals for current indent
  const currentIndentTotals = useMemo(() => {
    return indentItems.reduce(
      (acc, it) => {
        const qty = Number(it.inward_qty || 0);
        const pPrice = Number(it.purchase_price || 0);
        const sPrice = Number(it.selling_price || 0);
        const margin = sPrice - pPrice;

        const cost = qty * pPrice;
        const revenue = qty * sPrice;
        const profit = qty * margin;

        acc.totalPackets += qty;
        acc.totalCost += cost;
        acc.expectedSelling += revenue;
        acc.expectedProfit += profit;
        if (qty > 0) acc.activeItemsCount += 1;
        return acc;
      },
      { totalPackets: 0, totalCost: 0, expectedSelling: 0, expectedProfit: 0, activeItemsCount: 0 }
    );
  }, [indentItems]);

  // Categories extracted from items
  const availableCategories = useMemo(() => {
    const set = new Set();
    indentItems.forEach((it) => {
      if (it.category) set.add(it.category);
    });
    return ['ALL', ...Array.from(set)];
  }, [indentItems]);

  // Filtered items for Edit mode
  const filteredItems = useMemo(() => {
    return indentItems.filter((it) => {
      const matchCat = categoryFilter === 'ALL' || (it.category || '').toUpperCase() === categoryFilter.toUpperCase();
      const q = searchQuery.toLowerCase().trim();
      const matchSearch =
        !q ||
        (it.product_name || '').toLowerCase().includes(q) ||
        (it.item_code || '').toLowerCase().includes(q) ||
        (it.unit_label || '').toLowerCase().includes(q);
      return matchCat && matchSearch;
    });
  }, [indentItems, categoryFilter, searchQuery]);

  // Save Indent Handler
  const handleSaveIndent = async () => {
    const targetRoute = resolveRouteForShift(selectedShift, selectedRoute);
    if (!targetRoute) {
      showToast('Please select a route');
      return;
    }

    try {
      setSaving(true);
      await api.post('/indents', {
        indent_date: selectedDate,
        route_id: targetRoute.id,
        route_name: targetRoute.name,
        shift: selectedShift,
        invoice_no: invoiceNo,
        supplier_name: supplierName,
        crate_deposit_amount: 0,
        other_charges: 0,
        status: 'OPEN',
        notes,
        items: indentItems
      });

      setSelectedRoute(targetRoute);
      showToast(`Saved indent for Route ${targetRoute.name} (${selectedShift})!`);
      await Promise.all([fetchCalendar(activeMonthStr), fetchDailySummary(selectedDate)]);
      setViewMode('DETAILS');
    } catch (err) {
      showToast(err.message || 'Failed to save indent');
    } finally {
      setSaving(false);
    }
  };

  // Month Title: "NOV 2026"
  const monthNavTitle = useMemo(() => {
    const [y, m] = activeMonthStr.split('-').map(Number);
    return `${MONTH_NAMES_SHORT[m - 1]} ${y}`;
  }, [activeMonthStr]);

  // Selected Date Formatting: "Sunday", "Nov 29, 2026"
  const selectedDateDayName = useMemo(() => {
    const d = new Date(selectedDate + 'T12:00:00Z');
    return WEEKDAY_NAMES[d.getUTCDay()];
  }, [selectedDate]);

  const selectedDateFormatted = useMemo(() => {
    const d = new Date(selectedDate + 'T12:00:00Z');
    const mShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
    return `${mShort} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  }, [selectedDate]);

  // Flattened Route & Shift cards for the selected date (matching image 2)
  const routeShiftCards = useMemo(() => {
    if (!dailySummary?.routes) return [];
    const list = [];
    dailySummary.routes.forEach((r) => {
      // AM Card (if route is designated for AM or general)
      if (!r.shift || r.shift === 'AM') {
        list.push({
          route_id: r.route_id,
          route_name: r.route_name,
          incharge_name: r.incharge_name || 'SUBRAMANI',
          shift: 'AM',
          type_label: r.am?.type_label || 'AM(TRIP1_DEFAULT)',
          exists: r.am?.exists || false,
          packets: Number(r.am?.packets || 0),
          cost: Number(r.am?.cost || 0),
          profit: Number(r.am?.profit || 0)
        });
      }
      // PM Card (if route is designated for PM or general)
      if (!r.shift || r.shift === 'PM') {
        list.push({
          route_id: r.route_id,
          route_name: r.route_name,
          incharge_name: r.incharge_name || 'SUBRAMANI',
          shift: 'PM',
          type_label: r.pm?.type_label || 'PM(TRIP1_DEFAULT)',
          exists: r.pm?.exists || false,
          packets: Number(r.pm?.packets || 0),
          cost: Number(r.pm?.cost || 0),
          profit: Number(r.pm?.profit || 0)
        });
      }
    });
    return list;
  }, [dailySummary]);

  // Filtered Route Cards for View 1
  const filteredRouteCards = useMemo(() => {
    if (!routeSearchQuery.trim()) return routeShiftCards;
    const q = routeSearchQuery.toLowerCase().trim();
    return routeShiftCards.filter((card) => {
      const matchRoute = (card.route_name || '').toLowerCase().includes(q);
      const matchIncharge = (card.incharge_name || '').toLowerCase().includes(q);
      const matchShift = (card.shift || '').toLowerCase().includes(q);
      const matchType = (card.type_label || '').toLowerCase().includes(q);
      return matchRoute || matchIncharge || matchShift || matchType;
    });
  }, [routeShiftCards, routeSearchQuery]);

  // Details View (View 2) categories & filtered items
  const availableDetailsCategories = useMemo(() => {
    const set = new Set();
    indentItems.filter((it) => it.inward_qty > 0).forEach((it) => {
      if (it.category) set.add(it.category);
    });
    return ['ALL', ...Array.from(set)];
  }, [indentItems]);

  const filteredDetailsItems = useMemo(() => {
    return indentItems
      .filter((it) => it.inward_qty > 0)
      .filter((it) => {
        const matchCat = detailsCategoryFilter === 'ALL' || (it.category || '').toUpperCase() === detailsCategoryFilter.toUpperCase();
        const q = detailsSearchQuery.toLowerCase().trim();
        const matchSearch =
          !q ||
          (it.product_name || '').toLowerCase().includes(q) ||
          (it.item_code || '').toLowerCase().includes(q) ||
          (it.unit_label || '').toLowerCase().includes(q) ||
          (it.category || '').toLowerCase().includes(q);
        return matchCat && matchSearch;
      });
  }, [indentItems, detailsCategoryFilter, detailsSearchQuery]);

  return (
    <div style={{ maxWidth: '640px', margin: '0 auto', background: '#ffffff', minHeight: '100vh', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}>
      {/* Toast Notification */}
      {toastMsg && (
        <div
          style={{
            position: 'fixed',
            bottom: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            background: '#ea580c',
            color: '#ffffff',
            padding: '10px 20px',
            borderRadius: '24px',
            boxShadow: '0 8px 20px rgba(0,0,0,0.25)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '0.86rem',
            fontWeight: 700
          }}
        >
          <CheckCircle2 size={16} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* =========================================================================
          VIEW 1: CLEAN CALENDAR & ROUTE CARDS (EXACT MATCH TO REFERENCE IMAGE 2)
          ========================================================================= */}
      {viewMode === 'CALENDAR' && (
        <div>
          {/* Header Bar: "Subscriptions" in Orange */}
          <div style={{ textAlign: 'center', padding: '16px 12px 6px 12px', background: '#ffffff' }}>
            <h1 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 600, color: '#e65100' }}>
              Subscriptions
            </h1>
          </div>

          {/* Month Navigation: < NOV 2026 > */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 24px 14px 24px',
              background: '#ffffff'
            }}
          >
            <button
              type="button"
              onClick={() => changeMonth(-1)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: '6px 12px',
                cursor: 'pointer',
                color: '#475569',
                display: 'flex',
                alignItems: 'center'
              }}
              title="Previous Month"
            >
              <ChevronLeft size={24} />
            </button>

            <div style={{ textAlign: 'center' }}>
              <span style={{ fontSize: '1.2rem', fontWeight: 900, color: '#0f172a', letterSpacing: '0.04em' }}>
                {monthNavTitle}
              </span>
            </div>

            <button
              type="button"
              onClick={() => changeMonth(1)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: '6px 12px',
                cursor: 'pointer',
                color: '#475569',
                display: 'flex',
                alignItems: 'center'
              }}
              title="Next Month"
            >
              <ChevronRight size={24} />
            </button>
          </div>

          {/* Weekday Headers: M T W T F S S in Orange (Matching Reference Image) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7, 1fr)',
              textAlign: 'center',
              padding: '0 12px 6px 12px',
              borderBottom: '1px solid #f1f5f9'
            }}
          >
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((dayChar, i) => (
              <div key={i} style={{ color: '#e65100', fontWeight: 800, fontSize: '0.95rem' }}>
                {dayChar}
              </div>
            ))}
          </div>

          {/* Clean Calendar Grid */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7, 1fr)',
              textAlign: 'center',
              padding: '8px 12px 18px 12px',
              rowGap: '12px'
            }}
          >
            {/* Empty padding cells before first day (Monday-first: (day + 6) % 7) */}
            {(() => {
              if (!calendarData?.days || calendarData.days.length === 0) return null;
              const firstDayStr = calendarData.days[0].date;
              const jsDay = new Date(firstDayStr + 'T12:00:00Z').getUTCDay();
              const mondayOffset = (jsDay + 6) % 7; // Sunday (0) becomes 6
              const pads = [];
              for (let i = 0; i < mondayOffset; i++) {
                pads.push(<div key={`pad-${i}`} style={{ height: '54px' }} />);
              }
              return pads;
            })()}

            {/* Date Cells */}
            {calendarData?.days?.map((d) => {
              const isSelected = d.date === selectedDate;
              const hasData = Number(d.totalPackets || 0) > 0;

              return (
                <div
                  key={d.date}
                  onClick={() => setSelectedDate(d.date)}
                  style={{
                    height: '56px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'flex-start',
                    cursor: 'pointer',
                    userSelect: 'none'
                  }}
                >
                  {/* Top Green Number: Total Packets (Matching Reference Image) */}
                  <div
                    style={{
                      height: '16px',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: hasData ? '#15803d' : 'transparent',
                      lineHeight: '16px'
                    }}
                  >
                    {hasData ? formatUnits(d.totalPackets) : ''}
                  </div>

                  {/* Date Number: Black bold text, with Orange Circular Border if Selected */}
                  <div
                    style={{
                      width: '32px',
                      height: '32px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '1rem',
                      fontWeight: isSelected ? 800 : 500,
                      color: '#1e293b',
                      borderRadius: '50%',
                      border: isSelected ? '2px solid #ea580c' : '2px solid transparent',
                      marginTop: '2px',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {d.dayNumber}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Selected Date Orange Banner (Matching Reference Image) */}
          <div
            style={{
              background: '#f97316',
              color: '#ffffff',
              padding: '12px 18px',
              boxShadow: '0 2px 4px rgba(249, 115, 22, 0.2)'
            }}
          >
            <div style={{ fontSize: '1.15rem', fontWeight: 700, lineHeight: 1.2 }}>
              {selectedDateDayName}
            </div>
            <div style={{ fontSize: '0.85rem', opacity: 0.95, marginTop: '2px' }}>
              {selectedDateFormatted}
            </div>
          </div>

          {/* Route Cards Container (Matching Reference Image) */}
          <div style={{ padding: '14px 14px 30px 14px', background: '#f8fafc', minHeight: '320px' }}>
            {/* Search Bar for Routes & Incharge */}
            <div style={{ position: 'relative', marginBottom: '14px' }}>
              <Search
                size={16}
                color="#94a3b8"
                style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="text"
                placeholder="Search route or incharge (e.g. 151, Subramani, AM)..."
                value={routeSearchQuery}
                onChange={(e) => setRouteSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 36px 9px 36px',
                  background: '#ffffff',
                  color: '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  fontSize: '0.84rem',
                  outline: 'none',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
                }}
              />
              {routeSearchQuery && (
                <button
                  type="button"
                  onClick={() => setRouteSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: '#f1f5f9',
                    border: 'none',
                    borderRadius: '50%',
                    width: '20px',
                    height: '20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    color: '#64748b'
                  }}
                  title="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {routeShiftCards.length > 0 ? (
              filteredRouteCards.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {filteredRouteCards.map((card, idx) => (
                    <div
                      key={`${card.route_id}_${card.shift}_${idx}`}
                      onClick={() => handleOpenRouteIndent({ id: card.route_id, name: card.route_name }, card.shift, card.exists ? 'DETAILS' : 'EDIT')}
                      style={{
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '8px',
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        cursor: 'pointer',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                        transition: 'transform 0.1s ease, box-shadow 0.1s ease'
                      }}
                    >
                      {/* Card Left Details */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.88rem', color: '#64748b' }}>
                        {/* Name */}
                        <div>
                          Name: <span style={{ fontWeight: 700, color: '#1e293b' }}>{card.incharge_name}</span>
                        </div>

                        {/* Route */}
                        <div>
                          Route: <span style={{ fontWeight: 700, color: '#1e293b' }}>{card.route_name}</span>
                        </div>

                        {/* Quantity */}
                        <div>
                          Quantity{' '}
                          <span style={{ fontWeight: 700, color: card.exists ? '#15803d' : '#94a3b8' }}>
                            {card.exists ? `${formatUnits(card.packets)}.0` : '0.0 (Not entered)'}
                          </span>
                        </div>

                        {/* Bottom Line: Type and Date */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginTop: '4px', fontSize: '0.82rem' }}>
                          <span>Type: <strong style={{ color: '#475569' }}>{card.type_label}</strong></span>
                          <span>Date: <strong style={{ color: '#475569' }}>{selectedDateFormatted}</strong></span>
                        </div>
                      </div>

                      {/* Card Right: Orange Chevron > */}
                      <div>
                        <ChevronRightIcon size={24} color="#ea580c" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: '30px 20px', background: '#ffffff', borderRadius: '8px', border: '1px solid #e2e8f0', color: '#64748b', fontSize: '0.85rem' }}>
                  <div>No routes matching "<strong>{routeSearchQuery}</strong>" found.</div>
                  <button
                    type="button"
                    onClick={() => setRouteSearchQuery('')}
                    style={{
                      marginTop: '8px',
                      background: 'none',
                      border: 'none',
                      color: '#ea580c',
                      fontWeight: 700,
                      cursor: 'pointer',
                      fontSize: '0.8rem'
                    }}
                  >
                    Clear Search
                  </button>
                </div>
              )
            ) : (
              <div style={{
                textAlign: 'center',
                padding: '36px 20px',
                background: '#fff7ed',
                border: '1.5px dashed #fdba74',
                borderRadius: '12px',
                margin: '12px 0'
              }}>
                <div style={{ fontSize: '1.75rem', marginBottom: '8px' }}>📋</div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: '#9a3412', margin: '0 0 6px 0' }}>
                  No Agent Indent Routes Configured Yet
                </h3>
                <p style={{ fontSize: '0.84rem', color: '#c2410c', maxWidth: '420px', margin: '0 auto 16px auto', lineHeight: 1.4 }}>
                  Please add your official KMF Agent Indent Route (AM/PM) and Incharge Name in your Profile to start entering daily indents.
                </p>
                <a
                  href="/admin/profile"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 18px',
                    background: '#ea580c',
                    color: '#ffffff',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    textDecoration: 'none',
                    boxShadow: '0 2px 6px rgba(234, 88, 12, 0.3)'
                  }}
                >
                  Configure Agent Indent Routes in Profile →
                </a>
              </div>
            )}

            {/* Expected Shop Profit Summary (Day vs Month Overall Toggle) */}
            {(dailySummary || calendarData?.summary) && (
              <div
                style={{
                  marginTop: '20px',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: '10px',
                  padding: '16px',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#ea580c', textTransform: 'uppercase' }}>
                    {profitViewTab === 'DAY' ? 'Daily Shop Profit Summary' : `Overall Profit Summary (${monthNavTitle})`}
                  </div>

                  {/* Day vs Month Toggle Tabs */}
                  <div style={{ display: 'flex', background: '#f1f5f9', borderRadius: '6px', padding: '2px' }}>
                    <button
                      type="button"
                      onClick={() => setProfitViewTab('DAY')}
                      style={{
                        padding: '4px 10px',
                        border: 'none',
                        borderRadius: '4px',
                        background: profitViewTab === 'DAY' ? '#ffffff' : 'transparent',
                        color: profitViewTab === 'DAY' ? '#ea580c' : '#64748b',
                        fontWeight: 800,
                        fontSize: '0.74rem',
                        cursor: 'pointer',
                        boxShadow: profitViewTab === 'DAY' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                      }}
                    >
                      Selected Day
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfitViewTab('MONTH')}
                      style={{
                        padding: '4px 10px',
                        border: 'none',
                        borderRadius: '4px',
                        background: profitViewTab === 'MONTH' ? '#ffffff' : 'transparent',
                        color: profitViewTab === 'MONTH' ? '#ea580c' : '#64748b',
                        fontWeight: 800,
                        fontSize: '0.74rem',
                        cursor: 'pointer',
                        boxShadow: profitViewTab === 'MONTH' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                      }}
                    >
                      Month Overall
                    </button>
                  </div>
                </div>

                {profitViewTab === 'DAY' ? (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Total Packets</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
                          {formatUnits(dailySummary?.totalPackets || 0)} pkts
                        </div>
                      </div>

                      <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Total Indent Cost</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
                          {formatINR(dailySummary?.totalProcurementCost || 0)}
                        </div>
                      </div>

                      <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Selling Value (MRP)</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0284c7' }}>
                          {formatINR(dailySummary?.expectedSellingValue || 0)}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(34, 197, 94, 0.1)', padding: '10px 12px', borderRadius: '8px', border: '1px solid rgba(34, 197, 94, 0.3)' }}>
                        <div style={{ fontSize: '0.72rem', color: '#16a34a', fontWeight: 700 }}>Expected Shop Profit</div>
                        <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#15803d' }}>
                          {formatINR(dailySummary?.expectedGrossProfit || 0)}
                        </div>
                      </div>
                    </div>

                    <div style={{ marginTop: '10px', fontSize: '0.76rem', color: '#64748b', display: 'flex', justifyContent: 'space-between' }}>
                      <span>AM Profit: <strong style={{ color: '#d97706' }}>{formatINR(dailySummary?.amExpectedProfit || 0)}</strong></span>
                      <span>PM Profit: <strong style={{ color: '#7c3aed' }}>{formatINR(dailySummary?.pmExpectedProfit || 0)}</strong></span>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Month Total Packets</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
                          {formatUnits(calendarData?.summary?.totalPackets || 0)} pkts
                        </div>
                      </div>

                      <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Month Total Cost</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
                          {formatINR(calendarData?.summary?.totalCost || 0)}
                        </div>
                      </div>

                      <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Month MRP Selling</div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0284c7' }}>
                          {formatINR(calendarData?.summary?.sellingValue || 0)}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(34, 197, 94, 0.1)', padding: '10px 12px', borderRadius: '8px', border: '1px solid rgba(34, 197, 94, 0.3)' }}>
                        <div style={{ fontSize: '0.72rem', color: '#16a34a', fontWeight: 800 }}>Overall Month Profit</div>
                        <div style={{ fontSize: '1.25rem', fontWeight: 900, color: '#15803d' }}>
                          {formatINR(calendarData?.summary?.expectedProfit || 0)}
                        </div>
                      </div>
                    </div>

                    <div style={{ marginTop: '10px', fontSize: '0.76rem', color: '#64748b', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>Month: <strong style={{ color: '#ea580c' }}>{monthNavTitle}</strong></span>
                      <span style={{ color: '#16a34a', fontWeight: 700 }}>
                        * Aggregated across all routes & shifts for {monthNavTitle}
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          VIEW 2: ROUTE INDENT DETAILS (Prompt Section 2)
          ========================================================================= */}
      {viewMode === 'DETAILS' && selectedRoute && (
        <div style={{ padding: '16px', background: '#f8fafc', minHeight: '100vh' }}>
          {/* Header Bar */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
            <button
              type="button"
              onClick={() => setViewMode('CALENDAR')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 12px',
                background: '#ffffff',
                color: '#334155',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '0.84rem',
                cursor: 'pointer'
              }}
            >
              <ArrowLeft size={16} />
              <span>Back</span>
            </button>

            <button
              type="button"
              onClick={() => setViewMode('EDIT')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 16px',
                background: '#ea580c',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 800,
                fontSize: '0.84rem',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(234, 88, 12, 0.3)'
              }}
            >
              <Edit3 size={16} />
              <span>Edit Quantities</span>
            </button>
          </div>

          {/* Route Summary Card */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '16px',
              marginBottom: '16px',
              boxShadow: '0 2px 4px rgba(0,0,0,0.04)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 900, color: '#0f172a' }}>
                  Route {selectedRoute.name} ({selectedShift})
                </h2>
                <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px' }}>
                  Date: <strong style={{ color: '#ea580c' }}>{selectedDateFormatted}</strong> • Route #{selectedRoute.id}
                </div>
              </div>

              {/* Shift Switcher */}
              <div style={{ display: 'flex', background: '#f1f5f9', borderRadius: '8px', padding: '3px' }}>
                <button
                  type="button"
                  onClick={() => handleOpenRouteIndent(resolveRouteForShift('AM', selectedRoute), 'AM', 'DETAILS')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    background: selectedShift === 'AM' ? '#ea580c' : 'transparent',
                    color: selectedShift === 'AM' ? '#ffffff' : '#64748b',
                    fontWeight: 800,
                    fontSize: '0.78rem',
                    cursor: 'pointer'
                  }}
                >
                  AM
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenRouteIndent(resolveRouteForShift('PM', selectedRoute), 'PM', 'DETAILS')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    background: selectedShift === 'PM' ? '#ea580c' : 'transparent',
                    color: selectedShift === 'PM' ? '#ffffff' : '#64748b',
                    fontWeight: 800,
                    fontSize: '0.78rem',
                    cursor: 'pointer'
                  }}
                >
                  PM
                </button>
              </div>
            </div>

            {/* Top Cards: Total Indent Cost & Expected Shop Profit (Prompt Section 2) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '14px' }}>
              <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>
                  Total Indent Cost
                </div>
                <div style={{ fontSize: '1.25rem', fontWeight: 900, color: '#0f172a', marginTop: '2px' }}>
                  {formatINR(currentIndentTotals.totalCost)}
                </div>
                <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                  {currentIndentTotals.totalPackets} pkts indented
                </div>
              </div>

              <div style={{ background: 'rgba(34, 197, 94, 0.1)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(34, 197, 94, 0.3)' }}>
                <div style={{ fontSize: '0.72rem', color: '#16a34a', fontWeight: 800, textTransform: 'uppercase' }}>
                  Expected Shop Profit
                </div>
                <div style={{ fontSize: '1.25rem', fontWeight: 900, color: '#15803d', marginTop: '2px' }}>
                  {formatINR(currentIndentTotals.expectedProfit)}
                </div>
                <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                  Expected MRP: {formatINR(currentIndentTotals.expectedSelling)}
                </div>
              </div>
            </div>
          </div>

          {/* Product Items Table (Prompt Section 2) */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '16px',
              boxShadow: '0 2px 4px rgba(0,0,0,0.04)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#0f172a' }}>
                Product Breakdown
              </div>
              <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
                Showing {filteredDetailsItems.length} of {indentItems.filter((it) => (it.inward_qty || 0) > 0).length} products
              </span>
            </div>

            {/* Search Input for View 2 */}
            <div style={{ position: 'relative', marginBottom: '12px' }}>
              <Search
                size={16}
                color="#94a3b8"
                style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="text"
                placeholder="Search products (e.g. Toned, Curd, Special, 500ml)..."
                value={detailsSearchQuery}
                onChange={(e) => setDetailsSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 36px 9px 36px',
                  background: '#f8fafc',
                  color: '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  fontSize: '0.84rem',
                  outline: 'none'
                }}
              />
              {detailsSearchQuery && (
                <button
                  type="button"
                  onClick={() => setDetailsSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: '#e2e8f0',
                    border: 'none',
                    borderRadius: '50%',
                    width: '20px',
                    height: '20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    color: '#64748b'
                  }}
                  title="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {/* Category Pills if multiple categories exist */}
            {availableDetailsCategories.length > 2 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
                {availableDetailsCategories.map((cat) => {
                  const isActive = detailsCategoryFilter === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setDetailsCategoryFilter(cat)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        border: isActive ? '1px solid #ea580c' : '1px solid #cbd5e1',
                        background: isActive ? '#ea580c' : '#ffffff',
                        color: isActive ? '#ffffff' : '#64748b'
                      }}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>
                    <th style={{ padding: '8px 10px', fontWeight: 700 }}>Product</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'center' }}>Qty (pkts)</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>Purchase</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>MRP</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>Profit/Pkt</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>Total Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDetailsItems.map((it, idx) => (
                    <tr key={it._uid || it.product_id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '8px 10px', fontWeight: 700, color: '#1e293b' }}>
                        <div>{it.product_name}</div>
                        <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>{it.unit_label}</span>
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 800, color: '#0284c7' }}>
                        {it.inward_qty}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', color: '#64748b' }}>
                        {formatINR(it.purchase_price)}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', color: '#64748b' }}>
                        {formatINR(it.selling_price)}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#15803d' }}>
                        {formatINR(it.margin_per_unit)}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: '#0f172a' }}>
                        {formatINR(it.inward_qty * it.purchase_price)}
                      </td>
                    </tr>
                  ))}

                  {filteredDetailsItems.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#94a3b8' }}>
                        {detailsSearchQuery || detailsCategoryFilter !== 'ALL' ? (
                          <div>
                            <div>No products matching your search filter.</div>
                            <button
                              type="button"
                              onClick={() => {
                                setDetailsSearchQuery('');
                                setDetailsCategoryFilter('ALL');
                              }}
                              style={{
                                marginTop: '8px',
                                background: 'none',
                                border: 'none',
                                color: '#ea580c',
                                fontWeight: 700,
                                cursor: 'pointer',
                                fontSize: '0.8rem'
                              }}
                            >
                              Clear Search & Filters
                            </button>
                          </div>
                        ) : (
                          <div>
                            No product quantities entered yet.
                            <div style={{ marginTop: '8px' }}>
                              <button
                                type="button"
                                onClick={() => setViewMode('EDIT')}
                                style={{
                                  padding: '6px 14px',
                                  background: '#ea580c',
                                  color: '#ffffff',
                                  border: 'none',
                                  borderRadius: '6px',
                                  fontWeight: 700,
                                  cursor: 'pointer'
                                }}
                              >
                                Enter Quantities
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          VIEW 3: EDIT INDENT INTERFACE (Prompt Section 3 & 4)
          ========================================================================= */}
      {viewMode === 'EDIT' && selectedRoute && (
        <div style={{ padding: '16px', background: '#f8fafc', minHeight: '100vh' }}>
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
            <button
              type="button"
              onClick={() => setViewMode('DETAILS')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 12px',
                background: '#ffffff',
                color: '#334155',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '0.84rem',
                cursor: 'pointer'
              }}
            >
              <ArrowLeft size={16} />
              <span>Cancel</span>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={handleSaveIndent}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '9px 20px',
                background: saving ? '#94a3b8' : '#15803d',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 800,
                fontSize: '0.88rem',
                cursor: saving ? 'not-allowed' : 'pointer',
                boxShadow: '0 2px 6px rgba(21, 128, 61, 0.3)'
              }}
            >
              <Save size={16} />
              <span>{saving ? 'Saving...' : 'Submit & Save Indent'}</span>
            </button>
          </div>

          {/* Dynamic Top Live Summary Banner */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #ea580c',
              borderRadius: '12px',
              padding: '14px 16px',
              marginBottom: '14px',
              boxShadow: '0 2px 6px rgba(234, 88, 12, 0.08)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <div style={{ fontSize: '0.92rem', fontWeight: 900, color: '#0f172a' }}>
                Route {selectedRoute.name} ({selectedShift}) — {selectedDateFormatted}
              </div>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) {
                    setSelectedDate(e.target.value);
                    if (!e.target.value.startsWith(activeMonthStr)) {
                      setActiveMonthStr(e.target.value.substring(0, 7));
                    }
                  }
                }}
                style={{
                  background: '#f8fafc',
                  color: '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  padding: '4px 8px',
                  fontSize: '0.78rem',
                  fontWeight: 700
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div style={{ background: '#f8fafc', padding: '8px 10px', borderRadius: '6px' }}>
                <div style={{ fontSize: '0.7rem', color: '#64748b' }}>Live Total Cost</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#0f172a' }}>
                  {formatINR(currentIndentTotals.totalCost)}
                </div>
                <div style={{ fontSize: '0.68rem', color: '#64748b' }}>
                  {currentIndentTotals.totalPackets} pkts total
                </div>
              </div>

              <div style={{ background: 'rgba(34, 197, 94, 0.08)', padding: '8px 10px', borderRadius: '6px', border: '1px solid rgba(34, 197, 94, 0.25)' }}>
                <div style={{ fontSize: '0.7rem', color: '#16a34a', fontWeight: 700 }}>Live Expected Profit</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#15803d' }}>
                  {formatINR(currentIndentTotals.expectedProfit)}
                </div>
                <div style={{ fontSize: '0.68rem', color: '#64748b' }}>
                  MRP: {formatINR(currentIndentTotals.expectedSelling)}
                </div>
              </div>
            </div>
          </div>

          {/* Search & Category Filter Controls */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '12px 14px',
              marginBottom: '14px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px'
            }}
          >
            {/* Search Input */}
            <div style={{ position: 'relative' }}>
              <Search size={16} color="#94a3b8" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                type="text"
                placeholder="Search products (Toned, Curd, Shubham, 500ml)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 36px 9px 36px',
                  background: '#f8fafc',
                  color: '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  fontSize: '0.84rem',
                  outline: 'none'
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: '#e2e8f0',
                    border: 'none',
                    borderRadius: '50%',
                    width: '20px',
                    height: '20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    color: '#64748b'
                  }}
                  title="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
              {/* Category Pills */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {availableCategories.map((cat) => {
                  const isActive = categoryFilter === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        border: isActive ? '1px solid #ea580c' : '1px solid #cbd5e1',
                        background: isActive ? '#ea580c' : '#ffffff',
                        color: isActive ? '#ffffff' : '#64748b'
                      }}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              <span style={{ fontSize: '0.74rem', color: '#64748b' }}>
                Showing {filteredItems.length} of {indentItems.length} products
              </span>
            </div>
          </div>

          {/* Product Items Table with Steppers & Direct Input */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '14px',
              boxShadow: '0 2px 4px rgba(0,0,0,0.04)'
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>
                    <th style={{ padding: '8px 10px', fontWeight: 700 }}>Product</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'center', minWidth: '150px' }}>Quantity</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>Cost</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>Profit/Pkt</th>
                    <th style={{ padding: '8px 10px', fontWeight: 700, textAlign: 'right' }}>Total Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((it, idx) => {
                    const hasQty = (it.inward_qty || 0) > 0;
                    const cost = (it.inward_qty || 0) * (it.purchase_price || 0);

                    return (
                      <tr
                        key={it._uid || it.product_id || idx}
                        style={{
                          borderBottom: '1px solid #f1f5f9',
                          background: hasQty ? 'rgba(234, 88, 12, 0.04)' : 'transparent'
                        }}
                      >
                        {/* Product Name */}
                        <td style={{ padding: '8px 10px', fontWeight: 700, color: '#1e293b' }}>
                          <div>{it.product_name}</div>
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                            {it.item_code} {it.unit_label && `• ${it.unit_label}`}
                          </span>
                        </td>

                        {/* Stepper Quantity Controls */}
                        <td style={{ padding: '6px 10px', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                            <button
                              type="button"
                              onClick={() => handleAdjustItemQty(it, -1)}
                              disabled={it.inward_qty <= 0}
                              style={{
                                width: '26px',
                                height: '26px',
                                background: '#f1f5f9',
                                color: it.inward_qty > 0 ? '#0f172a' : '#cbd5e1',
                                border: '1px solid #cbd5e1',
                                borderRadius: '4px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: it.inward_qty > 0 ? 'pointer' : 'not-allowed',
                                fontWeight: 900
                              }}
                            >
                              <Minus size={12} />
                            </button>

                            <input
                              type="number"
                              min="0"
                              value={it.inward_qty === 0 ? '' : it.inward_qty}
                              placeholder="0"
                              onChange={(e) => handleUpdateItemQty(it, e.target.value)}
                              style={{
                                width: '50px',
                                padding: '4px',
                                textAlign: 'center',
                                background: '#ffffff',
                                color: hasQty ? '#ea580c' : '#0f172a',
                                border: hasQty ? '1.5px solid #ea580c' : '1px solid #cbd5e1',
                                borderRadius: '4px',
                                fontWeight: 800,
                                fontSize: '0.86rem'
                              }}
                            />

                            <button
                              type="button"
                              onClick={() => handleAdjustItemQty(it, 1)}
                              style={{
                                width: '26px',
                                height: '26px',
                                background: '#f1f5f9',
                                color: '#0f172a',
                                border: '1px solid #cbd5e1',
                                borderRadius: '4px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                fontWeight: 900
                              }}
                            >
                              <Plus size={12} />
                            </button>

                            <button
                              type="button"
                              onClick={() => handleAdjustItemQty(it, 10)}
                              title="Add 10 packets"
                              style={{
                                padding: '3px 6px',
                                background: '#f8fafc',
                                color: '#475569',
                                border: '1px solid #cbd5e1',
                                borderRadius: '4px',
                                fontSize: '0.66rem',
                                fontWeight: 700,
                                cursor: 'pointer'
                              }}
                            >
                              10
                            </button>
                          </div>
                        </td>

                        {/* Purchase Price */}
                        <td style={{ padding: '8px 10px', textAlign: 'right', color: '#64748b' }}>
                          {formatINR(it.purchase_price)}
                        </td>

                        {/* Profit per Packet */}
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#15803d' }}>
                          {formatINR(it.margin_per_unit)}
                        </td>

                        {/* Line Total Cost */}
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: hasQty ? '#0f172a' : '#94a3b8' }}>
                          {formatINR(cost)}
                        </td>
                      </tr>
                    );
                  })}

                  {filteredItems.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ padding: '28px 16px', textAlign: 'center', color: '#94a3b8' }}>
                        <div>No products matching "<strong>{searchQuery}</strong>".</div>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setCategoryFilter('ALL');
                          }}
                          style={{
                            marginTop: '8px',
                            background: 'none',
                            border: 'none',
                            color: '#ea580c',
                            fontWeight: 700,
                            cursor: 'pointer',
                            fontSize: '0.8rem'
                          }}
                        >
                          Clear Search & Filters
                        </button>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Bottom Save Action */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '16px', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setViewMode('DETAILS')}
                style={{
                  padding: '8px 16px',
                  background: '#f1f5f9',
                  color: '#64748b',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  fontWeight: 700,
                  fontSize: '0.84rem',
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={handleSaveIndent}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 20px',
                  background: saving ? '#94a3b8' : '#15803d',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 800,
                  fontSize: '0.86rem',
                  cursor: saving ? 'not-allowed' : 'pointer'
                }}
              >
                <Save size={15} />
                <span>{saving ? 'Saving...' : 'Submit & Save Indent'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
