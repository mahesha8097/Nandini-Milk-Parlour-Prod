import React, { useState, useEffect, useRef, useMemo } from 'react';
import { api } from '../../api/client';
import Modal from '../../components/common/Modal';
import EmptyState from '../../components/common/EmptyState';
import {
  ShoppingBag,
  PlusCircle,
  Edit2,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Tag,
  ShieldAlert,
  Upload,
  Trash2,
  Image as ImageIcon,
  Search,
  X
} from 'lucide-react';

const STANDARD_CATEGORIES = ['Milk', 'Curd', 'Ghee', 'Paneer', 'Butter', 'Sweets', 'Beverages'];
const MILK_VARIANTS = ['500 ml', '1 Litre', 'Others'];
const OTHER_VARIANTS = ['200 g', '500 g', '1 kg', 'Pkt', 'Bottle', 'Others'];

export default function ProductsPage({ initialOpenAdd = false }) {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [couponFilter, setCouponFilter] = useState('ALL');
  const [deliveryFilter, setDeliveryFilter] = useState('ALL'); // 'ALL' | 'DELIVERY' | 'SHOP_ONLY'

  // Add / Edit Modal State
  const [isModalOpen, setIsModalOpen] = useState(initialOpenAdd);
  const [editingProduct, setEditingProduct] = useState(null);
  const [formData, setFormData] = useState({
    name: '',
    category: 'Milk',
    variant_label: '500 ml',
    unit_volume_litres: 0.5,
    purchase_price: '',
    selling_price: '',
    delivery_charge_type: 'MILK_RULE',
    fixed_delivery_charge: 0,
    is_coupon_eligible: 1,
    is_delivery_available: 1,
    image_url: '',
    is_active: 1
  });

  const [categorySelect, setCategorySelect] = useState('Milk');
  const [customCategory, setCustomCategory] = useState('');
  const [variantSelect, setVariantSelect] = useState('500 ml');
  const [customVariant, setCustomVariant] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [applyToToday, setApplyToToday] = useState(true);

  // Delete Modal State
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteHasDeliveries, setDeleteHasDeliveries] = useState(false);
  const [deleteDeliveryCount, setDeleteDeliveryCount] = useState(0);
  const [allowCascade, setAllowCascade] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const imageInputRef = useRef(null);

  const fetchProducts = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await api.get('/products?includeInactive=true');
      setProducts(res);
    } catch (err) {
      setError(err.message || 'Unable to load products.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProducts();
  }, []);

  const handleOpenAdd = () => {
    setEditingProduct(null);
    setCategorySelect('Milk');
    setCustomCategory('');
    setVariantSelect('500 ml');
    setCustomVariant('');
    setFormData({
      name: '',
      category: 'Milk',
      variant_label: '500 ml',
      unit_volume_litres: 0.5,
      purchase_price: '',
      selling_price: '',
      delivery_charge_type: 'MILK_RULE',
      fixed_delivery_charge: 0,
      is_coupon_eligible: 1,
      is_delivery_available: 1,
      image_url: '',
      is_active: 1
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const handleOpenEdit = (p) => {
    setEditingProduct(p);
    setApplyToToday(true);

    // Determine category selection
    const isStdCategory = STANDARD_CATEGORIES.includes(p.category);
    const catSelect = isStdCategory ? p.category : 'Others';
    setCategorySelect(catSelect);
    setCustomCategory(isStdCategory ? '' : p.category);

    // Determine variant selection
    if (p.category === 'Milk') {
      if (p.variant_label === '500 ml' || p.variant_label === '500ml') {
        setVariantSelect('500 ml');
        setCustomVariant('');
      } else if (p.variant_label === '1 Litre' || p.variant_label === '1L' || p.variant_label === '1 L') {
        setVariantSelect('1 Litre');
        setCustomVariant('');
      } else {
        setVariantSelect('Others');
        setCustomVariant(p.variant_label);
      }
    } else {
      if (['200 g', '500 g', '1 kg', 'Pkt', 'Bottle'].includes(p.variant_label)) {
        setVariantSelect(p.variant_label);
        setCustomVariant('');
      } else {
        setVariantSelect('Others');
        setCustomVariant(p.variant_label);
      }
    }

    setFormData({
      name: p.name,
      category: p.category,
      variant_label: p.variant_label,
      unit_volume_litres: p.unit_volume_litres || 0,
      purchase_price: p.purchase_price !== null && p.purchase_price !== undefined ? p.purchase_price : '',
      selling_price: p.selling_price,
      delivery_charge_type: p.delivery_charge_type,
      fixed_delivery_charge: p.fixed_delivery_charge || 0,
      is_coupon_eligible: p.is_coupon_eligible !== undefined ? (p.is_coupon_eligible ? 1 : 0) : (p.category === 'Milk' ? 1 : 0),
      is_delivery_available: p.is_delivery_available !== undefined ? (p.is_delivery_available ? 1 : 0) : 1,
      image_url: p.image_url || '',
      is_active: p.is_active
    });
    setFormError('');
    setIsModalOpen(true);
  };

  // Category Change Handler
  const handleCategoryChange = (val) => {
    setCategorySelect(val);
    if (val === 'Milk') {
      setFormData((prev) => ({
        ...prev,
        category: 'Milk',
        variant_label: '500 ml',
        unit_volume_litres: 0.5,
        delivery_charge_type: 'MILK_RULE',
        is_coupon_eligible: 1
      }));
      setVariantSelect('500 ml');
      setCustomVariant('');
    } else if (val === 'Others') {
      setFormData((prev) => ({
        ...prev,
        category: customCategory || '',
        delivery_charge_type: 'NONE',
        is_coupon_eligible: 0
      }));
      setVariantSelect('Others');
    } else {
      setFormData((prev) => ({
        ...prev,
        category: val,
        variant_label: 'Pkt',
        unit_volume_litres: 0,
        delivery_charge_type: 'NONE',
        is_coupon_eligible: 0
      }));
      setVariantSelect('Pkt');
      setCustomVariant('');
    }
  };

  // Variant Selection Handler
  const handleVariantSelectChange = (val) => {
    setVariantSelect(val);
    if (val === '500 ml') {
      setFormData((prev) => ({ ...prev, variant_label: '500 ml', unit_volume_litres: 0.5 }));
      setCustomVariant('');
    } else if (val === '1 Litre') {
      setFormData((prev) => ({ ...prev, variant_label: '1 Litre', unit_volume_litres: 1.0 }));
      setCustomVariant('');
    } else if (val === 'Others') {
      const vol = /(?:\b1\s*(?:l|ltr|litre)\b|1000\s*ml|1ltr|1000ml|1kg|1000g)/i.test(customVariant) ? 1.0 : (/(?:500\s*ml|0\.5\s*l|500g)/i.test(customVariant) ? 0.5 : (formData.unit_volume_litres || 0));
      setFormData((prev) => ({ ...prev, variant_label: customVariant, unit_volume_litres: vol }));
    } else {
      const vol = /(?:\b1\s*(?:l|ltr|litre)\b|1000\s*ml|1ltr|1000ml|1kg|1000g)/i.test(val) ? 1.0 : (/(?:500\s*ml|0\.5\s*l|500g)/i.test(val) ? 0.5 : (formData.unit_volume_litres || 0));
      setFormData((prev) => ({ ...prev, variant_label: val, unit_volume_litres: vol }));
      setCustomVariant('');
    }
  };

  // Image Upload Handler
  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowed = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowed.includes(file.type)) {
      setFormError('Invalid file type. Please select a PNG, JPG, or JPEG image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFormError('Product image exceeds maximum allowed size of 5MB.');
      return;
    }

    try {
      setUploadingImage(true);
      setFormError('');
      const uploadForm = new FormData();
      uploadForm.append('image', file);

      const res = await api.upload('/products/upload-image', uploadForm);
      if (res?.fileUrl) {
        setFormData((prev) => ({ ...prev, image_url: res.fileUrl }));
      }
    } catch (err) {
      setFormError(err.message || 'Image upload failed. Please try again.');
    } finally {
      setUploadingImage(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const handleRemoveImage = () => {
    setFormData((prev) => ({ ...prev, image_url: '' }));
  };

  // Save Product Handler
  const handleSaveProduct = async (e) => {
    e.preventDefault();

    const finalCategory = categorySelect === 'Others' ? customCategory.trim() : categorySelect;
    const finalVariant = variantSelect === 'Others' ? customVariant.trim() : variantSelect;

    if (!formData.name.trim()) {
      setFormError('Please enter a product name.');
      return;
    }
    if (!finalCategory) {
      setFormError('Please specify a category.');
      return;
    }
    if (!finalVariant) {
      setFormError('Please specify a variant label (e.g. 500 ml, 1 Litre, 200 g).');
      return;
    }
    if (formData.selling_price === '' || isNaN(parseFloat(formData.selling_price))) {
      setFormError('Please enter a valid selling price.');
      return;
    }

    let volInLitres = parseFloat(formData.unit_volume_litres) || 0;
    const combinedText = `${formData.name} ${finalVariant}`.toLowerCase();
    if (volInLitres <= 0 || (volInLitres === 0.5 && /(?:\b1\s*(?:l|ltr|litre|litres|kg)\b|\b1000\s*(?:ml|g|gm)\b|\b1\.0\s*(?:l|ltr|litre|kg)\b|1ltr|1litre|1000ml|1000g|1000gm|\b1000\b)/i.test(combinedText) && !/(?:100\s*ml|130\s*ml|140\s*ml|150\s*ml|160\s*ml|180\s*ml)/i.test(combinedText))) {
      if (/(?:\b2\s*(?:l|ltr|litre)\b|2000\s*ml|2\.0\s*l)/i.test(combinedText)) {
        volInLitres = 2.0;
      } else if (/(?:\b1\.5\s*(?:l|ltr|litre)\b|1500\s*ml)/i.test(combinedText)) {
        volInLitres = 1.5;
      } else if (/(?:\b1\s*(?:l|ltr|litre|litres|kg)\b|\b1000\s*(?:ml|g|gm)\b|\b1\.0\s*(?:l|ltr|litre|kg)\b|1ltr|1litre|1000ml|1000g|1000gm|\b1000\b)/i.test(combinedText)) {
        volInLitres = 1.0;
      } else if (/(?:\b500\s*(?:ml|g|gm)\b|\b0\.5\s*(?:l|ltr|litre)\b|500ml|500g|half\s*litre)/i.test(combinedText)) {
        volInLitres = 0.5;
      }
    }
    if (volInLitres > 10) {
      volInLitres = parseFloat((volInLitres / 1000).toFixed(3));
    }

    const payload = {
      ...formData,
      name: formData.name.trim(),
      category: finalCategory,
      variant_label: finalVariant,
      unit_volume_litres: volInLitres,
      selling_price: parseFloat(formData.selling_price),
      purchase_price: formData.purchase_price !== '' && !isNaN(parseFloat(formData.purchase_price))
        ? Math.max(0, parseFloat(formData.purchase_price))
        : 0,
      apply_to_today: editingProduct ? applyToToday : false
    };

    try {
      setSaving(true);
      setFormError('');
      if (editingProduct) {
        await api.put(`/products/${editingProduct.id}`, payload);
      } else {
        await api.post('/products', payload);
      }
      setIsModalOpen(false);
      fetchProducts();
    } catch (err) {
      setFormError(err.message || 'Failed to save product.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (id) => {
    try {
      await api.patch(`/products/${id}/toggle-status`, {});
      fetchProducts();
    } catch (err) {
      alert(err.message || 'Failed to toggle status');
    }
  };

  const handleToggleDelivery = async (id, e) => {
    if (e) e.stopPropagation();
    try {
      await api.patch(`/products/${id}/toggle-delivery`, {});
      fetchProducts();
    } catch (err) {
      alert(err.message || 'Failed to toggle delivery availability');
    }
  };

  const handleOpenDelete = (p) => {
    setDeleteTarget(p);
    setDeleteError('');
    setDeleteHasDeliveries(false);
    setDeleteDeliveryCount(0);
    setAllowCascade(false);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      setDeleteError('');
      const cascadeParam = allowCascade ? '?cascade=true' : '';
      await api.delete(`/products/${deleteTarget.id}${cascadeParam}`);
      setIsDeleteModalOpen(false);
      setDeleteTarget(null);
      setDeleteHasDeliveries(false);
      setAllowCascade(false);
      fetchProducts();
    } catch (err) {
      const msg = err.message || 'Failed to delete product.';
      if (err.hasDeliveries || err.hasSubscriptions || msg.includes('recorded deliveries') || msg.includes('subscription')) {
        setDeleteHasDeliveries(true);
        setDeleteDeliveryCount(err.deliveryCount || err.subCount || 1);
        setDeleteError('');
      } else {
        setDeleteError(msg);
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleDeactivateInstead = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await api.patch(`/products/${deleteTarget.id}/toggle-status`, {});
      setIsDeleteModalOpen(false);
      setDeleteTarget(null);
      fetchProducts();
    } catch (err) {
      setDeleteError(err.message || 'Failed to deactivate product.');
    } finally {
      setDeleting(false);
    }
  };

  const availableCategories = useMemo(() => {
    const set = new Set(STANDARD_CATEGORIES);
    products.forEach(p => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set);
  }, [products]);

  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      if (categoryFilter !== 'ALL' && p.category !== categoryFilter) return false;
      if (statusFilter === 'ACTIVE' && !p.is_active) return false;
      if (statusFilter === 'INACTIVE' && p.is_active) return false;
      if (couponFilter === 'COUPON' && !p.is_coupon_eligible && p.category !== 'Milk') return false;
      if (couponFilter === 'NON_COUPON' && (p.is_coupon_eligible || p.category === 'Milk')) return false;
      if (deliveryFilter === 'DELIVERY' && (!p.is_delivery_available || p.is_delivery_available === 0)) return false;
      if (deliveryFilter === 'SHOP_ONLY' && (p.is_delivery_available && p.is_delivery_available !== 0)) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const name = (p.name || '').toLowerCase();
        const cat = (p.category || '').toLowerCase();
        const variant = (p.variant_label || '').toLowerCase();
        const price = String(p.selling_price || '');
        if (!name.includes(q) && !cat.includes(q) && !variant.includes(q) && !price.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [products, searchQuery, categoryFilter, statusFilter, couponFilter, deliveryFilter]);

  return (
    <div className="page-wrapper">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <ShoppingBag size={28} color="var(--primary)" />
            Product Catalogue & Pricing
          </h1>
          <p className="page-subtitle">Configure Nandini milk variants, curd, ghee, and delivery charge policies</p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={fetchProducts} className="btn btn-outline btn-sm">
            <RefreshCw size={16} /> Refresh
          </button>
          <button onClick={handleOpenAdd} className="btn btn-primary btn-sm">
            <PlusCircle size={16} /> Add Product
          </button>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="card" style={{ marginBottom: '18px', padding: '14px 18px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 260px', maxWidth: '380px' }}>
            <div style={{ position: 'relative', width: '100%' }}>
              <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                type="text"
                className="form-input"
                placeholder="Search products by name, variant, price..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ paddingLeft: '32px', paddingRight: searchQuery ? '30px' : '10px', paddingBlock: '6px', fontSize: '0.84rem' }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', alignItems: 'center' }}
                  title="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="form-select"
              style={{ width: 'auto', fontSize: '0.813rem' }}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="ALL">All Categories</option>
              {availableCategories.map(cat => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>

            <select
              className="form-select"
              style={{ width: 'auto', fontSize: '0.813rem' }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active Only</option>
              <option value="INACTIVE">Inactive Only</option>
            </select>

            <select
              className="form-select"
              style={{ width: 'auto', fontSize: '0.813rem' }}
              value={couponFilter}
              onChange={(e) => setCouponFilter(e.target.value)}
            >
              <option value="ALL">All Product Types</option>
              <option value="COUPON">🏷️ Coupon Eligible</option>
              <option value="NON_COUPON">💵 Regular / Non-Coupon</option>
            </select>

            <select
              className="form-select"
              style={{ width: 'auto', fontSize: '0.813rem' }}
              value={deliveryFilter}
              onChange={(e) => setDeliveryFilter(e.target.value)}
            >
              <option value="ALL">🚚 All Visibility</option>
              <option value="DELIVERY">🚚 Delivery Boy Items Only</option>
              <option value="SHOP_ONLY">🏪 Shop / Indent Only</option>
            </select>

            {(searchQuery || categoryFilter !== 'ALL' || statusFilter !== 'ALL') && (
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: '600' }}>
                Showing {filteredProducts.length} of {products.length}
              </span>
            )}
          </div>
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '40px', textAlign: 'center' }}>Loading products...</div>
      ) : error ? (
        <div className="card" style={{ color: 'var(--accent-red)', padding: '24px', textAlign: 'center' }}>{error}</div>
      ) : products.length === 0 ? (
        <EmptyState
          icon={ShoppingBag}
          title="No products configured yet"
          description="Click Add Product to setup Milk, Curd, Paneer, or other Nandini items."
          action={
            <button onClick={handleOpenAdd} className="btn btn-primary btn-sm">
              <PlusCircle size={16} /> Add First Product
            </button>
          }
        />
      ) : filteredProducts.length === 0 ? (
        <div className="card" style={{ padding: '36px', textAlign: 'center' }}>
          <p style={{ color: 'var(--text-muted)', marginBottom: '12px' }}>
            No products match your search or filter criteria.
          </p>
          <button
            onClick={() => {
              setSearchQuery('');
              setCategoryFilter('ALL');
              setStatusFilter('ALL');
              setCouponFilter('ALL');
              setDeliveryFilter('ALL');
            }}
            className="btn btn-outline btn-sm"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          {/* Desktop Table: Completely unchanged */}
          <div className="table-container desktop-only">
            <table className="custom-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Category</th>
                  <th>Variant / Vol</th>
                  <th>Price & Profit</th>
                  <th>Delivery Charge Rule</th>
                  <th>Delivery Boy Extra</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredProducts.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        {p.image_url ? (
                          <div style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '6px',
                            background: '#f1f5f9',
                            border: '1px solid #cbd5e1',
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0
                          }}>
                            <img
                              src={p.image_url}
                              alt={p.name}
                              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                              onError={(e) => { e.currentTarget.style.display = 'none'; }}
                            />
                          </div>
                        ) : (
                          <div style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '6px',
                            background: '#e8f1fb',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                            color: 'var(--primary)'
                          }}>
                            <ShoppingBag size={18} />
                          </div>
                        )}
                        <div>
                          <div style={{ fontWeight: '700', color: 'var(--text-primary)' }}>{p.name}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span className="badge badge-indigo">{p.category}</span>
                        {p.is_coupon_eligible ? (
                          <span className="badge badge-success" style={{ fontSize: '0.7rem' }} title="Coupons are deducted upon delivery">
                            🏷️ Coupon
                          </span>
                        ) : (
                          <span className="badge badge-gray" style={{ fontSize: '0.7rem' }} title="Billed item - never deducts coupons">
                            💵 Non-Coupon
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span style={{ fontWeight: '600' }}>{p.variant_label}</span>
                      {p.unit_volume_litres > 0 && (
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: '6px' }}>
                          ({p.unit_volume_litres} L)
                        </span>
                      )}
                    </td>
                    <td>
                      <div>
                        <div style={{ fontWeight: '800', fontSize: '1rem', color: 'var(--primary)' }}>
                          ₹{Number(p.selling_price || 0).toFixed(2)}
                        </div>
                        {Number(p.purchase_price || 0) > 0 ? (
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px', display: 'flex', flexDirection: 'column', gap: '1px' }}>
                            <span>Dairy: ₹{Number(p.purchase_price).toFixed(2)}</span>
                            <span style={{ color: (p.selling_price - p.purchase_price) >= 0 ? '#059669' : '#dc2626', fontWeight: 700 }}>
                              Profit: ₹{(p.selling_price - p.purchase_price).toFixed(2)} ({p.selling_price > 0 ? (((p.selling_price - p.purchase_price) / p.selling_price) * 100).toFixed(1) : 0}%)
                            </span>
                          </div>
                        ) : (
                          <div style={{ fontSize: '0.70rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                            Dairy cost: —
                          </div>
                        )}
                      </div>
                    </td>
                    <td>
                      {p.delivery_charge_type === 'MILK_RULE' ? (
                        <span className="badge badge-info">Milk Volume Rule (₹2 / ₹3 per L)</span>
                      ) : p.delivery_charge_type === 'FIXED_PER_UNIT' ? (
                        <span className="badge badge-warning">Fixed ₹{p.fixed_delivery_charge} / unit</span>
                      ) : (
                        <span className="badge badge-gray">No Delivery Charge</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={(e) => handleToggleDelivery(p.id, e)}
                        style={{
                          padding: '4px 10px',
                          fontSize: '0.74rem',
                          fontWeight: '700',
                          borderRadius: '6px',
                          border: p.is_delivery_available ? '1px solid #86efac' : '1px solid #cbd5e1',
                          background: p.is_delivery_available ? '#f0fdf4' : '#f8fafc',
                          color: p.is_delivery_available ? '#166534' : '#64748b',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                        title="Click to toggle whether delivery boys can see and pick this product when adding extra items"
                      >
                        {p.is_delivery_available ? '🚚 Available' : '🏪 Shop Only'}
                      </button>
                    </td>
                    <td>
                      <span className={`badge ${p.is_active ? 'badge-success' : 'badge-danger'}`}>
                        {p.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          onClick={() => handleOpenEdit(p)}
                          className="btn btn-outline btn-sm"
                          style={{ padding: '6px 10px' }}
                          title="Edit Product"
                        >
                          <Edit2 size={15} />
                        </button>
                        <button
                          onClick={() => handleToggleStatus(p.id)}
                          className="btn btn-outline btn-sm"
                          style={{ padding: '6px 10px', color: p.is_active ? 'var(--accent-red)' : '#16a34a' }}
                          title={p.is_active ? 'Deactivate' : 'Activate'}
                        >
                          {p.is_active ? <XCircle size={15} /> : <CheckCircle2 size={15} />}
                        </button>
                        <button
                          onClick={() => handleOpenDelete(p)}
                          className="btn btn-outline btn-sm"
                          style={{ padding: '6px 10px', color: '#dc2626', borderColor: '#fecaca' }}
                          title="Delete Product"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile-Only Product Cards */}
          <div className="mobile-only mobile-card-list">
            {filteredProducts.map((p) => (
              <div key={p.id} className="mobile-data-card" onClick={() => handleOpenEdit(p)} style={{ cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  {p.image_url ? (
                    <div style={{
                      width: '52px',
                      height: '52px',
                      borderRadius: '10px',
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      overflow: 'hidden',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0
                    }}>
                      <img
                        src={p.image_url}
                        alt={p.name}
                        style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                    </div>
                  ) : (
                    <div style={{
                      width: '52px',
                      height: '52px',
                      borderRadius: '10px',
                      background: '#e8f1fb',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      color: 'var(--primary)'
                    }}>
                      <ShoppingBag size={22} />
                    </div>
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                      <h3 className="mobile-card-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </h3>
                      <span className={`badge ${p.is_active ? 'badge-success' : 'badge-danger'}`} style={{ flexShrink: 0 }}>
                        {p.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                      <span className="badge badge-indigo" style={{ fontSize: '0.72rem' }}>{p.category}</span>
                      {p.is_coupon_eligible ? (
                        <span className="badge badge-success" style={{ fontSize: '0.7rem' }}>🏷️ Coupon Item</span>
                      ) : (
                        <span className="badge badge-gray" style={{ fontSize: '0.7rem' }}>💵 Non-Coupon</span>
                      )}
                      <span style={{ fontSize: '0.8rem', fontWeight: '700', color: 'var(--text-secondary)' }}>
                        {p.variant_label} {p.unit_volume_litres > 0 && `(${p.unit_volume_litres} L)`}
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', background: '#f8fafc', borderRadius: '10px', border: '1px solid #e2e8f0', marginTop: '4px' }}>
                  <div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: '700', textTransform: 'uppercase' }}>Price & Profit</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: '800', color: 'var(--primary-dark)' }}>
                      ₹{Number(p.selling_price || 0).toFixed(2)}
                    </div>
                    {Number(p.purchase_price || 0) > 0 ? (
                      <div style={{ fontSize: '0.72rem', color: '#059669', fontWeight: 700, marginTop: '2px' }}>
                        Dairy ₹{Number(p.purchase_price).toFixed(2)} • Margin ₹{(p.selling_price - p.purchase_price).toFixed(2)} ({p.selling_price > 0 ? (((p.selling_price - p.purchase_price) / p.selling_price) * 100).toFixed(1) : 0}%)
                      </div>
                    ) : (
                      <div style={{ fontSize: '0.70rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                        Dairy cost: —
                      </div>
                    )}
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: '700', textTransform: 'uppercase' }}>Delivery Policy</div>
                    <div style={{ marginTop: '2px' }}>
                      {p.delivery_charge_type === 'MILK_RULE' ? (
                        <span className="badge badge-info" style={{ fontSize: '0.7rem' }}>Milk Rule</span>
                      ) : p.delivery_charge_type === 'FIXED_PER_UNIT' ? (
                        <span className="badge badge-warning" style={{ fontSize: '0.7rem' }}>Fixed ₹{p.fixed_delivery_charge}</span>
                      ) : (
                        <span className="badge badge-gray" style={{ fontSize: '0.7rem' }}>No Charge</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mobile-card-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(p)}
                    className="btn btn-outline btn-sm"
                    style={{ flex: 1, minHeight: '38px', fontSize: '0.82rem', fontWeight: '700' }}
                  >
                    <Edit2 size={14} /> Edit
                  </button>

                  <button
                    type="button"
                    onClick={(e) => handleToggleDelivery(p.id, e)}
                    className="btn btn-outline btn-sm"
                    style={{
                      minHeight: '38px',
                      padding: '6px 10px',
                      fontSize: '0.78rem',
                      fontWeight: '700',
                      color: p.is_delivery_available ? '#166534' : '#64748b',
                      borderColor: p.is_delivery_available ? '#86efac' : '#cbd5e1',
                      background: p.is_delivery_available ? '#f0fdf4' : '#f8fafc'
                    }}
                    title="Toggle delivery boy visibility"
                  >
                    {p.is_delivery_available ? '🚚 Delivery: ON' : '🏪 Shop Only'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleToggleStatus(p.id)}
                    className="btn btn-outline btn-sm"
                    style={{ minHeight: '38px', padding: '6px 12px', color: p.is_active ? 'var(--accent-red)' : '#16a34a', borderColor: p.is_active ? '#fca5a5' : '#86efac' }}
                  >
                    {p.is_active ? 'Deactivate' : 'Activate'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpenDelete(p)}
                    className="btn btn-outline btn-sm"
                    style={{ minHeight: '38px', padding: '6px 12px', color: '#dc2626', borderColor: '#fca5a5' }}
                    title="Delete Product"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Add / Edit Product Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingProduct ? `Edit Product: ${editingProduct.name}` : 'Add New Product'}
        maxWidth="640px"
      >
        <form onSubmit={handleSaveProduct}>
          {formError && (
            <div style={{ background: 'var(--accent-red-light)', color: '#991b1b', padding: '10px 14px', borderRadius: 'var(--radius-md)', marginBottom: '14px', fontSize: '0.875rem' }}>
              {formError}
            </div>
          )}

          {/* Product Image Upload Box */}
          <div className="form-group" style={{ marginBottom: '16px' }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <ImageIcon size={16} color="var(--primary)" />
              Product Photo
            </label>
            <div style={{
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-md)',
              padding: '12px',
              background: '#f8fafc',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                {formData.image_url ? (
                  <div style={{
                    width: '60px',
                    height: '60px',
                    background: 'white',
                    border: '1px solid #cbd5e1',
                    borderRadius: 'var(--radius-sm)',
                    padding: '3px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}>
                    <img
                      src={formData.image_url}
                      alt="Product Preview"
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                      onError={(e) => { e.currentTarget.style.display = 'none'; }}
                    />
                  </div>
                ) : (
                  <div style={{
                    width: '60px',
                    height: '60px',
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
                    <ImageIcon size={18} style={{ opacity: 0.6, marginBottom: '2px' }} />
                    <span>No Photo</span>
                  </div>
                )}
                <div>
                  <div style={{ fontWeight: '700', fontSize: '0.85rem' }}>
                    {formData.image_url ? 'Product Image Uploaded' : 'Upload product photo'}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                    Accepts PNG, JPG or JPEG (Max 5MB)
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="file"
                  ref={imageInputRef}
                  accept="image/png,image/jpeg,image/jpg"
                  onChange={handleImageUpload}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="btn btn-outline btn-sm"
                  disabled={uploadingImage}
                >
                  <Upload size={14} />
                  {uploadingImage ? 'Uploading...' : formData.image_url ? 'Change Photo' : 'Upload Photo'}
                </button>
                {formData.image_url && (
                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    className="btn btn-outline btn-sm"
                    style={{ color: '#dc2626', borderColor: '#fecaca' }}
                    title="Remove Photo"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Product Name */}
          <div className="form-group">
            <label className="form-label">Product Name *</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Nandini Toned Milk (Blue)"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              required
            />
          </div>

          {/* Category & Variant Row */}
          <div className="form-row">
            {/* Category */}
            <div className="form-group">
              <label className="form-label">Category *</label>
              <select
                className="form-select"
                value={categorySelect}
                onChange={(e) => handleCategoryChange(e.target.value)}
              >
                {STANDARD_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
                <option value="Others">Others (Enter manually)</option>
              </select>

              {/* Custom Category Input if Others is selected */}
              {categorySelect === 'Others' && (
                <div style={{ marginTop: '8px' }}>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Enter custom category name (e.g. Ice Cream, Bakery)"
                    value={customCategory}
                    onChange={(e) => {
                      setCustomCategory(e.target.value);
                      setFormData((prev) => ({ ...prev, category: e.target.value }));
                    }}
                    required
                    autoFocus
                  />
                </div>
              )}
            </div>

            {/* Variant Label */}
            <div className="form-group">
              <label className="form-label">Variant Label *</label>
              <select
                className="form-select"
                value={variantSelect}
                onChange={(e) => handleVariantSelectChange(e.target.value)}
              >
                {categorySelect === 'Milk'
                  ? MILK_VARIANTS.map((v) => (
                      <option key={v} value={v}>{v === 'Others' ? 'Others (Enter custom)' : v}</option>
                    ))
                  : OTHER_VARIANTS.map((v) => (
                      <option key={v} value={v}>{v === 'Others' ? 'Others (Enter custom)' : v}</option>
                    ))}
              </select>

              {/* Custom Variant Input if Others is selected */}
              {variantSelect === 'Others' && (
                <div style={{ marginTop: '8px' }}>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. 250 ml / 2 Litre / 100 g / Piece"
                    value={customVariant}
                    onChange={(e) => {
                      setCustomVariant(e.target.value);
                      setFormData((prev) => ({ ...prev, variant_label: e.target.value }));
                    }}
                    required
                    autoFocus
                  />
                </div>
              )}
            </div>
          </div>

          {/* Unit Volume in Litres */}
          <div className="form-group">
            <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Unit Volume in Litres</span>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>e.g. 0.5 (500ml), 1.0 (1L), 0.13 (130g)</span>
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="form-input"
              placeholder="0.5, 1.0, 0.13"
              value={formData.unit_volume_litres}
              onChange={(e) => setFormData({ ...formData, unit_volume_litres: parseFloat(e.target.value) || 0 })}
            />
            <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
              {[0, 0.5, 1.0, 1.5, 2.0].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setFormData({ ...formData, unit_volume_litres: v })}
                  className={`btn btn-sm ${formData.unit_volume_litres === v ? 'btn-primary' : 'btn-outline'}`}
                  style={{ padding: '2px 8px', fontSize: '0.72rem' }}
                >
                  {v === 0 ? '0 L' : `${v} L`}
                </button>
              ))}
            </div>
          </div>

          {/* Pricing & Dairy Purchase Profit Section */}
          <div style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '12px',
            padding: '16px',
            marginBottom: '16px'
          }}>
            <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-primary)', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span>💰 Pricing & Dairy Purchase Profit</span>
            </div>

            <div className="form-row" style={{ marginBottom: 0 }}>
              {/* Retail Price from Dairy */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">
                  Retail Price we get from Dairy (₹)
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>
                    Cost / purchase price paid to Dairy
                  </span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="form-input"
                  placeholder="e.g. 25.65"
                  value={formData.purchase_price}
                  onChange={(e) => setFormData({ ...formData, purchase_price: e.target.value })}
                />
              </div>

              {/* Selling Price */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">
                  Selling Price to Customer (₹) *
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>
                    Consumer MRP / billed price
                  </span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="form-input"
                  placeholder="e.g. 27.00"
                  value={formData.selling_price}
                  onChange={(e) => setFormData({ ...formData, selling_price: e.target.value })}
                  required
                />
              </div>
            </div>

            {/* Profit & Margin live preview badge */}
            {Boolean(formData.selling_price && !isNaN(parseFloat(formData.selling_price)) && formData.purchase_price !== '' && !isNaN(parseFloat(formData.purchase_price))) && (
              <div style={{
                marginTop: '12px',
                padding: '10px 14px',
                borderRadius: '8px',
                background: (parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) >= 0 ? '#ecfdf5' : '#fef2f2',
                border: (parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) >= 0 ? '1px solid #a7f3d0' : '1px solid #fecaca',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '8px'
              }}>
                <div>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: (parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) >= 0 ? '#065f46' : '#991b1b', textTransform: 'uppercase' }}>
                    Profit per Packet:
                  </span>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: (parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) >= 0 ? '#047857' : '#b91c1c' }}>
                    ₹{(parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)).toFixed(2)}
                  </div>
                </div>
                <div>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: (parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) >= 0 ? '#065f46' : '#991b1b', textTransform: 'uppercase' }}>
                    Profit Margin:
                  </span>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: (parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) >= 0 ? '#047857' : '#b91c1c' }}>
                    {parseFloat(formData.selling_price) > 0
                      ? `${(((parseFloat(formData.selling_price) - parseFloat(formData.purchase_price)) / parseFloat(formData.selling_price)) * 100).toFixed(1)}%`
                      : '0.0%'}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Delivery Charge Rule */}
          <div className="form-group">
            <label className="form-label">Delivery Charge Configuration</label>
            <select
              className="form-select"
              value={formData.delivery_charge_type}
              onChange={(e) => setFormData({ ...formData, delivery_charge_type: e.target.value })}
            >
              <option value="MILK_RULE">Standard Milk Rule (500ml=₹2, 1L+=₹3/L proportional)</option>
              <option value="FIXED_PER_UNIT">Fixed Delivery Charge per Unit</option>
              <option value="NONE">No Delivery Charge (₹0)</option>
            </select>
          </div>

          {formData.delivery_charge_type === 'FIXED_PER_UNIT' && (
            <div className="form-group">
              <label className="form-label">Fixed Delivery Charge (₹ per packet)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                className="form-input"
                value={formData.fixed_delivery_charge}
                onChange={(e) => setFormData({ ...formData, fixed_delivery_charge: parseFloat(e.target.value) || 0 })}
              />
            </div>
          )}

          {/* Coupon Book Compatibility Setting */}
          <div style={{
            marginTop: '16px',
            marginBottom: '16px',
            padding: '14px 16px',
            borderRadius: '10px',
            background: formData.is_coupon_eligible ? 'rgba(16, 185, 129, 0.08)' : 'var(--bg-secondary)',
            border: formData.is_coupon_eligible ? '1.5px solid #10b981' : '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px'
          }}>
            <div>
              <div style={{ fontWeight: '700', fontSize: '0.9rem', color: formData.is_coupon_eligible ? '#059669' : 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>🏷️ Coupon Book Deductions Eligible</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
                {formData.is_coupon_eligible
                  ? 'Coupon customers will have coupons deducted upon delivery (500ml = 1 coupon, 1 Litre = 2 coupons). Deliveries will never charge cash.'
                  : 'This item is NOT a coupon product (e.g. Curd, Ghee). Delivering this will NEVER deduct coupons from coupon books and will be billed separately.'}
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', flexShrink: 0 }}>
              <input
                type="checkbox"
                checked={!!formData.is_coupon_eligible}
                onChange={(e) => setFormData({ ...formData, is_coupon_eligible: e.target.checked ? 1 : 0 })}
                style={{ width: '22px', height: '22px', cursor: 'pointer', accentColor: '#10b981' }}
              />
            </label>
          </div>

          {/* Delivery Boy Availability Setting */}
          <div style={{
            marginTop: '12px',
            marginBottom: '16px',
            padding: '14px 16px',
            borderRadius: '10px',
            background: formData.is_delivery_available ? 'rgba(59, 130, 246, 0.08)' : 'var(--bg-secondary)',
            border: formData.is_delivery_available ? '1.5px solid #3b82f6' : '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px'
          }}>
            <div>
              <div style={{ fontWeight: '700', fontSize: '0.9rem', color: formData.is_delivery_available ? '#1d4ed8' : 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>🚚 Available to Delivery Boys (Doorstep Extra Products)</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
                {formData.is_delivery_available
                  ? 'Delivery boys CAN see and pick this product when adding extra items for household customers.'
                  : 'Hidden from delivery boys (Shop / Indent only). Keeps the delivery boy extra products screen clean and focused.'}
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', flexShrink: 0 }}>
              <input
                type="checkbox"
                checked={!!formData.is_delivery_available}
                onChange={(e) => setFormData({ ...formData, is_delivery_available: e.target.checked ? 1 : 0 })}
                style={{ width: '22px', height: '22px', cursor: 'pointer', accentColor: '#2563eb' }}
              />
            </label>
          </div>

          {editingProduct && (
            <>
              <div style={{
                background: '#f0fdf4',
                padding: '12px 14px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid #bbf7d0',
                marginBottom: '12px'
              }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={applyToToday}
                    onChange={(e) => setApplyToToday(e.target.checked)}
                    style={{ width: '18px', height: '18px', marginTop: '2px', accentColor: '#16a34a' }}
                  />
                  <div>
                    <span style={{ fontSize: '0.85rem', fontWeight: '600', color: '#166534', display: 'block' }}>
                      Apply new price to today's deliveries as well
                    </span>
                    <span style={{ fontSize: '0.75rem', color: '#15803d', display: 'block', marginTop: '2px' }}>
                      Check this if the rate changed today so today's customer deliveries and billing reflect this new price.
                    </span>
                  </div>
                </label>
              </div>
              <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px solid #e2e8f0', marginBottom: '16px', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                Note: Previous past days' recorded deliveries (before today) will strictly retain their original prices to protect historical billing records.
              </div>
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px' }}>
            <button type="button" onClick={() => setIsModalOpen(false)} className="btn btn-outline">
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editingProduct ? 'Update Product' : 'Save Product'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Product Confirmation Modal */}
      <Modal
        isOpen={isDeleteModalOpen}
        onClose={() => !deleting && setIsDeleteModalOpen(false)}
        title="Delete Product"
      >
        <div style={{ padding: '4px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px', marginBottom: '16px' }}>
            <div style={{
              width: '46px',
              height: '46px',
              borderRadius: '10px',
              background: '#fee2e2',
              color: '#dc2626',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}>
              <Trash2 size={24} />
            </div>
            <div>
              <h4 style={{ margin: '0 0 4px 0', fontSize: '1.05rem', color: 'var(--text-primary)', fontWeight: 800 }}>
                Delete "{deleteTarget?.name}"?
              </h4>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                {deleteTarget?.category} • {deleteTarget?.variant_label} • ₹{Number(deleteTarget?.selling_price || 0).toFixed(2)}
              </div>
            </div>
          </div>

          {deleteError && (
            <div style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: '8px',
              padding: '12px 14px',
              color: '#991b1b',
              fontSize: '0.85rem',
              marginBottom: '16px'
            }}>
              {deleteError}
            </div>
          )}

          {deleteHasDeliveries ? (
            <div style={{ marginBottom: '18px' }}>
              <div style={{
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '8px',
                padding: '12px 14px',
                color: '#92400e',
                fontSize: '0.85rem',
                lineHeight: 1.4,
                marginBottom: '14px'
              }}>
                <strong>Notice:</strong> This product has recorded delivery or subscription records. Deleting it will permanently remove those recorded deliveries. We recommend deactivating it instead to keep past bills intact.
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', cursor: 'pointer', color: '#dc2626', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={allowCascade}
                    onChange={(e) => setAllowCascade(e.target.checked)}
                    style={{ width: '18px', height: '18px', cursor: 'pointer' }}
                  />
                  <span>Delete this product and remove its delivery & subscription records permanently</span>
                </label>
              </div>
            </div>
          ) : !deleteError ? (
            <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '20px', lineHeight: 1.5 }}>
              Are you sure you want to delete this product? It will be removed from your parlour catalogue. This action cannot be undone.
            </p>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
            <button
              type="button"
              onClick={() => setIsDeleteModalOpen(false)}
              className="btn btn-outline"
              disabled={deleting}
            >
              {deleteError ? 'Close' : 'Cancel'}
            </button>

            {deleteHasDeliveries && (
              <button
                type="button"
                onClick={handleDeactivateInstead}
                className="btn btn-outline"
                style={{ borderColor: '#f59e0b', color: '#b45309', fontWeight: 700 }}
                disabled={deleting}
              >
                Deactivate Instead
              </button>
            )}

            {(!deleteError || deleteHasDeliveries) && (
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="btn btn-danger"
                disabled={deleting || (deleteHasDeliveries && !allowCascade)}
                style={{ background: '#dc2626', borderColor: '#dc2626', color: '#ffffff', fontWeight: 700 }}
              >
                {deleting ? 'Deleting...' : (deleteHasDeliveries ? 'Permanently Delete' : 'Delete Product')}
              </button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
