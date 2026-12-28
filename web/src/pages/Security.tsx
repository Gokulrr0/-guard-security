import { useState } from 'react';
import { ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { Card, CardHeader, ErrorState, PageHeading, SkeletonCard } from '../components';
import { useGuild } from '../context';
import { Callout, ChoiceField, FieldGroup, NumberField, SelectField, SnowflakeChips, SwitchField } from '../fields';
import { QuarantinePanel } from '../views';
import { channelOptions, cx, roleOptions } from '../utils';
import type { GuildConfig } from '../types';

type SecurityTab = 'nuke' | 'raid';

const NUKE_THRESHOLDS: Array<{
  key: keyof Pick<
    GuildConfig['antiNuke'],
    | 'bansThreshold'
    | 'kicksThreshold'
    | 'channelDeletesThreshold'
    | 'roleDeletesThreshold'
    | 'channelCreatesThreshold'
    | 'roleCreatesThreshold'
    | 'permissionChangesThreshold'
    | 'webhookChangesThreshold'
  >;
  label: string;
  min: number;
  max: number;
  hint: string;
}> = [
  { key: 'bansThreshold', label: 'Bans', min: 1, max: 100, hint: 'Members banned in the window' },
  { key: 'kicksThreshold', label: 'Kicks', min: 1, max: 100, hint: 'Members kicked in the window' },
  { key: 'channelDeletesThreshold', label: 'Channel deletes', min: 1, max: 100, hint: 'Channels removed' },
  { key: 'roleDeletesThreshold', label: 'Role deletes', min: 1, max: 100, hint: 'Roles removed' },
  { key: 'channelCreatesThreshold', label: 'Channel creates', min: 2, max: 100, hint: 'Channels created' },
  { key: 'roleCreatesThreshold', label: 'Role creates', min: 2, max: 100, hint: 'Roles created' },
  { key: 'permissionChangesThreshold', label: 'Permission changes', min: 1, max: 100, hint: 'Role/channel overwrites' },
  { key: 'webhookChangesThreshold', label: 'Webhook changes', min: 1, max: 100, hint: 'Webhooks created or edited' },
];

export function Security() {
  const { draft, setDraft, metadata, setFieldError, loading, loadError, refreshAll } = useGuild();
  const [tab, setTab] = useState<SecurityTab>('nuke');

  if (loading && !draft) {
    return (
      <div className="page-stack">
        <SkeletonCard lines={3} />
        <SkeletonCard lines={5} />
      </div>
    );
  }
  if (loadError && !draft) return <ErrorState message={loadError} onRetry={() => void refreshAll()} />;
  if (!draft) return null;

  const nuke = draft.antiNuke;
  const raid = draft.antiRaid;
  const roles = roleOptions(metadata, '');
  const channels = channelOptions(metadata, '', 'text');

  const patchNuke = (patch: Partial<GuildConfig['antiNuke']>) =>
    setDraft((prev) => (prev ? { ...prev, antiNuke: { ...prev.antiNuke, ...patch } } : prev));
  const patchRaid = (patch: Partial<GuildConfig['antiRaid']>) =>
    setDraft((prev) => (prev ? { ...prev, antiRaid: { ...prev.antiRaid, ...patch } } : prev));

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="Defense systems"
        title="Security"
        description="Tune automatic responses to destructive permission abuse and sudden join surges. Changes apply only after you save."
      />

      <div className="subtabs" role="tablist" aria-label="Security sections">
        <button type="button" role="tab" aria-selected={tab === 'nuke'} className={cx('subtab', tab === 'nuke' && 'subtab--active')} onClick={() => setTab('nuke')}>
          <ShieldAlert size={16} aria-hidden="true" /> Anti-Nuke
        </button>
        <button type="button" role="tab" aria-selected={tab === 'raid'} className={cx('subtab', tab === 'raid' && 'subtab--active')} onClick={() => setTab('raid')}>
          <Users size={16} aria-hidden="true" /> Anti-Raid
        </button>
      </div>

      {tab === 'nuke' ? (
        <div className="page-stack">
          <Card>
            <CardHeader
              title="Anti-nuke protection"
              description={`React when rapid administrative changes cross your configured thresholds within a ${nuke.windowSeconds}-second window.`}
              icon={<ShieldAlert size={18} />}
            />
            <SwitchField
              label="Enable anti-nuke"
              description="Monitor destructive moderation and server-structure events in real time."
              checked={nuke.enabled}
              onChange={(enabled) => patchNuke({ enabled })}
            />
          </Card>

          <FieldGroup title="Detection window & thresholds" description="A trigger fires when any single category exceeds its threshold inside the rolling window.">
            <div className="form-grid form-grid--2">
              <NumberField
                label="Rolling window"
                value={nuke.windowSeconds}
                min={3}
                max={120}
                unit="sec"
                errorKey="antiNuke.windowSeconds"
                onError={setFieldError}
                hint="How far back Guard counts events (3–120 seconds)."
                onChange={(windowSeconds) => patchNuke({ windowSeconds })}
              />
            </div>
            <div className="form-grid form-grid--2">
              {NUKE_THRESHOLDS.map((item) => (
                <NumberField
                  key={item.key}
                  label={item.label}
                  value={nuke[item.key]}
                  min={item.min}
                  max={item.max}
                  errorKey={`antiNuke.${item.key}`}
                  onError={setFieldError}
                  hint={item.hint}
                  onChange={(value) => patchNuke({ [item.key]: value })}
                />
              ))}
            </div>
          </FieldGroup>

          <FieldGroup title="Response" description="Decide what happens when a threshold is crossed.">
            <div className="form-grid form-grid--2">
              <ChoiceField
                label="Punishment"
                value={nuke.punishment}
                options={[
                  { value: 'remove_roles', label: 'Remove roles', description: 'Strip the actor’s configurable roles — the least disruptive response.' },
                  { value: 'quarantine', label: 'Quarantine', description: 'Isolate the actor using a quarantine role and store their previous roles.' },
                  { value: 'ban', label: 'Ban', description: 'Immediately ban the actor from the server.' },
                ]}
                onChange={(value) => patchNuke({ punishment: value as GuildConfig['antiNuke']['punishment'] })}
              />
              <NumberField
                label="Lockdown duration"
                value={nuke.lockdownMinutes}
                min={1}
                max={1440}
                unit="min"
                errorKey="antiNuke.lockdownMinutes"
                onError={setFieldError}
                hint="Applied automatically when lockdown-on-trigger is enabled (1–1440 minutes)."
                onChange={(lockdownMinutes) => patchNuke({ lockdownMinutes })}
              />
            </div>

            {nuke.punishment === 'ban' && (
              <Callout tone="danger" title="Automatic bans are high-impact">
                Ban permanently removes the triggering account from the server unless manually unbanned by a moderator.
                Keep thresholds conservative, configure your alert channel, and maintain trusted-user exemptions.
              </Callout>
            )}
            {nuke.punishment === 'quarantine' && !nuke.quarantineRoleId && (
              <Callout tone="warning" title="Quarantine role not set">
                Choose a quarantine role below so isolated accounts can be handled safely and released with their original roles.
              </Callout>
            )}

            <SwitchField
              label="Enable lockdown on trigger"
              description="Automatically lock down the server when anti-nuke fires, then lift it after the configured duration."
              checked={nuke.enableLockdownOnTrigger}
              onChange={(enableLockdownOnTrigger) => patchNuke({ enableLockdownOnTrigger })}
            />

            <div className="form-grid form-grid--3">
              <SelectField
                label="Quarantine role"
                value={nuke.quarantineRoleId}
                options={roleOptions(metadata, nuke.quarantineRoleId)}
                onChange={(quarantineRoleId) => patchNuke({ quarantineRoleId })}
                hint="Applied to quarantined accounts."
              />
              <SelectField
                label="Alert channel"
                value={nuke.alertChannelId}
                options={channelOptions(metadata, nuke.alertChannelId, 'text')}
                onChange={(alertChannelId) => patchNuke({ alertChannelId })}
                hint="Where detection alerts are posted."
              />
              <SelectField
                label="Alert role"
                value={nuke.alertRoleId}
                options={roles}
                onChange={(alertRoleId) => patchNuke({ alertRoleId })}
                hint="Pinged when an alert is sent."
              />
            </div>
          </FieldGroup>

          <FieldGroup title="Trusted users" description="Explicit per-server exemptions configured by administrators.">
            <SnowflakeChips
              label="Trusted user IDs"
              values={nuke.trustedUserIds}
              onChange={(trustedUserIds) => patchNuke({ trustedUserIds })}
              placeholder="Paste a Discord user ID and press Enter"
              hint="These are server-configured exemptions that you explicitly enter in this panel — not global bot-owner access. Trusted accounts are ignored by anti-nuke detection."
            />
          </FieldGroup>
        </div>
      ) : (
        <div className="page-stack">
          <Card>
            <CardHeader
              title="Anti-raid protection"
              description="Detect coordinated join bursts and apply the response you choose."
              icon={<Users size={18} />}
            />
            <SwitchField
              label="Enable anti-raid"
              description="Watch incoming joins and optionally enforce a minimum account age."
              checked={raid.enabled}
              onChange={(enabled) => patchRaid({ enabled })}
            />
          </Card>

          <FieldGroup title="Join spike detection">
            <div className="form-grid form-grid--3">
              <NumberField
                label="Join threshold"
                value={raid.joinThreshold}
                min={2}
                max={200}
                unit="joins"
                errorKey="antiRaid.joinThreshold"
                onError={setFieldError}
                hint="Number of joins that triggers the response (2–200)."
                onChange={(joinThreshold) => patchRaid({ joinThreshold })}
              />
              <NumberField
                label="Join window"
                value={raid.joinWindowSeconds}
                min={3}
                max={300}
                unit="sec"
                errorKey="antiRaid.joinWindowSeconds"
                onError={setFieldError}
                hint="Time window for counting joins (3–300 seconds)."
                onChange={(joinWindowSeconds) => patchRaid({ joinWindowSeconds })}
              />
              <NumberField
                label="Lockdown duration"
                value={raid.lockdownMinutes}
                min={1}
                max={1440}
                unit="min"
                errorKey="antiRaid.lockdownMinutes"
                onError={setFieldError}
                hint="Used when the response is Lockdown (1–1440 minutes)."
                onChange={(lockdownMinutes) => patchRaid({ lockdownMinutes })}
              />
            </div>
            <ChoiceField
              label="Response to a raid"
              value={raid.action}
              options={[
                { value: 'alert', label: 'Alert only', description: 'Notify your alert channel and role without restricting members.' },
                { value: 'lockdown', label: 'Lockdown', description: 'Temporarily lock the server for the configured duration.' },
                { value: 'quarantine', label: 'Quarantine new joins', description: 'Apply the quarantine role to accounts joining during the raid window.' },
              ]}
              onChange={(value) => patchRaid({ action: value as GuildConfig['antiRaid']['action'] })}
            />
            {raid.action === 'quarantine' && !raid.quarantineRoleId && (
              <Callout tone="warning" title="Quarantine role required">
                Select a quarantine role below before relying on quarantine as a raid response.
              </Callout>
            )}
          </FieldGroup>

          <FieldGroup title="Account age gate">
            <SwitchField
              label="Minimum account age"
              description="Block or isolate accounts whose Discord account is newer than the specified age."
              checked={raid.minAccountAgeEnabled}
              onChange={(minAccountAgeEnabled) => patchRaid({ minAccountAgeEnabled })}
            />
            <NumberField
              label="Minimum age in days"
              value={raid.minAccountAgeDays}
              min={0}
              max={365}
              unit="days"
              integer={false}
              errorKey="antiRaid.minAccountAgeDays"
              onError={setFieldError}
              hint="Only enforced when minimum account age is enabled (0–365 days)."
              onChange={(minAccountAgeDays) => patchRaid({ minAccountAgeDays })}
            />
          </FieldGroup>

          <FieldGroup title="Response targets">
            <div className="form-grid form-grid--3">
              <SelectField
                label="Quarantine role"
                value={raid.quarantineRoleId}
                options={roleOptions(metadata, raid.quarantineRoleId)}
                onChange={(quarantineRoleId) => patchRaid({ quarantineRoleId })}
                hint="Role assigned to quarantined accounts."
              />
              <SelectField
                label="Alert channel"
                value={raid.alertChannelId}
                options={channelOptions(metadata, raid.alertChannelId, 'text')}
                onChange={(alertChannelId) => patchRaid({ alertChannelId })}
                hint="Where raid alerts are posted."
              />
              <SelectField
                label="Alert role"
                value={raid.alertRoleId}
                options={roles}
                onChange={(alertRoleId) => patchRaid({ alertRoleId })}
                hint="Mentioned in raid alerts."
              />
            </div>
            {!raid.alertChannelId && (
              <Callout tone="info" icon={<ShieldCheck size={16} />}>
                No alert channel is selected. Configure one so raid notifications are visible to your moderators.
              </Callout>
            )}
          </FieldGroup>
        </div>
      )}

      <QuarantinePanel />
    </div>
  );
}
