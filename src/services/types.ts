import type { AppDatabase } from '../database';
import type { AntiRaidService } from '../security/antiRaid';
import type { AntiNukeService } from '../security/antiNuke';
import type { MessageProtectionService } from '../security/protection';
import type { AuditService } from './audit';
import type { LockdownService } from './lockdown';
import type { ModerationService } from './moderation';

export interface BotServices {
  db: AppDatabase;
  audit: AuditService;
  moderation: ModerationService;
  lockdown: LockdownService;
  antiNuke: AntiNukeService;
  antiRaid: AntiRaidService;
  protection: MessageProtectionService;
}
