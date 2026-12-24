import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import {
  Smartphone, CheckCircle2, XCircle, Clock, Shield, RefreshCw,
  FileText, User, Calendar, AlertCircle
} from 'lucide-react';

export default function PortalRequestsPage() {
  const [requests, setRequests] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [statusFilter, setStatusFilter] = useState('PENDING'); // 'PENDING' | 'ALL'
  const [viewTab, setViewTab] = useState('requests'); // 'requests' | 'audit'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [notesById, setNotesById] = useState({});
  const [processingId, setProcessingId] = useState(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError('');
      const [reqRes, auditRes] = await Promise.all([
        api.get(`/portal-admin/requests?status=${encodeURIComponent(statusFilter)}&limit=100`),
        api.get('/portal-admin/audit-logs?limit=100')
      ]);
      setRequests(reqRes?.requests || []);
      setAuditLogs(auditRes?.logs || []);
    } catch (err) {
      setError(err.message || 'Failed to load customer portal queue');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [statusFilter]);

  const handleReview = async (id, action) => {
    try {
      setProcessingId(id);
      setError('');
      setActionMsg('');
      const note = notesById[id] || '';
      const res = await api.post(`/portal-admin/requests/${id}/${action}`, { adminNote: note });
      setActionMsg(res?.message || `Request #${id} ${action === 'approve' ? 'approved' : 'rejected'}.`);
      await loadData();
    } catch (err) {
      setError(err.message || `Failed to ${action} request`);
    } finally {
      setProcessingId(null);
    }
  };

  const renderBadge = (status) => {
    const s = String(status || '').toUpperCase();
    if (s === 'APPLIED' || s === 'APPROVED') {
      return <span className="badge badge-success">{s}</span>;
    }
    if (s === 'REJECTED' || s === 'CANCELLED') {
      return <span className="badge badge-danger">{s}</span>;
    }
    return <span className="badge badge-warning">{s || 'PENDING'}</span>;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
            <Smartphone size={22} color="var(--primary)" />
            Customer Portal Requests & Audit Log
          </h2>
          <p style={{ margin: '4px 0 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            Review customer pause, resume, quantity, and subscription requests, plus full self-service audit trail.
          </p>
        </div>

        <button type="button" className="btn btn-outline btn-sm" onClick={loadData} disabled={loading}>
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {actionMsg && (
        <div className="badge badge-success" style={{ padding: '10px 14px', width: '100%', justifyContent: 'flex-start', gap: '8px' }}>
          <CheckCircle2 size={16} />
          {actionMsg}
        </div>
      )}

      {error && (
        <div className="badge badge-danger" style={{ padding: '10px 14px', width: '100%', justifyContent: 'flex-start', gap: '8px' }}>
          <AlertCircle size={16} />
          {error}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className={`btn btn-sm ${viewTab === 'requests' ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setViewTab('requests')}
          >
            <Clock size={14} />
            Portal Requests ({requests.length})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${viewTab === 'audit' ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setViewTab('audit')}
          >
            <Shield size={14} />
            Audit History ({auditLogs.length})
          </button>
        </div>

        {viewTab === 'requests' && (
          <div style={{ display: 'flex', gap: '6px' }}>
            {['PENDING', 'ALL'].map(st => (
              <button
                key={st}
                type="button"
                className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setStatusFilter(st)}
              >
                {st === 'PENDING' ? 'Pending Approval' : 'All Requests'}
              </button>
            ))}
          </div>
        )}
      </div>

      {viewTab === 'requests' && (
        <div className="card" style={{ padding: '16px' }}>
          {loading ? (
            <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
              Loading customer requests...
            </div>
          ) : requests.length === 0 ? (
            <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
              No {statusFilter === 'PENDING' ? 'pending' : ''} portal requests found.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {requests.map((req) => {
                const isPending = req.status === 'PENDING';
                let parsed = {};
                try {
                  parsed = req.payload_json ? JSON.parse(req.payload_json) : {};
                } catch {}
                return (
                  <div
                    key={req.id}
                    style={{
                      padding: '14px',
                      borderRadius: '10px',
                      border: '1px solid var(--border-color)',
                      backgroundColor: 'var(--bg-secondary)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: '0.95rem' }}>{req.customer_name || `Customer #${req.customer_id}`}</strong>
                          {req.flat_no && <span className="badge badge-info">Flat {req.flat_no}</span>}
                          {(req.customer_route || req.route) && <span className="badge">{req.customer_route || req.route}</span>}
                          {renderBadge(req.status)}
                        </div>
                        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                          <strong>{parsed.oneDayOnly ? '1-DAY EXTRA DELIVERY' : String(req.request_type || '').replace(/_/g, ' ')}</strong>
                          {(req.product_name || parsed.productName) ? ` — ${req.product_name || parsed.productName}` : ''}
                          {parsed.quantity !== undefined ? ` • Qty: ${parsed.quantity}` : ''}
                          {parsed.oneDayOnly ? ' • 1 Day Only (Not a subscription)' : (parsed.frequency ? ` • ${parsed.frequency}` : '')}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <span><Calendar size={12} style={{ verticalAlign: 'middle' }} /> Effective: <strong>{req.effective_date || '—'}</strong>{req.end_date ? ` to ${req.end_date}` : ''}</span>
                          <span>Submitted: {req.created_at}</span>
                        </div>
                        {(req.customer_note || req.reason) && (
                          <div style={{ fontSize: '0.78rem', marginTop: '4px', color: 'var(--text-secondary)' }}>
                            Customer Note: {req.customer_note || req.reason}
                          </div>
                        )}
                        {req.admin_note && !isPending && (
                          <div style={{ fontSize: '0.78rem', marginTop: '4px', color: 'var(--primary)', fontWeight: 600 }}>
                            Admin Note: {req.admin_note}
                          </div>
                        )}
                      </div>
                    </div>

                    {isPending && (
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', paddingTop: '6px', borderTop: '1px solid var(--border-color)' }}>
                        <input
                          type="text"
                          className="form-input"
                          placeholder="Optional admin note for customer..."
                          value={notesById[req.id] || ''}
                          onChange={(e) => setNotesById(prev => ({ ...prev, [req.id]: e.target.value }))}
                          style={{ flex: '1 1 220px', fontSize: '0.82rem', padding: '6px 10px' }}
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={processingId === req.id}
                          onClick={() => handleReview(req.id, 'approve')}
                          style={{ backgroundColor: '#16a34a', borderColor: '#16a34a' }}
                        >
                          <CheckCircle2 size={14} />
                          Approve & Apply
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline"
                          disabled={processingId === req.id}
                          onClick={() => handleReview(req.id, 'reject')}
                          style={{ color: '#dc2626', borderColor: '#dc2626' }}
                        >
                          <XCircle size={14} />
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {viewTab === 'audit' && (
        <div className="card" style={{ padding: '16px' }}>
          {loading ? (
            <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
              Loading audit history...
            </div>
          ) : auditLogs.length === 0 ? (
            <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
              No customer portal audit entries recorded yet.
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Customer</th>
                    <th>Action</th>
                    <th>Actor</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map(log => {
                    let detailsObj = {};
                    try {
                      detailsObj = log.details ? JSON.parse(log.details) : {};
                    } catch {}
                    return (
                      <tr key={log.id}>
                        <td style={{ whiteSpace: 'nowrap', fontSize: '0.78rem' }}>{log.created_at}</td>
                        <td>
                          <strong>{log.customer_name || `#${log.entity_id}`}</strong>
                          {log.flat_no ? <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Flat {log.flat_no}</div> : null}
                        </td>
                        <td><span className="badge badge-info">{log.action}</span></td>
                        <td style={{ fontSize: '0.78rem' }}>{log.actor_name || 'Customer Portal'}</td>
                        <td style={{ fontSize: '0.75rem', maxWidth: '300px', wordBreak: 'break-word' }}>
                          {Object.keys(detailsObj).length > 0 ? JSON.stringify(detailsObj) : (log.details || '—')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
