import { useEffect, useState } from 'react';
import { BellRing, FileText, Filter, MessageSquareWarning, ShieldAlert, Timer } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Badge, Button, Card, CardHeader, ErrorState, PageHeading, SkeletonCard } from '../components';
import { useGuild } from '../context';
import { Callout, ChoiceField, DomainChips, FieldGroup, NumberField, SelectField, SnowflakeChips, SwitchField, WordChips } from '../fields';
import { channelOptions, cx, roleOptions } from '../utils';
import type { GuildConfig } from '../types';

type AutomodTab = 'spam' | 'content' | 'logging';

export function Automod() {
  const {
    guild, draft, setDraft, metadata, setFieldError, loading, loadError, refreshAll,
    csrfToken, notify, runAction, busyAction, requestedSubTab, clearSubTab,
  } = useGuild();
  const [tab, setTab] = useState<AutomodTab>('spam');

  useEffect(() => {
    if (requestedSubTab === 'logging') {
      setTab('logging');
      clearSubTab();
    }
  }, [requestedSubTab, clearSubTab]);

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

  const spam = draft.antiSpam;
  const content = draft.automod;
  const logging = draft.logging;
  const channelChoices = channelOptions(metadata, '', 'text');
  const roleChoices = roleOptions(metadata, '');

  const patchSpam = (patch: Partial<GuildConfig['antiSpam']>) =>
    setDraft((prev) => (prev ? { ...prev, antiSpam: { ...prev.antiSpam, ...patch } } : prev));
  const patchContent = (patch: Partial<GuildConfig['automod']>) =>
    setDraft((prev) => (prev ? { ...prev, automod: { ...prev.automod, ...patch } } : prev));
  const patchLogging = (patch: Partial<GuildConfig['logging']>) =>
    setDraft((prev) => (prev ? { ...prev, logging: { ...prev.logging, ...patch } } : prev));

  const sendTestAlert = async () => {
    await runAction('test-alert', async () => {
      await api.testAlert(guild.id, csrfToken);
    });
    notify({ title: 'Test alert sent', message: 'Check your configured security log channel.', tone: 'success' });
  };

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="Automated enforcement"
        title="Automod & logging"
        description="Configure spam detection, message filters and the audit destinations Guard uses to notify your team."
      />

      <div className="subtabs" role="tablist" aria-label="Automod sections">
        <button type="button" role="tab" aria-selected={tab === 'spam'} className={cx('subtab', tab === 'spam' && 'subtab--active')} onClick={() => setTab('spam')}>
          <Timer size={16} aria-hidden="true" /> Anti-Spam
        </button>
        <button type="button" role="tab" aria-selected={tab === 'content'} className={cx('subtab', tab === 'content' && 'subtab--active')} onClick={() => setTab('content')}>
          <Filter size={16} aria-hidden="true" /> Content Filter
        </button>
        <button type="button" role="tab" aria-selected={tab === 'logging'} className={cx('subtab', tab === 'logging' && 'subtab--active')} onClick={() => setTab('logging')}>
          <FileText size={16} aria-hidden="true" /> Logging
        </button>
      </div>

      {tab === 'spam' && (
        <div className="page-stack">
          <Card>
            <CardHeader
              title="Anti-spam"
              description="Catch burst messaging and repeated duplicate content without punishing normal conversation."
              icon={<MessageSquareWarning size={18} />}
            />
            <SwitchField
              label="Enable anti-spam"
              description="Track message frequency and duplicate messages per user."
              checked={spam.enabled}
              onChange={(enabled) => patchSpam({ enabled })}
            />
          </Card>

          <FieldGroup title="Detection">
            <div className="form-grid form-grid--3">
              <NumberField
                label="Messages per window"
                value={spam.messagesPerWindow}
                min={2}
                max={50}
                unit="msgs"
                errorKey="antiSpam.messagesPerWindow"
                onError={setFieldError}
                hint="Trigger after this many messages (2–50)."
                onChange={(messagesPerWindow) => patchSpam({ messagesPerWindow })}
              />
              <NumberField
                label="Window"
                value={spam.windowSeconds}
                min={2}
                max={120}
                unit="sec"
                errorKey="antiSpam.windowSeconds"
                onError={setFieldError}
                hint="Rolling window in seconds (2–120)."
                onChange={(windowSeconds) => patchSpam({ windowSeconds })}
              />
              <NumberField
                label="Duplicate threshold"
                value={spam.duplicateThreshold}
                min={2}
                max={20}
                unit="copies"
                errorKey="antiSpam.duplicateThreshold"
                onError={setFieldError}
                hint="Identical consecutive messages (2–20)."
                onChange={(duplicateThreshold) => patchSpam({ duplicateThreshold })}
              />
            </div>
          </FieldGroup>

          <FieldGroup title="Response & exemptions">
            <div className="form-grid form-grid--2">
              <ChoiceField
                label="Action"
                value={spam.action}
                options={[
                  { value: 'warn', label: 'Warn', description: 'Record a warning case and notify the user.' },
                  { value: 'timeout', label: 'Timeout', description: 'Temporarily mute the member.' },
                  { value: 'quarantine', label: 'Quarantine', description: 'Store current roles and isolate the member for recovery.' },
                ]}
                onChange={(value) => patchSpam({ action: value as GuildConfig['antiSpam']['action'] })}
              />
              <NumberField
                label="Timeout duration"
                value={spam.timeoutMinutes}
                min={1}
                max={10080}
                unit="min"
                errorKey="antiSpam.timeoutMinutes"
                onError={setFieldError}
                hint="Used when the action is Timeout (1–10080 minutes)."
                onChange={(timeoutMinutes) => patchSpam({ timeoutMinutes })}
              />
            </div>
            <SnowflakeChips
              label="Ignored channels"
              values={spam.ignoreChannelIds}
              onChange={(ignoreChannelIds) => patchSpam({ ignoreChannelIds })}
              suggestions={channelChoices}
              suggestionLabel="Add a server channel"
              hint="Channels where anti-spam does not run (for example, a spam-test channel)."
            />
            <SwitchField
              label="Ignore moderators"
              description="Exempt members who can manage messages from anti-spam checks."
              checked={spam.ignoreModerators}
              onChange={(ignoreModerators) => patchSpam({ ignoreModerators })}
            />
          </FieldGroup>
        </div>
      )}

      {tab === 'content' && (
        <div className="page-stack">
          <Card>
            <CardHeader
              title="Content filter"
              description="Control invites, links, mentions, caps and blocked phrases."
              icon={<ShieldAlert size={18} />}
            />
            <SwitchField
              label="Enable content filter"
              description="Apply the rules below to member messages."
              checked={content.enabled}
              onChange={(enabled) => patchContent({ enabled })}
            />
          </Card>

          <FieldGroup title="Invites & links">
            <SwitchField
              label="Block Discord invites"
              description="Remove messages containing invite codes unless the server is allow-listed."
              checked={content.blockInvites}
              onChange={(blockInvites) => patchContent({ blockInvites })}
            />
            <SnowflakeChips
              label="Allow-listed invite server IDs"
              values={content.allowListedInviteGuildIds}
              onChange={(allowListedInviteGuildIds) => patchContent({ allowListedInviteGuildIds })}
              hint="Discord server IDs whose invite links are permitted (17–20 digit IDs)."
            />
            <SwitchField
              label="Block links"
              description="Inspect URLs in messages against the domain rules below."
              checked={content.blockLinks}
              onChange={(blockLinks) => patchContent({ blockLinks })}
            />
            <div className="form-grid form-grid--2">
              <DomainChips
                label="Allowed domains"
                values={content.allowedDomains}
                onChange={(allowedDomains) => patchContent({ allowedDomains })}
                hint="Domains you permit (protocol and www. are stripped automatically)."
              />
              <DomainChips
                label="Blocked domains"
                values={content.blockedDomains}
                onChange={(blockedDomains) => patchContent({ blockedDomains })}
                hint="Domains you want blocked."
              />
            </div>
            <WordChips
              label="Blocked words & phrases"
              values={content.blockedWords}
              onChange={(blockedWords) => patchContent({ blockedWords })}
              hint="Enter a word or phrase and press Enter. Duplicates are ignored."
            />
          </FieldGroup>

          <FieldGroup title="Message limits">
            <div className="form-grid form-grid--3">
              <NumberField
                label="Max mentions"
                value={content.maxMentions}
                min={1}
                max={50}
                errorKey="automod.maxMentions"
                onError={setFieldError}
                hint="Maximum user/role mentions per message (1–50)."
                onChange={(maxMentions) => patchContent({ maxMentions })}
              />
              <NumberField
                label="Max message length"
                value={content.maxMessageLength}
                min={100}
                max={2000}
                unit="chars"
                errorKey="automod.maxMessageLength"
                onError={setFieldError}
                hint="Maximum characters per message (100–2000)."
                onChange={(maxMessageLength) => patchContent({ maxMessageLength })}
              />
              <NumberField
                label="CAPS percentage"
                value={content.capsPercentage}
                min={20}
                max={100}
                unit="%"
                errorKey="automod.capsPercentage"
                onError={setFieldError}
                hint="Threshold for uppercase characters when CAPS filter is on."
                onChange={(capsPercentage) => patchContent({ capsPercentage })}
              />
            </div>
            <SwitchField
              label="CAPS filter"
              description="Flag messages whose uppercase ratio exceeds the percentage above."
              checked={content.capsFilter}
              onChange={(capsFilter) => patchContent({ capsFilter })}
            />
          </FieldGroup>

          <FieldGroup title="Enforcement & exemptions">
            <div className="form-grid form-grid--2">
              <ChoiceField
                label="Action on violation"
                value={content.action}
                options={[
                  { value: 'delete', label: 'Delete message', description: 'Remove the offending message.' },
                  { value: 'warn', label: 'Warn', description: 'Delete and issue a warning case.' },
                  { value: 'timeout', label: 'Timeout', description: 'Delete and mute the member.' },
                ]}
                onChange={(value) => patchContent({ action: value as GuildConfig['automod']['action'] })}
              />
              <NumberField
                label="Timeout duration"
                value={content.timeoutMinutes}
                min={1}
                max={10080}
                unit="min"
                errorKey="automod.timeoutMinutes"
                onError={setFieldError}
                hint="Used when the action is Timeout (1–10080 minutes)."
                onChange={(timeoutMinutes) => patchContent({ timeoutMinutes })}
              />
            </div>
            <div className="form-grid form-grid--2">
              <SnowflakeChips
                label="Ignored channels"
                values={content.ignoreChannelIds}
                onChange={(ignoreChannelIds) => patchContent({ ignoreChannelIds })}
                suggestions={channelChoices}
                suggestionLabel="Add a server channel"
                hint="Channels exempt from the content filter."
              />
              <SnowflakeChips
                label="Ignored roles"
                values={content.ignoreRoleIds}
                onChange={(ignoreRoleIds) => patchContent({ ignoreRoleIds })}
                suggestions={roleChoices}
                suggestionLabel="Add a server role"
                hint="Roles exempt from the content filter."
              />
            </div>
            <SwitchField
              label="Ignore moderators"
              description="Exempt members with moderation permissions."
              checked={content.ignoreModerators}
              onChange={(ignoreModerators) => patchContent({ ignoreModerators })}
            />
            <SwitchField
              label="Send public notice"
              description="Let Guard tell the author when a message is removed."
              checked={content.sendPublicNotice}
              onChange={(sendPublicNotice) => patchContent({ sendPublicNotice })}
            />
          </FieldGroup>
        </div>
      )}

      {tab === 'logging' && (
        <div className="page-stack">
          <Card>
            <CardHeader
              title="Logging"
              description="Choose where moderation and security notifications are recorded in Discord."
              icon={<FileText size={18} />}
            />
            <SwitchField
              label="Enable logging"
              description="Post structured log entries to the configured channels."
              checked={logging.enabled}
              onChange={(enabled) => patchLogging({ enabled })}
            />
          </Card>

          <FieldGroup title="Destinations">
            <div className="form-grid form-grid--2">
              <SelectField
                label="Moderation log channel"
                value={logging.modLogChannelId}
                options={channelOptions(metadata, logging.modLogChannelId, 'text')}
                onChange={(modLogChannelId) => patchLogging({ modLogChannelId })}
                hint="Receives moderation actions and case updates."
              />
              <SelectField
                label="Security log channel"
                value={logging.securityLogChannelId}
                options={channelOptions(metadata, logging.securityLogChannelId, 'text')}
                onChange={(securityLogChannelId) => patchLogging({ securityLogChannelId })}
                hint="Receives anti-nuke, anti-raid and test alerts."
              />
            </div>
          </FieldGroup>

          <FieldGroup title="Privacy">
            <SwitchField
              label="Log message content"
              description="Include the text of filtered messages in log entries."
              checked={logging.logMessageContent}
              onChange={(logMessageContent) => patchLogging({ logMessageContent })}
            />
            {logging.logMessageContent && (
              <Callout tone="warning" title="Message content is stored in your log channel">
                Enabling this can copy sensitive user messages into a channel visible to your moderators. Leave it off unless you specifically need message text for investigations.
              </Callout>
            )}
          </FieldGroup>

          <Card>
            <CardHeader
              title="Verify alert delivery"
              description="Send a sample alert to your security log channel."
              icon={<BellRing size={18} />}
              action={<Badge tone={logging.securityLogChannelId ? 'success' : 'warning'}>{logging.securityLogChannelId ? 'Channel configured' : 'Not configured'}</Badge>}
            />
            {!logging.securityLogChannelId && (
              <Callout tone="warning">Select a security log channel above and save your changes before relying on alerts.</Callout>
            )}
            <div className="card__footer">
              <Button
                variant="secondary"
                icon={<BellRing size={15} />}
                loading={busyAction === 'test-alert'}
                disabled={busyAction === 'test-alert'}
                onClick={() => void sendTestAlert().catch((err) => notify({ title: 'Test alert failed', message: errorMessage(err), tone: 'error' }))}
              >
                Send test alert
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
