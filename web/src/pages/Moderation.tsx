import { ArrowRight, Gavel, ScrollText, ShieldCheck } from 'lucide-react';
import { Card, CardHeader, ErrorState, PageHeading, SkeletonCard } from '../components';
import { useGuild } from '../context';
import { Callout, FieldGroup, NumberField, SwitchField } from '../fields';
import { QuarantinePanel } from '../views';
import type { GuildConfig } from '../types';

export function Moderation() {
  const { draft, setDraft, setFieldError, loading, loadError, refreshAll, navigate } = useGuild();

  if (loading && !draft) {
    return (
      <div className="page-stack">
        <SkeletonCard lines={3} />
        <SkeletonCard lines={4} />
      </div>
    );
  }
  if (loadError && !draft) return <ErrorState message={loadError} onRetry={() => void refreshAll()} />;
  if (!draft) return null;

  const mod = draft.moderation;
  const patch = (next: Partial<GuildConfig['moderation']>) =>
    setDraft((prev) => (prev ? { ...prev, moderation: { ...prev.moderation, ...next } } : prev));

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="Server conduct"
        title="Moderation"
        description="Set consistent defaults for timeouts, bans and notices. Individual actions remain visible in Cases and the audit log."
      />

      <Card>
        <CardHeader
          title="Moderation defaults"
          description="Applied when moderators act through Guard commands or the dashboard."
          icon={<Gavel size={18} />}
        />
        <SwitchField
          label="Enable moderation features"
          description="Allow timeout, warning and ban actions with consistent settings."
          checked={mod.enabled}
          onChange={(enabled) => patch({ enabled })}
        />
      </Card>

      <FieldGroup title="Timeouts & bans">
        <div className="form-grid form-grid--3">
          <NumberField
            label="Default timeout"
            value={mod.defaultTimeoutMinutes}
            min={1}
            max={40320}
            unit="min"
            errorKey="moderation.defaultTimeoutMinutes"
            onError={setFieldError}
            hint="Used when no duration is specified (1–40320 minutes)."
            onChange={(defaultTimeoutMinutes) => patch({ defaultTimeoutMinutes })}
          />
          <NumberField
            label="Maximum timeout"
            value={mod.maxTimeoutMinutes}
            min={1}
            max={40320}
            unit="min"
            errorKey="moderation.maxTimeoutMinutes"
            onError={setFieldError}
            hint="Upper limit for timeouts (1–40320 minutes)."
            onChange={(maxTimeoutMinutes) => patch({ maxTimeoutMinutes })}
          />
          <NumberField
            label="Delete message history on ban"
            value={mod.deleteDaysOnBan}
            min={0}
            max={7}
            unit="days"
            errorKey="moderation.deleteDaysOnBan"
            onError={setFieldError}
            hint="0 keeps messages; up to 7 days of recent messages are deleted."
            onChange={(deleteDaysOnBan) => patch({ deleteDaysOnBan })}
          />
        </div>
        {mod.defaultTimeoutMinutes > mod.maxTimeoutMinutes && (
          <Callout tone="warning" title="Default exceeds maximum">
            Your default timeout is longer than the maximum allowed timeout. Consider lowering the default or raising the maximum before saving.
          </Callout>
        )}
      </FieldGroup>

      <FieldGroup title="Accountability & communication">
        <SwitchField
          label="DM members on action"
          description="Send a direct message explaining moderation actions and their reason."
          checked={mod.dmOnAction}
          onChange={(dmOnAction) => patch({ dmOnAction })}
        />
        <SwitchField
          label="Require a reason"
          description="Require moderators to provide a written reason before issuing actions."
          checked={mod.requireReason}
          onChange={(requireReason) => patch({ requireReason })}
        />
      </FieldGroup>

      <Card>
        <CardHeader title="Related records" description="Jump to case history or the complete audit trail." icon={<ScrollText size={18} />} />
        <div className="jump-grid">
          <button type="button" className="jump-card" onClick={() => navigate('cases')}>
            <Gavel size={18} aria-hidden="true" />
            <div><strong>Moderation cases</strong><span>Review active warnings, moderators and reasons</span></div>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
          <button type="button" className="jump-card" onClick={() => navigate('logs')}>
            <ScrollText size={18} aria-hidden="true" />
            <div><strong>Audit logs</strong><span>Search every recorded action and structured detail</span></div>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
      </Card>

      <QuarantinePanel />

      <Callout tone="info" icon={<ShieldCheck size={16} />} title="No destructive server commands">
        Guard does not provide bulk-delete, channel-destroying or server-nuke tools. Protection is limited to configurable, logged defensive responses.
      </Callout>
    </div>
  );
}
