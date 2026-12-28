import type { AppDatabase } from '../database';
import type { LockdownState } from '../shared/types';
import type { AuditService } from './audit';

export class LockdownService {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly db: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  set(guildId: string, enabled: boolean, reason: string, minutes: number | undefined, actorId: string, actorTag: string): LockdownState {
    const endsAt = enabled ? Date.now() + Math.min(1440, Math.max(1, minutes ?? 15)) * 60_000 : null;
    const state = this.db.setLockdown(guildId, enabled, enabled ? reason || 'Manually enabled' : '', endsAt, actorId);
    this.scheduleExpiry(guildId, endsAt);

    this.audit.record({
      guildId,
      category: 'security',
      action: enabled ? 'lockdown_enabled' : 'lockdown_disabled',
      severity: enabled ? 'warning' : 'success',
      actorId,
      actorTag,
      reason: enabled ? reason || 'Manually enabled' : 'Lockdown lifted',
      details: { endsAt },
    });
    return state;
  }

  get(guildId: string): LockdownState {
    const state = this.db.getLockdown(guildId);
    const timer = this.timers.get(guildId);
    if (!state.enabled && timer) {
      clearTimeout(timer);
      this.timers.delete(guildId);
    }
    return state;
  }

  scheduleExpiry(guildId: string, endsAt: number | null): void {
    const previousTimer = this.timers.get(guildId);
    if (previousTimer) clearTimeout(previousTimer);
    this.timers.delete(guildId);

    if (!endsAt) return;
    const delay = endsAt - Date.now();
    if (delay <= 0) {
      this.expire(guildId);
      return;
    }
    // Node timers overflow above ~24.8 days; lockdowns max out at 24h so direct scheduling is safe.
    const timer = setTimeout(() => {
      this.timers.delete(guildId);
      this.expire(guildId);
    }, delay);
    timer.unref();
    this.timers.set(guildId, timer);
  }

  private expire(guildId: string): void {
    if (this.db.expireLockdownIfDue(guildId)) {
      this.audit.record({
        guildId,
        category: 'security',
        action: 'lockdown_expired',
        severity: 'info',
        actorId: 'system',
        actorTag: 'Guard Scheduler',
        reason: 'Temporary lockdown reached its scheduled end time.',
      });
    }
  }

  /** Reconstructs expiry timers for persisted active lockdowns after a process restart. */
  restoreTimers(): number {
    const active = this.db.listActiveLockdowns();
    for (const state of active) {
      if (state.endsAt) this.scheduleExpiry(state.guildId, state.endsAt);
    }
    return active.length;
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
