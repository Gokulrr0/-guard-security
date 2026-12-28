import { type AuditLogEvent, type Guild, type GuildAuditLogsEntry } from 'discord.js';

export interface AttributionResult {
  auditId: string;
  executorId: string | null;
  executorTag: string | null;
  reason: string | null;
}

export interface AttributionQuery {
  targetId?: string;
  channelId?: string;
  maxAgeMs?: number;
  predicate?: (entry: GuildAuditLogsEntry) => boolean;
}

export interface RawAuditEntryLike {
  id: string;
  createdTimestamp: number | null;
  executorId?: string | null;
  executor?: { id: string; tag?: string | null } | null;
  reason: string | null;
}

export class AuditAttributor {
  private readonly processed = new Map<string, number>();

  async find(
    guild: Guild,
    type: AuditLogEvent | readonly AuditLogEvent[],
    options: AttributionQuery = {},
  ): Promise<AttributionResult | null> {
    const maxAge = options.maxAgeMs ?? 12_000;
    const types = Array.isArray(type) ? [...new Set(type)] : [type as AuditLogEvent];
    const batches = await Promise.all(
      types.map((entryType) => guild.fetchAuditLogs({ type: entryType, limit: 25 }).catch(() => null)),
    );

    const merged = new Map<string, GuildAuditLogsEntry>();
    for (const batch of batches) {
      if (!batch) continue;
      for (const [, entry] of batch.entries) merged.set(entry.id, entry);
    }
    const entries = [...merged.values()].sort((a, b) => (b.createdTimestamp ?? 0) - (a.createdTimestamp ?? 0));

    const now = Date.now();
    for (const entry of entries) {
      const createdAt = entry.createdTimestamp ?? now;
      if (now - createdAt > maxAge || now - createdAt < -2_000) continue;
      const targetId = entry.targetId ?? (entry as unknown as { targetId?: string | null }).targetId;
      if (options.targetId && targetId !== options.targetId) continue;
      if (options.channelId) {
        const target = entry.target as unknown as { id?: string; channelId?: string } | null;
        const candidateChannel = target?.channelId ?? (targetId === options.channelId ? targetId : target?.id);
        if (candidateChannel !== options.channelId) continue;
      }
      if (options.predicate && !options.predicate(entry)) continue;

      const consumed = this.consume({
        id: entry.id,
        createdTimestamp: entry.createdTimestamp ?? null,
        executorId: entry.executorId ?? entry.executor?.id ?? null,
        executor: entry.executor ? { id: entry.executor.id, tag: entry.executor.tag } : null,
        reason: entry.reason,
      }, maxAge);
      if (consumed) return consumed;
    }
    return null;
  }

  consume(entry: RawAuditEntryLike, maxAgeMs = 12_000): AttributionResult | null {
    const now = Date.now();
    const createdAt = entry.createdTimestamp ?? now;
    if (now - createdAt > maxAgeMs || now - createdAt < -2_000) return null;
    this.cleanup(now);
    if (this.processed.has(entry.id)) return null;

    // Prefer the raw snowflake user_id (`executorId`); `entry.executor` can be null when the user is uncached.
    const executorId = entry.executorId ?? entry.executor?.id ?? null;
    if (!executorId) {
      // Do NOT mark as processed: an unattributed snapshot may later be resolved and retried.
      return null;
    }

    this.processed.set(entry.id, now);
    return {
      auditId: entry.id,
      executorId,
      executorTag: entry.executor?.id === executorId ? entry.executor.tag ?? null : null,
      reason: entry.reason ?? null,
    };
  }

  private cleanup(now: number): void {
    for (const [id, timestamp] of this.processed) {
      if (now - timestamp > 120_000) this.processed.delete(id);
    }
  }

  async fetchEntry(guild: Guild, type: AuditLogEvent, targetId?: string): Promise<AttributionResult | null> {
    return this.find(guild, type, { targetId });
  }
}
