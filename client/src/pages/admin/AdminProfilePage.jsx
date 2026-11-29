import React, { useState, useEffect, useRef } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import {
  UserCheck,
  Building,
  CreditCard,
  Lock,
  CheckCircle2,
  AlertCircle,
  Save,
  QrCode,
  FileText,
  Upload,
  Trash2,
  PenTool,
  Image as ImageIcon,
  Truck,
  Milk,
  Plus,
  Edit2,
  X,
  RefreshCw,
  User
} from 'lucide-react';

export default function AdminProfilePage() {
  const { user } = useAuth();
  const [profile, setProfile] = useState({
    business_name: 'Nandini Milk Parlour',
    business_logo: '',
    phone: '',
    email: '',
    address: '',
    state: 'Karnataka',
    pincode: '',
    business_details: '',
    invoice_business_name: 'Nandini Milk Parlour',
    invoice_logo: '',
    upi_id: '',
    upi_qr: '',
    upi_phone: '7022754524',
    signature: '',
    invoice_footer: 'Thank you for choosing Nandini Milk! Pure & Fresh.',
    agent_route_am: '151',
    agent_route_pm: '144',
    incharge_name: 'SUBRAMANI'
  });

  const [passwordForm, setPasswordForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });

  const [loading, setLoading] = useState(true);
  const [profileSuccess, setProfileSuccess] = useState('');
  const [profileError, setProfileError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingSignature, setUploadingSignature] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);

  const logoInputRef = useRef(null);
  const sigInputRef = useRef(null);
  const qrInputRef = useRef(null);

  // Delivery Routes & Indent Incharge State
  const [routesList, setRoutesList] = useState([]);
  const [deliveryBoysList, setDeliveryBoysList] = useState([]);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [routeSuccess, setRouteSuccess] = useState('');
  const [routeError, setRouteError] = useState('');
  const [editingRouteId, setEditingRouteId] = useState(null);
  const [editingRouteForm, setEditingRouteForm] = useState({
    name: '',
    incharge_name: '',
    description: '',
    delivery_boy_id: '',
    status: 'ACTIVE'
  });
  const [isAddingRoute, setIsAddingRoute] = useState(false);
  const [newRouteForm, setNewRouteForm] = useState({
    name: '',
    incharge_name: '',
    description: '',
    delivery_boy_id: '',
    status: 'ACTIVE'
  });
  const [savingRoute, setSavingRoute] = useState(false);

  const fetchRoutesAndDboys = async () => {
    try {
      setRoutesLoading(true);
      const [rData, dbData] = await Promise.all([
        api.get('/routes'),
        api.get('/delivery-boys').catch(() => [])
      ]);
      setRoutesList(rData || []);
      setDeliveryBoysList(dbData || []);
    } catch (err) {
      console.warn('Failed to fetch routes in profile:', err);
    } finally {
      setRoutesLoading(false);
    }
  };

  const startEditRoute = (r) => {
    setEditingRouteId(r.id);
    setEditingRouteForm({
      name: r.name || '',
      incharge_name: r.incharge_name || r.delivery_boy_name || '',
      description: r.description || '',
      delivery_boy_id: r.delivery_boy_id || '',
      status: r.status || 'ACTIVE'
    });
    setRouteError('');
    setRouteSuccess('');
  };

  const cancelEditRoute = () => {
    setEditingRouteId(null);
    setRouteError('');
  };

  const handleUpdateRoute = async (e) => {
    if (e) e.preventDefault();
    if (!editingRouteForm.name.trim()) {
      setRouteError('Route name is required');
      return;
    }
    try {
      setSavingRoute(true);
      setRouteError('');
      setRouteSuccess('');
      await api.put(`/routes/${editingRouteId}`, {
        name: editingRouteForm.name.trim(),
        incharge_name: editingRouteForm.incharge_name.trim() || null,
        description: editingRouteForm.description?.trim() || null,
        delivery_boy_id: editingRouteForm.delivery_boy_id ? parseInt(editingRouteForm.delivery_boy_id, 10) : null,
        status: editingRouteForm.status
      });
      setRouteSuccess(`Route "${editingRouteForm.name}" updated successfully.`);
      setEditingRouteId(null);
      await fetchRoutesAndDboys();
    } catch (err) {
      setRouteError(err.message || 'Failed to update route.');
    } finally {
      setSavingRoute(false);
    }
  };

  const handleCreateRoute = async (e) => {
    if (e) e.preventDefault();
    if (!newRouteForm.name.trim()) {
      setRouteError('Route name is required');
      return;
    }
    try {
      setSavingRoute(true);
      setRouteError('');
      setRouteSuccess('');
      await api.post('/routes', {
        name: newRouteForm.name.trim(),
        incharge_name: newRouteForm.incharge_name.trim() || null,
        description: newRouteForm.description?.trim() || null,
        delivery_boy_id: newRouteForm.delivery_boy_id ? parseInt(newRouteForm.delivery_boy_id, 10) : null,
        status: newRouteForm.status
      });
      setRouteSuccess(`Route "${newRouteForm.name}" created successfully.`);
      setIsAddingRoute(false);
      setNewRouteForm({
        name: '',
        incharge_name: '',
        description: '',
        delivery_boy_id: '',
        status: 'ACTIVE'
      });
      await fetchRoutesAndDboys();
    } catch (err) {
      setRouteError(err.message || 'Failed to create route.');
    } finally {
      setSavingRoute(false);
    }
  };

  const handleDeleteRoute = async (routeId, routeName) => {
    if (!window.confirm(`Are you sure you want to delete route "${routeName}"?`)) {
      return;
    }
    try {
      setSavingRoute(true);
      setRouteError('');
      setRouteSuccess('');
      await api.delete(`/routes/${routeId}`);
      setRouteSuccess(`Route "${routeName}" deleted successfully.`);
      await fetchRoutesAndDboys();
    } catch (err) {
      setRouteError(err.message || 'Failed to delete route.');
    } finally {
      setSavingRoute(false);
    }
  };

  const fetchProfile = async () => {
    try {
      setLoading(true);
      const res = await api.get('/profile');
      if (res) {
        setProfile({
          business_name: res.business_name || '',
          business_logo: res.business_logo || '',
          phone: res.phone || '',
          email: res.email || '',
          address: res.address || '',
          state: res.state || 'Karnataka',
          pincode: res.pincode || '',
          business_details: res.business_details || '',
          invoice_business_name: res.invoice_business_name || '',
          invoice_logo: res.invoice_logo || '',
          upi_id: res.upi_id || '',
          upi_qr: res.upi_qr || '',
          upi_phone: res.upi_phone || '7022754524',
          signature: res.signature || '',
          invoice_footer: res.invoice_footer || '',
          agent_route_am: res.agent_route_am || '151',
          agent_route_pm: res.agent_route_pm || '144',
          incharge_name: res.incharge_name || 'SUBRAMANI'
        });
      }
    } catch (err) {
      setProfileError('Failed to load business profile.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProfile();
    fetchRoutesAndDboys();
  }, []);

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Frontend validation
    const allowed = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowed.includes(file.type)) {
      setProfileError('Invalid file type. Please select a PNG, JPG, or JPEG image for business logo.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileError('Business logo exceeds maximum allowed size of 5MB.');
      return;
    }

    try {
      setUploadingLogo(true);
      setProfileError('');
      setProfileSuccess('');
      const formData = new FormData();
      formData.append('logo', file);

      const res = await api.upload('/profile/upload-logo', formData);
      if (res?.fileUrl) {
        setProfile((prev) => ({
          ...prev,
          business_logo: res.fileUrl,
          invoice_logo: res.fileUrl
        }));
        setProfileSuccess('Business logo uploaded successfully. Remember to click "Save Profile Details" to finalize.');
      }
    } catch (err) {
      setProfileError(err.message || 'Business logo upload failed. Please try again.');
    } finally {
      setUploadingLogo(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const handleRemoveLogo = async () => {
    try {
      const updated = { ...profile, business_logo: '', invoice_logo: '' };
      setProfile(updated);
      await api.put('/profile', updated);
      setProfileSuccess('Business logo removed.');
    } catch (err) {
      setProfileError('Failed to remove business logo.');
    }
  };

  const handleSignatureUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Frontend validation
    const allowed = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowed.includes(file.type)) {
      setProfileError('Invalid file type. Please select a PNG, JPG, or JPEG image for signature.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileError('Signature image exceeds maximum allowed size of 5MB.');
      return;
    }

    try {
      setUploadingSignature(true);
      setProfileError('');
      setProfileSuccess('');
      const formData = new FormData();
      formData.append('signature', file);

      const res = await api.upload('/profile/upload-signature', formData);
      if (res?.fileUrl) {
        setProfile((prev) => ({ ...prev, signature: res.fileUrl }));
        setProfileSuccess('Signature uploaded successfully. Remember to click "Save Profile Details" to finalize.');
      }
    } catch (err) {
      setProfileError(err.message || 'Signature upload failed. Please try again.');
    } finally {
      setUploadingSignature(false);
      if (sigInputRef.current) sigInputRef.current.value = '';
    }
  };

  const handleQrUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Frontend validation
    const allowed = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowed.includes(file.type)) {
      setProfileError('Invalid file type. Please select a PNG, JPG, or JPEG image for UPI QR code.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileError('QR code image exceeds maximum allowed size of 5MB.');
      return;
    }

    try {
      setUploadingQr(true);
      setProfileError('');
      setProfileSuccess('');
      const formData = new FormData();
      formData.append('upi_qr', file);

      const res = await api.upload('/profile/upload-upi-qr', formData);
      if (res?.fileUrl) {
        setProfile((prev) => ({ ...prev, upi_qr: res.fileUrl }));
        setProfileSuccess('UPI QR code uploaded successfully. Remember to click "Save Profile Details" to finalize.');
      }
    } catch (err) {
      setProfileError(err.message || 'UPI QR upload failed. Please try again.');
    } finally {
      setUploadingQr(false);
      if (qrInputRef.current) qrInputRef.current.value = '';
    }
  };

  const handleRemoveSignature = async () => {
    try {
      const updated = { ...profile, signature: '' };
      setProfile(updated);
      await api.put('/profile', updated);
      setProfileSuccess('Signature removed.');
    } catch (err) {
      setProfileError('Failed to remove signature.');
    }
  };

  const handleRemoveQr = async () => {
    try {
      const updated = { ...profile, upi_qr: '' };
      setProfile(updated);
      await api.put('/profile', updated);
      setProfileSuccess('UPI QR code removed.');
    } catch (err) {
      setProfileError('Failed to remove UPI QR code.');
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      setSavingProfile(true);
      setProfileError('');
      setProfileSuccess('');
      await api.put('/profile', profile);
      setProfileSuccess('Business & Invoice profile updated successfully.');
    } catch (err) {
      setProfileError(err.message || 'Changes were not saved. Please try again.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }

    try {
      setSavingPassword(true);
      setPasswordError('');
      setPasswordSuccess('');
      await api.post('/auth/change-password', {
        currentPassword: passwordForm.currentPassword,
        newPassword: passwordForm.newPassword
      });
      setPasswordSuccess('Password changed successfully.');
      setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    } catch (err) {
      setPasswordError(err.message || 'Failed to update password.');
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="page-wrapper">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <UserCheck size={28} color="var(--primary)" />
            Admin & Business Profile
          </h1>
          <p className="page-subtitle">Manage parlour branding, invoicing template, UPI QR, signature, and login credentials</p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '24px' }}>
        {/* Business & Invoice Profile */}
        <div className="card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
            <Building size={20} color="var(--primary)" />
            <h2 style={{ fontSize: '1.125rem', fontWeight: '800' }}>Business Profile & Invoicing</h2>
          </div>

          {profileSuccess && (
            <div style={{ background: 'var(--secondary-light)', color: '#065f46', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
              <CheckCircle2 size={16} />
              <span>{profileSuccess}</span>
            </div>
          )}

          {profileError && (
            <div style={{ background: 'var(--accent-red-light)', color: '#991b1b', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
              <AlertCircle size={16} />
              <span>{profileError}</span>
            </div>
          )}

          <form onSubmit={handleSaveProfile}>
            {/* Business Logo Upload Section */}
            <div className="form-group" style={{ marginBottom: '20px' }}>
              <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ImageIcon size={16} color="var(--primary)" />
                Business / Parlour Logo
              </label>
              <div style={{
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-md)',
                padding: '14px',
                background: '#f8fafc',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                  {profile.business_logo ? (
                    <div style={{
                      width: '64px',
                      height: '64px',
                      background: 'white',
                      border: '1px solid #cbd5e1',
                      borderRadius: 'var(--radius-sm)',
                      padding: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}>
                      <img
                        src={profile.business_logo}
                        alt="Business Logo Preview"
                        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                    </div>
                  ) : (
                    <div style={{
                      width: '64px',
                      height: '64px',
                      background: '#f1f5f9',
                      border: '1px dashed #cbd5e1',
                      borderRadius: 'var(--radius-sm)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--text-muted)',
                      fontSize: '0.65rem',
                      textAlign: 'center',
                      padding: '4px'
                    }}>
                      <ImageIcon size={20} style={{ opacity: 0.6, marginBottom: '2px' }} />
                      <span>No Logo</span>
                    </div>
                  )}
                  <div>
                    <div style={{ fontWeight: '700', fontSize: '0.875rem' }}>
                      {profile.business_logo ? 'Business Logo Configured' : 'No logo uploaded'}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                      Displays on header & invoice bills (PNG, JPG, max 5MB)
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="file"
                    ref={logoInputRef}
                    accept="image/png,image/jpeg,image/jpg"
                    onChange={handleLogoUpload}
                    style={{ display: 'none' }}
                  />
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    className="btn btn-outline btn-sm"
                    disabled={uploadingLogo}
                  >
                    <Upload size={14} />
                    {uploadingLogo ? 'Uploading...' : profile.business_logo ? 'Change Logo' : 'Upload Logo'}
                  </button>
                  {profile.business_logo && (
                    <button
                      type="button"
                      onClick={handleRemoveLogo}
                      className="btn btn-outline btn-sm"
                      style={{ color: '#dc2626', borderColor: '#fecaca' }}
                      title="Remove Logo"
                    >
                      <Trash2 size={14} /> Remove
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Business / Parlour Name</label>
              <input
                type="text"
                className="form-input"
                value={profile.business_name}
                onChange={(e) => setProfile({ ...profile, business_name: e.target.value })}
                required
              />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Business Phone</label>
                <input
                  type="tel"
                  className="form-input"
                  value={profile.phone}
                  onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label className="form-label">Business Email</label>
                <input
                  type="email"
                  className="form-input"
                  value={profile.email}
                  onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Parlour Address</label>
              <textarea
                className="form-textarea"
                rows={2}
                value={profile.address}
                onChange={(e) => setProfile({ ...profile, address: e.target.value })}
              />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">State</label>
                <input
                  type="text"
                  className="form-input"
                  value={profile.state}
                  onChange={(e) => setProfile({ ...profile, state: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label className="form-label">PIN Code</label>
                <input
                  type="text"
                  className="form-input"
                  value={profile.pincode}
                  onChange={(e) => setProfile({ ...profile, pincode: e.target.value })}
                />
              </div>
            </div>

            <div style={{ margin: '20px 0', borderTop: '1px solid var(--border-color)', paddingTop: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                <CreditCard size={18} color="var(--primary)" />
                <h3 style={{ fontSize: '0.95rem', fontWeight: '700' }}>Invoice & Payment Settings</h3>
              </div>

              <div className="form-group">
                <label className="form-label">Invoice Business Header Name</label>
                <input
                  type="text"
                  className="form-input"
                  value={profile.invoice_business_name}
                  onChange={(e) => setProfile({ ...profile, invoice_business_name: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label className="form-label">UPI ID (e.g. nandini@upi / 9876543210@paytm)</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="name@okhdfcbank"
                  value={profile.upi_id}
                  onChange={(e) => setProfile({ ...profile, upi_id: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label className="form-label">GPay / PhonePe / Paytm Number (e.g. 7022754524)</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="7022754524"
                  value={profile.upi_phone}
                  onChange={(e) => setProfile({ ...profile, upi_phone: e.target.value })}
                />
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '4px', display: 'block' }}>
                  Shown on invoices & included in WhatsApp payment reminder messages.
                </span>
              </div>

              {/* UPI QR Code Uploader */}
              <div className="form-group" style={{ marginTop: '16px' }}>
                <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <QrCode size={16} color="var(--primary)" />
                  UPI QR Code
                </label>
                <div style={{
                  border: '1px solid var(--border-color)',
                  borderRadius: 'var(--radius-md)',
                  padding: '14px',
                  background: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '12px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    {profile.upi_qr ? (
                      <div style={{
                        width: '70px',
                        height: '70px',
                        background: 'white',
                        border: '1px solid #cbd5e1',
                        borderRadius: 'var(--radius-sm)',
                        padding: '4px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}>
                        <img
                          src={profile.upi_qr}
                          alt="UPI QR Preview"
                          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                        />
                      </div>
                    ) : (
                      <div style={{
                        width: '70px',
                        height: '70px',
                        background: '#f1f5f9',
                        border: '1px dashed #cbd5e1',
                        borderRadius: 'var(--radius-sm)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-muted)',
                        fontSize: '0.65rem',
                        textAlign: 'center',
                        padding: '4px'
                      }}>
                        <QrCode size={20} style={{ opacity: 0.6, marginBottom: '2px' }} />
                        <span>No QR Code</span>
                      </div>
                    )}
                    <div>
                      <div style={{ fontWeight: '700', fontSize: '0.875rem' }}>
                        {profile.upi_qr ? 'UPI QR Code Configured' : 'No UPI QR uploaded'}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                        Accepts PNG, JPG or JPEG (Max 5MB)
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="file"
                      ref={qrInputRef}
                      accept="image/png,image/jpeg,image/jpg"
                      onChange={handleQrUpload}
                      style={{ display: 'none' }}
                    />
                    <button
                      type="button"
                      onClick={() => qrInputRef.current?.click()}
                      className="btn btn-outline btn-sm"
                      disabled={uploadingQr}
                    >
                      <Upload size={14} />
                      {uploadingQr ? 'Uploading...' : profile.upi_qr ? 'Change QR' : 'Upload QR'}
                    </button>
                    {profile.upi_qr && (
                      <button
                        type="button"
                        onClick={handleRemoveQr}
                        className="btn btn-outline btn-sm"
                        style={{ color: '#dc2626', borderColor: '#fecaca' }}
                        title="Remove QR Code"
                      >
                        <Trash2 size={14} /> Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Authorized Signature Uploader */}
              <div className="form-group" style={{ marginTop: '16px' }}>
                <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <PenTool size={16} color="var(--primary)" />
                  Authorized Signature
                </label>
                <div style={{
                  border: '1px solid var(--border-color)',
                  borderRadius: 'var(--radius-md)',
                  padding: '14px',
                  background: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '12px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    {profile.signature ? (
                      <div style={{
                        width: '120px',
                        height: '50px',
                        background: 'white',
                        border: '1px solid #cbd5e1',
                        borderRadius: 'var(--radius-sm)',
                        padding: '4px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}>
                        <img
                          src={profile.signature}
                          alt="Signature Preview"
                          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                        />
                      </div>
                    ) : (
                      <div style={{
                        width: '120px',
                        height: '50px',
                        background: '#f1f5f9',
                        border: '1px dashed #cbd5e1',
                        borderRadius: 'var(--radius-sm)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-muted)',
                        fontSize: '0.65rem',
                        textAlign: 'center',
                        padding: '4px'
                      }}>
                        <PenTool size={16} style={{ opacity: 0.6, marginBottom: '2px' }} />
                        <span>No signature uploaded</span>
                      </div>
                    )}
                    <div>
                      <div style={{ fontWeight: '700', fontSize: '0.875rem' }}>
                        {profile.signature ? 'Signature Configured' : 'No signature uploaded'}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                        Appears at invoice bottom (Transparent PNG preferred)
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="file"
                      ref={sigInputRef}
                      accept="image/png,image/jpeg,image/jpg"
                      onChange={handleSignatureUpload}
                      style={{ display: 'none' }}
                    />
                    <button
                      type="button"
                      onClick={() => sigInputRef.current?.click()}
                      className="btn btn-outline btn-sm"
                      disabled={uploadingSignature}
                    >
                      <Upload size={14} />
                      {uploadingSignature ? 'Uploading...' : profile.signature ? 'Change Signature' : 'Upload Signature'}
                    </button>
                    {profile.signature && (
                      <button
                        type="button"
                        onClick={handleRemoveSignature}
                        className="btn btn-outline btn-sm"
                        style={{ color: '#dc2626', borderColor: '#fecaca' }}
                        title="Remove Signature"
                      >
                        <Trash2 size={14} /> Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="form-group" style={{ marginTop: '16px' }}>
                <label className="form-label">Invoice Footer Note</label>
                <input
                  type="text"
                  className="form-input"
                  value={profile.invoice_footer}
                  onChange={(e) => setProfile({ ...profile, invoice_footer: e.target.value })}
                />
              </div>

              {/* Agent KMF Procurement & Indent Details */}
              <div style={{ marginTop: '24px', paddingTop: '20px', borderTop: '1px solid var(--border-color)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                  <Milk size={18} color="var(--primary)" />
                  <h3 style={{ fontSize: '1rem', fontWeight: 800, margin: 0 }}>
                    Nandini / KMF Agent Indent Routes & Incharge
                  </h3>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '14px' }}>
                  These are your official wholesale procurement route numbers and incharge name from Mother Dairy used strictly for Daily Indent. Delivery boy routes for customer deliveries are managed separately below.
                </p>

                <div className="grid grid-3" style={{ gap: '14px' }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: 700 }}>Indent Incharge Name</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. SUBRAMANI"
                      value={profile.incharge_name || ''}
                      onChange={(e) => setProfile({ ...profile, incharge_name: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: 700 }}>AM Indent Route (Trip 1)</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. 151"
                      value={profile.agent_route_am || ''}
                      onChange={(e) => setProfile({ ...profile, agent_route_am: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: 700 }}>PM Indent Route (Trip 1)</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. 144"
                      value={profile.agent_route_pm || ''}
                      onChange={(e) => setProfile({ ...profile, agent_route_pm: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            </div>

            <button type="submit" className="btn btn-primary" disabled={savingProfile}>
              <Save size={16} />
              {savingProfile ? 'Saving...' : 'Save Profile Details'}
            </button>
          </form>
        </div>

        {/* Admin Account & Password Change */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Admin Account Info Card */}
          <div className="card">
            <h2 style={{ fontSize: '1.125rem', fontWeight: '800', marginBottom: '16px' }}>
              Administrator Account
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.875rem' }}>
              <div>
                <span style={{ color: 'var(--text-secondary)', fontWeight: '600' }}>Admin Name: </span>
                <span style={{ fontWeight: '700' }}>{user?.name}</span>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)', fontWeight: '600' }}>Login Username: </span>
                <span style={{ fontFamily: 'monospace', fontWeight: '700', color: 'var(--primary)' }}>{user?.username}</span>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)', fontWeight: '600' }}>Role: </span>
                <span className="badge badge-info">Administrator / Owner</span>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)', fontWeight: '600' }}>Contact Phone: </span>
                <span>{user?.phone || 'Not provided'}</span>
              </div>
            </div>
          </div>

          {/* Customer Delivery Routes Card */}
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Truck size={18} color="var(--primary)" />
                <h2 style={{ fontSize: '1.125rem', fontWeight: '800' }}>Customer Delivery Routes (Assigned to Delivery Boys)</h2>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  onClick={fetchRoutesAndDboys}
                  className="btn btn-ghost btn-sm"
                  title="Refresh routes"
                  disabled={routesLoading}
                >
                  <RefreshCw size={14} className={routesLoading ? 'animate-spin' : ''} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingRoute(!isAddingRoute);
                    setRouteError('');
                    setRouteSuccess('');
                  }}
                  className="btn btn-primary btn-sm"
                  style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem' }}
                >
                  <Plus size={14} />
                  <span>{isAddingRoute ? 'Cancel' : 'Add Route'}</span>
                </button>
              </div>
            </div>

            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '16px' }}>
              Manage customer home and apartment delivery routes (e.g. Route 1, Route 2) and assigned delivery boys. These are customer distribution routes, kept distinct from your official KMF wholesale procurement routes above.
            </p>

            {routeSuccess && (
              <div style={{ background: 'var(--secondary-light)', color: '#065f46', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
                <CheckCircle2 size={16} />
                <span>{routeSuccess}</span>
              </div>
            )}

            {routeError && (
              <div style={{ background: 'var(--accent-red-light)', color: '#991b1b', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
                <AlertCircle size={16} />
                <span>{routeError}</span>
              </div>
            )}

            {/* Add New Route Form */}
            {isAddingRoute && (
              <form onSubmit={handleCreateRoute} style={{ background: '#f8fafc', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', padding: '14px', marginBottom: '16px' }}>
                <div style={{ fontWeight: '700', fontSize: '0.9rem', marginBottom: '10px', color: 'var(--primary)' }}>
                  Add New Delivery Route
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px' }}>
                  <div className="form-group" style={{ marginBottom: '8px' }}>
                    <label className="form-label" style={{ fontSize: '0.78rem' }}>Route Number / Name *</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. 151 or 144"
                      value={newRouteForm.name}
                      onChange={(e) => setNewRouteForm({ ...newRouteForm, name: e.target.value })}
                      required
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: '8px' }}>
                    <label className="form-label" style={{ fontSize: '0.78rem' }}>Indent Incharge Name</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. SUBRAMANI"
                      value={newRouteForm.incharge_name}
                      onChange={(e) => setNewRouteForm({ ...newRouteForm, incharge_name: e.target.value })}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px', marginTop: '4px' }}>
                  <div className="form-group" style={{ marginBottom: '8px' }}>
                    <label className="form-label" style={{ fontSize: '0.78rem' }}>Assigned Delivery Boy</label>
                    <select
                      className="form-input"
                      value={newRouteForm.delivery_boy_id}
                      onChange={(e) => setNewRouteForm({ ...newRouteForm, delivery_boy_id: e.target.value })}
                    >
                      <option value="">None / Unassigned</option>
                      {deliveryBoysList.map((db) => (
                        <option key={db.id} value={db.id}>
                          {db.name} ({db.phone || db.username})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group" style={{ marginBottom: '8px' }}>
                    <label className="form-label" style={{ fontSize: '0.78rem' }}>Status</label>
                    <select
                      className="form-input"
                      value={newRouteForm.status}
                      onChange={(e) => setNewRouteForm({ ...newRouteForm, status: e.target.value })}
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                    </select>
                  </div>
                </div>

                <div className="form-group" style={{ marginBottom: '10px', marginTop: '4px' }}>
                  <label className="form-label" style={{ fontSize: '0.78rem' }}>Description (optional)</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. Morning milk delivery route"
                    value={newRouteForm.description}
                    onChange={(e) => setNewRouteForm({ ...newRouteForm, description: e.target.value })}
                  />
                </div>

                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => setIsAddingRoute(false)}
                    disabled={savingRoute}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={savingRoute}
                  >
                    {savingRoute ? 'Saving...' : 'Save Route'}
                  </button>
                </div>
              </form>
            )}

            {/* Routes List */}
            {routesLoading ? (
              <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                Loading delivery routes...
              </div>
            ) : routesList.length === 0 ? (
              <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)', background: '#f8fafc', borderRadius: 'var(--radius-md)', fontSize: '0.85rem' }}>
                No routes configured yet. Click "+ Add Route" above to set up your delivery routes.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {routesList.map((r) => {
                  const isEditing = editingRouteId === r.id;
                  if (isEditing) {
                    return (
                      <form
                        key={r.id}
                        onSubmit={handleUpdateRoute}
                        style={{
                          background: '#fff7ed',
                          border: '1.5px solid #fdba74',
                          borderRadius: 'var(--radius-md)',
                          padding: '14px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px'
                        }}
                      >
                        <div style={{ fontWeight: 800, fontSize: '0.85rem', color: '#c2410c' }}>
                          Edit Route #{r.id}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '10px' }}>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label" style={{ fontSize: '0.75rem' }}>Route Name / No *</label>
                            <input
                              type="text"
                              className="form-input"
                              value={editingRouteForm.name}
                              onChange={(e) => setEditingRouteForm({ ...editingRouteForm, name: e.target.value })}
                              required
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label" style={{ fontSize: '0.75rem' }}>Incharge Name</label>
                            <input
                              type="text"
                              className="form-input"
                              placeholder="SUBRAMANI"
                              value={editingRouteForm.incharge_name}
                              onChange={(e) => setEditingRouteForm({ ...editingRouteForm, incharge_name: e.target.value })}
                            />
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '10px' }}>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label" style={{ fontSize: '0.75rem' }}>Delivery Boy</label>
                            <select
                              className="form-input"
                              value={editingRouteForm.delivery_boy_id || ''}
                              onChange={(e) => setEditingRouteForm({ ...editingRouteForm, delivery_boy_id: e.target.value })}
                            >
                              <option value="">Unassigned</option>
                              {deliveryBoysList.map((db) => (
                                <option key={db.id} value={db.id}>
                                  {db.name} ({db.phone || db.username})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label" style={{ fontSize: '0.75rem' }}>Status</label>
                            <select
                              className="form-input"
                              value={editingRouteForm.status}
                              onChange={(e) => setEditingRouteForm({ ...editingRouteForm, status: e.target.value })}
                            >
                              <option value="ACTIVE">ACTIVE</option>
                              <option value="INACTIVE">INACTIVE</option>
                            </select>
                          </div>
                        </div>

                        <div className="form-group" style={{ marginBottom: 0 }}>
                          <label className="form-label" style={{ fontSize: '0.75rem' }}>Description</label>
                          <input
                            type="text"
                            className="form-input"
                            value={editingRouteForm.description || ''}
                            onChange={(e) => setEditingRouteForm({ ...editingRouteForm, description: e.target.value })}
                          />
                        </div>

                        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '4px' }}>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={cancelEditRoute}
                            disabled={savingRoute}
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="btn btn-primary btn-sm"
                            disabled={savingRoute}
                          >
                            {savingRoute ? 'Saving...' : 'Save Changes'}
                          </button>
                        </div>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={r.id}
                      style={{
                        background: '#ffffff',
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-md)',
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span
                            style={{
                              background: '#fff7ed',
                              color: '#c2410c',
                              border: '1px solid #fed7aa',
                              fontWeight: 800,
                              padding: '2px 8px',
                              borderRadius: '4px',
                              fontSize: '0.85rem'
                            }}
                          >
                            Route: {r.name}
                          </span>
                          <span className={r.status === 'ACTIVE' ? 'badge badge-success' : 'badge badge-secondary'} style={{ fontSize: '0.7rem' }}>
                            {r.status}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => startEditRoute(r)}
                            title="Edit Route"
                            style={{ padding: '4px 8px', fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                          >
                            <Edit2 size={13} />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => handleDeleteRoute(r.id, r.name)}
                            title="Delete Route"
                            style={{ padding: '4px 8px', color: '#dc2626' }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '14px', fontSize: '0.82rem', marginTop: '2px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', color: '#334155' }}>
                          <User size={13} color="#ea580c" />
                          <span>Incharge:</span>
                          <strong style={{ color: '#0f172a' }}>{r.incharge_name || r.delivery_boy_name || 'SUBRAMANI'}</strong>
                        </div>
                        {r.delivery_boy_name && (
                          <div style={{ color: '#64748b' }}>
                            Delivery Boy: <span style={{ fontWeight: 600 }}>{r.delivery_boy_name}</span>
                          </div>
                        )}
                        {r.zone_count !== undefined && (
                          <div style={{ color: '#64748b' }}>
                            Zones: <span style={{ fontWeight: 600 }}>{r.zone_count}</span>
                          </div>
                        )}
                      </div>

                      {r.description && (
                        <div style={{ fontSize: '0.75rem', color: '#94a3b8', fontStyle: 'italic' }}>
                          {r.description}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Change Password Card */}
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
              <Lock size={18} color="var(--primary)" />
              <h2 style={{ fontSize: '1.125rem', fontWeight: '800' }}>Change Admin Password</h2>
            </div>

            {passwordSuccess && (
              <div style={{ background: 'var(--secondary-light)', color: '#065f46', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
                <CheckCircle2 size={16} />
                <span>{passwordSuccess}</span>
              </div>
            )}

            {passwordError && (
              <div style={{ background: 'var(--accent-red-light)', color: '#991b1b', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem' }}>
                <AlertCircle size={16} />
                <span>{passwordError}</span>
              </div>
            )}

            <form onSubmit={handleChangePassword}>
              <div className="form-group">
                <label className="form-label">Current Password</label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="••••••••"
                  value={passwordForm.currentPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })}
                  required
                />
              </div>

              <div className="form-group">
                <label className="form-label">New Password (min 6 characters)</label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="••••••••"
                  value={passwordForm.newPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                  required
                />
              </div>

              <div className="form-group">
                <label className="form-label">Confirm New Password</label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="••••••••"
                  value={passwordForm.confirmPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                  required
                />
              </div>

              <button type="submit" className="btn btn-secondary" style={{ marginTop: '8px' }} disabled={savingPassword}>
                <Lock size={16} />
                {savingPassword ? 'Updating Password...' : 'Update Password'}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
