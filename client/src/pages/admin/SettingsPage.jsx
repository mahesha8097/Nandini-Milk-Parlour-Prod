import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { useTheme } from '../../context/ThemeContext';
import { Settings, Shield, Database, Save, CheckCircle2, AlertCircle, Sun, Moon, Monitor, Palette } from 'lucide-react';

export default function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const [settings, setSettings] = useState({
    auto_advance_bill_generation: 'true',
    default_delivery_due_days: '5',
    allow_delivery_boy_adhoc: 'false',
    sms_alerts_enabled: 'false',
    portal_allow_direct_pause: 'true',
    portal_allow_direct_resume: 'true',
    portal_allow_direct_qty_change: 'false',
    portal_allow_direct_product_add_remove: 'false',
    portal_change_cutoff_hour: '21',
    portal_allow_legacy_id_links: 'true'
  });
  const [loading, setLoading] = useState(true);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        setLoading(true);
        const res = await api.get('/settings');
        if (res) {
          setSettings((prev) => ({ ...prev, ...res }));
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    };
    fetchSettings();
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      setError('');
      setSuccess('');
      await api.post('/settings', settings);
      setSuccess('Settings saved successfully in central database.');
    } catch (err) {
      setError(err.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const themeOptions = [
    {
      id: 'light',
      label: 'Light theme',
      description: 'Clean, crisp daytime appearance with bright white cards & Nandini blue',
      icon: Sun,
      color: '#0054a6',
      bgPreview: '#ffffff',
      borderPreview: '#cbd5e1'
    },
    {
      id: 'dark',
      label: 'Dark theme',
      description: 'Obsidian YouTube dark mode with pure black surface (#0f0f0f) and high-contrast white text',
      icon: Moon,
      color: '#3ea6ff',
      bgPreview: '#0f0f0f',
      borderPreview: '#272727'
    },
    {
      id: 'system',
      label: 'System default',
      description: 'Automatically follows your operating system / device appearance preference',
      icon: Monitor,
      color: '#10b981',
      bgPreview: 'linear-gradient(135deg, #ffffff 50%, #0f0f0f 50%)',
      borderPreview: '#383838'
    }
  ];

  return (
    <div className="page-wrapper">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Settings size={28} color="var(--primary)" />
            System & Business Configuration
          </h1>
          <p className="page-subtitle">Server-side business rules, theme appearance, and operational switches</p>
        </div>
      </div>

      {/* Theme & Appearance Configuration Card */}
      <div className="card" style={{ maxWidth: '700px', marginBottom: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px' }}>
          <Palette size={22} color="var(--primary)" />
          <div>
            <h2 style={{ fontSize: '1.1rem', fontWeight: '800', color: 'var(--text-primary)', margin: 0 }}>
              Theme & Appearance
            </h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '2px 0 0 0' }}>
              Choose your preferred visual theme for day or night delivery operations
            </p>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const isSelected = theme === opt.id;
            return (
              <div
                key={opt.id}
                onClick={() => setTheme(opt.id)}
                style={{
                  padding: '16px',
                  borderRadius: '12px',
                  border: isSelected ? '2px solid var(--primary)' : '1px solid var(--border-color)',
                  background: isSelected ? 'var(--primary-light)' : 'var(--bg-surface)',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '8px',
                    background: opt.bgPreview,
                    border: `1px solid ${opt.borderPreview}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
                  }}>
                    <Icon size={18} color={opt.color} />
                  </div>
                  {isSelected && (
                    <div style={{
                      width: '18px',
                      height: '18px',
                      borderRadius: '50%',
                      background: 'var(--primary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}>
                      <div style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#ffffff' }} />
                    </div>
                  )}
                </div>

                <div style={{ fontWeight: '700', fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                  {opt.label}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                  {opt.description}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="card" style={{ maxWidth: '700px' }}>
        {success && (
          <div style={{ background: 'var(--secondary-light)', color: '#065f46', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
            <CheckCircle2 size={16} />
            <span>{success}</span>
          </div>
        )}

        {error && (
          <div style={{ background: 'var(--accent-red-light)', color: '#991b1b', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSave}>
          <div className="form-group">
            <label className="form-label">Automatic Monthly Advance Generation</label>
            <select
              className="form-select"
              value={settings.auto_advance_bill_generation}
              onChange={(e) => setSettings({ ...settings, auto_advance_bill_generation: e.target.value })}
            >
              <option value="true">Enabled (Automatically generate at start of month)</option>
              <option value="false">Disabled (Manual trigger only)</option>
            </select>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              Generates advance bills for active prepaid subscribers when the new month starts.
            </span>
          </div>

          <div className="form-group" style={{ marginTop: '16px' }}>
            <label className="form-label">Default Invoice Payment Grace Period (Days)</label>
            <input
              type="number"
              min="1"
              max="30"
              className="form-input"
              value={settings.default_delivery_due_days}
              onChange={(e) => setSettings({ ...settings, default_delivery_due_days: e.target.value })}
            />
          </div>

          <div className="form-group" style={{ marginTop: '16px' }}>
            <label className="form-label">Database & Concurrency Mode</label>
            <input
              type="text"
              className="form-input"
              value="SQLite WAL (Write-Ahead Logging) Single Source of Truth"
              disabled
            />
          </div>

          <hr style={{ margin: '24px 0', border: 'none', borderTop: '1px solid var(--border-color)' }} />

          <h3 style={{ marginBottom: '12px', fontSize: '1rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Shield size={18} color="var(--primary)" />
            Customer Self-Service Portal Controls
          </h3>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={settings.portal_allow_direct_pause === 'true'}
                  onChange={(e) => setSettings({ ...settings, portal_allow_direct_pause: e.target.checked ? 'true' : 'false' })}
                />
                Allow Customers to Pause Milk Directly
              </label>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                When unchecked, pause actions go to Admin Approval queue instead of applying automatically.
              </span>
            </div>

            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={settings.portal_allow_direct_resume === 'true'}
                  onChange={(e) => setSettings({ ...settings, portal_allow_direct_resume: e.target.checked ? 'true' : 'false' })}
                />
                Allow Customers to Resume Milk Directly
              </label>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Lets customers resume future deliveries from their portal token link.
              </span>
            </div>

            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={settings.portal_allow_direct_qty_change === 'true'}
                  onChange={(e) => setSettings({ ...settings, portal_allow_direct_qty_change: e.target.checked ? 'true' : 'false' })}
                />
                Allow Direct Quantity Changes Without Approval
              </label>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Keep unchecked to review packet quantity changes in the Admin queue before updating subscriptions.
              </span>
            </div>

            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={settings.portal_allow_direct_product_add_remove === 'true'}
                  onChange={(e) => setSettings({ ...settings, portal_allow_direct_product_add_remove: e.target.checked ? 'true' : 'false' })}
                />
                Allow Direct Product Additions & Removals
              </label>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Keep unchecked so new product additions or cancellations require Admin approval.
              </span>
            </div>

            <div className="form-group">
              <label className="form-label">Same-Night Change Cutoff Hour (0–23 IST)</label>
              <input
                type="number"
                min="0"
                max="23"
                className="form-input"
                value={settings.portal_change_cutoff_hour}
                onChange={(e) => setSettings({ ...settings, portal_change_cutoff_hour: e.target.value })}
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Default 21 (9:00 PM IST). Requests submitted after this hour apply from day-after-tomorrow.
              </span>
            </div>

            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={settings.portal_allow_legacy_id_links === 'true'}
                  onChange={(e) => setSettings({ ...settings, portal_allow_legacy_id_links: e.target.checked ? 'true' : 'false' })}
                />
                Allow Legacy Numeric Statement Links (?c=&b=)
              </label>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Keeps older WhatsApp read-only statement links (?c=&amp;b=) working (with masked phone). Turn OFF for strict token-only access.
              </span>
            </div>
          </div>

          <button type="submit" className="btn btn-primary" style={{ marginTop: '20px' }} disabled={saving}>
            <Save size={16} />
            {saving ? 'Saving...' : 'Save Configuration'}
          </button>
        </form>
      </div>
    </div>
  );
}
