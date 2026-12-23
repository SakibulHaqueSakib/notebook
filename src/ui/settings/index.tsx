/** Settings. The conflict screen lives under it (`route.section === 'conflicts'`). */
import { useRef, useState, type ReactNode } from 'react';
import { APP_NAME, CLI_NAME } from '../../shared/app';
import type { Desk, Legend, SyncState, Theme, WorkspaceSettings } from '../../shared/types';
import { ago, Button, ErrorLine, Field, notify, plural, report, Screen, Segmented, useApp, useData } from '../parts';
import { COLORS, swatch } from '../papers/Highlights';
import { Conflicts } from './Conflicts';
import { StoragePicker } from './StoragePicker';
import { VaultImport } from './VaultImport';
import { AGENT_CHOICES, friendlyName } from './words';
import './settings.css';

const loadAll = async (desk: Desk, version: () => Promise<string>) => {
  const [settings, sync, zotero] = await Promise.all([desk.getSettings(), desk.getSyncState(), desk.getZoteroStatus()]);
  return { settings, sync, zotero, version: await version() };
};

/** What an MCP client needs to reach the desk. */
const SETUP = JSON.stringify({ mcpServers: { [CLI_NAME]: { command: CLI_NAME, args: ['mcp'] } } }, null, 2);

function Section({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  return (
    <section className="settings-section" aria-label={title}>
      <h2 className="settings-heading">{title}</h2>
      {about && <p className="settings-desc">{about}</p>}
      {children}
    </section>
  );
}

function Row({ label, help, children }: { label: string; help?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-label">{label}</div>
        {help && <div className="setting-help">{help}</div>}
      </div>
      <div className="setting-actions">{children}</div>
    </div>
  );
}

function syncWords({ status, lastSyncAt }: SyncState): string {
  if (status === 'syncing') return 'Syncing now.';
  if (status === 'offline') return 'The storage cannot be reached.';
  return lastSyncAt ? `Last synced ${ago(lastSyncAt)}.` : 'Not synced yet.';
}

function Storage({ settings, sync }: { settings: WorkspaceSettings; sync: SyncState }) {
  const { desk, go } = useApp();
  const { storage } = settings;
  const { removals } = sync;
  return (
    <Section title="Sync" about="Your desk works offline. Sync copies changes to and from your storage.">
      {sync.problem && <ErrorLine>{sync.problem.message}</ErrorLine>}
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
      {storage ? (
        <Row
          label={storage.kind === 'folder' ? 'Synced folder' : 'OneDrive folder'}
          help={
            <>
              <span className="mono">{storage.path}</span> · {syncWords(sync)}
            </>
          }
        >
          <Button onClick={() => void desk.disconnectStorage().then(report)}>Disconnect</Button>
          <Button variant="primary" onClick={() => void desk.syncNow().then(report)}>
            Sync now
          </Button>
        </Row>
      ) : (
        <>
          <p className="setting-help">Not connected. First you see what would be copied, then you confirm.</p>
          <StoragePicker settings={settings} mode="connect" />
        </>
      )}
    </Section>
  );
}

function Agents({ settings }: { settings: WorkspaceSettings }) {
  const { desk } = useApp();
  const text = useRef<HTMLPreElement>(null);
  const copy = () => {
    // The window may not use the clipboard API, so copy the selected text.
    getSelection()?.selectAllChildren(text.current!);
    notify(document.execCommand('copy') ? 'Copied.' : 'Press Ctrl+C to copy.');
  };
  const chosen = AGENT_CHOICES.find(([value]) => value === settings.agentAccess)!;
  return (
    <Section title="AI agents">
      <Row label="Agent access" help={chosen[2]}>
        <Segmented
          label="Agent access"
          options={AGENT_CHOICES.map(([value, name]) => [value, name] as const)}
          value={settings.agentAccess}
          onChange={(agentAccess) => void desk.updateSettings({ agentAccess }).then(report)}
        />
      </Row>
      <Row label="Set up an MCP client" help="Paste this into the client's server settings.">
        <Button onClick={copy}>Copy</Button>
      </Row>
      <pre className="setup-text mono" ref={text}>
        {SETUP}
      </pre>
    </Section>
  );
}

function LegendName({ color, legend }: { color: keyof Legend; legend: Legend }) {
  const { desk } = useApp();
  const value = legend[color];
  return (
    <div className="legend-editor-row">
      <span className="legend-editor-swatch" style={swatch(color)} />
      <span className="legend-editor-name">{color}</span>
      <Field
        className="input"
        label={`Meaning of ${color}`}
        value={value}
        draftId={`legend:${color}`}
        title={`Meaning of ${color}`}
        route={{ screen: 'settings' }}
        load={async () => ({ text: (await desk.getSettings()).legend[color], version: '' })}
        save={async ({ text }) => {
          const { legend: now } = await desk.getSettings();
          const result = await desk.updateSettings({ legend: { ...now, [color]: text.trim() || color } });
          return result.ok ? { ok: true, value: { text: result.value.legend[color], version: '' } } : result;
        }}
      />
    </div>
  );
}

const THEMES: readonly (readonly [Theme, string])[] = [
  ['system', 'Same as system'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

export default function Settings() {
  const { desk, shell, route } = useApp();
  // `shell` never changes, so neither does this.
  const [load] = useState(() => (d: Desk) => loadAll(d, () => shell.appVersion()));
  const { data, failed } = useData(load);
  if (route.section === 'conflicts') return <Conflicts />;
  const settings = data?.settings;
  const chooseZotero = async () => {
    const zoteroFolder = await shell.pickFolder();
    if (zoteroFolder) report(await desk.updateSettings({ zoteroFolder }));
  };
  return (
    <Screen title="Settings">
      {failed && <ErrorLine>The settings could not be read.</ErrorLine>}
      {data && settings && (
        <div className="settings-wrap">
          <Storage settings={settings} sync={data.sync} />
          <Agents settings={settings} />
          <Section title="Zotero and highlight colours" about="Zotero is only read, never changed.">
            {data.zotero.problem && <ErrorLine>{data.zotero.problem.message}</ErrorLine>}
            <Row
              label="Zotero folder"
              help={data.zotero.folder ? <span className="mono">{data.zotero.folder}</span> : 'Not set.'}
            >
              <Button onClick={() => void chooseZotero()}>Choose folder</Button>
              {data.zotero.folder ? (
                <Button onClick={() => void desk.checkZotero().then((r) => report(r) && notify('Zotero was checked.'))}>
                  Check Zotero
                </Button>
              ) : (
                <Button onClick={() => void desk.findZotero().then(report)}>Find Zotero</Button>
              )}
            </Row>
            <div className="legend-editor-grid">
              {COLORS.map((color) => (
                <LegendName key={color} color={color} legend={settings.legend} />
              ))}
            </div>
          </Section>
          <Section title="Look">
            <Row label="Theme">
              <Segmented
                label="Theme"
                options={THEMES}
                value={settings.theme}
                onChange={(theme) => void desk.updateSettings({ theme }).then(report)}
              />
            </Row>
          </Section>
          <Section title="Import from an Obsidian vault" about="The vault is only read. You see what would come in first.">
            <VaultImport />
          </Section>
          <Section title="About">
            <Row label={APP_NAME} help={`Version ${data.version}. No tracking. It talks only to the storage you connect.`} />
          </Section>
        </div>
      )}
    </Screen>
  );
}
