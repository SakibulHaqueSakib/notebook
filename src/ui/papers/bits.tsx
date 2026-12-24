/** Shared by the lists and the paper page. */
import { useState } from 'react';
import type { Desk, PaperRef, PaperStatus, Result, NotesImport } from '../../shared/types';
import { ago, Button, Icon, notify, onPhone, report, StatusMark, useApp, useData } from '../parts';

const STATUSES: PaperStatus[] = ['planned', 'reading', 'read'];

/** One click sets the status; clicking the chosen one clears it. */
export function StatusPicker({ paperRef, status, title }: { paperRef: PaperRef; status: PaperStatus | null; title: string }) {
  const { desk } = useApp();
  return (
    <div className="segmented status-picker" role="group" aria-label={`Status of ${title}`}>
      {STATUSES.map((s) => (
        <button
          key={s}
          type="button"
          className="seg-btn"
          aria-pressed={s === status}
          title={s === status ? 'Click again to clear' : undefined}
          onClick={() => void desk.updatePaper(paperRef, { status: s === status ? null : s, expected: status ?? '' }).then(report)}
        >
          <StatusMark status={s} />
        </button>
      ))}
    </div>
  );
}

const told = ({ added, changed, removed }: NotesImport) => {
  const counts = [added && `${added} new`, changed && `${changed} changed`, removed && `${removed} removed`].filter(Boolean);
  return `Zotero checked. ${counts.join(', ') || 'Nothing new'}.`;
};

const loadZotero = (desk: Desk) => desk.getZoteroStatus();

/** When Zotero was last read, and the button that reads it again. */
export function CheckZotero({ quiet }: { quiet?: boolean }) {
  const { desk } = useApp();
  const { data: zotero } = useData(loadZotero);
  const [checking, setChecking] = useState(false);
  const check = () => {
    setChecking(true);
    void desk
      .checkZotero()
      .then(report)
      .finally(() => setChecking(false));
  };
  return (
    <>
      {zotero?.checkedAt && <span className="section-meta num">Checked {ago(zotero.checkedAt)}</span>}
      <Button variant={quiet ? 'ghost' : undefined} icon={quiet ? undefined : 'refresh'} disabled={checking || !zotero?.folder} onClick={check}>
        {checking ? 'Checking…' : 'Check Zotero'}
      </Button>
    </>
  );
}

export function ImportButton({ paperRef, hasNotes, small = true }: { paperRef: PaperRef; hasNotes: boolean; small?: boolean }) {
  const { desk } = useApp();
  const [busy, setBusy] = useState(false);
  // Highlights come in on the computer, where Zotero is.
  if (onPhone) return null;
  const run = async () => {
    setBusy(true);
    const result: Result<NotesImport> = await desk.importPaperNotes(paperRef).finally(() => setBusy(false));
    if (report(result)) notify(told(result.value));
  };
  return (
    <Button small={small} disabled={busy} onClick={() => void run()} icon={small ? undefined : 'refresh'}>
      {busy ? 'Reading…' : hasNotes ? 'Update notes' : 'Import notes'}
    </Button>
  );
}

/** With `text` the button says it; without, it is an icon and `label` names it. */
export function openZotero(link: string, title: string, shell: ReturnType<typeof useApp>['shell']) {
  if (!onPhone) return void shell.openLink(link).then(report);
  const installed = (window as Window & { phone?: { zotero(title: string): boolean } }).phone?.zotero(title);
  notify(installed ? "Title copied. Paste it into Zotero's search." : 'The Zotero app is not on this phone.');
}

export function ZoteroButton({ link, title, label, text }: { link: string | null; title?: string; label?: string; text?: boolean }) {
  const { shell } = useApp();
  if (!link) return null;
  const open = () => openZotero(link, title ?? "", shell);
  if (text) {
    return (
      <Button variant="ghost" onClick={open}>
        Open in Zotero <Icon name="external" small />
      </Button>
    );
  }
  return (
    <Button variant="ghost" small icon="external" onClick={open} aria-label={label} title="Open in Zotero" />
  );
}

/** One line to add something. Keeps the words if adding fails. */
export function AddLine({
  label,
  add,
  onDone,
  focus,
}: {
  label: string;
  add: (text: string) => Promise<Result<unknown>>;
  onDone?: () => void;
  /** Put the cursor in it: only where the user just asked for the field. */
  focus?: boolean;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="add-line"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (!value || busy) return;
        setBusy(true);
        void add(value)
          .then((result) => {
            if (!report(result)) return;
            setText('');
            onDone?.();
          })
          .finally(() => setBusy(false));
      }}
    >
      <input
        type="text"
        className="input"
        aria-label={label}
        placeholder={label}
        value={text}
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus={focus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onDone?.()}
      />
      <Button small type="submit" disabled={!text.trim()}>
        Add
      </Button>
    </form>
  );
}
