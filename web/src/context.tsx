import { createContext, useContext } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type {
  AuditLogEntry,
  ConfigEnvelope,
  GuildConfig,
  GuildMetadata,
  ManagedGuild,
  OverviewResponse,
  QuarantineRecord,
  Section,
} from './types';

export interface ToastInput {
  title: string;
  message?: string;
  tone?: 'success' | 'error' | 'info' | 'warning';
}

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  onConfirm: () => void | Promise<void>;
}

export interface LiveConnection {
  status: 'connecting' | 'live' | 'reconnecting' | 'unavailable';
  lastEventAt: number | null;
}

export interface GuildContextValue {
  guild: ManagedGuild;
  overview: OverviewResponse | null;
  metadata: GuildMetadata | undefined;
  saved: ConfigEnvelope | null;
  draft: GuildConfig | null;
  setDraft: Dispatch<SetStateAction<GuildConfig | null>>;
  loading: boolean;
  loadError: string | null;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  conflict: boolean;
  fieldErrors: Record<string, string>;
  setFieldError: (key: string, message: string | null) => void;
  save: () => Promise<boolean>;
  discard: () => void;
  reloadLatest: () => Promise<void>;
  refreshOverview: () => Promise<void>;
  refreshAll: () => Promise<void>;
  refreshQuarantines: () => Promise<void>;
  quarantines: QuarantineRecord[];
  quarantinesLoading: boolean;
  releaseQuarantine: (record: QuarantineRecord) => Promise<void>;
  liveLogs: AuditLogEntry[];
  connection: LiveConnection;
  section: Section;
  requestedSubTab: string | null;
  navigate: (section: Section, subTab?: string) => void;
  clearSubTab: () => void;
  csrfToken?: string;
  notify: (toast: ToastInput) => void;
  confirm: (options: ConfirmOptions) => void;
  openLockdown: (enabled: boolean) => void;
  busyAction: string | null;
  runAction: (key: string, fn: () => Promise<void>) => Promise<void>;
  goToServerPicker: () => void;
}

export const GuildContext = createContext<GuildContextValue | null>(null);

export function useGuild(): GuildContextValue {
  const value = useContext(GuildContext);
  if (!value) throw new Error('useGuild must be used inside a GuildContext provider');
  return value;
}
