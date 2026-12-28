import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Info,
  Loader2,
  RefreshCw,
  Shield,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { ApiUser, LogCategory, LogSeverity } from './types';
import type { ToastInput } from './context';
import { cx, discordAvatarUrl, formatShortDate, formatWeekday, initials, scoreLabel, titleCase } from './utils';

/* -------------------------------------------------------------------------- */
/* Brand & avatars                                                             */
/* -------------------------------------------------------------------------- */

export function Brand({
  size = 'md',
  showWordmark = true,
  className,
}: {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  className?: string;
}) {
  return (
    <span className={cx('brand', `brand--${size}`, className)}>
      <span className="brand__mark" aria-hidden="true">
        <Shield size={size === 'lg' ? 26 : size === 'sm' ? 15 : 19} strokeWidth={2.2} />
      </span>
      {showWordmark && (
        <span className="brand__word">
          Guard<span className="brand__dot">.</span>
        </span>
      )}
    </span>
  );
}

export function GuildAvatar({
  iconUrl,
  name,
  size = 40,
  className,
}: {
  iconUrl?: string | null;
  name: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [iconUrl]);
  return (
    <span
      className={cx('guild-avatar', className)}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.34)) }}
      aria-hidden="true"
    >
      {iconUrl && !failed ? (
        <img src={iconUrl} alt="" onError={() => setFailed(true)} />
      ) : (
        <span>{initials(name)}</span>
      )}
    </span>
  );
}

export function UserAvatar({
  user,
  size = 32,
  className,
}: {
  user: Pick<ApiUser, 'id' | 'username' | 'globalName' | 'avatar'>;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const url = discordAvatarUrl(user, Math.max(64, size * 2));
  useEffect(() => setFailed(false), [url]);
  const label = user.globalName || user.username;
  return (
    <span
      className={cx('user-avatar', className)}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }}
      title={label}
    >
      {url && !failed ? <img src={url} alt="" onError={() => setFailed(true)} /> : <span>{initials(label)}</span>}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Buttons & badges                                                            */
/* -------------------------------------------------------------------------- */

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
  size?: 'sm' | 'md';
  loading?: boolean;
  icon?: ReactNode;
  iconPosition?: 'start' | 'end';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  iconPosition = 'start',
  children,
  className,
  disabled,
  ...rest
}: ButtonProps) {
  const iconNode = loading ? <Loader2 size={size === 'sm' ? 14 : 16} className="spin" aria-hidden="true" /> : icon;
  return (
    <button
      type={rest.type ?? 'button'}
      className={cx('btn', `btn--${variant}`, `btn--${size}`, className)}
      disabled={disabled || loading}
      {...rest}
    >
      {iconPosition === 'start' && iconNode}
      {children && <span>{children}</span>}
      {iconPosition === 'end' && iconNode}
    </button>
  );
}

export function IconButton({
  label,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={cx('icon-btn', className)} {...rest}>
      {children}
    </button>
  );
}

export type Tone = 'neutral' | 'teal' | 'success' | 'warning' | 'danger' | 'info';

export function Badge({
  tone = 'neutral',
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span className={cx('badge', `badge--${tone}`, className)} {...rest}>
      {children}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: LogSeverity }) {
  const tone: Tone =
    severity === 'critical' ? 'danger' : severity === 'warning' ? 'warning' : severity === 'success' ? 'success' : 'info';
  return <Badge tone={tone}>{titleCase(severity)}</Badge>;
}

export function CategoryBadge({ category }: { category: LogCategory }) {
  return <Badge tone="neutral">{titleCase(category)}</Badge>;
}

