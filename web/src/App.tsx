import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  Filter,
  Gavel,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import { api, ApiError, errorMessage } from './api';
import { Badge, Brand, Button, ConfirmDialog, GuildAvatar, IconButton, LiveIndicator, Modal, ToastProvider, UserAvatar, useNotify } from './components';
import { GuildContext } from './context';
import type { ConfirmOptions, GuildContextValue, LiveConnection } from './context';
import { Automod } from './pages/Automod';
import { AuditLogs } from './pages/AuditLogs';
import { Cases } from './pages/Cases';
import { Landing } from './pages/Landing';
import { Moderation } from './pages/Moderation';
import { Overview } from './pages/Overview';
import { Security } from './pages/Security';
import { ServerPicker } from './pages/ServerPicker';
import { LockdownModal } from './views';
import { deepEqual, discordIconUrl, formatCountdown, formatDateTime } from './utils';
import type {
  AuditLogEntry,
  ConfigEnvelope,
  GuildConfig,
  GuildMetadata,
  ManagedGuild,
  OverviewResponse,
  QuarantineRecord,
  Section,
  SessionView,
} from './types';
const SECTIONS: Array<{ id: Section; label: string; description: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', description: 'Security posture, activity and bot health', icon: LayoutDashboard },
  { id: 'security', label: 'Security', description: 'Anti-nuke and anti-raid defenses', icon: ShieldAlert },
  { id: 'automod', label: 'Automod', description: 'Anti-spam, content filter and logging', icon: Filter },
  { id: 'moderation', label: 'Moderation', description: 'Timeout, ban and notice defaults', icon: Gavel },
  { id: 'logs', label: 'Audit Logs', description: 'Searchable record of every action', icon: ScrollText },
  { id: 'cases', label: 'Cases', description: 'Warnings, timeouts and moderation history', icon: Gavel },
];

const STORAGE_KEY = 'guard:selectedGuild';

function Splash({ message, error, onRetry }: { message: string; error?: string | null; onRetry?: () => void }) {
  return (
    <div className="splash">
      <div className="splash__glow" aria-hidden="true" />
      <div className="splash__inner">
        <Brand size="lg" showWordmark={false} />
        <span className="splash__word">Guard<span>.</span></span>
        {error ? (
          <>
            <p className="splash__error" role="alert">{error}</p>
            {onRetry && <Button variant="primary" icon={<RefreshCw size={15} />} onClick={onRetry}>Try again</Button>}
          </>
        ) : (
          <>
            <span className="splash__spinner" aria-hidden="true" />
            <p className="splash__message">{message}</p>
          </>
        )}
      </div>
    </div>
  );
}

