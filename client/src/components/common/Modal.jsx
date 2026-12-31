import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { useBackHandler } from '../../utils/backNavigation';

export default function Modal({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = '600px',
  hideHeader = false,
  bodyStyle = {},
  contentStyle = {},
  dialogClassName = '',
  backdropClassName = ''
}) {
  useBackHandler(Boolean(isOpen), () => {
    if (typeof onClose === 'function') {
      onClose();
    }
  });

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className={`modal-backdrop ${backdropClassName}`} onClick={onClose}>
      <div
        className={`modal-content ${dialogClassName}`}
        style={{ maxWidth, ...contentStyle }}
        onClick={(e) => e.stopPropagation()}
      >
        {!hideHeader && (
          <div className="modal-header">
            <h3 style={{ fontSize: '1.125rem', fontWeight: '700', color: 'var(--text-primary)' }}>
              {title}
            </h3>
            <button
              onClick={onClose}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                display: 'flex',
                padding: '4px',
                borderRadius: '6px'
              }}
            >
              <X size={20} />
            </button>
          </div>
        )}
        <div className="modal-body" style={bodyStyle}>
          {children}
        </div>
      </div>
    </div>
  );
}