export function LiveIndicator({ status, lastEventAt }: { status: string; lastEventAt?: number | null }) {
  const label =
    status === 'live'
      ? 'Live'
      : status === 'connecting'
        ? 'Connecting'
        : status === 'reconnecting'
          ? 'Reconnecting'
          : 'Live feed offline';
  const tone = status === 'live' ? 'live' : status === 'unavailable' ? 'offline' : 'pending';
  return (
    <span
      className={cx('live-indicator', `live-indicator--${tone}`)}
      title={lastEventAt ? `Last event ${new Date(lastEventAt).toLocaleTimeString()}` : label}
      role="status"
    >
      <span className="live-indicator__dot" aria-hidden="true" />
      <span className="live-indicator__label">{label}</span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Surfaces, states & skeletons                                                */
/* -------------------------------------------------------------------------- */

export function Card({
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLElement>) {
  return (
    <section className={cx('card', className)} {...rest}>
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  description,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cx('card__header', className)}>
      <div className="card__heading">
        {icon && <span className="card__icon" aria-hidden="true">{icon}</span>}
        <div>
          <h2 className="card__title">{title}</h2>
          {description && <p className="card__description">{description}</p>}
        </div>
      </div>
      {action && <div className="card__action">{action}</div>}
    </header>
  );
}

export function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1 className="page-heading__title">{title}</h1>
        {description && <p className="page-heading__description">{description}</p>}
      </div>
      {action && <div className="page-heading__action">{action}</div>}
    </div>
  );
}

export function Skeleton({ width, height = 14, className, radius }: { width?: string | number; height?: string | number; className?: string; radius?: number }) {
  return <span className={cx('skeleton', className)} style={{ width, height, borderRadius: radius }} aria-hidden="true" />;
}

