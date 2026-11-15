'use client';
import type { ReactNode } from 'react';
import { X, Users } from 'lucide-react';
import { attachmentUrl } from '@/lib/api';
import type { User } from '@/lib/types';

export function Avatar({
  user,
  size = 44,
  group = false,
  online = false,
}: {
  user?: Partial<User>;
  size?: number;
  group?: boolean;
  online?: boolean;
}) {
  const initials = (user?.name || '?')
    .split(' ')
    .map((s) => s[0])
    .slice(0, 2)
    .join('');
  return (
    <span
      className={`avatar ${group ? 'group-avatar' : ''}`}
      style={{
        width: size,
        height: size,
        background: user?.color || '#7b8e7c',
        fontSize: size * 0.29,
      }}
    >
      {group ? (
        <Users size={size * 0.43} />
      ) : user?.avatar_id ? (
        <img src={attachmentUrl(user.avatar_id)} alt={user.name || ''} />
      ) : (
        <span>{initials}</span>
      )}
      {online && <i className="online-dot" />}
    </span>
  );
}
export function IconButton({
  label,
  children,
  onClick,
  active,
  className = '',
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${active ? 'active' : ''} ${className}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
export function Modal({
  title,
  subtitle,
  children,
  onClose,
  wide = false,
  dismissible = true,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  dismissible?: boolean;
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissible) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && dismissible) onClose();
        if (e.key === 'Tab') {
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              'button:not([disabled]),input,textarea,select,[tabindex="0"]',
            ),
          );
          const first = items[0],
            last = items.at(-1);
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      <section
        className={`modal ${wide ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-heading">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          {dismissible && (
            <IconButton label="Close dialog" onClick={onClose}>
              <X size={20} />
            </IconButton>
          )}
        </div>
        {children}
      </section>
    </div>
  );
}
export function Brand({ small = false }: { small?: boolean }) {
  return (
    <span className={`brand ${small ? 'small' : ''}`}>
      <span className="brand-mark">
        <i />
        <i />
        <i />
      </span>
      {!small && 'ripple'}
      {!small && <span className="brand-period">.</span>}
    </span>
  );
}
export function EmptyArt() {
  return (
    <div className="empty-art" aria-hidden="true">
      <div className="art-orbit orbit-one" />
      <div className="art-orbit orbit-two" />
      <div className="art-bubble bubble-one">
        hey, you <span>✳</span>
      </div>
      <div className="art-bubble bubble-two">so good to see you.</div>
      <div className="art-star">✳</div>
      <div className="art-dot" />
    </div>
  );
}
