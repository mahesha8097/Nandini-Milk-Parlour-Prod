import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import EmptyState from '../../components/common/EmptyState';
import Modal from '../../components/common/Modal';
import CustomerSubscriptionsManager from '../../components/subscription/CustomerSubscriptionsManager';
import { Users, Phone, MapPin, Search, RefreshCw, Calendar, Edit3 } from 'lucide-react';

export default function DeliveryBoyCustomers() {
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selectedCustomerForSub, setSelectedCustomerForSub] = useState(null);

  const fetchCustomers = async () => {
    try {
      setLoading(true);
      setError('');
      const [cRes, pRes] = await Promise.all([
        api.get('/customers'),
        api.get('/products').catch(() => [])
      ]);
      setCustomers(cRes || []);
      setProducts(pRes || []);
    } catch (err) {
      setError(err.message || 'Unable to load assigned customers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCustomers();
  }, []);

  const filtered = customers.filter(
    (c) =>
      c.name?.toLowerCase().includes(search.toLowerCase()) ||
      c.address?.toLowerCase().includes(search.toLowerCase()) ||
      c.route?.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="page-wrapper">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Users size={28} color="var(--primary)" />
            My Assigned Customers
          </h1>
          <p className="page-subtitle">Customers and recurring delivery schedules on your route</p>
        </div>
        <button onClick={fetchCustomers} className="btn btn-outline btn-sm">
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      <div style={{ marginBottom: '16px', position: 'relative' }}>
        <input
          type="text"
          className="form-input"
          placeholder="Search customer name, route, or address..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ paddingLeft: '38px', borderRadius: 'var(--radius-full)' }}
        />
        <Search size={16} color="var(--text-muted)" style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)' }} />
      </div>

      {loading ? (
        <div style={{ padding: '40px', textAlign: 'center' }}>Loading customer directory...</div>
      ) : error ? (
        <div className="card" style={{ color: 'var(--accent-red)', padding: '20px' }}>{error}</div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No customers assigned"
          description="Your admin will assign customers and delivery routes to your account."
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {filtered.map((c) => (
            <div key={c.id} className="card" style={{ padding: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                <div>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: '800' }}>{c.name}</h3>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Route: {c.route || 'General Route'}</div>
                  {c.billing_type === 'COUPON' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', marginTop: '4px' }}>
                      <span style={{
                        background: (c.coupon_balance || 0) <= 0 ? '#fef2f2' : '#ecfdf5',
                        color: (c.coupon_balance || 0) <= 0 ? '#b91c1c' : '#047857',
                        border: (c.coupon_balance || 0) <= 0 ? '1px solid #fecaca' : '1px solid #a7f3d0',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        padding: '2px 8px',
                        borderRadius: '4px'
                      }}>
                        🎟️ {(c.coupon_balance || 0) <= 0 ? '0 Coupons (Exhausted)' : `${c.coupon_balance} coupons`}
                      </span>
                      {c.coupon_breakdown?.by_category && (c.coupon_balance || 0) > 0 && (
                        <>
                          <span style={{
                            background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0',
                            fontSize: '0.70rem', fontWeight: 800, padding: '2px 6px', borderRadius: '4px'
                          }}>
                            🥛 Milk: {c.coupon_breakdown.by_category.Milk || 0}
                          </span>
                          <span style={{
                            background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe',
                            fontSize: '0.70rem', fontWeight: 800, padding: '2px 6px', borderRadius: '4px'
                          }}>
                            🥣 Curd: {c.coupon_breakdown.by_category.Curd || 0}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {c.phone && (
                  <a
                    href={`tel:${c.phone}`}
                    className="btn btn-outline btn-sm"
                    style={{ textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Phone size={14} color="var(--primary)" />
                    <span>Call</span>
                  </a>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.813rem', color: 'var(--text-secondary)', marginBottom: '10px' }}>
                <MapPin size={14} color="var(--text-muted)" />
                <span>{c.address}</span>
              </div>

              {/* Subscriptions badge summary */}
              <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#64748b', marginBottom: '4px', textTransform: 'uppercase' }}>
                    Daily Subscriptions:
                  </div>
                  {c.subscriptions && c.subscriptions.length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {c.subscriptions.map((s) => (
                        <span key={s.id} className="badge badge-info" style={{ fontSize: '0.74rem' }}>
                          {s.product_name} ({s.variant_label}) × {s.quantity}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>No active recurring subscription</div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedCustomerForSub(c)}
                  className="btn btn-outline btn-sm"
                  style={{
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    borderColor: '#16a34a',
                    color: '#15803d',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '4px 10px'
                  }}
                >
                  <Edit3 size={13} /> Manage Subscriptions
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Subscription Management Modal for Delivery Boy */}
      {selectedCustomerForSub && (
        <Modal
          isOpen={Boolean(selectedCustomerForSub)}
          onClose={() => setSelectedCustomerForSub(null)}
          title={`Daily Products — ${selectedCustomerForSub.name}`}
          maxWidth="560px"
        >
          <CustomerSubscriptionsManager
            customerId={selectedCustomerForSub.id}
            customerName={selectedCustomerForSub.name}
            subscriptions={selectedCustomerForSub.subscriptions || []}
            products={products}
            onRefresh={async () => {
              await fetchCustomers();
              const refreshed = customers.find(c => c.id === selectedCustomerForSub.id);
              if (refreshed) setSelectedCustomerForSub(refreshed);
            }}
          />
        </Modal>
      )}
    </div>
  );
}
