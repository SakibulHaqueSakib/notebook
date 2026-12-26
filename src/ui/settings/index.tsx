/** Settings. The conflict screen lives under it (`route.section === 'conflicts'`). */
import { useState } from 'react';
import { APP_NAME } from '../../shared/app';
import type { AgentSetup, Desk, SyncState, Theme, WorkspaceSettings } from '../../shared/types';
import { ago, moment, Button, copyText, ErrorLine, Loading, notify, onPhone, plural, report, Screen, Segmented, setLook, THIS_DEVICE, useApp, useData, useLook, type Look } from '../parts';
import { MiB } from '../../shared/media';
import { flushAll, pendingNoteText } from '../parts/drafts';
import { mediaSaving } from '../parts/media';
import { Meanings } from '../papers/Meanings';
import { Conflicts } from './Conflicts';
import { History } from './History';
import { OtherDesk, StoragePicker } from './StoragePicker';
import { AnotherDeskScreen, YourDesk } from './Desk';
import { Choices, Row, Section } from './parts';
import { ComputerPhone, PhoneFiles } from './PhoneSync';
import { CopyPicker } from './CopyPicker';
import { Extras } from './Extras';
import { Calendars } from './Calendars';
import { Reminders } from './Reminders';
import { VaultImport } from './VaultImport';
import { AGENT_CHOICES, friendlyName } from './words';
import './settings.css';

const loadAll = async (desk: Desk, version: () => Promise<string>) => {
  const [settings, sync, zotero, setup] = await Promise.all([
    desk.getSettings(),
    desk.getSyncState(),
    desk.getZoteroStatus(),
    desk.getAgentSetup(),
  ]);
  return { settings, sync, zotero, setup, version: await version() };
};

/** Where each MCP client takes its setup. "Other" is the block Claude Desktop uses. */
const CLIENTS = [
  ['claudeCode', 'Claude Code', 'Run this in a terminal.'],
  ['claudeDesktop', 'Claude Desktop', 'Add this to claude_desktop_config.json.'],
  ['codex', 'Codex', 'Add this to ~/.codex/config.toml.'],
  ['antigravity', 'Antigravity', 'For Gemini models. Run this in a terminal.'],
  ['other', 'Other apps', 'For any AI app that takes MCP servers. Add this where it lists them.'],
] as const;

const phoneStatus = (desk: Desk) => desk.phoneStatus();

function syncWords({ status, lastSyncAt, progress }: SyncState): string {
  if (status === 'syncing') return progress?.text ?? 'Syncing now.';
  if (status === 'offline') return 'The storage cannot be reached.';
  return lastSyncAt ? `Last synced ${ago(lastSyncAt)}.` : 'Not synced yet.';
}

