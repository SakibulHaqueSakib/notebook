import { useEffect, useState, type FormEvent } from 'react';
import type { Desk, NoteKind, Result, TaskLink } from '../../shared/types';
import { Button, DateInput, Dialog, ErrorLine, KindIcon, LinkDialog, MOD, noteRoute, notify, Segmented, TaskLinks, today, useApp, useData, type QuickKind } from '../parts';

const KEY = 'notebook:quickadd';
const BLANK = { kind: 'task' as QuickKind, text: '', due: '', where: '', links: [] as TaskLink[] };

/** What was typed stays until it is saved, also when the box is closed. */
const stored = (): typeof BLANK => {
  try {
    return { ...BLANK, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<typeof BLANK>) };
  } catch {
    return BLANK;
  }
};

const loadPlaces = async (desk: Desk) => {
  const [work, meetings] = await Promise.all([desk.listWork(), desk.listMeetings()]);
  return [...work.filter((w) => w.status !== 'done'), ...meetings.slice(0, 10)];
};

export function QuickAdd({ kind, onClose }: { kind?: QuickKind; onClose: () => void }) {
  const { desk, go } = useApp();
  const [form, setForm] = useState(() => ({ ...stored(), ...(kind && { kind }) }));
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(false);
  const places = useData(loadPlaces).data ?? [];
  const change = (changes: Partial<typeof BLANK>) => {
    setProblem('');
    setForm((f) => ({ ...f, ...changes }));
  };

  useEffect(() => {
    if (form.text) localStorage.setItem(KEY, JSON.stringify(form));
    else localStorage.removeItem(KEY);
  }, [form]);

  const add = async (): Promise<Result<{ kind: NoteKind; id: string } | null>> => {
    // Only a thought may have several lines.
    const text = form.kind === 'thought' ? form.text.trim() : form.text.trim().replace(/\s*\n\s*/g, ' ');
    if (form.kind === 'task') {
      const where = places.some((p) => p.id === form.where) ? form.where : '';
      const result = await desk.addTask({ text, ...(form.due && { due: form.due }), ...(where && { noteId: where }), ...(form.links.length && { links: form.links }) });
      return result.ok ? { ok: true, value: null } : result;
    }
    const result = await (form.kind === 'thought'
      ? desk.addThought({ body: text })
      : form.kind === 'meeting'
        ? desk.addMeeting({ title: text, date: form.due || today() })
        : desk.addWork({ title: text }));
    return result.ok ? { ok: true, value: { kind: form.kind, id: result.value.id } } : result;
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!form.text.trim() || busy) return;
    setBusy(true);
    const result = await add().finally(() => setBusy(false));
    if (!result.ok) return setProblem(result.problem.message);
    localStorage.removeItem(KEY);
    onClose();
    notify('Added.');
    if (result.value) go(noteRoute(result.value.kind, result.value.id));
  };

  const titles = { task: 'Task', thought: 'Thought', meeting: 'Title', work: 'Title' };
  return (
    <Dialog label="Quick add" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="modal-header">
          <h2 className="modal-title">Quick add</h2>
          <Segmented
            label="What to add"
            options={[
              ['task', 'Task', <KindIcon key="i" name="tasks" />],
              ['thought', 'Thought', <KindIcon key="i" name="thoughts" />],
              ['meeting', 'Meeting', <KindIcon key="i" name="meetings" />],
              ['work', 'Work', <KindIcon key="i" name="work" />],
            ]}
            value={form.kind}
            onChange={(next) => change({ kind: next })}
          />
        </div>
        <div className="modal-body">
          <label>
            <span className="field-label">{titles[form.kind]}</span>
            {form.kind === 'thought' ? (
              <textarea
                className="textarea"
                rows={4}
                data-autofocus
                value={form.text}
                onChange={(e) => change({ text: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && void submit()}
              />
            ) : (
              <input className="input" data-autofocus value={form.text} onChange={(e) => change({ text: e.target.value })} />
            )}
          </label>
          {(form.kind === 'task' || form.kind === 'meeting') && (
            <div className="form-grid-2">
              <div>
                <span className="field-label">{form.kind === 'task' ? 'Due date (optional)' : 'Date'}</span>
                <DateInput
                  value={form.due || (form.kind === 'meeting' ? today() : '')}
                  label={form.kind === 'task' ? 'Due date' : 'Date'}
                  className="input date-btn date-btn--form"
                  onCommit={(due) => change({ due })}
                />
              </div>
              {form.kind === 'task' && (
                <label>
                  <span className="field-label">Add to</span>
                  <select className="select" value={form.where} onChange={(e) => change({ where: e.target.value })}>
                    <option value="">Tasks (no note)</option>
                    {places.map((place) => (
                      <option key={place.id} value={place.id}>
                        {place.title.slice(0, 60)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {form.kind === 'task' && (
            <div className="quick-links">
              <Button small icon="link" onClick={() => setLinking(true)}>
                Link a file…
              </Button>
              {form.links.length > 0 && <TaskLinks links={form.links} onChange={(links) => change({ links })} />}
            </div>
          )}
          {problem && <ErrorLine>{problem}</ErrorLine>}
        </div>
        <div className="modal-footer">
          <span className="section-meta">{form.kind === 'thought' ? `${MOD}Enter saves` : 'Enter saves'}</span>
          <span className="empty-actions">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!form.text.trim() || busy}>
              Save
            </Button>
          </span>
        </div>
      </form>
      {/* Outside the form: its keys are its own. */}
      {linking && <LinkDialog onClose={() => setLinking(false)} onLink={(link) => change({ links: [...form.links, link] })} />}
    </Dialog>
  );
}
