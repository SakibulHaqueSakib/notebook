import { useEffect, useState, type FormEvent } from 'react';
import { followDate } from '../../core/repeatWords';
import type { Desk, NoteId, NoteKind, Result, TaskLink } from '../../shared/types';
import { RepeatField } from '../calendar/RepeatField';
import { Button, DateInput, Dialog, ErrorLine, KindIcon, LinkDialog, MOD, noteRoute, notify, Segmented, TaskLinks, today, useApp, useData, type QuickKind } from '../parts';

const KEY = 'notebook:quickadd';
const BLANK = {
  kind: 'task' as QuickKind,
  text: '',
  due: '',
  time: '',
  end: '',
  place: '',
  repeat: null as string | null,
  where: '',
  links: [] as TaskLink[],
};

/** What was typed stays until it is saved, also when the box is closed. */
const stored = (): typeof BLANK => {
  try {
    return { ...BLANK, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<typeof BLANK>) };
  } catch {
    return BLANK;
  }
};

export interface TaskPlace {
  id: NoteId;
  title: string;
}

export const loadTaskPlaces = async (desk: Desk): Promise<TaskPlace[]> => {
  const [work, meetings] = await Promise.all([desk.listWork(), desk.listMeetings()]);
  return [...work.filter((w) => w.status !== 'done'), ...meetings.slice(0, 10)];
};

export function TaskPlaceField({
  value,
  onChange,
  places,
  extra,
}: {
  value: string;
  onChange: (value: string) => void;
  places: readonly TaskPlace[];
  extra?: TaskPlace | null;
}) {
  const list = extra && !places.some((p) => p.id === extra.id) ? [extra, ...places] : places;
  return (
    <label>
      <span className="field-label">Add to</span>
      <select className="select" aria-label="Add to" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Tasks (no note)</option>
        {list.map((place) => (
          <option key={place.id} value={place.id}>
            {place.title.slice(0, 60)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function QuickAdd({ kind, onClose }: { kind?: QuickKind; onClose: () => void }) {
  const { desk, go } = useApp();
  const [form, setForm] = useState(() => ({ ...stored(), ...(kind && { kind }) }));
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(false);
  const [repeatProblem, setRepeatProblem] = useState<string | null>(null);
  const places = useData(loadTaskPlaces).data ?? [];
  const change = (changes: Partial<typeof BLANK>) => {
    setProblem('');
    setForm((f) => ({ ...f, ...changes }));
  };

  useEffect(() => {
    if (form.text) localStorage.setItem(KEY, JSON.stringify(form));
    else localStorage.removeItem(KEY);
  }, [form]);

  const add = async (): Promise<Result<{ kind: NoteKind; id: string; calendarDate?: string } | null>> => {
    // Only a thought may have several lines.
    const text = form.kind === 'thought' ? form.text.trim() : form.text.trim().replace(/\s*\n\s*/g, ' ');
    if (form.kind === 'task') {
      const where = places.some((p) => p.id === form.where) ? form.where : '';
      const result = await desk.addTask({ text, ...(form.due && { due: form.due }), ...(where && { noteId: where }), ...(form.links.length && { links: form.links }) });
      return result.ok ? { ok: true, value: null } : result;
    }
    if (form.kind === 'meeting' || form.kind === 'event') {
      const date = form.due || today();
      const result = await desk.addMeeting({
        event: form.kind === 'event',
        title: text,
        date,
        ...(form.time ? { time: form.time, ...(form.end ? { end: form.end } : {}) } : {}),
        ...(form.place.trim() ? { place: form.place.trim() } : {}),
        ...(form.repeat ? { repeat: form.repeat } : {}),
      });
      if (!result.ok) return result;
      return { ok: true, value: form.kind === 'event' ? { kind: 'meeting', id: result.value.id, calendarDate: date } : { kind: 'meeting', id: result.value.id } };
    }
    const result = await (form.kind === 'thought' ? desk.addThought({ body: text }) : desk.addWork({ title: text }));
    return result.ok ? { ok: true, value: { kind: form.kind, id: result.value.id } } : result;
  };

  const titles: Record<QuickKind, string> = { task: 'Task', thought: 'Thought', meeting: 'Title', work: 'Title', event: 'Title' };
  const isScheduled = form.kind === 'meeting' || form.kind === 'event';
  const effectiveDate = form.due || today();

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!form.text.trim() || busy) return;
    // As in the calendar's window: an end that is missing or too early is said, not saved as endless.
    if (isScheduled && repeatProblem) return setProblem(repeatProblem);
    setBusy(true);
    const result = await add().finally(() => setBusy(false));
    if (!result.ok) return setProblem(result.problem.message);
    localStorage.removeItem(KEY);
    onClose();
    notify('Added.');
    if (result.value) {
      if (result.value.calendarDate) go({ screen: 'calendar', date: result.value.calendarDate });
      else go(noteRoute(result.value.kind, result.value.id));
    }
  };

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
              ['event', 'Entry', <KindIcon key="i" name="calendar" />],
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
          {(form.kind === 'task' || isScheduled) && (
            <div className="form-grid-2">
              <div>
                <span className="field-label">{form.kind === 'task' ? 'Due date (optional)' : 'Date'}</span>
                <DateInput
                  value={form.due || (isScheduled ? today() : '')}
                  label={form.kind === 'task' ? 'Due date' : 'Date'}
                  className="input date-btn date-btn--form"
                  onCommit={(due) => change({ due, ...(isScheduled && due ? { repeat: followDate(form.repeat, due) } : {}) })}
                />
              </div>
              {form.kind === 'task' && (
                <TaskPlaceField value={form.where} onChange={(where) => change({ where })} places={places} />
              )}
              {isScheduled && (
                <div>
                  <span className="field-label">Time (optional)</span>
                  <div className="meeting-time-pair">
                    <input
                      type="time"
                      className="input"
                      aria-label="Start time"
                      value={form.time}
                      onChange={(e) => change({ time: e.target.value, ...(!e.target.value ? { end: '' } : {}) })}
                    />
                    <input
                      type="time"
                      className="input"
                      aria-label="End time"
                      disabled={!form.time}
                      value={form.end}
                      onChange={(e) => change({ end: e.target.value })}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
          {isScheduled && (
            <div>
              <span className="field-label">Repeat</span>
              <RepeatField date={effectiveDate} value={form.repeat} onChange={(repeat) => change({ repeat })} onProblem={setRepeatProblem} compact />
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
