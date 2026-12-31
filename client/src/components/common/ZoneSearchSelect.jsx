import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Search, ChevronDown, Check, X, MapPin } from 'lucide-react';

/**
 * Searchable Apartment / Villa Zone selector with instant filtering by zone name,
 * address, route, or assigned delivery boy.
 */
export default function ZoneSearchSelect({
  zones = [],
  value = '',
  onChange
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef(null);
  const searchInputRef = useRef(null);

  const selectedZone = useMemo(
    () => zones.find((z) => String(z.id) === String(value)) || null,
    [zones, value]
  );

  const filteredZones = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return zones;
    return zones.filter((z) =>
      String(z.name || '').toLowerCase().includes(q) ||
      String(z.address || '').toLowerCase().includes(q) ||
      String(z.route_name || '').toLowerCase().includes(q) ||
      String(z.delivery_boy_name || '').toLowerCase().includes(q)
    );
  }, [zones, searchQuery]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
        setSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  const handleSelect = (newId) => {
    onChange(newId ? String(newId) : '');
    setIsOpen(false);
    setSearchQuery('');
  };

  return (
    <div ref={containerRef} style={{ position: 'relative', marginTop: '4px' }}>
      <button
        type="button"
        className="form-select"
        onClick={() => {
          setIsOpen((prev) => {
            if (prev) setSearchQuery('');
            return !prev;
          });
        }}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          textAlign: 'left',
          cursor: 'pointer',
          backgroundImage: 'none',
          paddingRight: '10px'
        }}
        title={selectedZone ? `${selectedZone.name}${selectedZone.address ? ` (${selectedZone.address})` : ''}` : 'No Zone (Unassigned / Independent)'}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
          {selectedZone ? (
            <>
              <span style={{ fontWeight: '700' }}>{selectedZone.name}</span>
              {selectedZone.delivery_boy_name && (
                <span style={{ color: '#64748b', fontSize: '0.78rem', marginLeft: '6px' }}>
                  • {selectedZone.delivery_boy_name}
                </span>
              )}
            </>
          ) : (
            'No Zone (Unassigned / Independent)'
          )}
        </span>
        <ChevronDown
          size={16}
          color="#64748b"
          style={{ flexShrink: 0, transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }}
        />
      </button>

      {isOpen && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 1300,
            background: '#ffffff',
            border: '1.5px solid #cbd5e1',
            borderRadius: '10px',
            boxShadow: '0 14px 32px rgba(15, 23, 42, 0.18)',
            overflow: 'hidden'
          }}
        >
          <div style={{ padding: '8px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
            <div style={{ position: 'relative' }}>
              <Search size={14} color="#64748b" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                ref={searchInputRef}
                type="text"
                className="form-input"
                placeholder="Search zone name, address, delivery boy..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (filteredZones.length > 0) {
                      handleSelect(filteredZones[0].id);
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setIsOpen(false);
                    setSearchQuery('');
                  }
                }}
                style={{
                  width: '100%',
                  padding: '7px 28px 7px 30px',
                  fontSize: '0.82rem',
                  fontWeight: '600'
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: '8px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    padding: '2px',
                    display: 'flex'
                  }}
                  title="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          <div style={{ maxHeight: '240px', overflowY: 'auto' }}>
            {!searchQuery.trim() && (
              <button
                type="button"
                onClick={() => handleSelect('')}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  border: 'none',
                  borderBottom: '1px solid #f1f5f9',
                  background: !value ? '#eff6ff' : '#ffffff',
                  color: !value ? '#1d4ed8' : '#334155',
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: '0.83rem',
                  fontWeight: !value ? '700' : '600'
                }}
              >
                <span>No Zone (Unassigned / Independent)</span>
                {!value && <Check size={15} color="#2563eb" />}
              </button>
            )}

            {filteredZones.length === 0 ? (
              <div style={{ padding: '16px 12px', textAlign: 'center', fontSize: '0.8rem', color: '#64748b' }}>
                No zones found matching "{searchQuery}"
              </div>
            ) : (
              filteredZones.map((z) => {
                const isSelected = String(z.id) === String(value);
                return (
                  <button
                    key={z.id}
                    type="button"
                    onClick={() => handleSelect(z.id)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      border: 'none',
                      borderBottom: '1px solid #f1f5f9',
                      background: isSelected ? '#eff6ff' : '#ffffff',
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px'
                    }}
                    onMouseEnter={(e) => {
                      if (!isSelected) e.currentTarget.style.background = '#f8fafc';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = isSelected ? '#eff6ff' : '#ffffff';
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: '700', fontSize: '0.84rem', color: isSelected ? '#1d4ed8' : '#0f172a' }}>
                          {z.name}
                        </span>
                        {z.delivery_boy_name && (
                          <span style={{
                            fontSize: '0.7rem',
                            fontWeight: '700',
                            padding: '1px 6px',
                            borderRadius: '999px',
                            background: '#f1f5f9',
                            color: '#475569'
                          }}>
                            {z.delivery_boy_name}
                          </span>
                        )}
                      </div>
                      {z.address && (
                        <div style={{
                          fontSize: '0.73rem',
                          color: '#64748b',
                          marginTop: '2px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}>
                          <MapPin size={11} style={{ flexShrink: 0 }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{z.address}</span>
                        </div>
                      )}
                    </div>
                    {isSelected && <Check size={15} color="#2563eb" style={{ flexShrink: 0 }} />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
