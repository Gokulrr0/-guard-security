import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCw, ScrollText, Search, SlidersHorizontal, X } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Button, Card, EmptyState, ErrorState, IconButton, PageHeading, Pagination, Skeleton } from '../components';
import { useGuild } from '../context';
import { AuditLogRow } from '../views';
import { LOG_CATEGORIES, LOG_SEVERITIES, titleCase } from '../utils';
import type { PaginatedLogs } from '../types';

const LIMIT = 50;

export function AuditLogs() {
  const { guild, liveLogs } = useGuild();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [severity, setSeverity] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<PaginatedLogs | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const lastLiveId = useRef<number | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async (silent = false, signal?: AbortSignal) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await api.getLogs(
        guild.id,
        {
          limit: LIMIT,
          offset,
          category: category || undefined,
          severity: severity || undefined,
          search: search || undefined,
        },
        signal,
      );
      setData(result);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(errorMessage(err));
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [guild.id, offset, category, severity, search]);

  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load, tick]);

  // Refresh silently when a new live SSE event arrives on the first page.
  const newestLiveId = liveLogs[0]?.id ?? null;
  useEffect(() => {
    if (newestLiveId === null || offset !== 0) return;
    if (lastLiveId.current === null) {
      lastLiveId.current = newestLiveId;
      return;
    }
    if (newestLiveId === lastLiveId.current) return;
    lastLiveId.current = newestLiveId;
    const timer = window.setTimeout(() => void load(true), 600);
    return () => window.clearTimeout(timer);
  }, [newestLiveId, offset, load]);

  const hasFilters = Boolean(search || category || severity);
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setCategory('');
    setSeverity('');
    setOffset(0);
  };

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="Transparency"
        title="Audit logs"
        description="Every automated protection, moderation action and dashboard change, with the actor, reason and structured detail."
      />

      <Card>
        <div className="filter-bar">
          <div className="search-wrap search-wrap--flex">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              className="input input--search"
              placeholder="Search action, actor, target or reason"
              aria-label="Search audit logs"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <select
            className="input input--select input--compact"
            aria-label="Filter by category"
            value={category}
            onChange={(e) => { setCategory(e.target.value); setOffset(0); }}
          >
            <option value="">All categories</option>
            {LOG_CATEGORIES.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
          </select>
          <select
            className="input input--select input--compact"
            aria-label="Filter by severity"
            value={severity}
            onChange={(e) => { setSeverity(e.target.value); setOffset(0); }}
          >
            <option value="">All severities</option>
            {LOG_SEVERITIES.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
          </select>
          {hasFilters && (
            <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={clearFilters}>
              Clear
            </Button>
          )}
          <IconButton label="Refresh audit logs" onClick={() => setTick((v) => v + 1)} disabled={refreshing}>
            <RotateCw size={16} className={refreshing ? 'spin' : undefined} />
          </IconButton>
        </div>

        {error ? (
          <ErrorState message={error} onRetry={() => setTick((v) => v + 1)} />
        ) : loading && !data ? (
          <div className="skeleton-stack">
            {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} width="100%" height={58} />)}
          </div>
        ) : data && data.items.length > 0 ? (
          <>
            <div className={refreshing ? 'is-refreshing' : undefined}>
              <div className="log-list">
                {data.items.map((entry) => <AuditLogRow key={entry.id} entry={entry} />)}
              </div>
            </div>
            <Pagination
              offset={data.offset}
              limit={data.limit}
              total={data.total}
              onPage={setOffset}
              busy={loading}
            />
          </>
        ) : (
          <EmptyState
            icon={<ScrollText size={22} />}
            title={hasFilters ? 'No logs match your filters' : 'No audit logs yet'}
            description={hasFilters ? 'Try clearing a filter or broadening your search.' : 'Actions taken by Guard and your moderators will appear here.'}
            action={hasFilters ? <Button variant="secondary" onClick={clearFilters}>Clear filters</Button> : undefined}
          />
        )}
      </Card>

      <p className="page-footnote">
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>Showing up to {LIMIT} entries per page. Expand any row to view its structured JSON details.</span>
      </p>
    </div>
  );
}
