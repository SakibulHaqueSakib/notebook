/** First run: desk, storage, Zotero, agents. Every step after the first can be skipped. */
import { useState, type ReactNode } from 'react';
import { APP_NAME } from '../../shared/app';
import type { AgentAccess, Desk, WorkspaceSettings } from '../../shared/types';
import { Button, ErrorLine, Icon, MOD, onPhone, report, useApp, useData } from '../parts';
import { Place, StoragePicker } from '../settings/StoragePicker';
import { CopyPicker } from '../settings/CopyPicker';
import { VaultImport } from '../settings/VaultImport';
import { AGENT_CHOICES } from '../settings/words';
import { PhoneSetup } from './Phone';
import '../settings/settings.css';

const loadSettings = async (desk: Desk) => {
  const [settings, zotero] = await Promise.all([desk.getSettings(), desk.getZoteroStatus()]);
  return { settings, zotero };
};

const STEPS = ['Your desk', 'Storage', 'Zotero', 'Agents'];
type Start = 'new' | 'open' | 'synced' | 'vault' | 'copy';
const STARTS: [Start, string, string][] = [
  ['new', 'Start a new desk', 'An empty desk for your notes, on this computer.'],
  ['open', 'Open a desk on this computer', 'You already have a desk folder here.'],
  ['synced', 'Open a synced desk', 'Your desk is in cloud storage or a synced folder.'],
  ['copy', 'Bring in a copy', 'Open a desk saved as a ZIP file.'],
  ['vault', 'Bring in an Obsidian vault', 'Copies your notes into a new desk. The vault is only read.'],
];

