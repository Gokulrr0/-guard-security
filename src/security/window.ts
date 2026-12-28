interface Bucket {
  timestamps: number[];
  /** Longest window ever requested for this key, used only for memory retention. */
  retentionMs: number;
}

const MAX_RETENTION_MS = 10 * 60_000;

/**
 * In-memory per-key sliding window counters.
 * Cleanup is always performed with each bucket's own retention window so a short-window
 * feature (e.g. 2s anti-spam) can never truncate a longer-window feature (e.g. 120s anti-nuke).
 */
export class SlidingWindowCounter {
  private readonly buckets = new Map<string, Bucket>();
  private lastCleanup = Date.now();

  add(key: string, windowMs: number, now = Date.now()): number {
    if (now - this.lastCleanup > 60_000) {
      this.cleanup(now);
      this.lastCleanup = now;
    }
    const existing = this.buckets.get(key);
    const retentionMs = Math.min(MAX_RETENTION_MS, Math.max(windowMs, existing?.retentionMs ?? 0));
    const kept = (existing?.timestamps ?? []).filter((timestamp) => timestamp > now - retentionMs && timestamp <= now + 1_000);
    kept.push(now);
    this.buckets.set(key, { timestamps: kept, retentionMs });

    const cutoff = now - windowMs;
    return kept.reduce((count, timestamp) => count + (timestamp > cutoff ? 1 : 0), 0);
  }

  peek(key: string, windowMs: number, now = Date.now()): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return 0;
    const cutoff = now - windowMs;
    const active = bucket.timestamps.filter((timestamp) => timestamp > cutoff);
    if (!active.length) {
      this.buckets.delete(key);
      return 0;
    }
    return active.length;
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }

  clearPrefix(prefix: string): void {
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) this.buckets.delete(key);
    }
  }

  cleanup(now = Date.now(), _legacyMaxWindowMs?: number): void {
    for (const [key, bucket] of this.buckets) {
      const retentionMs = Math.min(MAX_RETENTION_MS, Math.max(1_000, bucket.retentionMs));
      const active = bucket.timestamps.filter((timestamp) => timestamp > now - retentionMs);
      if (active.length) this.buckets.set(key, { ...bucket, timestamps: active });
      else this.buckets.delete(key);
    }
  }
}
