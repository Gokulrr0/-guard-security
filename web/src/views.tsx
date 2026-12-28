import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Lock,
  LockOpen,
  RefreshCw,
  ShieldAlert,
  Unlock,
  UserX,
} from 'lucide-react';
import { api, errorMessage } from './api';
import { Badge, Button, Card, CardHeader, CategoryBadge, EmptyState, ErrorState, Modal, SeverityBadge, Skeleton } from './components';
import { useGuild } from './context';
import { Callout, TextField } from './fields';
import { cx, formatDateTime, formatRelative, isSnowflake, isoStringOrUndefined, prettyJson } from './utils';
import type { AuditLogEntry, QuarantineRecord } from './types';

export function DiscordUserLink({ id, tag }: { id: string | null; tag?: string | null }) {
  if (!id) return <span className="muted">—</span>;
  if (!isSnowflake(id)) return <span className="mono">{tag || id}</span>;
  return (
    <a
      className="id-link"
      href={`https://discord.com/users/${encodeURIComponent(id)}`}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open user ${tag || id} on Discord`}
    >
      <span>{tag || id}</span>
      <ExternalLink size={11} aria-hidden="true" />
    </a>
  );
}

export function AuditLogRow({ entry, compact = false }: { entry: AuditLogEntry; compact?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <article className={cx('log-row', compact && 'log-row--compact', expanded && 'log-row--expanded')}>
      <div className="log-row__main">
        <div className="log-row__top">
          <SeverityBadge severity={entry.severity} />
          <CategoryBadge category={entry.category} />
          <span className="log-row__action" title={entry.action}>{entry.action}</span>
          <time className="log-row__time" dateTime={isoStringOrUndefined(entry.createdAt)} title={formatDateTime(entry.createdAt)}>
            {formatRelative(entry.createdAt)}
          </time>
          <button
            type="button"
            className="log-row__expand"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse log details' : 'Expand log details'}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
        <div className="log-row__meta">
          <span><span className="meta-label">Actor</span> <DiscordUserLink id={entry.actorId} tag={entry.actorTag} /></span>
          <span><span className="meta-label">Target</span> <DiscordUserLink id={entry.targetId} tag={entry.targetTag} /></span>
          {entry.reason && <span className="log-row__reason"><span className="meta-label">Reason</span> {entry.reason}</span>}
        </div>
      </div>
      {expanded && (
        <div className="log-row__details">
          <div className="log-row__detail-head">
            <span>Details</span>
            <span className="mono">Log #{entry.id}</span>
          </div>
          {entry.details && Object.keys(entry.details).length > 0 ? (
            <pre>{prettyJson(entry.details)}</pre>
          ) : (
            <p className="muted">No additional structured details recorded.</p>
          )}
        </div>
      )}
    </article>
  );
}

export function QuarantinePanel() {
  const { quarantines, quarantinesLoading, refreshQuarantines, releaseQuarantine, metadata, navigate } = useGuild();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<QuarantineRecord | null>(null);
  const [releasing, setReleasing] = useState(false);

  const load = async () => {
    setError(null);
    try {
      await refreshQuarantines();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const active = quarantines.filter((q) => q.active !== false);
  const roleName = (id: string) => metadata?.roles.find((r) => r.id === id)?.name ?? id;

  return (
    <>
      <Card className="quarantine-panel">
        <CardHeader
          title="Active quarantines"
          description="Accounts isolated by anti-nuke or anti-raid protection, restored with their previous roles on release."
          icon={<UserX size={18} />}
          action={
            <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => void load()} loading={quarantinesLoading}>
              Refresh
            </Button>
          }
        />
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : quarantinesLoading ? (
          <div className="skeleton-stack">
            <Skeleton width="60%" height={44} />
            <Skeleton width="70%" height={44} />
          </div>
        ) : active.length === 0 ? (
          <EmptyState
            compact
            icon={<ShieldAlert size={20} />}
            title="No active quarantines"
            description="No accounts are currently isolated in this server."
          />
        ) : (
          <div className="quarantine-list">
            {active.map((record) => (
              <div className="quarantine-item" key={record.userId}>
                <div className="quarantine-item__info">
                  <div className="quarantine-item__head">
                    <DiscordUserLink id={record.userId} />
                    <Badge tone="danger">Quarantined</Badge>
                    <time title={formatDateTime(record.createdAt)}>{formatRelative(record.createdAt)}</time>
                  </div>
                  <p className="quarantine-item__reason">{record.reason || 'No reason recorded.'}</p>
                  <div className="quarantine-item__roles">
                    <span className="meta-label">Previous roles</span>
                    {record.previousRoleIds.length === 0 ? (
                      <span className="muted">None</span>
                    ) : (
                      record.previousRoleIds.map((id) => <Badge key={id} tone="neutral">{roleName(id)}</Badge>)
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Unlock size={14} />}
                  onClick={() => setPending(record)}
                >
                  Release
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="card__footer">
          <Button variant="ghost" size="sm" onClick={() => navigate('cases')}>View moderation cases →</Button>
        </div>
      </Card>

      <Modal
        open={Boolean(pending)}
        title="Release from quarantine"
        description="Restore this account and its previous roles."
        size="sm"
        onClose={() => !releasing && setPending(null)}
        footer={
          <>
            <Button variant="ghost" disabled={releasing} onClick={() => setPending(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={releasing}
              onClick={() => {
                if (!pending) return;
                setReleasing(true);
                void releaseQuarantine(pending)
                  .catch(() => undefined)
                  .finally(() => {
                    setReleasing(false);
                    setPending(null);
                  });
              }}
            >
              Release account
            </Button>
          </>
        }
      >
        {pending && (
          <div className="dialog-details">
            <p>Releasing <DiscordUserLink id={pending.userId} /> will remove the quarantine role and restore:</p>
            <div className="chip-list">
              {pending.previousRoleIds.length === 0 ? (
                <span className="muted">No previous roles</span>
              ) : (
                pending.previousRoleIds.map((id) => <Badge key={id} tone="neutral">{roleName(id)}</Badge>)
              )}
            </div>
            <p className="muted">Quarantine reason: {pending.reason || 'Not provided'}</p>
          </div>
        )}
      </Modal>
    </>
  );
}

export function LockdownModal({
  open,
  enabled,
  onClose,
  onDone,
}: {
  open: boolean;
  enabled: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { guild, csrfToken, notify, runAction, refreshOverview } = useGuild();
  const [minutes, setMinutes] = useState('15');
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setMinutes('15');
      setReason('');
      setFieldError(null);
    }
  }, [open]);

  const submit = async () => {
    let parsedMinutes: number | undefined;
    if (enabled) {
      const value = Number(minutes);
      if (!Number.isInteger(value) || value < 1 || value > 1440) {
        setFieldError('Duration must be a whole number between 1 and 1440 minutes.');
        return;
      }
      parsedMinutes = value;
    }
    setBusy(true);
    try {
      await runAction('lockdown-modal', async () => {
        await api.setLockdown(
          guild.id,
          enabled
            ? { enabled: true, minutes: parsedMinutes, reason: reason.trim() || undefined }
            : { enabled: false },
          csrfToken,
        );
        await refreshOverview();
      });
      notify({
        title: enabled ? 'Server lockdown enabled' : 'Server lockdown lifted',
        message: enabled ? `Guard restricted this server for ${parsedMinutes} minutes.` : 'Normal server access has been restored.',
        tone: enabled ? 'warning' : 'success',
      });
      onDone();
      onClose();
    } catch (err) {
      notify({ title: 'Lockdown update failed', message: errorMessage(err), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={enabled ? 'Enable server lockdown' : 'Lift server lockdown'}
      description={enabled ? 'Restrict server activity for a limited time while you investigate.' : 'Restore normal permissions and channels for your members.'}
      size="sm"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button
            variant={enabled ? 'danger' : 'primary'}
            loading={busy}
            icon={enabled ? <Lock size={15} /> : <LockOpen size={15} />}
            onClick={() => void submit()}
          >
            {enabled ? 'Enable lockdown' : 'Unlock server'}
          </Button>
        </>
      }
    >
      {enabled ? (
        <div className="stack-md">
          <div className="text-field">
            <label className="field-label" htmlFor="lockdown-minutes">Duration (minutes)</label>
            <div className="input-wrap">
              <input
                id="lockdown-minutes"
                type="number"
                min={1}
                max={1440}
                className="input input--number"
                value={minutes}
                aria-invalid={Boolean(fieldError)}
                onChange={(e) => { setMinutes(e.target.value); setFieldError(null); }}
              />
              <span className="input-wrap__unit">min</span>
            </div>
            <p className="field-hint">Between 1 minute and 24 hours. Lockdown expires automatically.</p>
          </div>
          {fieldError && <p className="field-error" role="alert">{fieldError}</p>}
          <TextField
            label="Reason (optional)"
            value={reason}
            maxLength={500}
            placeholder="e.g. Suspected raid in progress"
            hint="Recorded in the audit log and shown in the lockdown banner."
            onChange={setReason}
          />
          <Callout tone="warning" title="Impact">
            Members may lose the ability to send messages, create invites, or modify content until the lockdown ends or is lifted.
          </Callout>
        </div>
      ) : (
        <div className="stack-md">
          <p>This will immediately end the active lockdown on <strong>{guild.name}</strong> and restore normal access.</p>
          <Callout tone="info">A dashboard log entry will record who lifted the lockdown.</Callout>
        </div>
      )}
    </Modal>
  );
}
