import React, { useState, useEffect } from 'react';
import {
  ChevronLeft, ChevronRight, Calendar as CalendarIcon, Clock, CheckCircle2,
  PauseCircle, PlayCircle, Milk, ChevronDown, ChevronUp
} from 'lucide-react';

function shiftMonthYm(ym, delta) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthTitle(ym) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, m - 1, 1);
  return dt.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

export default function PortalCalendarTab({
  t,
  todayStr,
  calendarMonth,
  calendarDays,
  historyDays,
  upcomingDays,
  earliestEffectiveDate,
  onChangeCalMonth,
  onPauseDate,
  onResumeDate
}) {
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [listMode, setListMode] = useState('upcoming'); // 'upcoming' | 'history'
  const [confirmToggle, setConfirmToggle] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [expandedListDates, setExpandedListDates] = useState({});

  const dayMap = {};
  (calendarDays || []).forEach(d => {
    dayMap[d.date] = d;
  });

  useEffect(() => {
    setConfirmToggle(false);
  }, [selectedDate]);

  // Build 7-column calendar cells for calendarMonth
  const [cy, cm] = (calendarMonth || todayStr.slice(0, 7)).split('-').map(Number);
  const firstDow = new Date(cy, cm - 1, 1).getDay(); // 0=Sun..6=Sat
  const daysInCalMonth = new Date(cy, cm, 0).getDate();
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInCalMonth; d++) {
    const dateStr = `${cy}-${String(cm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push(dateStr);
  }

  const selectedDayInfo = dayMap[selectedDate] ||
    (upcomingDays || []).find(d => d.date === selectedDate) ||
    (historyDays || []).find(d => d.date === selectedDate) ||
    null;

  const canModifySelected = Boolean(
    selectedDate &&
    earliestEffectiveDate &&
    selectedDate >= earliestEffectiveDate &&
    selectedDayInfo?.status !== 'DELIVERED'
  );

  const isSelectedPaused = Boolean(selectedDayInfo?.isPaused || selectedDayInfo?.status === 'SKIPPED');

  const handleConfirmDayAction = async () => {
    if (!selectedDate) return;
    setSubmitting(true);
    try {
      if (isSelectedPaused) {
        await onResumeDate({ resumeDate: selectedDate });
      } else {
        await onPauseDate({ startDate: selectedDate, endDate: selectedDate, reason: `Paused ${selectedDate} via Calendar` });
      }
      setConfirmToggle(false);
    } finally {
      setSubmitting(false);
    }
  };

  const toggleExpandListDay = (dateStr) => {
    setExpandedListDates(prev => ({ ...prev, [dateStr]: !prev[dateStr] }));
  };

  const activeListDays = listMode === 'upcoming'
    ? (upcomingDays && upcomingDays.length > 0 ? upcomingDays : [])
    : (historyDays && historyDays.length > 0 ? historyDays : []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* MilkBasket-Style Monthly Calendar Card */}
      <div style={{
        backgroundColor: t.cardBg,
        border: `1px solid ${t.border}`,
        borderRadius: '16px',
        padding: '16px',
        boxShadow: t.shadow
      }}>
        {/* Calendar Header with Prev / Next */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '12px'
        }}>
          <button
            type="button"
            aria-label="Previous Month"
            onClick={() => onChangeCalMonth(shiftMonthYm(calendarMonth, -1))}
            style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              border: `1px solid ${t.controlBorder}`,
              backgroundColor: t.controlBg,
              color: t.textPrimary,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer'
            }}
          >
            <ChevronLeft size={18} />
          </button>

          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1rem', fontWeight: 900, color: t.textPrimary, display: 'flex', alignItems: 'center', gap: '6px', justifyContent: 'center' }}>
              <CalendarIcon size={17} color={t.accent} />
              <span>{formatMonthTitle(calendarMonth)}</span>
            </div>
            <div style={{ fontSize: '0.72rem', color: t.textMuted }}>
              Tap any date to inspect delivery & packets
            </div>
          </div>

          <button
            type="button"
            aria-label="Next Month"
            onClick={() => onChangeCalMonth(shiftMonthYm(calendarMonth, 1))}
            style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              border: `1px solid ${t.controlBorder}`,
              backgroundColor: t.controlBg,
              color: t.textPrimary,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer'
            }}
          >
            <ChevronRight size={18} />
          </button>
        </div>

        {/* Status Legend */}
        <div style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '10px',
          justifyContent: 'center',
          marginBottom: '12px',
          fontSize: '0.7rem',
          fontWeight: 700,
          color: t.textSecondary
        }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '9px', height: '9px', borderRadius: '50%', backgroundColor: '#16a34a' }} />
            Delivered
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '9px', height: '9px', borderRadius: '50%', backgroundColor: '#0284c7' }} />
            Upcoming
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '9px', height: '9px', borderRadius: '50%', backgroundColor: '#ef4444' }} />
            Paused / Skip
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '9px', height: '9px', borderRadius: '50%', backgroundColor: '#f59e0b' }} />
            Modified
          </span>
        </div>

        {/* Day Names Header */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: '4px',
          textAlign: 'center',
          marginBottom: '6px'
        }}>
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
            <div key={day} style={{ fontSize: '0.7rem', fontWeight: 800, color: t.textMuted, padding: '2px 0' }}>
              {day}
            </div>
          ))}
        </div>

        {/* 7-Column Calendar Grid */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: '5px'
        }}>
          {cells.map((dateStr, idx) => {
            if (!dateStr) {
              return <div key={`empty-${idx}`} style={{ minHeight: '54px' }} />;
            }

            const info = dayMap[dateStr];
            const dayNum = Number(dateStr.slice(8, 10));
            const isToday = dateStr === todayStr;
            const isSelected = dateStr === selectedDate;
            const status = info?.status || 'NONE';
            const isDelivered = status === 'DELIVERED';
            const isPaused = info?.isPaused || status === 'SKIPPED';
            const isModified = info?.isModified;
            const isScheduled = status === 'SCHEDULED' || status === 'MODIFIED';
            const pktCount = Number(info?.totalItems || 0);

            let cellBg = t.subCardBg;
            let dotColor = 'transparent';
            let pillText = '';
            let pillColor = t.textMuted;

            if (isDelivered) {
              cellBg = t.successBg;
              dotColor = '#16a34a';
              pillText = `${pktCount}✓`;
              pillColor = t.successText;
            } else if (isPaused) {
              cellBg = t.skipBadgeBg;
              dotColor = '#ef4444';
              pillText = 'PAUSE';
              pillColor = t.skipBadgeText;
            } else if (isModified) {
              cellBg = t.warnBg;
              dotColor = '#f59e0b';
              pillText = `${pktCount}p`;
              pillColor = t.warnText;
            } else if (isScheduled && pktCount > 0) {
              cellBg = t.accentSoftBg;
              dotColor = '#0284c7';
              pillText = `${pktCount}p`;
              pillColor = t.accent;
            }

            return (
              <button
                key={dateStr}
                type="button"
                onClick={() => setSelectedDate(dateStr)}
                style={{
                  minHeight: '56px',
                  borderRadius: '10px',
                  border: isSelected
                    ? `2px solid ${t.accent}`
                    : (isToday ? '2px solid #16a34a' : `1px solid ${t.softBorder}`),
                  backgroundColor: cellBg,
                  padding: '5px 3px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  position: 'relative',
                  transition: 'transform 0.1s ease'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                  <span style={{
                    fontSize: '0.78rem',
                    fontWeight: isToday || isSelected ? 900 : 700,
                    color: t.textPrimary
                  }}>
                    {dayNum}
                  </span>
                  {dotColor !== 'transparent' && (
                    <span style={{ width: '5px', height: '5px', borderRadius: '50%', backgroundColor: dotColor }} />
                  )}
                </div>

                {pillText ? (
                  <span style={{
                    fontSize: '0.62rem',
                    fontWeight: 800,
                    color: pillColor,
                    lineHeight: 1.1
                  }}>
                    {pillText}
                  </span>
                ) : (
                  <span style={{ fontSize: '0.6rem', color: t.textMuted }}>—</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Date Detail Card */}
      <div style={{
        backgroundColor: t.cardBg,
        border: `1.5px solid ${t.accentSoftBorder}`,
        borderRadius: '14px',
        padding: '16px',
        boxShadow: t.shadow
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: t.accent, textTransform: 'uppercase' }}>
              Selected Day Details
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 900, color: t.textPrimary, marginTop: '2px' }}>
              {selectedDayInfo?.formattedDate || selectedDate}
            </div>
          </div>

          {selectedDayInfo && (
            <span style={{
              fontSize: '0.72rem',
              fontWeight: 800,
              padding: '4px 10px',
              borderRadius: '16px',
              backgroundColor: selectedDayInfo.status === 'DELIVERED'
                ? t.successBg
                : (isSelectedPaused ? t.skipBadgeBg : t.accentSoftBg),
              color: selectedDayInfo.status === 'DELIVERED'
                ? t.successText
                : (isSelectedPaused ? t.skipBadgeText : t.accent)
            }}>
              {selectedDayInfo.status === 'DELIVERED'
                ? (selectedDayInfo.deliveredTime ? `Delivered ${selectedDayInfo.deliveredTime}` : 'Delivered ✓')
                : (isSelectedPaused ? 'Paused / Skipped' : (selectedDayInfo.status === 'NONE' ? 'No Delivery' : 'Scheduled Delivery'))}
            </span>
          )}
        </div>

        {(!selectedDayInfo || !selectedDayInfo.items || selectedDayInfo.items.length === 0) ? (
          <div style={{ fontSize: '0.82rem', color: t.textMuted, padding: '8px 0' }}>
            No active milk items scheduled on {selectedDate}.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {selectedDayInfo.items.map((item, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '9px 12px',
                  borderRadius: '10px',
                  backgroundColor: t.subCardBg,
                  border: `1px solid ${t.softBorder}`
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Milk size={16} color={t.accent} />
                  <div>
                    <div style={{ fontSize: '0.84rem', fontWeight: 800, color: t.textPrimary }}>
                      {item.productName}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: t.textSecondary }}>
                      {item.variantLabel} • Qty: <strong>{item.quantity}</strong> × ₹{Number(item.unitPrice || 0).toFixed(2)}
                    </div>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '0.86rem', fontWeight: 800, color: t.textPrimary }}>
                    ₹{Number(item.totalAmount || (item.quantity * item.unitPrice)).toFixed(2)}
                  </div>
                  <div style={{ fontSize: '0.68rem', fontWeight: 700, color: item.status === 'SKIPPED' ? t.dangerText : t.textMuted }}>
                    {item.status}
                  </div>
                </div>
              </div>
            ))}
            {Number(selectedDayInfo.totalAmount || 0) > 0 && (
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '0.84rem',
                fontWeight: 800,
                paddingTop: '4px',
                color: t.textPrimary
              }}>
                <span>Day Total{Number(selectedDayInfo.deliveryCharge || 0) > 0 ? ` (incl. ₹${Number(selectedDayInfo.deliveryCharge).toFixed(2)} delivery)` : ''}</span>
                <span style={{ color: t.accent }}>₹{Number(selectedDayInfo.totalAmount || 0).toFixed(2)}</span>
              </div>
            )}
          </div>
        )}

        {/* Quick Pause / Resume Toggle for Eligible Future Date */}
        {canModifySelected && selectedDayInfo && selectedDayInfo.status !== 'NONE' && (
          <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: `1px solid ${t.softBorder}` }}>
            {!confirmToggle ? (
              <button
                type="button"
                onClick={() => setConfirmToggle(true)}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: '9px',
                  border: 'none',
                  backgroundColor: isSelectedPaused ? '#16a34a' : '#d97706',
                  color: '#ffffff',
                  fontSize: '0.8rem',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px'
                }}
              >
                {isSelectedPaused ? <PlayCircle size={15} /> : <PauseCircle size={15} />}
                <span>{isSelectedPaused ? `Resume Delivery on ${selectedDate}` : `Pause Delivery on ${selectedDate}`}</span>
              </button>
            ) : (
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleConfirmDayAction}
                  style={{
                    flex: 1,
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: isSelectedPaused ? '#16a34a' : '#d97706',
                    color: '#ffffff',
                    fontSize: '0.78rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {submitting ? 'Updating...' : `Confirm ${isSelectedPaused ? 'Resume' : 'Pause'} (${selectedDate})`}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setConfirmToggle(false)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: `1px solid ${t.controlBorder}`,
                    backgroundColor: t.cardBg,
                    color: t.textSecondary,
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Deliveries & History vs Upcoming Deliveries */}
      <div style={{
        backgroundColor: t.cardBg,
        border: `1px solid ${t.border}`,
        borderRadius: '14px',
        overflow: 'hidden',
        boxShadow: t.shadow
      }}>
        <div style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          borderBottom: `1px solid ${t.border}`,
          backgroundColor: t.subCardBg
        }}>
          <button
            type="button"
            onClick={() => setListMode('upcoming')}
            style={{
              padding: '12px 10px',
              border: 'none',
              borderBottom: listMode === 'upcoming' ? `3px solid ${t.accent}` : '3px solid transparent',
              backgroundColor: 'transparent',
              color: listMode === 'upcoming' ? t.accent : t.textSecondary,
              fontSize: '0.82rem',
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            Upcoming Deliveries ({(upcomingDays || []).length})
          </button>

          <button
            type="button"
            onClick={() => setListMode('history')}
            style={{
              padding: '12px 10px',
              border: 'none',
              borderBottom: listMode === 'history' ? `3px solid ${t.accent}` : '3px solid transparent',
              backgroundColor: 'transparent',
              color: listMode === 'history' ? t.accent : t.textSecondary,
              fontSize: '0.82rem',
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            Live Deliveries & History ({(historyDays || []).length})
          </button>
        </div>

        {activeListDays.length === 0 ? (
          <div style={{ padding: '24px', textAlign: 'center', fontSize: '0.84rem', color: t.textMuted }}>
            {listMode === 'upcoming'
              ? 'No upcoming scheduled deliveries found for the next 30 days.'
              : 'No delivery history found for the selected statement period.'}
          </div>
        ) : (
          <div>
            {activeListDays.map((day, idx) => {
              const isExpanded = !!expandedListDates[day.date];
              const isPaused = day.isPaused || day.status === 'SKIPPED';
              const isDelivered = day.status === 'DELIVERED';
              return (
                <div
                  key={day.date}
                  style={{
                    borderBottom: idx === activeListDays.length - 1 ? 'none' : `1px solid ${t.divider}`
                  }}
                >
                  <div
                    onClick={() => toggleExpandListDay(day.date)}
                    style={{
                      padding: '12px 16px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      cursor: 'pointer',
                      backgroundColor: day.date === todayStr ? t.todayRowBg : 'transparent'
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 800, color: t.textPrimary, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        {day.date === todayStr && (
                          <span style={{
                            fontSize: '0.65rem',
                            fontWeight: 900,
                            padding: '2px 6px',
                            borderRadius: '4px',
                            backgroundColor: '#0284c7',
                            color: '#ffffff'
                          }}>
                            TODAY
                          </span>
                        )}
                        <span>{day.formattedDate || day.date}</span>
                      </div>
                      <div style={{ fontSize: '0.73rem', color: t.textSecondary, marginTop: '2px' }}>
                        {isPaused
                          ? 'Paused / Skipped'
                          : `${day.totalItems || 0} pkts • ₹${Number(day.totalAmount || 0).toFixed(2)}`}
                        {isDelivered && day.deliveredTime ? ` • ${day.deliveredTime}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{
                        fontSize: '0.68rem',
                        fontWeight: 800,
                        padding: '3px 8px',
                        borderRadius: '12px',
                        backgroundColor: isDelivered ? t.successBg : (isPaused ? t.skipBadgeBg : t.accentSoftBg),
                        color: isDelivered ? t.successText : (isPaused ? t.skipBadgeText : t.accent)
                      }}>
                        {isDelivered ? 'DELIVERED' : (isPaused ? 'PAUSED' : (day.isModified ? 'MODIFIED' : 'SCHEDULED'))}
                      </span>
                      {isExpanded ? <ChevronUp size={16} color={t.textMuted} /> : <ChevronDown size={16} color={t.textMuted} />}
                    </div>
                  </div>

                  {isExpanded && day.items && day.items.length > 0 && (
                    <div style={{
                      backgroundColor: t.insetBg,
                      padding: '10px 16px 14px 16px',
                      borderTop: `1px solid ${t.divider}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px'
                    }}>
                      {day.items.map((item, itemIdx) => (
                        <div
                          key={itemIdx}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '8px 10px',
                            borderRadius: '8px',
                            backgroundColor: t.cardBg,
                            border: `1px solid ${t.softBorder}`,
                            fontSize: '0.8rem'
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 800, color: t.textPrimary }}>{item.productName}</div>
                            <div style={{ fontSize: '0.72rem', color: t.textSecondary }}>
                              {item.variantLabel} • Qty: {item.quantity} × ₹{Number(item.unitPrice || 0).toFixed(2)}
                            </div>
                          </div>
                          <div style={{ fontWeight: 800, color: item.status === 'SKIPPED' ? t.dangerText : t.textPrimary }}>
                            {item.status === 'SKIPPED' ? 'SKIPPED' : `₹${Number(item.totalAmount || (item.quantity * item.unitPrice)).toFixed(2)}`}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
