import React from 'react';

function formatExtraDates(dates = []) {
  if (!Array.isArray(dates) || dates.length === 0) return '';
  return dates
    .map((d) => {
      const str = String(d || '');
      return str.length >= 10 ? str.slice(8, 10) : str;
    })
    .filter(Boolean)
    .join(', ');
}

/**
 * Renders an itemized previous-month extra-products block inside monthly advance invoices
 * so customers can see extra items taken in the prior month without double-charging.
 */
export default function PreviousMonthExtrasBox({ extrasData, previousDue = 0 }) {
  const items = extrasData?.items || [];
  if (!Array.isArray(items) || items.length === 0) return null;

  const prevMonth = extrasData?.previousMonth || '';
  const totalExtraAmount = Number(extrasData?.totalExtraAmount || 0);
  const dueNum = Number(previousDue || 0);

  return (
    <div
      style={{
        marginBottom: '14px',
        border: dueNum > 0 ? '1px solid #fcd34d' : '1px solid #cbd5e1',
        background: dueNum > 0 ? '#fffbeb' : '#f8fafc',
        borderRadius: '6px',
        padding: '10px 12px'
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '6px',
          marginBottom: '8px'
        }}
      >
        <div style={{ fontSize: '0.76rem', fontWeight: '800', color: dueNum > 0 ? '#92400e' : '#334155', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
          Previous Month Extra Products ({prevMonth})
        </div>
        <span
          style={{
            fontSize: '0.7rem',
            fontWeight: '800',
            padding: '2px 8px',
            borderRadius: '999px',
            background: dueNum > 0 ? '#fef3c7' : '#dcfce7',
            color: dueNum > 0 ? '#b45309' : '#15803d',
            border: `1px solid ${dueNum > 0 ? '#f59e0b' : '#86efac'}`
          }}
        >
          {dueNum > 0
            ? `Net Unpaid Carried Forward: +₹${dueNum.toFixed(2)}`
            : `Settled in ${prevMonth}`}
        </span>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.75rem', background: '#ffffff', borderRadius: '4px', overflow: 'hidden' }}>
        <thead>
          <tr style={{ background: '#f1f5f9', borderBottom: '1px solid #cbd5e1' }}>
            <th style={{ padding: '5px 8px', textAlign: 'left' }}>EXTRA ITEM &amp; DATES</th>
            <th style={{ padding: '5px 8px', textAlign: 'center', width: '64px' }}>QTY</th>
            <th style={{ padding: '5px 8px', textAlign: 'center', width: '65px' }}>UNIT</th>
            <th style={{ padding: '5px 8px', textAlign: 'right', width: '85px' }}>AMOUNT (₹)</th>
          </tr>
        </thead>
        <tbody>
          {items.map((ex, idx) => {
            const daysText = formatExtraDates(ex.dates);
            return (
              <tr key={idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                <td style={{ padding: '5px 8px', fontWeight: '600', color: '#0f172a' }}>
                  <span>{ex.product_name}</span>
                  {daysText && (
                    <span style={{ fontSize: '0.7rem', color: '#64748b', fontWeight: '500', marginLeft: '6px' }}>
                      (Days: {daysText})
                    </span>
                  )}
                </td>
                <td style={{ padding: '5px 8px', textAlign: 'center', fontWeight: '700' }}>{ex.extra_quantity}</td>
                <td style={{ padding: '5px 8px', textAlign: 'center', color: '#64748b' }}>{ex.variant_label}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: '700' }}>{Number(ex.extra_amount || 0).toFixed(2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div style={{ marginTop: '6px', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px', fontSize: '0.72rem', color: dueNum > 0 ? '#78350f' : '#475569' }}>
        <span>Total {prevMonth} extra items delivered: <strong>₹{totalExtraAmount.toFixed(2)}</strong></span>
        {dueNum > 0 && (
          <span>Included in <strong>Previous Pending Due (+₹{dueNum.toFixed(2)})</strong> after regular adjustments/payments.</span>
        )}
      </div>
    </div>
  );
}