function AppInner() {
  const notify = useNotify();
  const [session, setSession] = useState<SessionView | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authTick, setAuthTick] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);

  const [guildsData, setGuildsData] = useState<{ guilds: ManagedGuild[]; inviteUrl: string } | null>(null);
  const [guildsLoading, setGuildsLoading] = useState(false);
  const [guildsError, setGuildsError] = useState<string | null>(null);
  const [guildsTick, setGuildsTick] = useState(0);

  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(true);
  const [section, setSection] = useState<Section>('overview');
  const [requestedSubTab, setRequestedSubTab] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [metadata, setMetadata] = useState<GuildMetadata | undefined>(undefined);
  const [saved, setSaved] = useState<ConfigEnvelope | null>(null);
  const [draft, setDraftState] = useState<GuildConfig | null>(null);
  const [guildLoading, setGuildLoading] = useState(false);
  const [guildLoadError, setGuildLoadError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [quarantines, setQuarantines] = useState<QuarantineRecord[]>([]);
  const [quarantinesLoading, setQuarantinesLoading] = useState(false);
  const [liveLogs, setLiveLogs] = useState<AuditLogEntry[]>([]);
  const [connection, setConnection] = useState<LiveConnection>({ status: 'connecting', lastEventAt: null });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmOptions | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [lockdownModal, setLockdownModal] = useState<boolean | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  /* ------------------------------- Auth ---------------------------------- */
  useEffect(() => {
    const controller = new AbortController();
    setAuthLoading(true);
    setAuthError(null);
    api.getMe(controller.signal)
      .then((view) => setSession(view))
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (err instanceof ApiError && err.status === 401) {
          setSession({ authenticated: false });
          return;
        }
        setAuthError(errorMessage(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setAuthLoading(false);
      });
    return () => controller.abort();
  }, [authTick]);

  useEffect(() => {
    const onSessionExpired = () => {
      setSession({ authenticated: false });
      setSelectedGuildId(null);
      setShowPicker(true);
      setOverview(null);
      setMetadata(undefined);
      setSaved(null);
      setDraftState(null);
      setLiveLogs([]);
      setGuildsData(null);
      notify({ title: 'Session expired', message: 'Your Discord session ended or was revoked. Sign in again to continue.', tone: 'warning' });
    };
    window.addEventListener('guard:session-expired', onSessionExpired);
    return () => window.removeEventListener('guard:session-expired', onSessionExpired);
  }, [notify]);

  const loadGuilds = useCallback(async (signal?: AbortSignal) => {
    setGuildsLoading(true);
    setGuildsError(null);
    try {
      const result = await api.getGuilds(signal);
      setGuildsData(result);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setGuildsError(errorMessage(err));
    } finally {
      if (!signal?.aborted) setGuildsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!session?.authenticated) return;
    const controller = new AbortController();
    void loadGuilds(controller.signal);
    return () => controller.abort();
  }, [session?.authenticated, loadGuilds, guildsTick]);

  const logout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await api.logout(session?.csrfToken);
    } catch (err) {
      notify({ title: 'Logout warning', message: errorMessage(err), tone: 'warning' });
    } finally {
      try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
      setSession({ authenticated: false });
      setGuildsData(null);
      setSelectedGuildId(null);
      setShowPicker(true);
      setOverview(null);
      setMetadata(undefined);
      setSaved(null);
      setDraftState(null);
      setLiveLogs([]);
      setConnection({ status: 'connecting', lastEventAt: null });
      setLoggingOut(false);
    }
  }, [session?.csrfToken, notify]);

  /* ----------------------------- Guild data ------------------------------ */
  const refreshOverview = useCallback(async (signal?: AbortSignal) => {
    if (!selectedGuildId) return;
    const result = await api.getOverview(selectedGuildId, signal);
    if (!signal?.aborted) setOverview(result);
  }, [selectedGuildId]);

  const refreshQuarantines = useCallback(async (signal?: AbortSignal) => {
    if (!selectedGuildId) return;
    setQuarantinesLoading(true);
    try {
      const result = await api.getQuarantines(selectedGuildId, signal);
      if (!signal?.aborted) setQuarantines(result.items ?? []);
    } finally {
      if (!signal?.aborted) setQuarantinesLoading(false);
    }
  }, [selectedGuildId]);

  const loadGuildData = useCallback(async (signal?: AbortSignal) => {
    if (!selectedGuildId) return;
    setGuildLoading(true);
    setGuildLoadError(null);
    try {
      const [ov, meta, config] = await Promise.all([
        api.getOverview(selectedGuildId, signal),
        api.getMetadata(selectedGuildId, signal),
        api.getConfig(selectedGuildId, signal),
      ]);
      if (signal?.aborted) return;
      setOverview(ov);
      setMetadata(meta);
      setSaved(config);
      setDraftState(config.config);
      setFieldErrors({});
      setSaveError(null);
      setConflict(false);
      setConflictOpen(false);
      setBannerDismissed(false);
      setLiveLogs([]);
      void refreshQuarantines(signal).catch(() => undefined);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setGuildLoadError(errorMessage(err));
    } finally {
      if (!signal?.aborted) setGuildLoading(false);
    }
  }, [selectedGuildId, refreshQuarantines]);

  useEffect(() => {
    if (!selectedGuildId || showPicker) return;
    const controller = new AbortController();
    void loadGuildData(controller.signal);
    return () => controller.abort();
  }, [selectedGuildId, showPicker, loadGuildData]);

  /* -------------------------------- SSE ---------------------------------- */
  useEffect(() => {
    if (!selectedGuildId || showPicker) return;
    setConnection({ status: 'connecting', lastEventAt: null });
    const source = new EventSource(api.eventsUrl(selectedGuildId));
    const onLog = (event: MessageEvent) => {
      try {
        const entry = JSON.parse(event.data) as AuditLogEntry;
        if (!entry || typeof entry.id !== 'number') return;
        setConnection({ status: 'live', lastEventAt: Date.now() });
        setLiveLogs((prev) => (prev.some((item) => item.id === entry.id) ? prev : [entry, ...prev].slice(0, 60)));
        setOverview((prev) => {
          if (!prev || prev.recentLogs.some((item) => item.id === entry.id)) return prev;
          return { ...prev, recentLogs: [entry, ...prev.recentLogs].slice(0, 25) };
        });
      } catch {
        // Ignore malformed SSE payloads without disrupting the connection.
      }
    };
    source.addEventListener('log', onLog);
    source.onopen = () => setConnection((prev) => ({ ...prev, status: 'live' }));
    source.onerror = () => {
      setConnection((prev) => ({
        ...prev,
        status: source.readyState === EventSource.CLOSED ? 'unavailable' : 'reconnecting',
      }));
    };
    return () => {
      source.removeEventListener('log', onLog);
      source.close();
    };
  }, [selectedGuildId, showPicker]);

  /* --------------------------- Config editing ---------------------------- */
  const setDraft = useCallback((updater: ((prev: GuildConfig | null) => GuildConfig | null) | GuildConfig | null) => {
    setDraftState(updater);
    setSaveError(null);
  }, []);

  const setFieldError = useCallback((key: string, message: string | null) => {
    setFieldErrors((prev) => {
      if (message === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  }, []);

  const dirty = Boolean(draft && saved && !deepEqual(draft, saved.config));
  const validationErrorCount = Object.values(fieldErrors).filter(Boolean).length;

  const save = useCallback(async (): Promise<boolean> => {
    if (!selectedGuildId || !draft || !saved || !dirty || saving || validationErrorCount > 0) return false;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await api.saveConfig(selectedGuildId, draft, saved.version, session?.csrfToken);
      setSaved(updated);
      setDraftState(updated.config);
      setConflict(false);
      setConflictOpen(false);
      notify({ title: 'Configuration saved', message: `Version ${updated.version} is active for this server.`, tone: 'success' });
      await refreshOverview().catch(() => undefined);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setConflictOpen(true);
        setSaveError('This server’s configuration changed since you loaded it. Reload the latest version before saving.');
      } else {
        const message = errorMessage(err);
        setSaveError(message);
        notify({ title: 'Could not save configuration', message, tone: 'error' });
      }
      return false;
    } finally {
      setSaving(false);
    }
  }, [selectedGuildId, draft, saved, dirty, saving, validationErrorCount, session?.csrfToken, notify, refreshOverview]);

  const discard = useCallback(() => {
    if (!saved) return;
    setDraftState(saved.config);
    setFieldErrors({});
    setSaveError(null);
    setConflict(false);
    setConflictOpen(false);
    notify({ title: 'Changes discarded', tone: 'info' });
  }, [saved, notify]);

  const reloadLatest = useCallback(async () => {
    await loadGuildData();
    notify({ title: 'Latest configuration loaded', tone: 'success' });
  }, [loadGuildData, notify]);

  const refreshAll = useCallback(async () => {
    await loadGuildData();
  }, [loadGuildData]);

  const runAction = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  }, []);

  const confirm = useCallback((options: ConfirmOptions) => setConfirmState(options), []);

  const releaseQuarantine = useCallback(async (record: QuarantineRecord) => {
    setConfirmState({
      title: 'Release from quarantine?',
      description: `Restore ${record.userId} and their previous roles. This will be recorded in the audit log.`,
      confirmLabel: 'Release account',
      tone: 'primary',
      onConfirm: async () => {
        try {
          await runAction(`release-${record.userId}`, async () => {
            await api.releaseQuarantine(selectedGuildId!, record.userId, session?.csrfToken);
          });
          await Promise.all([refreshQuarantines(), refreshOverview().catch(() => undefined)]);
          notify({ title: 'Account released', message: `${record.userId} has been restored.`, tone: 'success' });
        } catch (err) {
          notify({ title: 'Release failed', message: errorMessage(err), tone: 'error' });
        }
      },
    });
  }, [selectedGuildId, session?.csrfToken, runAction, refreshQuarantines, refreshOverview, notify]);

  const navigate = useCallback((next: Section, subTab?: string) => {
    setSection(next);
    setRequestedSubTab(subTab ?? null);
    setMobileNavOpen(false);
  }, []);

  const clearSubTab = useCallback(() => setRequestedSubTab(null), []);
  const goToServerPicker = useCallback(() => setShowPicker(true), []);

  /* ---------------------------- Render flow ------------------------------ */
  if (authLoading) return <Splash message="Loading your security workspace" />;
  if (authError) return <Splash message="" error={authError} onRetry={() => setAuthTick((v) => v + 1)} />;
  if (!session) return <Splash message="Connecting to Guard" />;

  const loginError = new URLSearchParams(window.location.search).get('login');

  if (!session.authenticated) return <Landing loginError={loginError} />;

  const user = session.user ?? { id: '', username: 'Discord user', globalName: null, avatar: null };

  if (!guildsData) {
    return (
      <div className="app-loading">
        <Brand size="md" />
        {guildsError ? (
          <div className="app-loading__error">
            <p role="alert">{guildsError}</p>
            <Button variant="primary" icon={<RefreshCw size={15} />} onClick={() => setGuildsTick((v) => v + 1)}>Retry</Button>
          </div>
        ) : (
          <p>Loading your servers…</p>
        )}
      </div>
    );
  }

  const selectedGuild = guildsData.guilds.find((g) => g.id === selectedGuildId) ?? null;

  if (showPicker || !selectedGuild) {
    return (
      <ServerPicker
        guilds={guildsData.guilds}
        inviteUrl={guildsData.inviteUrl}
        user={user}
        onSelect={(guild) => {
          if (!guild.botPresent) {
            notify({ title: 'Invite Guard first', message: 'Install Guard in this server, then refresh the server list.', tone: 'info' });
            return;
          }
          setSelectedGuildId(guild.id);
          try { window.localStorage.setItem(STORAGE_KEY, guild.id); } catch { /* storage unavailable */ }
          setShowPicker(false);
          setSection('overview');
          setRequestedSubTab(null);
        }}
        onLogout={() => void logout()}
        loggingOut={loggingOut}
      />
    );
  }

  const sectionInfo = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0];
  const lockdown = overview?.lockdown;
  const showLockdownBanner = Boolean(lockdown?.enabled) && !bannerDismissed;

  const contextValue: GuildContextValue = {
    guild: selectedGuild,
    overview,
    metadata,
    saved,
    draft,
    setDraft,
    loading: guildLoading,
    loadError: guildLoadError,
    dirty,
    saving,
    saveError,
    conflict,
    fieldErrors,
    setFieldError,
    save,
    discard,
    reloadLatest,
    refreshOverview,
    refreshAll,
    refreshQuarantines,
    quarantines,
    quarantinesLoading,
    releaseQuarantine,
    liveLogs,
    connection,
    section,
    requestedSubTab,
    navigate,
    clearSubTab,
    csrfToken: session.csrfToken,
    notify,
    confirm,
    openLockdown: (enabled) => setLockdownModal(enabled),
    busyAction,
    runAction,
    goToServerPicker,
  };

  const navButton = (item: (typeof SECTIONS)[number], compact = false) => {
    const Icon = item.icon;
    const active = section === item.id;
    return (
      <button
        key={item.id}
        type="button"
        className={`nav-item${active ? ' nav-item--active' : ''}${compact ? ' nav-item--compact' : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => navigate(item.id)}
      >
        <Icon size={17} aria-hidden="true" />
        <span>{item.label}</span>
      </button>
    );
  };

  return (
    <GuildContext.Provider value={contextValue}>
      <div className="app-shell">
        {mobileNavOpen && <div className="drawer-backdrop" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />}
        <aside className={`sidebar${mobileNavOpen ? ' sidebar--open' : ''}`} aria-label="Primary navigation">
          <div className="sidebar__top">
            <Brand size="md" />
            <IconButton label="Close navigation" className="sidebar__close" onClick={() => setMobileNavOpen(false)}>
              <X size={18} />
            </IconButton>
          </div>

          <button type="button" className="server-switcher" onClick={goToServerPicker}>
            <GuildAvatar iconUrl={discordIconUrl(selectedGuild)} name={selectedGuild.name} size={34} />
            <span className="server-switcher__info">
              <span className="server-switcher__label">Current server</span>
              <strong title={selectedGuild.name}>{selectedGuild.name}</strong>
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>

          <nav className="sidebar__nav" aria-label="Sections">
            <div className="sidebar__nav-label">Control plane</div>
            {SECTIONS.map((item) => navButton(item))}
          </nav>

          <div className="sidebar__footer">
            {overview && (
              <div className="sidebar__score">
                <div className="sidebar__score-head">
                  <span>Security score</span>
                  <strong>{overview.securityScore}/100</strong>
                </div>
                <div className="sidebar__score-track">
                  <div className="sidebar__score-fill" style={{ width: `${Math.max(0, Math.min(100, overview.securityScore))}%` }} />
                </div>
              </div>
            )}
            <span className="sidebar__tag">Per-server control plane</span>
          </div>
        </aside>

        <div className="app-main">
          <header className="app-header">
            <div className="app-header__left">
              <IconButton label="Open navigation" className="app-header__menu" onClick={() => setMobileNavOpen(true)}>
                <Menu size={20} />
              </IconButton>
              <div className="app-header__section">
                <span className="eyebrow">{sectionInfo.description}</span>
                <h1>{sectionInfo.label}</h1>
              </div>
            </div>
            <div className="app-header__right">
              <div className="app-header__guild" title={selectedGuild.name}>
                <GuildAvatar iconUrl={discordIconUrl(selectedGuild, 64)} name={selectedGuild.name} size={28} />
                <span>{selectedGuild.name}</span>
              </div>
              <LiveIndicator status={connection.status} lastEventAt={connection.lastEventAt} />
              <div className="app-header__user" title={user.globalName || user.username}>
                <UserAvatar user={user} size={30} />
                <span>{user.globalName || user.username}</span>
              </div>
              <IconButton label="Log out" onClick={() => void logout()} disabled={loggingOut}>
                <LogOut size={17} />
              </IconButton>
            </div>
          </header>

          <nav className="mobile-nav" aria-label="Mobile sections">
            {SECTIONS.map((item) => navButton(item, true))}
          </nav>

          {showLockdownBanner && lockdown && (
            <div className="lockdown-banner" role="alert">
              <span className="lockdown-banner__icon" aria-hidden="true"><Lock size={18} /></span>
              <div className="lockdown-banner__body">
                <strong>Server lockdown active</strong>
                <span>
                  {lockdown.reason && `${lockdown.reason} · `}
                  {formatCountdown(lockdown.endsAt)}
                  {lockdown.updatedBy && ` · by ${lockdown.updatedBy}`}
                  {lockdown.endsAt && ` · expires ${formatDateTime(lockdown.endsAt)}`}
                </span>
              </div>
              <Button size="sm" variant="primary" icon={<Lock size={14} />} onClick={() => setLockdownModal(false)}>
                Unlock
              </Button>
              <IconButton label="Dismiss lockdown banner" onClick={() => setBannerDismissed(true)}>
                <X size={16} />
              </IconButton>
            </div>
          )}

          {conflict && (
            <div className="conflict-banner" role="alert">
              <TriangleAlert size={18} aria-hidden="true" />
              <div>
                <strong>Configuration conflict</strong>
                <span>Someone else updated this server’s configuration. Reload the latest version to avoid overwriting their changes.</span>
              </div>
              <Button size="sm" variant="primary" icon={<RefreshCw size={14} />} onClick={() => void reloadLatest()}>
                Reload latest
              </Button>
            </div>
          )}

          <main className="app-content" id="main-content">
            {section === 'overview' && <Overview key={`${selectedGuild.id}-overview`} />}
            {section === 'security' && <Security key={`${selectedGuild.id}-security`} />}
            {section === 'automod' && <Automod key={`${selectedGuild.id}-automod`} />}
            {section === 'moderation' && <Moderation key={`${selectedGuild.id}-moderation`} />}
            {section === 'logs' && <AuditLogs key={`${selectedGuild.id}-logs`} />}
            {section === 'cases' && <Cases key={`${selectedGuild.id}-cases`} />}
          </main>

          {(dirty || saveError) && (
            <div className="save-bar" role="region" aria-label="Configuration changes">
              <div className="save-bar__info">
                {conflict ? <TriangleAlert size={18} aria-hidden="true" /> : <Badge tone={validationErrorCount > 0 ? 'warning' : 'teal'}>Unsaved</Badge>}
                <div title={Object.values(fieldErrors).join('\n') || undefined}>
                  <strong>{conflict ? 'Save blocked by conflict' : dirty ? 'You have unsaved changes' : 'Save failed'}</strong>
                  <span>
                    {validationErrorCount > 0
                      ? `${validationErrorCount} field${validationErrorCount === 1 ? '' : 's'} need attention (${Object.values(fieldErrors)[0]}). `
                      : ''}
                    {saveError || `Configuration version ${saved?.version ?? 0} is currently active.`}
                  </span>
                </div>
              </div>
              <div className="save-bar__actions">
                {conflict && (
                  <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => void reloadLatest()}>
                    Reload latest
                  </Button>
                )}
                <Button size="sm" variant="ghost" icon={<Undo2 size={14} />} onClick={discard} disabled={saving}>
                  Discard
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={saving}
                  disabled={!dirty || validationErrorCount > 0 || conflict}
                  onClick={() => void save()}
                >
                  Save changes
                </Button>
              </div>
            </div>
          )}
        </div>

        <LockdownModal
          open={lockdownModal !== null}
          enabled={lockdownModal === true}
          onClose={() => setLockdownModal(null)}
          onDone={() => setBannerDismissed(false)}
        />

        <Modal
          open={conflictOpen}
          title="Configuration was updated elsewhere"
          description="Your local draft is based on an older version of this server’s configuration."
          size="sm"
          onClose={() => setConflictOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConflictOpen(false)}>Keep my draft</Button>
              <Button variant="primary" icon={<RefreshCw size={14} />} onClick={() => void reloadLatest()}>
                Reload latest
              </Button>
            </>
          }
        >
          <p>
            Saving now could overwrite changes made by another administrator or during an automated update.
            Reload the latest version, then reapply your edits if needed.
          </p>
          {saveError && <p className="field-error">{saveError}</p>}
        </Modal>

        <ConfirmDialog
          open={Boolean(confirmState)}
          title={confirmState?.title ?? ''}
          description={confirmState?.description}
          confirmLabel={confirmState?.confirmLabel}
          cancelLabel={confirmState?.cancelLabel}
          tone={confirmState?.tone}
          busy={confirmBusy}
          onClose={() => !confirmBusy && setConfirmState(null)}
          onConfirm={async () => {
            if (!confirmState) return;
            setConfirmBusy(true);
            try {
              await confirmState.onConfirm();
              setConfirmState(null);
            } catch {
              // Keep dialog open on failure; handlers surface their own error toast.
            } finally {
              setConfirmBusy(false);
            }
          }}
        />
      </div>
    </GuildContext.Provider>
  );
}

export function App() {
  return (
    <ToastProvider>
      <div className="app">
        <AppInner />
      </div>
    </ToastProvider>
  );
}
