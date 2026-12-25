import React, { useState, useEffect } from 'react';
import {
  User, MapPin, Phone, Truck, CreditCard, Wallet, PauseCircle, PlayCircle,
  Edit3, Plus, Trash2, Calendar, Milk,
  ShieldCheck, ArrowRight, X, Sparkles, Info
} from 'lucide-react';

function addDaysLocal(dateStr, days) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function formatDisplayDate(dateStr) {
  if (!dateStr) return '—';
  const clean = String(dateStr).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return dateStr;
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatBillingLabel(billingType) {
  const b = String(billingType || 'PREPAID').toUpperCase();
  if (b === 'PREPAID') return 'Prepaid (Advance Monthly)';
  if (b === 'WEEKLY') return 'Weekly Billing';
  if (b === 'COUPON') return 'Coupon Plan';
  return 'Postpaid (Monthly Actuals)';
}

function formatScheduleLabel(freq, customDays) {
  const f = String(freq || 'DAILY').toUpperCase();
  if (f === 'DAILY') return 'Daily Morning';
  if (f === 'ALTERNATE') return 'Alternate Days';
  if (f === 'WEEKDAYS') return 'Weekdays (Mon–Fri)';
  if (f === 'WEEKENDS') return 'Weekends (Sat–Sun)';
  if (f === 'CUSTOM' && customDays) return `Custom (${customDays})`;
  return f;
}

function getRequestStatusBadge(status, t) {
  const s = String(status || 'PENDING').toUpperCase();
  if (s === 'APPLIED' || s === 'APPROVED') {
    return {
      label: s === 'APPLIED' ? 'Applied Directly' : 'Approved by Admin',
      bg: t.successBg,
      color: t.successText,
      border: t.successBorder
    };
  }
  if (s === 'REJECTED') {
    return {
      label: 'Declined by Admin',
      bg: t.errorCircleBg,
      color: t.dangerText,
      border: t.dangerBorder
    };
  }
  if (s === 'CANCELLED') {
    return {
      label: 'Cancelled',
      bg: t.controlBg,
      color: t.textMuted,
      border: t.controlBorder
    };
  }
  return {
    label: 'Pending Admin Approval',
    bg: t.warnBg,
    color: t.warnText,
    border: t.warnBorder
  };
}

export function PortalOverviewTab({
  t,
  customer,
  subscriptions,
  summary,
  portal,
  onNavigateTab,
  onQuickResume
}) {
  const activeVacations = portal?.activeVacations || [];
  const nextUpcoming = (portal?.upcomingDays || []).find(d => d.status !== 'NONE');
  const estimate = portal?.subscriptionEstimate || {};
  const lastPayment = portal?.lastPayment;
  const walletSummary = portal?.walletSummary || null;
  const walletHistory = Array.isArray(walletSummary?.history) ? walletSummary.history : [];
  const [showWalletPassbook, setShowWalletPassbook] = useState(false);
  const advanceBalance = Number(portal?.walletBalance ?? customer?.advanceBalance ?? 0);
  const pendingDue = Number(portal?.walletPendingDue ?? summary?.totalAmountToPay ?? customer?.pendingBalance ?? 0);
  const effectiveMonthly = Number(estimate?.estimatedMonthlyAmount || summary?.monthBillGross || 0);
  const dailyDeliveryCharge = Number(estimate?.dailyDeliveryCharge || 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Active Pause Alert Banner */}
      {activeVacations.length > 0 && (
        <div style={{
          backgroundColor: t.warnBg,
          border: `1.5px solid ${t.warnBorder}`,
          borderRadius: '14px',
          padding: '14px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <PauseCircle size={22} color={t.warnText} style={{ flexShrink: 0 }} />
            <div>
              <div style={{ fontSize: '0.88rem', fontWeight: 800, color: t.warnText }}>
                Milk Delivery Currently Paused
              </div>
              <div style={{ fontSize: '0.78rem', color: t.textPrimary, marginTop: '2px' }}>
                {formatDisplayDate(activeVacations[0].start_date)} to {formatDisplayDate(activeVacations[0].end_date)} • Auto-resumes {formatDisplayDate(activeVacations[0].resume_date)}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onQuickResume(activeVacations[0])}
            style={{
              padding: '8px 14px',
              borderRadius: '10px',
              backgroundColor: '#16a34a',
              color: '#ffffff',
              border: 'none',
              fontSize: '0.8rem',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <PlayCircle size={15} />
            <span>Resume Milk</span>
          </button>
        </div>
      )}

      {/* Demo Wallet / Read-Only Balance Card */}
      <div style={{
        background: t.isDark
          ? 'linear-gradient(135deg, #0c4a6e 0%, #0f172a 100%)'
          : 'linear-gradient(135deg, #0054a6 0%, #0284c7 100%)',
        borderRadius: '16px',
        padding: '18px',
        color: '#ffffff',
        boxShadow: t.shadow,
        border: '1px solid rgba(255,255,255,0.16)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div style={{
              width: '34px',
              height: '34px',
              borderRadius: '10px',
              backgroundColor: 'rgba(255,255,255,0.16)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <Wallet size={18} color="#ffffff" />
            </div>
            <div>
              <div style={{ fontSize: '0.92rem', fontWeight: 800 }}>Account Balance Overview</div>
              <div style={{ fontSize: '0.7rem', opacity: 0.85 }}>View-only balance summary • Verified by parlour</div>
            </div>
          </div>
          <span style={{
            fontSize: '0.68rem',
            fontWeight: 800,
            padding: '4px 9px',
            borderRadius: '20px',
            backgroundColor: 'rgba(255,255,255,0.16)',
            border: '1px solid rgba(255,255,255,0.28)',
            letterSpacing: '0.03em'
          }}>
            DEMO WALLET • READ ONLY
          </span>
        </div>

        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
          gap: '10px'
        }}>
          <button
            type="button"
            onClick={() => setShowWalletPassbook(true)}
            style={{
              backgroundColor: 'rgba(255,255,255,0.16)',
              borderRadius: '12px',
              padding: '12px',
              border: '1px solid rgba(255,255,255,0.28)',
              color: '#ffffff',
              textAlign: 'left',
              cursor: 'pointer',
              transition: 'transform 0.12s ease, background-color 0.12s ease'
            }}
            title="Click to see daily delivery deductions"
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
              <span style={{ fontSize: '0.72rem', opacity: 0.9, fontWeight: 700 }}>Demo Wallet (Advance)</span>
              <span style={{ fontSize: '0.64rem', fontWeight: 800, background: 'rgba(255,255,255,0.2)', padding: '2px 6px', borderRadius: '10px' }}>
                History ›
              </span>
            </div>
            <div style={{ fontSize: '1.35rem', fontWeight: 900, marginTop: '3px', color: advanceBalance > 0 ? '#86efac' : '#ffffff' }}>
              ₹{advanceBalance.toFixed(2)}
            </div>
            {walletSummary?.isLivePrepaidWallet && (walletSummary.lastMonthLeftover > 0 || walletSummary.totalPaid > 0 || walletSummary.totalConsumed > 0) ? (
              <div style={{ fontSize: '0.67rem', opacity: 0.9, marginTop: '2px' }}>
                {walletSummary.lastMonthLeftover > 0
                  ? `Prev Adv ₹${Number(walletSummary.lastMonthLeftover).toFixed(0)} + Paid ₹${Number(walletSummary.totalPaid || 0).toFixed(0)} − Deliv ₹${Number(walletSummary.totalConsumed || 0).toFixed(0)}`
                  : `Paid ₹${Number(walletSummary.totalPaid || 0).toFixed(0)} − Delivered ₹${Number(walletSummary.totalConsumed || 0).toFixed(0)}`}
              </div>
            ) : (
              <div style={{ fontSize: '0.66rem', opacity: 0.85, marginTop: '2px' }}>
                Tap to view daily deductions
              </div>
            )}
          </button>

          <div style={{
            backgroundColor: 'rgba(255,255,255,0.12)',
            borderRadius: '12px',
            padding: '12px'
          }}>
            <div style={{ fontSize: '0.72rem', opacity: 0.85, fontWeight: 600 }}>Current Pending Due</div>
            <div style={{
              fontSize: '1.35rem',
              fontWeight: 900,
              marginTop: '3px',
              color: pendingDue > 0 ? '#fde047' : '#86efac'
            }}>
              ₹{pendingDue.toFixed(2)}
            </div>
          </div>

          <div style={{
            backgroundColor: 'rgba(255,255,255,0.12)',
            borderRadius: '12px',
            padding: '12px'
          }}>
            <div style={{ fontSize: '0.72rem', opacity: 0.85, fontWeight: 600 }}>Last Recorded Payment</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, marginTop: '3px' }}>
              {lastPayment ? `₹${Number(lastPayment.amount || 0).toFixed(2)}` : 'No recent payment'}
            </div>
            {lastPayment && (
              <div style={{ fontSize: '0.68rem', opacity: 0.85, marginTop: '2px' }}>
                {formatDisplayDate(lastPayment.paymentDate)} • {lastPayment.paymentMethod}
              </div>
            )}
          </div>
        </div>

        <div style={{
          marginTop: '10px',
          fontSize: '0.7rem',
          opacity: 0.85,
          display: 'flex',
          alignItems: 'center',
          gap: '6px'
        }}>
          <ShieldCheck size={13} />
          <span>Balance display only — deposits & settlements are updated solely by Nandini Milk Parlour.</span>
        </div>
      </div>

      {/* Quick Action Bar */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gap: '10px'
      }}>
        <button
          type="button"
          onClick={() => onNavigateTab('manage')}
          style={{
            backgroundColor: t.cardBg,
            border: `1px solid ${t.border}`,
            borderRadius: '12px',
            padding: '12px 10px',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '6px',
            color: t.textPrimary,
            boxShadow: t.shadow
          }}
        >
          <PauseCircle size={20} color="#d97706" />
          <span style={{ fontSize: '0.78rem', fontWeight: 800 }}>Pause / Resume</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('manage')}
          style={{
            backgroundColor: t.cardBg,
            border: `1px solid ${t.border}`,
            borderRadius: '12px',
            padding: '12px 10px',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '6px',
            color: t.textPrimary,
            boxShadow: t.shadow
          }}
        >
          <Edit3 size={20} color={t.accent} />
          <span style={{ fontSize: '0.78rem', fontWeight: 800 }}>Change Plan</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('bills')}
          style={{
            backgroundColor: t.cardBg,
            border: `1px solid ${t.border}`,
            borderRadius: '12px',
            padding: '12px 10px',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '6px',
            color: t.textPrimary,
            boxShadow: t.shadow
          }}
        >
          <CreditCard size={20} color={t.successText} />
          <span style={{ fontSize: '0.78rem', fontWeight: 800 }}>Invoices & Pay</span>
        </button>
      </div>

      {/* Customer Information Card */}
      <div style={{
        backgroundColor: t.cardBg,
        border: `1px solid ${t.border}`,
        borderRadius: '14px',
        padding: '16px',
        boxShadow: t.shadow
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '12px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.9rem', fontWeight: 800, color: t.textPrimary }}>
            <User size={17} color={t.accent} />
            <span>Customer Information</span>
          </div>
          <span style={{
            fontSize: '0.7rem',
            fontWeight: 800,
            padding: '3px 9px',
            borderRadius: '20px',
            backgroundColor: t.accentSoftBg,
            color: t.accent,
            border: `1px solid ${t.accentSoftBorder}`
          }}>
            {formatBillingLabel(customer?.billingType)}
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
            <User size={15} color={t.textMuted} style={{ marginTop: '2px', flexShrink: 0 }} />
            <div>
              <div style={{ fontSize: '0.72rem', color: t.textMuted }}>Customer Name</div>
              <div style={{ fontSize: '0.88rem', fontWeight: 800, color: t.textPrimary }}>{customer?.name}</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
            <Phone size={15} color={t.textMuted} style={{ marginTop: '2px', flexShrink: 0 }} />
            <div>
              <div style={{ fontSize: '0.72rem', color: t.textMuted }}>Registered Mobile</div>
              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: t.textPrimary }}>{customer?.phone || '—'}</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
            <MapPin size={15} color={t.textMuted} style={{ marginTop: '2px', flexShrink: 0 }} />
            <div>
              <div style={{ fontSize: '0.72rem', color: t.textMuted }}>House / Delivery Address</div>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, color: t.textSecondary }}>
                {customer?.flatNo ? `Flat ${customer.flatNo}, ` : ''}{customer?.address || 'Registered Route Address'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
            <Truck size={15} color={t.textMuted} style={{ marginTop: '2px', flexShrink: 0 }} />
            <div>
              <div style={{ fontSize: '0.72rem', color: t.textMuted }}>Assigned Delivery Route</div>
              <div style={{ fontSize: '0.85rem', fontWeight: 700, color: t.textPrimary }}>
                {customer?.route || 'Morning Route'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Subscription Summary Card */}
      <div style={{
        backgroundColor: t.cardBg,
        border: `1px solid ${t.border}`,
        borderRadius: '14px',
        padding: '16px',
        boxShadow: t.shadow
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          marginBottom: '12px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.9rem', fontWeight: 800, color: t.textPrimary }}>
            <Milk size={17} color={t.accent} />
            <span>Subscription Summary</span>
          </div>
          <div style={{ fontSize: '0.74rem', color: t.textSecondary, fontWeight: 600 }}>
            Started: <strong>{formatDisplayDate(customer?.subscriptionStartDate)}</strong>
          </div>
        </div>

        {(!subscriptions || subscriptions.length === 0) ? (
          <div style={{
            padding: '16px',
            borderRadius: '10px',
            backgroundColor: t.subCardBg,
            color: t.textMuted,
            fontSize: '0.85rem',
            textAlign: 'center'
          }}>
            No active daily product subscriptions yet. Use <strong>Manage Plan</strong> to request a new milk subscription.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {subscriptions.map((sub) => (
              <div
                key={sub.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  backgroundColor: t.subCardBg,
                  border: `1px solid ${t.softBorder}`,
                  gap: '10px'
                }}
              >
                <div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 800, color: t.textPrimary }}>
                    {sub.productName}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: t.textSecondary, marginTop: '2px' }}>
                    {sub.variantLabel} • {formatScheduleLabel(sub.frequency, sub.customDays)}
                    {sub.startDate ? ` • From ${formatDisplayDate(sub.startDate)}` : ''}
                  </div>
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontSize: '0.92rem', fontWeight: 900, color: t.accent }}>
                    {sub.quantity} pkt/day
                  </div>
                  <div style={{ fontSize: '0.72rem', color: t.textMuted }}>
                    ₹{Number(sub.unitPrice || 0).toFixed(2)}/pkt
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <div style={{
          marginTop: '12px',
          padding: '12px',
          borderRadius: '10px',
          backgroundColor: t.insetBg,
          border: `1px solid ${t.softBorder}`,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
          gap: '10px'
        }}>
          <div>
            <div style={{ fontSize: '0.72rem', color: t.textMuted }}>Estimated Monthly Plan</div>
            <div style={{ fontSize: '1.02rem', fontWeight: 900, color: t.textPrimary }}>
              ₹{effectiveMonthly.toFixed(2)}
            </div>
          </div>
          <div>
            <div style={{ fontSize: '0.72rem', color: t.textMuted }}>Delivery Charges</div>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: t.textPrimary }}>
              {dailyDeliveryCharge > 0
                ? `₹${dailyDeliveryCharge.toFixed(2)}/day (₹${(dailyDeliveryCharge * 30).toFixed(2)}/mo)`
                : (Number(summary?.deliveryChargesTotal || 0) > 0 ? `₹${Number(summary.deliveryChargesTotal).toFixed(2)}` : 'Free / ₹0.00')}
            </div>
          </div>
        </div>
      </div>

      {/* Next / Upcoming Delivery Preview */}
      {nextUpcoming && (
        <div style={{
          backgroundColor: t.cardBg,
          border: `1px solid ${t.border}`,
          borderRadius: '14px',
          padding: '14px 16px',
          boxShadow: t.shadow,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '10px'
        }}>
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: t.accent, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Next Delivery • {nextUpcoming.formattedDate || formatDisplayDate(nextUpcoming.date)}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: t.textPrimary, marginTop: '3px' }}>
              {nextUpcoming.isPaused
                ? 'Paused / No delivery scheduled'
                : nextUpcoming.items.filter(i => i.quantity > 0).map(i => `${i.quantity}x ${i.productName}`).join(', ')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('calendar')}
            style={{
              padding: '8px 12px',
              borderRadius: '8px',
              backgroundColor: t.accentSoftBg,
              color: t.accent,
              border: `1px solid ${t.accentSoftBorder}`,
              fontSize: '0.78rem',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '5px'
            }}
          >
            <Calendar size={14} />
            <span>Open Calendar</span>
          </button>
        </div>
      )}

      {/* Demo Wallet Daily Deduction Passbook Modal */}
      {showWalletPassbook && (
        <div
          onClick={() => setShowWalletPassbook(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(2, 6, 23, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '520px',
              maxHeight: '85vh',
              backgroundColor: t.cardBg,
              color: t.textPrimary,
              border: `1px solid ${t.border}`,
              borderRadius: '16px',
              boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            <div style={{
              padding: '14px 16px',
              borderBottom: `1px solid ${t.border}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Wallet size={18} color={t.accent} />
                <div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 900 }}>Demo Wallet — Daily Passbook</div>
                  <div style={{ fontSize: '0.72rem', color: t.textSecondary }}>
                    {walletSummary?.currentMonthLabel ? `${walletSummary.currentMonthLabel} • ` : ''}Daily deductions &amp; payments
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowWalletPassbook(false)}
                style={{
                  border: `1px solid ${t.controlBorder}`,
                  backgroundColor: t.subCardBg,
                  color: t.textPrimary,
                  borderRadius: '8px',
                  width: '32px',
                  height: '32px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer'
                }}
              >
                <X size={16} />
              </button>
            </div>

            {walletSummary?.isLivePrepaidWallet && (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '8px',
                padding: '12px 16px',
                backgroundColor: t.subCardBg,
                borderBottom: `1px solid ${t.border}`
              }}>
                <div>
                  <div style={{ fontSize: '0.68rem', color: t.textSecondary, fontWeight: 600 }}>
                    Paid ({walletSummary.currentMonthLabel || 'This Month'})
                  </div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: t.successText }}>
                    +₹{Number(walletSummary.totalPaid || 0).toFixed(2)}
                  </div>
                  {Number(walletSummary.lastMonthLeftover || 0) > 0 && (
                    <div style={{ fontSize: '0.66rem', color: t.successText, fontWeight: 700, marginTop: '1px' }}>
                      +₹{Number(walletSummary.lastMonthLeftover).toFixed(2)} last mo. Adv
                    </div>
                  )}
                  {Number(walletSummary.openingCarryover || 0) < 0 && (
                    <div style={{ fontSize: '0.66rem', color: t.dangerText, fontWeight: 700, marginTop: '1px' }}>
                      −₹{Math.abs(Number(walletSummary.openingCarryover)).toFixed(2)} prev due
                    </div>
                  )}
                </div>
                <div>
                  <div style={{ fontSize: '0.68rem', color: t.textSecondary, fontWeight: 600 }}>
                    Deducted ({walletSummary.currentMonthLabel || 'This Month'})
                  </div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: t.dangerText }}>
                    −₹{Number(walletSummary.totalConsumed || 0).toFixed(2)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.68rem', color: t.textSecondary, fontWeight: 600 }}>
                    {advanceBalance > 0 ? 'Wallet Left' : (pendingDue > 0 ? 'Exhausted Due' : 'Wallet Left')}
                  </div>
                  <div style={{
                    fontSize: '0.92rem',
                    fontWeight: 900,
                    color: advanceBalance > 0 ? t.successText : (pendingDue > 0 ? t.dangerText : t.textPrimary)
                  }}>
                    ₹{(advanceBalance > 0 ? advanceBalance : pendingDue).toFixed(2)}
                  </div>
                </div>
              </div>
            )}

            <div style={{ overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {walletHistory.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '24px 12px', color: t.textSecondary, fontSize: '0.84rem' }}>
                  No daily wallet deductions or payments recorded yet.
                </div>
              ) : (
                walletHistory.map((item) => {
                  const isCredit = item.type === 'CREDIT';
                  const isSkipped = item.type === 'SKIPPED';
                  const balAfter = Number(item.balanceAfter || 0);
                  return (
                    <div
                      key={item.id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        backgroundColor: t.subCardBg,
                        border: `1px solid ${t.softBorder}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px'
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: '0.73rem', fontWeight: 800, color: t.accent }}>
                          {formatDisplayDate(item.date)}
                        </div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: t.textPrimary, marginTop: '2px', wordBreak: 'break-word' }}>
                          {item.title}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: t.textSecondary, marginTop: '1px' }}>
                          {item.subtitle}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{
                          fontSize: '0.9rem',
                          fontWeight: 900,
                          color: isCredit ? t.successText : (isSkipped ? t.textSecondary : t.dangerText)
                        }}>
                          {isCredit
                            ? `+₹${Number(item.amount || 0).toFixed(2)}`
                            : (isSkipped ? '₹0.00' : `−₹${Number(item.amount || 0).toFixed(2)}`)}
                        </div>
                        <div style={{
                          fontSize: '0.68rem',
                          fontWeight: 700,
                          marginTop: '2px',
                          color: balAfter >= 0 ? t.textSecondary : t.dangerText
                        }}>
                          {balAfter >= 0
                            ? `Wallet: ₹${balAfter.toFixed(2)}`
                            : `Due: ₹${Math.abs(balAfter).toFixed(2)}`}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function PortalManagePlanTab({
  t,
  subscriptions,
  portal,
  onPauseSubmit,
  onResumeSubmit,
  onSubscriptionChangeSubmit,
  onCancelPendingRequest
}) {
  const cutoff = portal?.cutoff || {};
  const permissions = portal?.permissions || {};
  const [defaultTomorrowDate] = useState(() => addDaysLocal(new Date().toISOString().slice(0, 10), 1));
  const earliestEffectiveDate = cutoff.earliestEffectiveDate || defaultTomorrowDate;
  const activeVacations = portal?.activeVacations || [];
  const availableProducts = portal?.availableProducts || [];
  const recentRequests = portal?.recentRequests || [];

  const [subSection, setSubSection] = useState('pause'); // 'pause' | 'resume' | 'change'

  // Pause form state
  const [pauseStart, setPauseStart] = useState(earliestEffectiveDate);
  const [pauseEnd, setPauseEnd] = useState(earliestEffectiveDate);
  const [pauseReason, setPauseReason] = useState('');
  const [pauseConfirmOpen, setPauseConfirmOpen] = useState(false);

  // Resume form state
  const [resumeDate, setResumeDate] = useState(earliestEffectiveDate);
  const [selectedVacId, setSelectedVacId] = useState(activeVacations[0]?.id || '');
  const [resumeConfirmOpen, setResumeConfirmOpen] = useState(false);

  // Change subscription state
  const [draftAction, setDraftAction] = useState(null); // { actionType, subscriptionId, productId, productName, variantLabel, oldQty, newQty, frequency, effectiveDate, estimatedDiff, beforeMonthly, afterMonthly }
  const [qtyEdits, setQtyEdits] = useState({});
  const [newProductId, setNewProductId] = useState('');
  const [newProductQty, setNewProductQty] = useState(1);
  const [newProductFreq, setNewProductFreq] = useState('ONE_DAY');
  const [changeEffectiveDate, setChangeEffectiveDate] = useState(earliestEffectiveDate);
  const [changeNote, setChangeNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setPauseStart(prev => (!prev || prev < earliestEffectiveDate ? earliestEffectiveDate : prev));
    setPauseEnd(prev => (!prev || prev < earliestEffectiveDate ? earliestEffectiveDate : prev));
    setResumeDate(prev => (!prev || prev < earliestEffectiveDate ? earliestEffectiveDate : prev));
    setChangeEffectiveDate(prev => (!prev || prev < earliestEffectiveDate ? earliestEffectiveDate : prev));
  }, [earliestEffectiveDate]);

  useEffect(() => {
    const initial = {};
    (subscriptions || []).forEach(s => {
      initial[s.id] = Number(s.quantity || 1);
    });
    setQtyEdits(initial);
  }, [subscriptions]);

  useEffect(() => {
    if (activeVacations.length > 0 && !selectedVacId) {
      setSelectedVacId(activeVacations[0].id);
    }
  }, [activeVacations, selectedVacId]);

  const currentDailyProductCost = (subscriptions || []).reduce(
    (sum, s) => sum + Number(s.quantity || 0) * Number(s.unitPrice || 0),
    0
  );
  const currentMonthlyEstimate = Number(portal?.subscriptionEstimate?.estimatedMonthlyAmount || (currentDailyProductCost * 30));

  const pauseDayCount = (() => {
    if (!pauseStart || !pauseEnd || pauseEnd < pauseStart) return 0;
    const s = new Date(`${pauseStart}T12:00:00Z`).getTime();
    const e = new Date(`${pauseEnd}T12:00:00Z`).getTime();
    return Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1;
  })();

  const autoResumeAfterPause = pauseEnd ? addDaysLocal(pauseEnd, 1) : '';

  const subscribedProductIds = new Set((subscriptions || []).map(s => Number(s.productId)));
  const isOneDayAddMode = newProductFreq === 'ONE_DAY';
  const uniqueDeliveryProducts = (() => {
    const seenKeys = new Set();
    return availableProducts.filter(p => {
      const cat = String(p.category || '').trim().toLowerCase();
      const lname = String(p.name || '').trim().toLowerCase();
      if (cat !== 'milk' && cat !== 'curd') return false;
      if (lname.includes('butter milk') || lname.includes('buttermilk') || lname.includes('lassi')) return false;
      const key = `${lname}__${String(p.variant_label || '').trim().toLowerCase()}__${Number(p.selling_price || 0).toFixed(2)}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });
  })();
  const addableProducts = isOneDayAddMode
    ? uniqueDeliveryProducts
    : uniqueDeliveryProducts.filter(p => !subscribedProductIds.has(Number(p.id)));

  const handlePrepareQtyChange = (sub, targetQty) => {
    const cleanQty = Math.max(0, Number(targetQty || 0));
    const unitPrice = Number(sub.unitPrice || 0);
    const deltaDaily = (cleanQty - Number(sub.quantity || 0)) * unitPrice;
    const afterMonthly = Math.max(0, currentMonthlyEstimate + deltaDaily * 30);

    setDraftAction({
      actionType: cleanQty === 0 ? 'REMOVE_PRODUCT' : 'CHANGE_QUANTITY',
      subscriptionId: sub.id,
      productId: sub.productId,
      productName: sub.productName,
      variantLabel: sub.variantLabel || '',
      oldQty: Number(sub.quantity || 0),
      quantity: cleanQty,
      frequency: sub.frequency || 'DAILY',
      effectiveDate: changeEffectiveDate,
      note: changeNote,
      beforeMonthly: currentMonthlyEstimate,
      afterMonthly,
      isDirect: cleanQty === 0 ? permissions.allowDirectProductChange : permissions.allowDirectQtyChange
    });
  };

  const handlePrepareAddProduct = () => {
    const prod = addableProducts.find(p => String(p.id) === String(newProductId));
    if (!prod || newProductQty < 1) return;
    const isOneDay = newProductFreq === 'ONE_DAY';
    const oneDayCost = parseFloat((Number(newProductQty) * Number(prod.selling_price || 0)).toFixed(2));
    const afterMonthly = isOneDay ? currentMonthlyEstimate : (currentMonthlyEstimate + oneDayCost * 30);
    setDraftAction({
      actionType: 'ADD_PRODUCT',
      productId: prod.id,
      productName: prod.name,
      variantLabel: prod.variant_label || '',
      oldQty: 0,
      quantity: Number(newProductQty),
      frequency: newProductFreq,
      oneDayOnly: isOneDay,
      oneDayCost,
      effectiveDate: changeEffectiveDate,
      note: changeNote,
      beforeMonthly: currentMonthlyEstimate,
      afterMonthly,
      isDirect: permissions.allowDirectProductChange
    });
  };

  const executePause = async () => {
    setSubmitting(true);
    try {
      await onPauseSubmit({
        startDate: pauseStart,
        endDate: pauseEnd,
        reason: pauseReason
      });
      setPauseConfirmOpen(false);
      setPauseReason('');
    } finally {
      setSubmitting(false);
    }
  };

  const executeResume = async () => {
    setSubmitting(true);
    try {
      await onResumeSubmit({
        resumeDate,
        vacationId: selectedVacId || undefined
      });
      setResumeConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const executeDraftSubscriptionChange = async () => {
    if (!draftAction) return;
    setSubmitting(true);
    try {
      await onSubscriptionChangeSubmit({
        actionType: draftAction.actionType,
        subscriptionId: draftAction.subscriptionId,
        productId: draftAction.productId,
        quantity: draftAction.quantity,
        frequency: draftAction.frequency,
        effectiveDate: draftAction.effectiveDate,
        note: draftAction.note || changeNote
      });
      setDraftAction(null);
      setNewProductId('');
      setNewProductQty(1);
      setChangeNote('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Cutoff Rule Notice */}
      <div style={{
        backgroundColor: t.accentSoftBg,
        border: `1px solid ${t.accentSoftBorder}`,
        borderRadius: '12px',
        padding: '12px 14px',
        display: 'flex',
        alignItems: 'flex-start',
        gap: '10px',
        fontSize: '0.8rem',
        color: t.textPrimary
      }}>
        <Info size={18} color={t.accent} style={{ flexShrink: 0, marginTop: '1px' }} />
        <div>
          <strong style={{ color: t.accent }}>Earliest Effective Date: {formatDisplayDate(earliestEffectiveDate)}</strong>
          <div style={{ color: t.textSecondary, marginTop: '2px' }}>
            Changes requested before {cutoff.cutoffHour ?? 21}:00 IST take effect from tomorrow; after {cutoff.cutoffHour ?? 21}:00 IST they apply from day-after-tomorrow. Completed deliveries & past bills are never altered.
          </div>
        </div>
      </div>

      {/* Mode Selector Pills */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gap: '8px'
      }}>
        {[
          { id: 'pause', label: 'Pause Milk', icon: PauseCircle },
          { id: 'resume', label: `Resume (${activeVacations.length})`, icon: PlayCircle },
          { id: 'change', label: 'Change Plan', icon: Edit3 }
        ].map(tab => {
          const Icon = tab.icon;
          const active = subSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubSection(tab.id)}
              style={{
                padding: '10px 8px',
                borderRadius: '12px',
                border: active ? `1.5px solid ${t.accent}` : `1px solid ${t.border}`,
                backgroundColor: active ? t.accentSoftBg : t.cardBg,
                color: active ? t.accent : t.textSecondary,
                fontSize: '0.8rem',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px'
              }}
            >
              <Icon size={16} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* PAUSE MILK PANEL */}
      {subSection === 'pause' && (
        <div style={{
          backgroundColor: t.cardBg,
          border: `1px solid ${t.border}`,
          borderRadius: '14px',
          padding: '16px',
          boxShadow: t.shadow
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: t.textPrimary }}>
              Pause Upcoming Milk Deliveries
            </div>
            <span style={{
              fontSize: '0.7rem',
              fontWeight: 800,
              padding: '3px 8px',
              borderRadius: '16px',
              backgroundColor: permissions.allowDirectPause ? t.successBg : t.warnBg,
              color: permissions.allowDirectPause ? t.successText : t.warnText
            }}>
              {permissions.allowDirectPause ? 'Instant Self-Service' : 'Sends Request to Admin'}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px', marginBottom: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: t.textSecondary, marginBottom: '4px' }}>
                Pause From Date
              </label>
              <input
                type="date"
                min={earliestEffectiveDate}
                value={pauseStart}
                onChange={(e) => {
                  const val = e.target.value;
                  setPauseStart(val);
                  if (pauseEnd < val) setPauseEnd(val);
                }}
                style={{
                  width: '100%',
                  padding: '9px 10px',
                  borderRadius: '8px',
                  border: `1px solid ${t.controlBorder}`,
                  backgroundColor: t.controlBg,
                  color: t.textPrimary,
                  fontSize: '0.88rem',
                  fontWeight: 600
                }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: t.textSecondary, marginBottom: '4px' }}>
                Pause Until Date (Inclusive)
              </label>
              <input
                type="date"
                min={pauseStart || earliestEffectiveDate}
                value={pauseEnd}
                onChange={(e) => setPauseEnd(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 10px',
                  borderRadius: '8px',
                  border: `1px solid ${t.controlBorder}`,
                  backgroundColor: t.controlBg,
                  color: t.textPrimary,
                  fontSize: '0.88rem',
                  fontWeight: 600
                }}
              />
            </div>
          </div>

          <div style={{ marginBottom: '14px' }}>
            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: t.textSecondary, marginBottom: '4px' }}>
              Reason (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g., Out of station / Traveling"
              value={pauseReason}
              onChange={(e) => setPauseReason(e.target.value)}
              style={{
                width: '100%',
                padding: '9px 10px',
                borderRadius: '8px',
                border: `1px solid ${t.controlBorder}`,
                backgroundColor: t.controlBg,
                color: t.textPrimary,
                fontSize: '0.85rem'
              }}
            />
          </div>

          {pauseDayCount > 0 && (
            <div style={{
              padding: '10px 12px',
              borderRadius: '10px',
              backgroundColor: t.subCardBg,
              border: `1px solid ${t.softBorder}`,
              fontSize: '0.8rem',
              color: t.textPrimary,
              marginBottom: '14px'
            }}>
              <div>
                Deliveries will be paused for <strong>{pauseDayCount} day{pauseDayCount > 1 ? 's' : ''}</strong> ({formatDisplayDate(pauseStart)} to {formatDisplayDate(pauseEnd)}).
              </div>
              <div style={{ color: t.successText, fontWeight: 700, marginTop: '3px' }}>
                Automatic Resume Date: {formatDisplayDate(autoResumeAfterPause)}
              </div>
            </div>
          )}

          {!pauseConfirmOpen ? (
            <button
              type="button"
              disabled={pauseDayCount <= 0 || submitting}
              onClick={() => setPauseConfirmOpen(true)}
              style={{
                width: '100%',
                padding: '11px 16px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: '#d97706',
                color: '#ffffff',
                fontSize: '0.88rem',
                fontWeight: 800,
                cursor: pauseDayCount > 0 ? 'pointer' : 'not-allowed',
                opacity: pauseDayCount > 0 ? 1 : 0.5
              }}
            >
              Review & Confirm Pause
            </button>
          ) : (
            <div style={{
              padding: '12px',
              borderRadius: '10px',
              backgroundColor: t.warnBg,
              border: `1.5px solid ${t.warnBorder}`
            }}>
              <div style={{ fontSize: '0.84rem', fontWeight: 800, color: t.warnText, marginBottom: '6px' }}>
                Confirm Milk Pause?
              </div>
              <div style={{ fontSize: '0.78rem', color: t.textPrimary, marginBottom: '10px' }}>
                Future deliveries from <strong>{formatDisplayDate(pauseStart)}</strong> to <strong>{formatDisplayDate(pauseEnd)}</strong> will be marked skipped. Past deliveries and invoices stay untouched.
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={executePause}
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: '#d97706',
                    color: '#ffffff',
                    fontWeight: 800,
                    fontSize: '0.82rem',
                    cursor: 'pointer'
                  }}
                >
                  {submitting ? 'Saving...' : 'Yes, Confirm Pause'}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setPauseConfirmOpen(false)}
                  style={{
                    padding: '9px 14px',
                    borderRadius: '8px',
                    border: `1px solid ${t.controlBorder}`,
                    backgroundColor: t.cardBg,
                    color: t.textSecondary,
                    fontWeight: 700,
                    fontSize: '0.82rem',
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* RESUME MILK PANEL */}
      {subSection === 'resume' && (
        <div style={{
          backgroundColor: t.cardBg,
          border: `1px solid ${t.border}`,
          borderRadius: '14px',
          padding: '16px',
          boxShadow: t.shadow
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: t.textPrimary }}>
              Resume Paused Subscription
            </div>
            <span style={{
              fontSize: '0.7rem',
              fontWeight: 800,
              padding: '3px 8px',
              borderRadius: '16px',
              backgroundColor: permissions.allowDirectResume ? t.successBg : t.warnBg,
              color: permissions.allowDirectResume ? t.successText : t.warnText
            }}>
              {permissions.allowDirectResume ? 'Instant Self-Service' : 'Sends Request to Admin'}
            </span>
          </div>

          {activeVacations.length === 0 ? (
            <div style={{
              padding: '18px',
              borderRadius: '10px',
              backgroundColor: t.subCardBg,
              color: t.textSecondary,
              fontSize: '0.85rem',
              textAlign: 'center'
            }}>
              Your subscription has no active pause windows right now. Future deliveries are running normally!
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '14px' }}>
                {activeVacations.map((vac) => (
                  <label
                    key={vac.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: String(selectedVacId) === String(vac.id) ? `1.5px solid ${t.accent}` : `1px solid ${t.softBorder}`,
                      backgroundColor: t.subCardBg,
                      cursor: 'pointer',
                      gap: '10px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <input
                        type="radio"
                        name="activeVac"
                        checked={String(selectedVacId) === String(vac.id)}
                        onChange={() => {
                          setSelectedVacId(vac.id);
                          const minDate = vac.start_date > earliestEffectiveDate ? vac.start_date : earliestEffectiveDate;
                          setResumeDate(minDate);
                        }}
                      />
                      <div>
                        <div style={{ fontSize: '0.85rem', fontWeight: 800, color: t.textPrimary }}>
                          Paused: {formatDisplayDate(vac.start_date)} – {formatDisplayDate(vac.end_date)}
                        </div>
                        <div style={{ fontSize: '0.74rem', color: t.textSecondary }}>
                          Scheduled auto-resume: {formatDisplayDate(vac.resume_date)}{vac.reason ? ` • ${vac.reason}` : ''}
                        </div>
                      </div>
                    </div>
                  </label>
                ))}
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: t.textSecondary, marginBottom: '4px' }}>
                  Effective Resume Date
                </label>
                <input
                  type="date"
                  min={earliestEffectiveDate}
                  value={resumeDate}
                  onChange={(e) => setResumeDate(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 10px',
                    borderRadius: '8px',
                    border: `1px solid ${t.controlBorder}`,
                    backgroundColor: t.controlBg,
                    color: t.textPrimary,
                    fontSize: '0.88rem',
                    fontWeight: 600
                  }}
                />
              </div>

              {!resumeConfirmOpen ? (
                <button
                  type="button"
                  onClick={() => setResumeConfirmOpen(true)}
                  style={{
                    width: '100%',
                    padding: '11px 16px',
                    borderRadius: '10px',
                    border: 'none',
                    backgroundColor: '#16a34a',
                    color: '#ffffff',
                    fontSize: '0.88rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  Resume Deliveries from {formatDisplayDate(resumeDate)}
                </button>
              ) : (
                <div style={{
                  padding: '12px',
                  borderRadius: '10px',
                  backgroundColor: t.successBg,
                  border: `1.5px solid ${t.successBorder}`
                }}>
                  <div style={{ fontSize: '0.84rem', fontWeight: 800, color: t.successText, marginBottom: '6px' }}>
                    Confirm Resume Milk?
                  </div>
                  <div style={{ fontSize: '0.78rem', color: t.textPrimary, marginBottom: '10px' }}>
                    Regular milk deliveries will resume from <strong>{formatDisplayDate(resumeDate)}</strong>. Historical records remain unaffected.
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={executeResume}
                      style={{
                        flex: 1,
                        padding: '9px 12px',
                        borderRadius: '8px',
                        border: 'none',
                        backgroundColor: '#16a34a',
                        color: '#ffffff',
                        fontWeight: 800,
                        fontSize: '0.82rem',
                        cursor: 'pointer'
                      }}
                    >
                      {submitting ? 'Resuming...' : 'Yes, Resume Now'}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setResumeConfirmOpen(false)}
                      style={{
                        padding: '9px 14px',
                        borderRadius: '8px',
                        border: `1px solid ${t.controlBorder}`,
                        backgroundColor: t.cardBg,
                        color: t.textSecondary,
                        fontWeight: 700,
                        fontSize: '0.82rem',
                        cursor: 'pointer'
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* CHANGE SUBSCRIPTION PANEL */}
      {subSection === 'change' && (
        <div style={{
          backgroundColor: t.cardBg,
          border: `1px solid ${t.border}`,
          borderRadius: '14px',
          padding: '16px',
          boxShadow: t.shadow
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: t.textPrimary }}>
              Modify Products & Daily Quantities
            </div>
            <span style={{
              fontSize: '0.7rem',
              fontWeight: 800,
              padding: '3px 8px',
              borderRadius: '16px',
              backgroundColor: permissions.allowDirectQtyChange ? t.successBg : t.warnBg,
              color: permissions.allowDirectQtyChange ? t.successText : t.warnText
            }}>
              {permissions.allowDirectQtyChange ? 'Direct Qty Update' : 'Admin Approval Workflow'}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', marginBottom: '14px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: t.textSecondary, marginBottom: '4px' }}>
                Effective From Date
              </label>
              <input
                type="date"
                min={earliestEffectiveDate}
                value={changeEffectiveDate}
                onChange={(e) => setChangeEffectiveDate(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  border: `1px solid ${t.controlBorder}`,
                  backgroundColor: t.controlBg,
                  color: t.textPrimary,
                  fontSize: '0.84rem',
                  fontWeight: 600
                }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: t.textSecondary, marginBottom: '4px' }}>
                Note for Parlour (Optional)
              </label>
              <input
                type="text"
                placeholder="Any delivery instruction..."
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  border: `1px solid ${t.controlBorder}`,
                  backgroundColor: t.controlBg,
                  color: t.textPrimary,
                  fontSize: '0.84rem'
                }}
              />
            </div>
          </div>

          {/* Current Subscription Items */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '14px' }}>
            {(subscriptions || []).map((sub) => {
              const editedQty = qtyEdits[sub.id] ?? sub.quantity;
              const isDirty = Number(editedQty) !== Number(sub.quantity);
              return (
                <div
                  key={sub.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    backgroundColor: t.subCardBg,
                    border: `1px solid ${t.softBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '10px'
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.86rem', fontWeight: 800, color: t.textPrimary }}>
                      {sub.productName}
                    </div>
                    <div style={{ fontSize: '0.73rem', color: t.textSecondary }}>
                      {sub.variantLabel} • ₹{Number(sub.unitPrice || 0).toFixed(2)}/pkt • {formatScheduleLabel(sub.frequency, sub.customDays)}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      border: `1px solid ${t.controlBorder}`,
                      borderRadius: '8px',
                      backgroundColor: t.cardBg
                    }}>
                      <button
                        type="button"
                        onClick={() => setQtyEdits(prev => ({ ...prev, [sub.id]: Math.max(1, Number(editedQty) - 1) }))}
                        style={{ padding: '4px 10px', background: 'none', border: 'none', color: t.textPrimary, fontWeight: 800, cursor: 'pointer', fontSize: '1rem' }}
                      >
                        −
                      </button>
                      <span style={{ padding: '0 8px', fontSize: '0.86rem', fontWeight: 800, color: t.textPrimary }}>
                        {editedQty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setQtyEdits(prev => ({ ...prev, [sub.id]: Math.min(50, Number(editedQty) + 1) }))}
                        style={{ padding: '4px 10px', background: 'none', border: 'none', color: t.textPrimary, fontWeight: 800, cursor: 'pointer', fontSize: '1rem' }}
                      >
                        +
                      </button>
                    </div>

                    {isDirty && (
                      <button
                        type="button"
                        onClick={() => handlePrepareQtyChange(sub, editedQty)}
                        style={{
                          padding: '6px 10px',
                          borderRadius: '8px',
                          border: 'none',
                          backgroundColor: t.accent,
                          color: '#ffffff',
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          cursor: 'pointer'
                        }}
                      >
                        Preview Change
                      </button>
                    )}

                    <button
                      type="button"
                      title="Remove product from subscription"
                      onClick={() => handlePrepareQtyChange(sub, 0)}
                      style={{
                        padding: '6px 8px',
                        borderRadius: '8px',
                        border: `1px solid ${t.dangerBorder}`,
                        backgroundColor: t.errorCircleBg,
                        color: t.dangerText,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center'
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Add Deliverable Product Section */}
          {uniqueDeliveryProducts.length > 0 && (
            <div style={{
              padding: '12px',
              borderRadius: '10px',
              backgroundColor: t.insetBg,
              border: `1px dashed ${t.controlBorder}`,
              marginBottom: '12px'
            }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 800, color: t.textPrimary, marginBottom: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Plus size={15} color={t.accent} />
                  <span>{isOneDayAddMode ? 'Add Extra Product for 1 Day Only' : 'Add New Product to Subscription'}</span>
                </span>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <button
                    type="button"
                    onClick={() => { setNewProductFreq('ONE_DAY'); }}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      border: `1px solid ${isOneDayAddMode ? t.accent : t.controlBorder}`,
                      backgroundColor: isOneDayAddMode ? t.accentSoftBg : t.cardBg,
                      color: isOneDayAddMode ? t.accent : t.textSecondary,
                      fontSize: '0.7rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    1 Day Only (Extra)
                  </button>
                  <button
                    type="button"
                    onClick={() => { setNewProductFreq('DAILY'); setNewProductId(''); }}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      border: `1px solid ${!isOneDayAddMode ? t.accent : t.controlBorder}`,
                      backgroundColor: !isOneDayAddMode ? t.accentSoftBg : t.cardBg,
                      color: !isOneDayAddMode ? t.accent : t.textSecondary,
                      fontSize: '0.7rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    Monthly Subscription
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: isOneDayAddMode ? '2fr 1fr' : '2fr 1fr 1.2fr', gap: '8px', marginBottom: '8px' }}>
                <select
                  value={newProductId}
                  onChange={(e) => setNewProductId(e.target.value)}
                  style={{
                    padding: '8px',
                    borderRadius: '8px',
                    border: `1px solid ${t.controlBorder}`,
                    backgroundColor: t.cardBg,
                    color: t.textPrimary,
                    fontSize: '0.8rem',
                    fontWeight: 600
                  }}
                >
                  <option value="">Select Milk / Curd...</option>
                  {addableProducts.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.variant_label}) — ₹{Number(p.selling_price || 0).toFixed(2)}
                    </option>
                  ))}
                </select>

                <input
                  type="number"
                  min={1}
                  max={25}
                  value={newProductQty}
                  onChange={(e) => setNewProductQty(Math.max(1, Number(e.target.value || 1)))}
                  style={{
                    padding: '8px',
                    borderRadius: '8px',
                    border: `1px solid ${t.controlBorder}`,
                    backgroundColor: t.cardBg,
                    color: t.textPrimary,
                    fontSize: '0.8rem',
                    fontWeight: 700
                  }}
                />

                {!isOneDayAddMode && (
                  <select
                    value={newProductFreq}
                    onChange={(e) => setNewProductFreq(e.target.value)}
                    style={{
                      padding: '8px',
                      borderRadius: '8px',
                      border: `1px solid ${t.controlBorder}`,
                      backgroundColor: t.cardBg,
                      color: t.textPrimary,
                      fontSize: '0.8rem',
                      fontWeight: 600
                    }}
                  >
                    <option value="DAILY">Daily</option>
                    <option value="ALTERNATE">Alternate Days</option>
                    <option value="WEEKDAYS">Weekdays</option>
                    <option value="WEEKENDS">Weekends</option>
                  </select>
                )}
              </div>

              {isOneDayAddMode && (
                <div style={{ fontSize: '0.72rem', color: t.textSecondary, marginBottom: '8px' }}>
                  Delivered only on <strong>{formatDisplayDate(changeEffectiveDate)}</strong> as an extra item (does not change your daily subscription).
                </div>
              )}

              <button
                type="button"
                disabled={!newProductId}
                onClick={handlePrepareAddProduct}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: `1px solid ${t.accent}`,
                  backgroundColor: t.accentSoftBg,
                  color: t.accent,
                  fontSize: '0.8rem',
                  fontWeight: 800,
                  cursor: newProductId ? 'pointer' : 'not-allowed',
                  opacity: newProductId ? 1 : 0.5
                }}
              >
                {isOneDayAddMode ? `Preview 1-Day Extra for ${formatDisplayDate(changeEffectiveDate)}` : 'Preview Estimated Bill & Add Product'}
              </button>
            </div>
          )}

          {/* Live Estimation & Confirmation Box */}
          {draftAction && (
            <div style={{
              padding: '14px',
              borderRadius: '12px',
              backgroundColor: t.accentSoftBg,
              border: `1.5px solid ${t.accent}`,
              marginTop: '10px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <div style={{ fontSize: '0.86rem', fontWeight: 900, color: t.accent }}>
                  Confirm Subscription Change Preview
                </div>
                <button
                  type="button"
                  onClick={() => setDraftAction(null)}
                  style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer' }}
                >
                  <X size={16} />
                </button>
              </div>

              <div style={{ fontSize: '0.82rem', color: t.textPrimary, marginBottom: '8px' }}>
                <strong>
                  {draftAction.actionType === 'ADD_PRODUCT' && draftAction.oneDayOnly && `1-Day Extra: ${draftAction.quantity}x ${draftAction.productName} (1 day only)`}
                  {draftAction.actionType === 'ADD_PRODUCT' && !draftAction.oneDayOnly && `Add ${draftAction.quantity}x ${draftAction.productName}`}
                  {draftAction.actionType === 'REMOVE_PRODUCT' && `Remove ${draftAction.productName}`}
                  {draftAction.actionType === 'CHANGE_QUANTITY' && `Change ${draftAction.productName}: ${draftAction.oldQty} → ${draftAction.quantity} pkts/day`}
                </strong>
                {draftAction.oneDayOnly ? ' on ' : ' starting '}
                <strong>{formatDisplayDate(draftAction.effectiveDate)}</strong>
              </div>

              {draftAction.oneDayOnly ? (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  backgroundColor: t.cardBg,
                  marginBottom: '10px',
                  fontSize: '0.8rem'
                }}>
                  <span style={{ color: t.textSecondary }}>One-Day Extra Product Amount:</span>
                  <strong style={{ color: t.accent }}>+₹{Number(draftAction.oneDayCost || 0).toFixed(2)} (1 day only)</strong>
                </div>
              ) : (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  backgroundColor: t.cardBg,
                  marginBottom: '10px',
                  fontSize: '0.8rem'
                }}>
                  <div>
                    <span style={{ color: t.textMuted }}>Current Est: </span>
                    <strong>₹{draftAction.beforeMonthly.toFixed(2)}/mo</strong>
                  </div>
                  <ArrowRight size={14} color={t.accent} />
                  <div>
                    <span style={{ color: t.textMuted }}>New Est: </span>
                    <strong style={{ color: t.accent }}>₹{draftAction.afterMonthly.toFixed(2)}/mo</strong>
                  </div>
                </div>
              )}

              <div style={{ fontSize: '0.73rem', color: t.textSecondary, marginBottom: '10px' }}>
                {draftAction.oneDayOnly
                  ? (draftAction.isDirect
                      ? 'This extra product will be delivered ONLY on the selected date without changing your permanent subscription.'
                      : 'Submitting creates a 1-day extra delivery request for Nandini Milk Parlour approval (not a subscription).')
                  : (draftAction.isDirect
                      ? 'This update will apply immediately to future deliveries from the effective date.'
                      : 'Admin approval is enabled for this change type — submitting creates a review request for Nandini Milk Parlour.')}
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={executeDraftSubscriptionChange}
                  style={{
                    flex: 1,
                    padding: '9px 14px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: '#0284c7',
                    color: '#ffffff',
                    fontWeight: 800,
                    fontSize: '0.82rem',
                    cursor: 'pointer'
                  }}
                >
                  {submitting
                    ? 'Submitting...'
                    : (draftAction.isDirect ? 'Confirm & Apply Change' : 'Submit Change Request')}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setDraftAction(null)}
                  style={{
                    padding: '9px 14px',
                    borderRadius: '8px',
                    border: `1px solid ${t.controlBorder}`,
                    backgroundColor: t.cardBg,
                    color: t.textSecondary,
                    fontWeight: 700,
                    fontSize: '0.82rem',
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent Portal Requests & Status List */}
      <div style={{
        backgroundColor: t.cardBg,
        border: `1px solid ${t.border}`,
        borderRadius: '14px',
        padding: '16px',
        boxShadow: t.shadow
      }}>
        <div style={{ fontSize: '0.88rem', fontWeight: 800, color: t.textPrimary, marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '7px' }}>
          <Sparkles size={16} color={t.accent} />
          <span>Your Requests & Update History ({recentRequests.length})</span>
        </div>

        {recentRequests.length === 0 ? (
          <div style={{ fontSize: '0.8rem', color: t.textMuted, padding: '8px 0' }}>
            No self-service pauses or plan changes submitted yet.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {recentRequests.map((req) => {
              const badge = getRequestStatusBadge(req.status, t);
              return (
                <div
                  key={req.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    backgroundColor: t.subCardBg,
                    border: `1px solid ${t.softBorder}`,
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: '10px',
                    flexWrap: 'wrap'
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 800, color: t.textPrimary }}>
                      {req.payload?.oneDayOnly ? '1-DAY EXTRA PRODUCT' : req.requestType.replace(/_/g, ' ')}
                      {req.productName ? ` — ${req.productName}` : ''}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: t.textSecondary, marginTop: '2px' }}>
                      {req.payload?.oneDayOnly ? 'Delivery Date:' : 'Effective:'} <strong>{formatDisplayDate(req.effectiveDate)}</strong>
                      {req.endDate ? ` to ${formatDisplayDate(req.endDate)}` : ''}
                      {req.payload?.quantity ? ` • Qty: ${req.payload.quantity}` : ''}
                      {req.payload?.oneDayOnly ? ' • 1 Day Only' : ''}
                    </div>
                    {req.adminNote && (
                      <div style={{ fontSize: '0.73rem', color: t.accent, marginTop: '3px', fontWeight: 600 }}>
                        Admin Note: {req.adminNote}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
                    <span style={{
                      fontSize: '0.68rem',
                      fontWeight: 800,
                      padding: '3px 8px',
                      borderRadius: '16px',
                      backgroundColor: badge.bg,
                      color: badge.color,
                      border: `1px solid ${badge.border}`
                    }}>
                      {badge.label}
                    </span>
                    {req.status === 'PENDING' && (
                      <button
                        type="button"
                        onClick={() => onCancelPendingRequest(req.id)}
                        style={{
                          padding: '3px 8px',
                          borderRadius: '6px',
                          border: `1px solid ${t.controlBorder}`,
                          backgroundColor: t.cardBg,
                          color: t.dangerText,
                          fontSize: '0.7rem',
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        Withdraw Request
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
