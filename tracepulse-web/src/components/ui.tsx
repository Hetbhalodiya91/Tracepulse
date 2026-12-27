import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Moon, Sun, X } from 'lucide-react';
import { useThemeStore } from '../stores/themeStore';

/**
 * Accessible light/dark mode toggle using the shared theme store.
 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={compact ? 'tp-icon-button' : 'tp-button'}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      {isDark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
      {!compact && <span>{isDark ? 'Light mode' : 'Dark mode'}</span>}
    </button>
  );
}

/**
 * Subtle shimmer skeleton block for loading states.
 */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`tp-skeleton ${className}`} />;
}

/**
 * Multi-card loading skeleton matching dashboard cards/lists.
 */
export function PanelSkeleton({ rows = 3, label = 'Loading…' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="tp-panel space-y-4 p-5">
      <span className="visually-hidden">{label}</span>
      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-5 w-40 rounded-md" />
        <Skeleton className="h-4 w-24 rounded-md" />
      </div>
      <div className="space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}

/**
 * Semantic status pill used across tables, cards, and health checks.
 */
export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral' | 'primary';

export function StatusBadge({
  tone = 'neutral',
  dot = false,
  children,
}: {
  tone?: StatusTone;
  dot?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="tp-badge" data-tone={tone}>
      {dot && <span className="tp-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

/**
 * Consistent, friendly empty state with optional icon and action.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="tp-empty">
      {icon && <div className="tp-empty-icon" aria-hidden="true">{icon}</div>}
      <p className="tp-empty-title">{title}</p>
      {description && <p className="tp-empty-desc">{description}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

/**
 * Shared viewport-fixed slide-over drawer with sticky header, scrollable body, and sticky footer.
 */
export function SlideOverDrawer({
  open,
  title,
  subtitle,
  onClose,
  headerExtra,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ background: 'var(--tp-backdrop)', backdropFilter: 'blur(4px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex h-dvh w-[460px] max-w-[92vw] flex-col border-s"
        style={{
          borderColor: 'var(--tp-border-strong)',
          background: 'var(--tp-surface)',
          boxShadow: 'var(--tp-shadow-dialog)',
        }}
      >
        <header className="shrink-0 space-y-2 border-b p-4" style={{ borderColor: 'var(--tp-border)' }}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-white">{title}</h2>
              {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
            </div>
            <button type="button" className="tp-icon-button h-8 w-8 shrink-0" aria-label={`Close ${title}`} onClick={onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          {headerExtra}
        </header>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          <footer className="shrink-0 border-t p-3" style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface)' }}>
            {footer}
          </footer>
        )}
      </aside>
    </div>,
    document.body,
  );
}