function Storage({ settings, sync }: { settings: WorkspaceSettings; sync: SyncState }) {
  const { desk, go } = useApp();
  const { storage } = settings;
  const { removals } = sync;
  const syncMode = settings.syncMode ?? 'automatic';
  const cloudAvailable = !!(settings.oneDriveAvailable || settings.googleDriveAvailable);
  const box = storage?.kind === 'box';
  const { lastFromComputers: fromComputers, waiting } = useData(phoneStatus).data ?? {};
  const storageLabel = box ? 'Three files' : storage?.kind === 'folder' ? 'Synced folder' : storage?.kind === 'googledrive' ? 'Google Drive' : 'OneDrive';
  return (
    <Section
      icon="refresh"
      title="Sync"
      about="Your desk works offline. Sync copies changes to and from your storage."
    >
      {storage ? (
        <Row
          label={storageLabel}
          help={
            <>
              {!box && <><span className="mono">{storage.path}</span> · </>}
              {syncWords(sync)}
              {box && fromComputers && <div>Last from your computers: {moment(fromComputers)}.</div>}
              {box && waiting && (
                <div>
                  {plural(waiting.count, 'change waits', 'changes wait')} for a computer since {moment(waiting.since).replace(/^Today, /, '')}.
                </div>
              )}
            </>
          }
        >
          <Button disabled={sync.status === 'syncing'} onClick={() => void desk.disconnectStorage().then(report)}>Disconnect</Button>
          <Button variant="primary" disabled={sync.status === 'syncing'} onClick={() => void desk.syncNow().then(report)}>
            Sync now
          </Button>
        </Row>
      ) : (
        <div className="setting-row setting-row--stack">
          <div>
            <div className="setting-label">Storage</div>
            {!onPhone && <div className="setting-help">Not connected. First you see what would be copied, then you confirm.</div>}
          </div>
          {onPhone && <PhoneFiles />}
          {(!onPhone || cloudAvailable) && <StoragePicker settings={settings} mode="connect" />}
        </div>
      )}
      {storage?.kind === 'onedrive' && settings.oneDriveAvailable && (
        <Row label="OneDrive account" help={settings.oneDriveAccount ?? 'Not signed in.'}>
          {settings.oneDriveAccount ? (
            <Button onClick={() => void desk.signOutOneDrive().then(report)}>Sign out</Button>
          ) : (
            <Button variant="primary" onClick={() => void desk.signInOneDrive().then(report)}>
              Sign in to OneDrive
            </Button>
          )}
        </Row>
      )}
      {!onPhone && storage && <ComputerPhone storage={storage} busy={sync.status === 'syncing'} />}
      {storage && !box && (
        <Row label="Check every file" help="Use this if a change in storage did not come through.">
          <Button disabled={sync.status === 'syncing'} onClick={() => void desk.checkEveryFile().then(report)}>Check every file</Button>
        </Row>
      )}
      {sync.problem && (sync.status === 'idle' ? <p role="status" className="setting-help">{sync.problem.message}</p> : <ErrorLine>{sync.problem.message}</ErrorLine>)}
      {box && <PhoneFiles repair />}
      {sync.problem?.code === 'otherDesk' && storage && !box && <OtherDesk target={storage} onDone={() => notify('Desk opened.')} />}
      {removals && (
        <div className="conflict-box" role="alert">
          <p>Sync stopped before removing {plural(removals.paths.length, 'file')}. Old versions are kept in local history.</p>
          <ul className="problem-list">
            {removals.paths.map((path) => (
              <li key={path}>{friendlyName(path)}</li>
            ))}
          </ul>
          <Button variant="danger" onClick={() => void desk.approveRemovals(removals.runId).then(report)}>
            Remove {plural(removals.paths.length, 'file')}
          </Button>
        </div>
      )}
      {sync.conflicts > 0 && (
        <Row label={plural(sync.conflicts, 'sync conflict')} help="Both copies were saved.">
          <Button onClick={() => go({ screen: 'settings', section: 'conflicts' })}>Review</Button>
        </Row>
      )}
      <Row
        label="When to sync"
        help={syncMode === 'manual' ? 'Changes wait until you press Sync.' : onPhone ? 'Syncs when you open or leave the app, and shortly after changes.' : 'Syncs at start, after changes, and every 10 minutes.'}
      >
        <Segmented
          label="When to sync"
          options={[['automatic', 'Automatic'], ['manual', 'Only when I press Sync']]}
          value={syncMode}
          onChange={(mode) => void desk.updateSettings({ syncMode: mode }).then(report)}
        />
      </Row>
      <Row label="Copies by hand" help="Save the whole desk as one .zip file, or bring one in. Nothing is removed.">
        <CopyPicker />
      </Row>
    </Section>
  );
}

function MediaSettings() {
  const { shell } = useApp();
  const [load] = useState(() => () => shell.unusedMedia());
  const { data } = useData(load);
  const [busy, setBusy] = useState(false);
  async function trash() {
    if (mediaSaving()) return notify('Wait for the file to finish adding.');
    setBusy(true);
    try {
      await flushAll();
      const result = await shell.trashMedia(pendingNoteText());
      if (report(result)) notify(`Moved ${plural(result.value, 'file')} to the bin.`);
    } finally { setBusy(false); }
  }
  const help = !data ? 'Checking…' : !data.ok ? data.problem.message : !data.value.count ? 'No unused files.' :
    `${plural(data.value.count, 'file')} · ${data.value.bytes < MiB ? Math.ceil(data.value.bytes / 1024) + ' KB' : (data.value.bytes / MiB).toFixed(1) + ' MB'}`;
  return <Section title="Pictures and files" icon="link">
    <Row label="Unused files" help={help}>
      <Button disabled={busy || !data?.ok || !data.value.count} onClick={() => void trash()}>Move unused files to bin</Button>
    </Row>
  </Section>;
}

function Agents({ settings, setup }: { settings: WorkspaceSettings; setup: AgentSetup }) {
  const { desk } = useApp();
  const chosen = AGENT_CHOICES.find(([value]) => value === settings.agentAccess)!;
  const [client, setClient] = useState<(typeof CLIENTS)[number][0]>('claudeCode');
  const [, name, help] = CLIENTS.find(([key]) => key === client)!;
  const text = setup[client === 'other' ? 'claudeDesktop' : client];
  return (
    <Section title="AI agents" icon="ailog">
      <div className="setting-row setting-row--stack">
        <div className="setup-head">
          <div className="setting-label">Agent access</div>
          <Segmented
            label="Agent access"
            options={AGENT_CHOICES.map(([value, name]) => [value, name] as const)}
            value={settings.agentAccess}
            onChange={(agentAccess) => void desk.updateSettings({ agentAccess }).then(report)}
          />
        </div>
        <div className="setting-help">{chosen[2]}</div>
      </div>
      {settings.agentAccess !== 'off' && (
        <div className="setup-box">
          <div className="setup-head">
            <Segmented label="Set up" options={CLIENTS.map(([key, label]) => [key, label] as const)} value={client} onChange={setClient} />
            <Button aria-label={`Copy ${name} setup`} onClick={() => copyText(text)}>
              Copy
            </Button>
          </div>
          <p className="setting-help">{help}</p>
          <pre className="setup-text mono">{text}</pre>
        </div>
      )}
    </Section>
  );
}

