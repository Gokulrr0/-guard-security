import {
  Activity,
  ArrowRight,
  BellRing,
  Check,
  CheckCircle2,
  CircleAlert,
  Lock,
  LockOpen,
  Radio,
  ScrollText,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  TriangleAlert,
  UserX,
  X,
} from 'lucide-react';
import { api, errorMessage } from '../api';
import {
  ActivityChart,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  ScoreGauge,
  Skeleton,
  SkeletonCard,
} from '../components';
import { useGuild } from '../context';
import { Callout } from '../fields';
import { AuditLogRow } from '../views';
import { cx, formatNumber } from '../utils';

export function Overview() {
  const { overview, loading, loadError, refreshAll, navigate, openLockdown, runAction, busyAction, csrfToken, notify } = useGuild();

  if (loading && !overview) {
    return (
      <div className="page-stack">
        <div className="overview-top-grid">
          <SkeletonCard lines={2} />
          <SkeletonCard lines={4} />
        </div>
        <div className="stat-grid">
          {[0, 1, 2, 3].map((i) => <Card key={i} className="skeleton-card"><Skeleton width="55%" height={13} /><Skeleton width="35%" height={30} /></Card>)}
        </div>
        <div className="overview-mid-grid">
          <SkeletonCard lines={4} />
          <SkeletonCard lines={4} />
        </div>
      </div>
    );
  }

  if (loadError && !overview) {
    return <ErrorState title="Could not load the overview" message={loadError} onRetry={() => void refreshAll()} />;
  }

  if (!overview) return null;
  const { guild, config, securityScore, securityChecks, lockdown, stats, activity, recentLogs, botHealth } = overview;
  const passedChecks = securityChecks.filter((c) => c.passed).length;
  const channelConfigured = Boolean(config.config.logging.securityLogChannelId);

  const sendTestAlert = async () => {
    await runAction('test-alert', async () => {
      await api.testAlert(guild.id, csrfToken);
    });
    notify({
      title: 'Test alert sent',
      message: channelConfigured
        ? 'Check your configured security log channel on Discord.'
        : 'The alert was dispatched, but no security log channel is configured yet.',
      tone: 'success',
    });
  };

  const statCards = [
    {
      label: 'Security events · 24h',
      value: stats.securityEvents24h,
      icon: ShieldAlert,
      target: 'logs' as const,
      hint: 'Nuke & raid signals',
    },
    {
      label: 'Automod actions · 24h',
      value: stats.automodActions24h,
      icon: Shield,
      target: 'automod' as const,
      hint: 'Spam & content enforcement',
    },
    {
      label: 'Active warnings',
      value: stats.activeWarnings,
      icon: TriangleAlert,
      target: 'cases' as const,
      hint: 'Open moderation cases',
    },
    {
      label: 'Active quarantines',
      value: stats.activeQuarantines,
      icon: UserX,
      target: 'security' as const,
      hint: 'Isolated accounts',
    },
  ];

  const permissionChecks = [
    { label: 'Manage roles', ok: botHealth.canManageRoles },
    { label: 'Ban members', ok: botHealth.canBanMembers },
    { label: 'Kick members', ok: botHealth.canKickMembers },
    { label: 'Moderate members', ok: botHealth.canModerateMembers },
    { label: 'View audit log', ok: botHealth.canViewAuditLog },
  ];

  return (
    <div className="page-stack">
      <div className="overview-top-grid">
        <Card className="score-card">
          <CardHeader title="Security posture" description={`${guild.name} · live assessment`} icon={<ShieldCheck size={18} />} />
          <ScoreGauge score={securityScore} />
          <div className="score-card__facts">
            <div><strong>{formatNumber(guild.memberCount)}</strong><span>Members</span></div>
            <div><strong>{formatNumber(guild.channelCount)}</strong><span>Channels</span></div>
            <div><strong>{formatNumber(guild.roleCount)}</strong><span>Roles</span></div>
          </div>
        </Card>

        <Card className="checks-card">
          <CardHeader
            title="Posture checklist"
            description="Concrete checks derived from your current server configuration."
            icon={<CheckCircle2 size={18} />}
            action={<Badge tone={passedChecks === securityChecks.length ? 'success' : 'warning'}>{passedChecks}/{securityChecks.length} passing</Badge>}
          />
          {securityChecks.length === 0 ? (
            <EmptyState compact title="No checks available" description="Configure protections to see your checklist here." />
          ) : (
            <ul className="checks-list">
              {securityChecks.map((check, index) => (
                <li key={`${check.label}-${index}`} className={cx('checks-list__item', check.passed ? 'is-passed' : 'is-failed')}>
                  <span className="checks-list__icon" aria-hidden="true">
                    {check.passed ? <Check size={13} strokeWidth={3} /> : <CircleAlert size={15} />}
                  </span>
                  <div>
                    <strong>{check.label}</strong>
                    <p>{check.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="stat-grid">
        {statCards.map((stat) => {
          const Icon = stat.icon;
          return (
            <button type="button" key={stat.label} className="stat-card" onClick={() => navigate(stat.target)}>
              <div className="stat-card__top">
                <span className="stat-card__icon" aria-hidden="true"><Icon size={17} /></span>
                <ArrowRight size={14} className="stat-card__arrow" aria-hidden="true" />
              </div>
              <strong className="stat-card__value">{formatNumber(stat.value)}</strong>
              <span className="stat-card__label">{stat.label}</span>
              <span className="stat-card__hint">{stat.hint}</span>
            </button>
          );
        })}
      </div>

      <div className="overview-mid-grid">
        <Card>
          <CardHeader title="Seven-day activity" description="Security and moderation events recorded by Guard." icon={<Activity size={18} />} />
          <ActivityChart activity={activity} />
        </Card>

        <Card>
          <CardHeader
            title="Bot permissions & health"
            description="Discord permissions available to Guard in this server."
            icon={<Radio size={18} />}
            action={<Badge tone={botHealth.online ? 'success' : 'danger'}>{botHealth.online ? 'Online' : 'Offline'}</Badge>}
          />
          <div className="bot-health__meta">
            <span>Gateway latency: <strong>{botHealth.online ? `${botHealth.latencyMs} ms` : '—'}</strong></span>
            <span>Highest role: <strong>{botHealth.highestRoleName || 'Unknown'}</strong></span>
          </div>
          <div className="bot-health__grid">
            {permissionChecks.map((perm) => (
              <div key={perm.label} className={cx('perm-pill', perm.ok ? 'perm-pill--ok' : 'perm-pill--missing')}>
                {perm.ok ? <Check size={13} aria-hidden="true" /> : <X size={13} aria-hidden="true" />}
                <span>{perm.label}</span>
              </div>
            ))}
          </div>
          {botHealth.missingRecommendedPermissions.length > 0 && (
            <div className="bot-health__missing">
              <strong>Missing recommended permissions</strong>
              <div className="chip-list">
                {botHealth.missingRecommendedPermissions.map((perm) => <Badge key={perm} tone="warning">{perm}</Badge>)}
              </div>
            </div>
          )}
        </Card>
      </div>

      <div className="quick-actions">
        <Card className="quick-action">
          <div className="quick-action__icon" aria-hidden="true">
            {lockdown.enabled ? <Lock size={20} /> : <LockOpen size={20} />}
          </div>
          <div className="quick-action__body">
            <h3>{lockdown.enabled ? 'Server is locked down' : 'Emergency lockdown'}</h3>
            <p>
              {lockdown.enabled
                ? lockdown.reason || 'Restrict server activity immediately if a raid is underway.'
                : 'Temporarily restrict activity while you investigate a suspected raid or nuke attempt.'}
            </p>
          </div>
          <Button
            variant={lockdown.enabled ? 'primary' : 'danger'}
            icon={lockdown.enabled ? <LockOpen size={15} /> : <Lock size={15} />}
            onClick={() => openLockdown(!lockdown.enabled)}
          >
            {lockdown.enabled ? 'Unlock' : 'Lock down'}
          </Button>
        </Card>

        <Card className="quick-action">
          <div className="quick-action__icon quick-action__icon--teal" aria-hidden="true"><BellRing size={20} /></div>
          <div className="quick-action__body">
            <h3>Test security alert</h3>
            <p>Send a sample alert to your configured security log channel to verify delivery.</p>
            {!channelConfigured && (
              <Callout tone="warning" title="No security log channel configured">
                <span>Set one in </span>
                <button type="button" className="inline-link" onClick={() => navigate('automod', 'logging')}>
                  Automod → Logging
                </button>
                <span> before relying on alerts.</span>
              </Callout>
            )}
          </div>
          <Button
            variant="secondary"
            icon={<BellRing size={15} />}
            loading={busyAction === 'test-alert'}
            disabled={busyAction === 'test-alert'}
            onClick={() => void sendTestAlert().catch((err) => notify({ title: 'Test alert failed', message: errorMessage(err), tone: 'error' }))}
          >
            Send alert
          </Button>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Recent activity"
          description="Latest audit log entries, including live events."
          icon={<ScrollText size={18} />}
          action={<Button size="sm" variant="ghost" icon={<ArrowRight size={14} />} iconPosition="end" onClick={() => navigate('logs')}>All logs</Button>}
        />
        {recentLogs.length === 0 ? (
          <EmptyState compact title="No recent events" description="Audit entries will appear here as actions occur." />
        ) : (
          <div className="log-list">
            {recentLogs.slice(0, 6).map((entry) => <AuditLogRow key={entry.id} entry={entry} compact />)}
          </div>
        )}
      </Card>

      <div className="page-footnote">
        <ShieldX size={14} aria-hidden="true" />
        <span>Guard never exposes destructive server-nuke commands. All protective actions are logged.</span>
      </div>
    </div>
  );
}
