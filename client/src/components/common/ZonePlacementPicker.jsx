import React, { useMemo, useState } from 'react';
import { Search, Check, ArrowRight, X } from 'lucide-react';
import { compareZonesByOrder } from '../../utils/flatSort';

export default function ZonePlacementPicker({
  zones = [],
  currentZoneId = null,
  selectedRouteId = '',
  positionType = 'LAST',
  referenceZoneId = '',
  currentOrder = null,
  isEdit = false,
  onChangePositionType,
  onSelectReferenceZone
}) {
  const [searchTerm, setSearchTerm] = useState('');

  const scopedZones = useMemo(() => {
    const base = [...zones].sort(compareZonesByOrder);
    if (selectedRouteId) {
      const targetR = String(selectedRouteId);
      const matching = base.filter((z) => String(z.route_id || '') === targetR && String(z.id) !== String(currentZoneId || ''));
      if (matching.length > 0) return matching;
    }
    return base.filter((z) => String(z.id) !== String(currentZoneId || ''));
  }, [zones, selectedRouteId, currentZoneId]);

  const filteredZones = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return scopedZones;
    return scopedZones.filter((z) =>
      String(z.name || '').toLowerCase().includes(q) ||
      String(z.address || '').toLowerCase().includes(q) ||
      String(z.route_name || '').toLowerCase().includes(q)
    );
  }, [scopedZones, searchTerm]);

  const selectedRefZone = useMemo(() => {
    if (!referenceZoneId) return null;
    return zones.find((z) => String(z.id) === String(referenceZoneId)) || null;
  }, [zones, referenceZoneId]);

  // Compute live preview of the automatic sequential stop number
  const previewText = useMemo(() => {
    const scopeForCount = selectedRefZone && !selectedRouteId
      ? [...zones].filter((z) => String(z.route_id || '') === String(selectedRefZone.route_id || '') && String(z.id) !== String(currentZoneId || '')).sort(compareZonesByOrder)
      : scopedZones;

    if (positionType === 'KEEP') {
      return `Keeping current position (Stop #${currentOrder || 1})`;
    }
    if (positionType === 'FIRST') {
      return 'Will become Stop #1 (existing stops shift automatically: #1 → #2, #2 → #3...)';
    }
    if (positionType === 'LAST') {
      return `Will become Stop #${scopeForCount.length + 1} at the end (no existing stops change)`;
    }
    if ((positionType === 'AFTER' || positionType === 'BEFORE') && selectedRefZone) {
      const idx = scopeForCount.findIndex((z) => String(z.id) === String(selectedRefZone.id));
      if (idx >= 0) {
        const nextStop = positionType === 'BEFORE' ? idx + 1 : idx + 2;
        return `Will automatically get Stop #${nextStop} (${positionType === 'BEFORE' ? 'before' : 'after'} "${selectedRefZone.name}") and following stops will renumber`;
      }
      return `Will be placed ${positionType === 'BEFORE' ? 'before' : 'after'} "${selectedRefZone.name}"`;
    }
    return `Search & select an existing zone below to place ${positionType === 'BEFORE' ? 'before' : 'after'} it`;
  }, [positionType, selectedRefZone, scopedZones, zones, selectedRouteId, currentZoneId, currentOrder]);

  const modeOptions = isEdit
    ? [
        { key: 'KEEP', label: `Keep (#${currentOrder || 1})` },
        { key: 'AFTER', label: 'After Zone' },
        { key: 'BEFORE', label: 'Before Zone' },
        { key: 'FIRST', label: '1st Stop' },
        { key: 'LAST', label: 'Last Stop' }
      ]
    : [
        { key: 'AFTER', label: 'After Zone' },
        { key: 'BEFORE', label: 'Before Zone' },
        { key: 'LAST', label: 'At End (Last)' },
        { key: 'FIRST', label: '1st Stop' }
      ];

  const needsZonePicker = positionType === 'AFTER' || positionType === 'BEFORE';

  return (
    <div className="form-group" style={{ marginBottom: '12px' }}>
      <label className="form-label" style={{ marginBottom: '6px', display: 'block' }}>
        Zone Sequence Position
      </label>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
        {modeOptions.map((opt) => {
          const active = positionType === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => onChangePositionType(opt.key)}
              style={{
                padding: '6px 11px',
                borderRadius: '8px',
                fontSize: '0.78rem',
                fontWeight: '700',
                cursor: 'pointer',
                border: active ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: active ? '#eff6ff' : '#ffffff',
                color: active ? '#1d4ed8' : '#475569',
                transition: 'all 0.15s ease'
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {needsZonePicker && (
        <div style={{
          border: '1px solid #cbd5e1',
          borderRadius: '10px',
          overflow: 'hidden',
          background: '#ffffff',
          marginBottom: '8px'
        }}>
          {/* Search Bar */}
          <div style={{
            position: 'relative',
            borderBottom: '1px solid #e2e8f0',
            background: '#f8fafc',
            padding: '6px 10px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            <Search size={14} color="#64748b" style={{ flexShrink: 0 }} />
            <input
              type="text"
              placeholder={positionType === 'BEFORE' ? 'Search zone name to place BEFORE...' : 'Search zone name to place AFTER...'}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{
                border: 'none',
                outline: 'none',
                background: 'transparent',
                fontSize: '0.82rem',
                width: '100%',
                color: '#0f172a',
                fontWeight: '600'
              }}
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '2px', color: '#64748b' }}
                title="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Searchable Zone Names List */}
          <div style={{ maxHeight: '170px', overflowY: 'auto' }}>
            {filteredZones.length === 0 ? (
              <div style={{ padding: '14px', textAlign: 'center', fontSize: '0.8rem', color: '#64748b' }}>
                No zones found matching "{searchTerm}".
              </div>
            ) : (
              filteredZones.map((z) => {
                const isSelected = String(z.id) === String(referenceZoneId);
                return (
                  <button
                    key={z.id}
                    type="button"
                    onClick={() => onSelectReferenceZone(z)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '8px 12px',
                      border: 'none',
                      borderBottom: '1px solid #f1f5f9',
                      background: isSelected ? '#eff6ff' : '#ffffff',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                      {isSelected ? (
                        <Check size={15} color="#2563eb" style={{ flexShrink: 0 }} />
                      ) : (
                        <ArrowRight size={13} color="#94a3b8" style={{ flexShrink: 0 }} />
                      )}
                      <span style={{
                        fontSize: '0.84rem',
                        fontWeight: isSelected ? '800' : '600',
                        color: isSelected ? '#1d4ed8' : '#0f172a',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}>
                        {z.name}
                      </span>
                    </div>
                    <span style={{
                      fontSize: '0.72rem',
                      fontWeight: '700',
                      color: isSelected ? '#1d4ed8' : '#64748b',
                      background: isSelected ? '#dbeafe' : '#f1f5f9',
                      padding: '2px 7px',
                      borderRadius: '999px',
                      flexShrink: 0
                    }}>
                      {z.route_name ? z.route_name : 'Unassigned'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Live Preview of Resulting Sequential Number */}
      <div style={{
        fontSize: '0.75rem',
        fontWeight: '700',
        color: '#1e40af',
        background: '#eff6ff',
        border: '1px solid #bfdbfe',
        borderRadius: '8px',
        padding: '7px 10px'
      }}>
        {previewText}
      </div>
    </div>
  );
}