export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  return (
    <Card className="skeleton-card">
      <Skeleton width="42%" height={18} />
      <Skeleton width="78%" height={12} />
      {Array.from({ length: Math.max(0, lines - 2) }).map((_, i) => (
        <Skeleton key={i} width={`${90 - i * 12}%`} height={12} />
      ))}
    </Card>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx('empty-state', compact && 'empty-state--compact')}>
      <div className="empty-state__icon" aria-hidden="true">{icon ?? <Info size={22} />}</div>
      <h3 className="empty-state__title">{title}</h3>
      {description && <p className="empty-state__description">{description}</p>}
      {action && <div className="empty-state__action">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Could not load this data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="error-state" role="alert">
      <AlertCircle size={22} aria-hidden="true" />
      <div className="error-state__body">
        <h3>{title}</h3>
        <p>{message}</p>
      </div>
      {onRetry && <Button size="sm" icon={<RefreshCw size={14} />} onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <Loader2 size={size} className="spin" aria-hidden="true" />;
}

/* -------------------------------------------------------------------------- */
/* Modal, confirm dialog & toasts                                              */
/* -------------------------------------------------------------------------- */

export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const first = dialogRef.current?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    first?.focus();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className={cx('modal', `modal--${size}`)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
      >
        <header className="modal__header">
          <div>
            <h2 id={titleId} className="modal__title">{title}</h2>
            {description && <p id={descId} className="modal__description">{description}</p>}
          </div>
          <IconButton label="Close dialog" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__footer">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

const ToastContext = createContext<((toast: ToastInput) => void) | null>(null);

export function useNotify() {
  const notify = useContext(ToastContext);
  if (!notify) throw new Error('useNotify must be used inside ToastProvider');
  return notify;
}

interface StoredToast extends ToastInput {
  id: number;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<StoredToast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((toast: ToastInput) => {
    const id = nextId.current++;
    setToasts((current) => [...current.slice(-3), { ...toast, id }]);
    window.setTimeout(() => dismiss(id), toast.tone === 'error' ? 7000 : 4500);
  }, [dismiss]);

  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div className="toast-viewport" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => {
          const tone = toast.tone ?? 'info';
          return (
            <div key={toast.id} className={cx('toast', `toast--${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
              <span className="toast__icon" aria-hidden="true">
                {tone === 'success' ? <CheckCircle2 size={18} /> : tone === 'error' ? <AlertCircle size={18} /> : tone === 'warning' ? <TriangleAlert size={18} /> : <Info size={18} />}
              </span>
              <div className="toast__body">
                <strong>{toast.title}</strong>
                {toast.message && <p>{toast.message}</p>}
              </div>
              <IconButton label="Dismiss notification" onClick={() => dismiss(toast.id)}>
                <X size={15} />
              </IconButton>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{cancelLabel}</Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={() => void onConfirm()} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="dialog-note">
        {tone === 'danger' ? <TriangleAlert size={16} aria-hidden="true" /> : <Info size={16} aria-hidden="true" />}
        <span>This action is recorded in the server audit log.</span>
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Data visualization                                                         */
/* -------------------------------------------------------------------------- */

export function ScoreGauge({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 72;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - clamped / 100);
  const { label, tone } = scoreLabel(clamped);
  return (
    <div className={cx('score-gauge', `score-gauge--${tone}`)}>
      <div className="score-gauge__ring">
        <svg viewBox="0 0 180 180" role="img" aria-label={`Security score ${clamped} out of 100, ${label}`}>
          <circle className="score-gauge__track" cx="90" cy="90" r={radius} />
          <circle
            className="score-gauge__progress"
            cx="90"
            cy="90"
            r={radius}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
          />
        </svg>
        <div className="score-gauge__center">
          <span className="score-gauge__value">{clamped}</span>
          <span className="score-gauge__max">/ 100</span>
        </div>
      </div>
      <div className="score-gauge__meta">
        <Badge tone={tone === 'good' ? 'success' : tone === 'warn' ? 'warning' : 'danger'}>{label}</Badge>
        <p>Security score</p>
      </div>
    </div>
  );
}

export function ActivityChart({ activity }: { activity: Array<{ date: string; count: number }> }) {
  const items = activity.slice(-7);
  const max = Math.max(1, ...items.map((item) => item.count));
  if (items.length === 0) {
    return <EmptyState compact title="No activity recorded yet" description="Events will appear here as Guard protects your server." />;
  }
  return (
    <div className="activity-chart" role="img" aria-label="Seven day event activity">
      {items.map((item, index) => {
        const height = Math.max(4, Math.round((item.count / max) * 100));
        const date = new Date(item.date);
        const day = Number.isNaN(date.getTime()) ? item.date : formatWeekday(date);
        const short = Number.isNaN(date.getTime()) ? '' : formatShortDate(date);
        return (
          <div className="activity-chart__col" key={`${item.date}-${index}`} title={`${short}: ${item.count} event${item.count === 1 ? '' : 's'}`}>
            <span className="activity-chart__value">{item.count}</span>
            <div className="activity-chart__track">
              <div className="activity-chart__bar" style={{ height: `${height}%` }} />
            </div>
            <span className="activity-chart__label">{day}</span>
          </div>
        );
      })}
    </div>
  );
}

export function Pagination({
  offset,
  limit,
  total,
  onPage,
  busy = false,
}: {
  offset: number;
  limit: number;
  total: number;
  onPage: (nextOffset: number) => void;
  busy?: boolean;
}) {
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + limit, total);
  const canPrev = offset > 0;
  const canNext = offset + limit < total;
  return (
    <div className="pagination">
      <span className="pagination__info">
        Showing <strong>{start}</strong>–<strong>{end}</strong> of <strong>{total}</strong>
      </span>
      <div className="pagination__controls">
        <Button size="sm" variant="secondary" disabled={!canPrev || busy} icon={<ChevronLeft size={15} />} onClick={() => onPage(Math.max(0, offset - limit))}>
          Previous
        </Button>
        <Button size="sm" variant="secondary" disabled={!canNext || busy} onClick={() => onPage(offset + limit)} icon={<ChevronRight size={15} />} iconPosition="end">
          Next
        </Button>
      </div>
    </div>
  );
}

export function OfflineIcon() {
  return <CloudOff size={18} aria-hidden="true" />;
}