function Choices<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly (readonly [T, string, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="choice-list">
      <legend className="sr-only">{label}</legend>
      {choices.map(([key, title, about]) => (
        // The words are inside, one level deeper than the rule looks.
        // eslint-disable-next-line jsx-a11y/label-has-associated-control
        <label key={key} className={key === value ? 'choice-item is-selected' : 'choice-item'}>
          <input type="radio" className="choice-radio" name={label} checked={key === value} onChange={() => onChange(key)} />
          <span>
            <span className="choice-title">{title}</span>
            <span className="choice-desc">{about}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Step({ title, about, children, foot }: { title: string; about: string; children?: ReactNode; foot: ReactNode }) {
  return (
    <>
      <h1 className="settings-heading">{title}</h1>
      <p className="settings-desc">{about}</p>
      {children}
      <div className="firstrun-foot">{foot}</div>
    </>
  );
}

function Steps({ settings, zoteroFolder }: { settings: WorkspaceSettings; zoteroFolder: string | null }) {
  const { desk, shell } = useApp();
  // A desk chosen in an earlier, unfinished run: go on from there.
  const [step, setStep] = useState(settings.folder ? 1 : 0);
  const [start, setStart] = useState<Start>('new');
  // Within the first step: the choice, what each choice asks, and the vault's import.
  const [sub, setSub] = useState<'choose' | Start | 'vaultDesk' | 'bring'>('choose');
  const [vault, setVault] = useState('');
  const [problem, setProblem] = useState('');
  const [access, setAccess] = useState<AgentAccess>(settings.agentAccess);
  const show = (to: typeof sub) => {
    setProblem('');
    setSub(to);
  };
  const next = () => {
    setProblem('');
    setStep((s) => s + 1);
  };

  /** Make or open the desk in a folder. */
  const use = async (act: 'createDesk' | 'openDesk', folder: string, then: () => void) => {
    const result = await desk[act](folder);
    if (!result.ok) return setProblem(result.problem.message);
    then();
  };
  const pick = (then: (folder: string) => void) => void shell.pickFolder().then((folder) => folder && then(folder));
  const back = (to: typeof sub = 'choose') => <Button onClick={() => show(to)}>Back</Button>;

  const skip = (text = 'Skip') => <Button onClick={next}>{text}</Button>;

  return (
    <div className="firstrun-shell is-active">
      <main className="firstrun-box">
        <div className="firstrun-head">
          <span className="brand-mark">
            <span className="brand-glyph">
              <Icon name="desk" />
            </span>
            {APP_NAME}
          </span>
        </div>
        {step < STEPS.length && (
          <ol className="step-bar">
            {STEPS.map((name, i) => (
              <li key={name} className={i === step ? 'step-btn is-active' : 'step-btn'} aria-current={i === step ? 'step' : undefined}>
                {i + 1}. {name}
              </li>
            ))}
          </ol>
        )}
        {problem && <ErrorLine>{problem}</ErrorLine>}
        {step === 0 && sub === 'choose' && (
          <Step
            title="Choose how to start"
            about="Your notes are plain text files in a folder of your own."
            foot={
              <>
                <span />
                <Button variant="primary" onClick={() => show(start)}>
                  Continue
                </Button>
              </>
            }
          >
            <Choices label="How to start" choices={STARTS} value={start} onChange={setStart} />
          </Step>
        )}
        {step === 0 && sub === 'copy' && <Step title="Bring in a copy" about="Choose a saved desk." foot={back()}><CopyPicker firstRun onDone={next} /></Step>}
        {step === 0 && sub === 'new' && (
          <Step
            title="Where should your desk go?"
            about="Your notes will be kept in this folder. It is made if it is not there yet."
            foot={back()}
          >
            <div className="firstrun-or-actions">
              <Place onChoose={(folder) => void use('createDesk', folder, next)} />
            </div>
          </Step>
        )}
        {step === 0 && sub === 'open' && (
          <Step title="Where is your desk?" about="Choose the folder that already holds your desk." foot={back()}>
            <div className="empty-actions firstrun-or-actions">
              <Button variant="primary" icon="folder" onClick={() => pick((folder) => void use('openDesk', folder, next))}>
                Choose the desk folder
              </Button>
            </div>
          </Step>
        )}
        {step === 0 && sub === 'synced' && (
          <Step title="Open a synced desk" about="Choose the cloud or synced folder your desk is in." foot={back()}>
            <div className="firstrun-or-actions">
              <StoragePicker settings={settings} mode="open" onDone={() => setStep(2)} />
            </div>
          </Step>
        )}
        {step === 0 && sub === 'vault' && (
          <Step title="Where is your Obsidian vault?" about="Choose the folder of the vault to copy from. It is only read." foot={back()}>
            <div className="empty-actions firstrun-or-actions">
              <Button
                variant="primary"
                icon="folder"
                onClick={() =>
                  pick((folder) => {
                    setVault(folder);
                    show('vaultDesk');
                  })
                }
              >
                Choose the vault folder
              </Button>
            </div>
          </Step>
        )}
        {step === 0 && sub === 'vaultDesk' && (
          <Step
            title="Where should the new desk go?"
            about="Your notes are copied into this folder. It is made if it is not there yet. The vault stays as it is."
            foot={back('vault')}
          >
            <div className="firstrun-or-actions">
              <Place onChoose={(folder) => void use('createDesk', folder, () => show('bring'))} />
            </div>
          </Step>
        )}
        {step === 0 && sub === 'bring' && (
          <Step
            title="Bring in your vault"
            about="Look at what was found. Nothing is copied until you say so."
            foot={
              <>
                <span />
                {skip('Continue')}
              </>
            }
          >
            <div className="firstrun-or-actions">
              <VaultImport source={vault} />
            </div>
          </Step>
        )}
        {step === 1 && (
          <Step
            title="Connect storage"
            about="To have your desk on other computers too. You see what would be copied before it happens."
            foot={
              <>
                <span />
                {skip(settings.storage ? 'Continue' : 'Skip')}
              </>
            }
          >
            <div className="firstrun-or-actions">
              {settings.storage ? (
                <p>
                  Connected: <span className="mono">{settings.storage.path}</span>
                </p>
              ) : (
                <StoragePicker settings={settings} mode="connect" onDone={next} />
              )}
            </div>
          </Step>
        )}
        {step === 2 && (
          <Step
            title="Find Zotero"
            about="Your papers and highlights come from Zotero. It is only read. To choose it yourself, pick Zotero’s data folder, the one with zotero.sqlite in it, not the program."
            foot={
              <>
                <span />
                {skip(zoteroFolder ? 'Continue' : 'Skip')}
              </>
            }
          >
            <div className="firstrun-or-actions">
              {zoteroFolder && (
                <p>
                  Found: <span className="mono">{zoteroFolder}</span>
                </p>
              )}
              <div className="empty-actions">
                <Button
                  onClick={() =>
                    void desk.findZotero().then((r) => setProblem(r.ok ? '' : r.problem.message))
                  }
                >
                  Find Zotero
                </Button>
                <Button
                  onClick={() =>
                    void shell.pickFolder().then(async (folder) => {
                      if (folder) report(await desk.updateSettings({ zoteroFolder: folder }));
                    })
                  }
                >
                  Choose folder myself
                </Button>
              </div>
            </div>
          </Step>
        )}
        {step === 3 && (
          <Step
            title="Let AI agents use your desk?"
            about="You can change this later in Settings."
            foot={
              <>
                <span />
                <Button
                  variant="primary"
                  onClick={() => void desk.updateSettings({ agentAccess: access }).then((r) => report(r) && next())}
                >
                  Continue
                </Button>
              </>
            }
          >
            <Choices label="Agent access" choices={AGENT_CHOICES} value={access} onChange={setAccess} />
          </Step>
        )}
        {step === STEPS.length && (
          <Step
            title="Your desk is ready"
            about={`${MOD}N adds something. ${MOD}K searches.`}
            foot={
              <>
                <span />
                <Button variant="primary" onClick={() => void desk.updateSettings({ setupDone: true }).then(report)}>
                  Open my desk
                </Button>
              </>
            }
          />
        )}
      </main>
    </div>
  );
}

export default function Setup() {
  const { data } = useData(loadSettings);
  if (onPhone) return <PhoneSetup />;
  return data ? <Steps settings={data.settings} zoteroFolder={data.zotero.folder} /> : null;
}