const THEMES: readonly (readonly [Theme, string])[] = [
  ['system', 'Same as system'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

const LOOKS: readonly (readonly [Look, string, string])[] = [
  ['clear', 'Clear', 'Coloured icons, and headlines on a light tint.'],
  ['calm', 'Calm', 'Coloured icons, and a thin coloured line above each section.'],
  ['plain', 'Plain', 'No colours for kinds of things, and flat sections.'],
];

function Looks() {
  return <Choices label="Look" choices={LOOKS} value={useLook()} onChange={setLook} />;
}

export default function Settings() {
  const { desk, shell, route, go } = useApp();
  // `shell` never changes, so neither does this.
  const [load] = useState(() => (d: Desk) => loadAll(d, () => shell.appVersion()));
  const { data, failed } = useData(load);
  if (route.section === 'conflicts') return <Conflicts />;
  if (route.section === 'history') return <History key={route.id} noteId={route.id ?? null} />;
  const settings = data?.settings;
  if (route.section === 'desk' && settings) return <AnotherDeskScreen settings={settings} />;
  const chooseZotero = async () => {
    const zoteroFolder = await shell.pickFolder();
    if (zoteroFolder) report(await desk.updateSettings({ zoteroFolder }));
  };
  return (
    <Screen title="Settings" subtitle={!onPhone && settings?.folder && `Desk: ${settings.folder.split(/[\\/]/).pop()}`}>
      {!data && !failed && <Loading />}
      {failed && <ErrorLine>The settings could not be read.</ErrorLine>}
      {data && settings && (
        <div className="settings-wrap">
          {!onPhone && settings.folder && <YourDesk folder={settings.folder} />}
          <Storage settings={settings} sync={data.sync} />
          <Calendars scroll={route.section === 'calendars'} />
          <Reminders settings={settings} />
          {!onPhone && <Agents settings={settings} setup={data.setup} />}
          {!onPhone && <Extras settings={settings} />}
          <Section icon="papers" title={onPhone ? 'Highlight colours' : 'Zotero and highlight colours'} about={onPhone ? undefined : 'Zotero is only read, never changed.'}>
            {data.zotero.problem && <ErrorLine>{data.zotero.problem.message}</ErrorLine>}
            {!onPhone && <Row
              label="Zotero folder"
              help={data.zotero.folder ? <span className="mono">{data.zotero.folder}</span> : 'Not set. Pick Zotero’s data folder, the one with zotero.sqlite in it, not the program.'}
            >
              <Button onClick={() => void chooseZotero()}>Choose folder</Button>
              {data.zotero.folder ? (
                <Button onClick={() => void desk.checkZotero().then((r) => report(r) && notify('Zotero was checked.'))}>
                  Check Zotero
                </Button>
              ) : (
                <Button onClick={() => void desk.findZotero().then(report)}>Find Zotero</Button>
              )}
            </Row>}
            <Meanings legend={settings.legend} />
          </Section>
          {!onPhone && <MediaSettings />}
          <Section title="Older versions" icon="back">
            <Row label="Changed and removed notes" help={`Kept for 90 days on ${THIS_DEVICE}.`}>
              <Button onClick={() => go({ screen: 'settings', section: 'history' })}>Older versions</Button>
            </Row>
          </Section>
          <Section title="Look" icon="sidebar">
            <Looks />
            <Row label="Theme">
              <Segmented
                label="Theme"
                options={THEMES}
                value={settings.theme}
                onChange={(theme) => void desk.updateSettings({ theme }).then(report)}
              />
            </Row>
          </Section>
          {!onPhone && <Section title="Import from an Obsidian vault" icon="folder" about="The vault is only read. You see what would come in first.">
            <VaultImport />
          </Section>}
          <Section title="About" icon="desk">
            <Row
              label={APP_NAME}
              help={`Version ${data.version}. No tracking. ${
                onPhone && !settings.oneDriveAvailable && !settings.googleDriveAvailable
                  ? 'Your storage app transfers the three files. Notebook has no internet permission.'
                  : onPhone
                    ? 'It uses the network only for storage you connect.'
                    : 'It uses the network only for storage you connect and extras you install.'
              }`}
            />
          </Section>
        </div>
      )}
    </Screen>
  );
}
