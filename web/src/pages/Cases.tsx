import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Gavel, RotateCw, Search, Undo2, X } from 'lucide-react';
import { api, errorMessage } from '../api';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  PageHeading,
  Pagination,
  Skeleton,
} from '../components';
import { useGuild } from '../context';
import { DiscordUserLink } from '../views';
import { cx, formatDateTime, formatRelative, isoStringOrUndefined, prettyJson, titleCase } from '../utils';
import type { ModerationCase, PaginatedCases } from '../types';

const LIMIT = 25;

function isActiveWarning(item: ModerationCase): boolean {
  return item.active && /warn/i.test(item.action);
}

function CaseCard({
  item,
  onRevoke,
  revoking,
}: {
  item: ModerationCase;
  onRevoke: (item: ModerationCase) => void;
  revoking: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasMetadata = Boolean(item.metadata && Object.keys(item.metadata).length > 0);
  const revocable = isActiveWarning(item);

  return (
    <article className="case-card">
      <div className="case-card__head">
        <div className="case-card__title">
          <Badge tone="neutral">{titleCase(item.action)}</Badge>
          <Badge tone={item.active ? 'warning' : 'success'}>{item.active ? 'Active' : 'Resolved'}</Badge>
          <span className="mono case-card__id">#{item.id}</span>
        </div>
        <div className="case-card__head-right">
          <time dateTime={isoStringOrUndefined(item.createdAt)} title={formatDateTime(item.createdAt)}>
            {formatRelative(item.createdAt)}
          </time>
          {hasMetadata && (
            <IconButton
              label={expanded ? 'Collapse case metadata' : 'Expand case metadata'}
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </IconButton>
          )}
        </div>
      </div>

      <div className="case-card__grid">
        <div>
          <span className="meta-label">User</span>
          <DiscordUserLink id={item.userId} tag={item.userTag} />
        </div>
        <div>
          <span className="meta-label">Moderator</span>
          <DiscordUserLink id={item.moderatorId} tag={item.moderatorTag} />
        </div>
        <div className="case-card__reason">
          <span className="meta-label">Reason</span>
          <p>{item.reason || <span className="muted">No reason recorded</span>}</p>
        </div>
      </div>

      {expanded && hasMetadata && (
        <div className="case-card__metadata">
          <span className="meta-label">Metadata</span>
          <pre>{prettyJson(item.metadata)}</pre>
        </div>
      )}

      {revocable && (
        <div className="case-card__footer">
          <Button size="sm" variant="secondary" icon={<Undo2 size={14} />} loading={revoking} onClick={() => onRevoke(item)}>
            Revoke warning
          </Button>
        </div>
      )}
    </article>
  );
}

export function Cases() {
  const { guild, csrfToken, notify, runAction, liveLogs } = useGuild();
  const [actionInput, setActionInput] = useState('');
  const [action, setAction] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<PaginatedCases | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [pending, setPending] = useState<ModerationCase | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [knownActions, setKnownActions] = useState<string[]>([]);
  const lastLiveId = useRef<number | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAction(actionInput.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [actionInput]);

  const load = useCallback(async (silent = false, signal?: AbortSignal) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await api.getCases(
        guild.id,
        { limit: LIMIT, offset, action: action || undefined, search: search || undefined },
        signal,
      );
      setData(result);
      setKnownActions((prev) => {
        const set = new Set(prev);
        result.items.forEach((item) => set.add(item.action));
        return Array.from(set).sort();
      });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setError(errorMessage(err));
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [guild.id, offset, action, search]);

  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load, tick]);

  const newestLiveId = liveLogs[0]?.id ?? null;
  useEffect(() => {
    if (newestLiveId === null || offset !== 0) return;
    if (lastLiveId.current === null) {
      lastLiveId.current = newestLiveId;
      return;
    }
    if (newestLiveId === lastLiveId.current) return;
    lastLiveId.current = newestLiveId;
    const timer = window.setTimeout(() => void load(true), 800);
    return () => window.clearTimeout(timer);
  }, [newestLiveId, offset, load]);

  const hasFilters = Boolean(action || search);
  const clearFilters = () => {
    setActionInput('');
    setAction('');
    setSearchInput('');
    setSearch('');
    setOffset(0);
  };

  const confirmRevoke = async () => {
    if (!pending) return;
    const target = pending;
    setRevoking(true);
    try {
      await runAction(`revoke-${target.id}`, async () => {
        await api.revokeCase(guild.id, target.id, csrfToken);
      });
      notify({ title: 'Warning revoked', message: `Case #${target.id} is now inactive.`, tone: 'success' });
      setPending(null);
      await load(true);
    } catch (err) {
      notify({ title: 'Could not revoke warning', message: errorMessage(err), tone: 'error' });
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="Accountability"
        title="Moderation cases"
        description="Review warnings, timeouts and other recorded actions. Active warnings can be revoked with a confirmation."
      />

      <Card>
        <div className="filter-bar">
          <div className="search-wrap search-wrap--flex">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              className="input input--search"
              placeholder="Search user, moderator or reason"
              aria-label="Search cases"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <div className="search-wrap">
            <input
              type="text"
              className="input input--compact"
              list="case-actions"
              placeholder="Filter by action"
              aria-label="Filter by action"
              value={actionInput}
              onChange={(e) => setActionInput(e.target.value)}
            />
            <datalist id="case-actions">
              {knownActions.map((value) => <option key={value} value={value} />)}
            </datalist>
          </div>
          {hasFilters && (
            <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={clearFilters}>
              Clear
            </Button>
          )}
          <IconButton label="Refresh cases" onClick={() => setTick((v) => v + 1)} disabled={refreshing}>
            <RotateCw size={16} className={refreshing ? 'spin' : undefined} />
          </IconButton>
        </div>

        {error ? (
          <ErrorState message={error} onRetry={() => setTick((v) => v + 1)} />
        ) : loading && !data ? (
          <div className="skeleton-stack">
            {[0, 1, 2].map((i) => <Skeleton key={i} width="100%" height={96} />)}
          </div>
        ) : data && data.items.length > 0 ? (
          <>
            <div className={cx('case-list', refreshing && 'is-refreshing')}>
              {data.items.map((item) => (
                <CaseCard key={item.id} item={item} onRevoke={setPending} revoking={revoking && pending?.id === item.id} />
              ))}
            </div>
            <Pagination offset={data.offset} limit={data.limit} total={data.total} onPage={setOffset} busy={loading} />
          </>
        ) : (
          <EmptyState
            icon={<Gavel size={22} />}
            title={hasFilters ? 'No cases match your filters' : 'No moderation cases yet'}
            description={hasFilters ? 'Try removing a filter or searching a different term.' : 'Warnings, timeouts and other moderation actions will be listed here.'}
            action={hasFilters ? <Button variant="secondary" onClick={clearFilters}>Clear filters</Button> : undefined}
          />
        )}
      </Card>

      <ConfirmDialog
        open={Boolean(pending)}
        title="Revoke this warning?"
        description={pending ? `Case #${pending.id} for ${pending.userTag || pending.userId} will be marked inactive. The original entry remains in the audit trail.` : undefined}
        confirmLabel="Revoke warning"
        tone="danger"
        busy={revoking}
        onConfirm={() => void confirmRevoke()}
        onClose={() => !revoking && setPending(null)}
      />
    </div>
  );
}
