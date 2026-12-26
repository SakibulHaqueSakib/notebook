import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { googleCalendarUrl, outlookCalendarUrl } from '../../core/calendarLinks';
import { followDate } from '../../core/repeatWords';
import type { Desk, IsoDate, Meeting, MeetingPatch, Note, NoteId, TaskLink } from '../../shared/types';
import { loadTaskPlaces, TaskPlaceField, type TaskPlace } from '../frame/QuickAdd';
import {
  Button,
  DateInput,
  Dialog,
  ErrorLine,
  KindIcon,
  LinkDialog,
  notify,
  onPhone,
  report,
  Segmented,
  TaskLinks,
  today,
  useApp,
  useData,
  type EntryInit,
} from '../parts';
import { hasPersonalOutlook } from './dates';
import { RepeatField } from './RepeatField';

type EntryKind = 'meeting' | 'task' | 'event';

const KIND_KEY = 'notebook:calendar:entryKind';
const PENDING_OCC_VALUE = '__calendar_pending_occurrence__';

const loadCalendars = (desk: Desk) => desk.listCalendars();

function savedKind(): EntryKind {
  try {
    const v = localStorage.getItem(KIND_KEY);
    if (v === 'meeting' || v === 'task' || v === 'event') return v;
  } catch { /* ignore */ }
  return 'meeting';
}

function rememberKind(kind: EntryKind) {
  try {
    localStorage.setItem(KIND_KEY, kind);
  } catch { /* ignore */ }
}

export interface TaskEntryPreset {
  where?: NoteId;
  whereTitle?: string;
  pendingOccurrence?: { series: NoteId; date: IsoDate; title: string };
}

let pendingTaskPreset: TaskEntryPreset | null = null;

/** Open the calendar entry window directly in Task mode with optional note target. */
export function openTaskInEntry(
  openEntry: (init?: EntryInit) => void,
  init: EntryInit,
  preset: TaskEntryPreset = {},
) {
  pendingTaskPreset = preset;
  openEntry(init);
}

/** What the window holds. */
interface Words {
  kind: EntryKind;
  title: string;
  /** '': none chosen. A meeting or entry is then today's; a task has no due date. */
  date: string;
  allDay: boolean;
  time: string;
  end: string;
  place: string;
  people: string;
  repeat: string | null;
  alsoGoogle: boolean;
  alsoOutlook: boolean;
  alsoIcs: boolean;
  /** "Add to" of a task; null: not chosen. */
  where: string | null;
  links: TaskLink[];
  /** "On a date" is chosen and none is given yet. */
  noEnd?: boolean;
}

/** Words that are not saved yet. `opened`: the day and hour the window was opened for (today, when none). */
interface Kept {
  opened: string;
  words: Partial<Words>;
}

const KEPT_KEY = 'notebook:calendar:kept';

function allKept(): Record<string, Kept> {
  try {
    return JSON.parse(localStorage.getItem(KEPT_KEY) ?? '{}') as Record<string, Kept>;
  } catch {
    return {};
  }
}

function keep(key: string, kept: Kept | null) {
  const all = allKept();
  if (kept) all[key] = kept;
  else delete all[key];
  try {
    localStorage.setItem(KEPT_KEY, JSON.stringify(all));
  } catch { /* ignore */ }
}

/** A date of a series whose note is made on Save: it is held under the series' own id. */
const unwritten = (m: Meeting | null | undefined) => !!m?.series && m.series === m.id;

/** What the window is for: unsaved words are kept for that, and only for that. */
function keyOf(init: EntryInit, preset: TaskEntryPreset | null): string {
  if (init.edit) return unwritten(init.edit) ? `${init.edit.id}:${init.edit.occurrence}` : init.edit.id;
  if (preset) {
    const date = preset.pendingOccurrence;
    return `task:${preset.where ?? (date ? `${date.series}:${date.date}` : (init.date ?? ''))}`;
  }
  return init.title || init.madeFrom ? `from:${init.madeFrom ?? ''}:${init.title ?? ''}` : 'new';
}

/** Set by **Open again**: the next window takes its kept words without asking. */
let takeKept = false;

/** A note of these kinds can hold tasks. */
const TAKES_TASKS = new Set(['work', 'meeting', 'paper', 'draft', 'thought']);

/** One entry window used everywhere: Calendar, Meetings, menus, and Search & Commands. */
export function EntryDialog({
  init,
  onClose,
  onSaved,
}: {
  init: EntryInit;
  onClose: () => void;
  onSaved?: (saved: Meeting) => void;
}) {
  const { desk, shell, openEntry } = useApp();
  const calendars = useData(loadCalendars).data ?? [];
  const places = useData(loadTaskPlaces).data ?? [];

  const [preset] = useState<TaskEntryPreset | null>(() => {
    const p = pendingTaskPreset;
    pendingTaskPreset = null;
    return p;
  });

  // Remember the element (or its calendar day) that opened this dialog, so focus never lands on BODY.
  const [opener] = useState<{ el: HTMLElement | null; day: string | undefined }>(() => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const day = active?.closest<HTMLElement>('[data-cal-day]')?.dataset['calDay'];
    return { el: active, day };
  });

  const [base, setBase] = useState<Meeting | null>(init.edit ?? null);
  const editing = base !== null;
  const [firstKind] = useState<EntryKind>(() => (preset ? 'task' : (init.kind ?? savedKind())));
  const origTime = base ? (base.time ?? '') : (init.time ?? '');
  /** What the window shows when nothing is typed. */
  const orig: Words = {
    kind: base ? (base.event ? 'event' : 'meeting') : firstKind,
    title: base?.title ?? init.title ?? '',
    date: base?.date ?? init.date ?? '',
    allDay: !origTime,
    time: origTime,
    end: base ? (base.end ?? '') : (init.end ?? ''),
    place: base?.place ?? init.place ?? '',
    people: (base?.with ?? init.with ?? []).join(', '),
    repeat: base?.repeat ?? init.repeat ?? null,
    alsoGoogle: false,
    alsoOutlook: false,
    alsoIcs: false,
    where: null,
    links: [],
  };

  const [key] = useState(() => keyOf(init, preset));
  const opened = `${init.date ?? today()} ${init.time ?? ''}`;
  // New keeps its words as Quick add does. Changes of one that is there are offered, or taken after **Open again**.
  const [start] = useState(() => {
    const again = takeKept;
    takeKept = false;
    const kept = allKept()[key];
    if (!kept) return { words: orig, offer: null, noEnd: false };
    if (key !== 'new' && !again) {
      // What the note has by now is no change any more.
      const differ = Object.entries(kept.words).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(orig[k as keyof Words]));
      return { words: orig, offer: differ.length ? (Object.fromEntries(differ) as Partial<Words>) : null, noEnd: false };
    }
    const words: Words = { ...orig, ...kept.words };
    // A click on another day or hour takes that one.
    if (key === 'new' && init.date && kept.opened !== opened) {
      words.date = init.date;
      words.repeat = followDate(words.repeat, init.date);
      if (init.time) Object.assign(words, { allDay: false, time: init.time, end: init.end ?? '' });
    }
    return { words, offer: null, noEnd: !!words.noEnd };
  });
  const [words, setWords] = useState<Words>(start.words);
  const [offer, setOffer] = useState<Partial<Words> | null>(start.offer);
  const [restoreEnd, setRestoreEnd] = useState(start.noEnd);
  const { kind, title, date, allDay, time, end, place, people, repeat, alsoGoogle, alsoOutlook, alsoIcs, links } = words;
  const set = (changes: Partial<Words>) => {
    setProblem('');
    setWords((w) => ({ ...w, ...changes }));
  };
  const [repeatProblem, setRepeatProblem] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const madeFrom = base?.madeFrom ?? init.madeFrom ?? null;
  const [fromNote, setFromNote] = useState<Note | null>(null);
  useEffect(() => {
    if (!madeFrom) return;
    let alive = true;
    void desk.readNote(madeFrom).then((note) => {
      if (alive) setFromNote(note);
    });
    return () => { alive = false; };
  }, [desk, madeFrom]);
  const fromTitle = init.madeFromTitle ?? fromNote?.title ?? '';

  // Where a task goes: what was chosen, else the meeting it is added to, else the note it comes from.
  const origin = !preset && madeFrom && fromNote && TAKES_TASKS.has(fromNote.kind) ? { id: madeFrom, title: fromTitle } : null;
  const extraPlace: TaskPlace | null = preset?.pendingOccurrence
    ? { id: PENDING_OCC_VALUE, title: preset.pendingOccurrence.title }
    : preset?.where && preset.whereTitle
      ? { id: preset.where, title: preset.whereTitle }
      : origin;
  const where = words.where ?? preset?.where ?? (preset?.pendingOccurrence ? PENDING_OCC_VALUE : (origin?.id ?? ''));
  const pendingOccurrence = preset?.pendingOccurrence ?? null;

  const changed: Partial<Words> = Object.fromEntries(
    (Object.keys(orig) as (keyof Words)[]).filter((k) => JSON.stringify(words[k]) !== JSON.stringify(orig[k])).map((k) => [k, words[k]]),
  );
  const noEnd = kind !== 'task' && repeatProblem === 'Choose an end date.';
  if (noEnd) changed.noEnd = true;
  // New: as long as there are words. Others: what differs, and what is still on offer.
  const unsaved: Partial<Words> | null = key === 'new'
    ? (title.trim() || place.trim() || people.trim() || links.length ? { ...words, noEnd } : null)
    : (Object.keys(changed).length ? changed : null);
  const toKeep = key === 'new' ? unsaved : offer || unsaved ? { ...offer, ...unsaved } : null;
  const stored = toKeep && JSON.stringify({ opened, words: toKeep } satisfies Kept);
  const saved = useRef(false);
  useEffect(() => {
    if (!saved.current) keep(key, stored ? (JSON.parse(stored) as Kept) : null);
  }, [key, stored]);
  const done = () => {
    saved.current = true;
    keep(key, null);
  };

  const busyRef = useRef(false);
  const restoreFocus = useCallback(() => {
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      if (opener.el?.isConnected) {
        opener.el.focus({ preventScroll: true });
        return;
      }
      if (opener.day) {
        document.querySelector<HTMLElement>(`[data-cal-day="${opener.day}"]`)?.focus({ preventScroll: true });
      }
    });
  }, [opener]);

  const finishClose = useCallback(() => {
    onClose();
    restoreFocus();
  }, [onClose, restoreFocus]);

  const dirtySet = () => {
    const nextStart = allDay ? null : (time || null);
    const nextEnd = allDay || !nextStart ? null : (end || null);
    const origStartVal = orig.allDay ? null : (orig.time || null);
    const origEndVal = orig.allDay || !origStartVal ? null : (orig.end || null);
    return {
      title: title.trim() !== orig.title.trim(),
      date: date !== orig.date,
      time: nextStart !== origStartVal,
      end: nextEnd !== origEndVal,
      place: place.trim() !== orig.place.trim(),
      people: kind === 'meeting' && people !== orig.people,
      repeat: (repeat ?? null) !== (orig.repeat ?? null),
    };
  };

  const reopen = async () => {
    // As the note is now, not as it was when the window was opened.
    const fresh = init.edit && !unwritten(init.edit) ? await desk.getMeeting(init.edit.id) : null;
    takeKept = true;
    const next = fresh ? { ...init, edit: fresh } : init;
    if (preset) openTaskInEntry(openEntry, next, preset);
    else openEntry(next);
  };

  const requestClose = () => {
    if (busyRef.current) return;
    finishClose();
    if (unsaved) notify('Not saved', { label: 'Open again', run: () => void reopen() });
  };

  const changeDate = (nextDate: string) => {
    if (!nextDate) return;
    set({ date: nextDate, repeat: followDate(repeat, nextDate) });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim().replace(/\s*\n\s*/g, ' ');
    if (!cleanTitle || busyRef.current) return;

    if (kind === 'task') {
      busyRef.current = true;
      setBusy(true);
      setProblem('');
      try {
        let noteId: NoteId | undefined;
        if (where === PENDING_OCC_VALUE && pendingOccurrence) {
          const occ = await desk.writeOccurrence(pendingOccurrence.series, pendingOccurrence.date);
          if (!occ.ok) {
            setProblem(occ.problem.message);
            return;
          }
          noteId = occ.value.id;
        } else if (where && (places.some((p) => p.id === where) || extraPlace?.id === where)) {
          noteId = where;
        }
        const result = await desk.addTask({
          text: cleanTitle,
          ...(date ? { due: date } : {}),
          ...(noteId ? { noteId } : {}),
          ...(links.length ? { links } : {}),
        });
        if (!result.ok) {
          setProblem(result.problem.message);
          return;
        }
        done();
        notify('Added.');
        finishClose();
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      return;
    }

    if (!allDay && !time) {
      setProblem('Choose a start time.');
      return;
    }
    if (repeatProblem) {
      setProblem(repeatProblem);
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setProblem('');

    const startTime = allDay ? null : (time || null);
    const endTime = allDay || !startTime ? null : (end || null);
    const cleanPlace = place.trim();
    const dirty = dirtySet();
    const effectiveDate = date || today();

    try {
      let made: Meeting;
      if (base) {
        const patch: MeetingPatch = { version: base.version };
        if (dirty.title) patch.title = cleanTitle;
        if (dirty.date) patch.date = effectiveDate;
        if (dirty.time) patch.time = startTime;
        if (dirty.end || (dirty.time && !startTime && base.end)) patch.end = endTime;
        if (dirty.place) patch.place = cleanPlace;
        if (dirty.people) patch.with = people.split(',').map((s) => s.trim()).filter(Boolean);
        if (dirty.repeat) patch.repeat = repeat ?? null;

        if (Object.keys(patch).length === 1) {
          made = base;
        } else {
          let target = base;
          if (unwritten(base)) {
            const written = await desk.writeOccurrence(base.series!, base.occurrence!);
            if (!written.ok) {
              setProblem(written.problem.message);
              return;
            }
            target = written.value;
            setBase(target);
          }
          const result = await desk.updateMeeting(target.id, { ...patch, version: target.version });
          if (!result.ok) {
            if (result.problem.code === 'changed') {
              const fresh = await desk.getMeeting(target.id);
              if (!fresh) {
                setProblem('This entry was removed on another device.');
                return;
              }
              setBase(fresh);
              setWords((w) => ({
                ...w,
                ...(!dirty.title && { title: fresh.title }),
                ...(!dirty.date && { date: fresh.date }),
                ...(!dirty.time && { time: fresh.time ?? '' }),
                ...(!dirty.end && { end: fresh.end ?? '' }),
                ...(!dirty.time && !dirty.end && { allDay: !fresh.time }),
                ...(!dirty.place && { place: fresh.place ?? '' }),
                ...(!dirty.people && { people: fresh.with.join(', ') }),
                ...(!dirty.repeat && { repeat: fresh.repeat ?? null }),
              }));
              setProblem('This was changed on another device. Your changes are still here. Save again to keep them.');
              return;
            }
            setProblem(result.problem.message);
            return;
          }
          made = result.value;
        }
      } else {
        const withList = kind === 'meeting' ? people.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const result = await desk.addMeeting({
          event: kind === 'event',
          title: cleanTitle,
          date: effectiveDate,
          ...(startTime ? { time: startTime } : {}),
          ...(endTime ? { end: endTime } : {}),
          ...(cleanPlace ? { place: cleanPlace } : {}),
          ...(withList.length ? { with: withList } : {}),
          ...(repeat ? { repeat } : {}),
          ...(madeFrom ? { madeFrom } : {}),
        });
        if (!result.ok) {
          setProblem(result.problem.message);
          return;
        }
        made = result.value;
      }

      done();
      const linkEvent = {
        title: made.title,
        date: made.date,
        time: made.time ?? null,
        end: made.end ?? null,
        place: made.place ?? '',
        repeat: made.repeat ?? null,
      };
      if (alsoGoogle) void shell.openLink(googleCalendarUrl(linkEvent)).then(report);
      if (alsoOutlook && !made.repeat) {
        void shell.openLink(outlookCalendarUrl(linkEvent, { personal: hasPersonalOutlook(calendars) })).then(report);
      }
      if (alsoIcs && made.repeat && !onPhone) {
        void shell.saveCalendarFile(made.id).then((r) => {
          if (report(r) && r.value) notify('Saved. Open the file in Outlook to add it.');
        });
      } else {
        notify(editing ? 'Saved.' : 'Added.');
      }
      onSaved?.(made);
      finishClose();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog label={editing ? 'Edit calendar entry' : 'Add to calendar'} onClose={requestClose}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="modal-header">
          <h2 className="modal-title">{editing ? (kind === 'meeting' ? 'Edit meeting' : 'Edit entry') : 'Add to calendar'}</h2>
          {!editing && (
            <Segmented
              label="Entry kind"
              options={[
                ['meeting', 'Meeting', <KindIcon key="m" name="meetings" />],
                ['task', 'Task', <KindIcon key="t" name="tasks" />],
                ['event', 'Entry', <KindIcon key="e" name="calendar" />],
              ]}
              value={kind}
              onChange={(next) => {
                if (busy) return;
                set({ kind: next });
                rememberKind(next);
              }}
            />
          )}
        </div>
        <div className="modal-body entry-form">
          <fieldset
            disabled={busy}
            style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
          >
            {offer && (
              <p className="field-note">
                Changes you did not save are kept.{' '}
                <Button
                  small
                  onClick={() => {
                    set(offer);
                    setRestoreEnd(!!offer.noEnd);
                    setOffer(null);
                  }}
                >
                  Bring them back
                </Button>{' '}
                <Button small variant="ghost" onClick={() => setOffer(null)}>
                  Discard
                </Button>
              </p>
            )}
            {kind !== 'task' && fromTitle && <p className="entry-from-note">From {fromTitle}</p>}
            <label>
              <span className="field-label">Title</span>
              <input
                className="input"
                data-autofocus
                required
                value={title}
                onChange={(e) => set({ title: e.target.value })}
              />
            </label>
            {kind === 'task' ? (
              <>
                <div className="form-grid-2">
                  <div>
                    <span className="field-label">Due date</span>
                    <DateInput
                      value={date}
                      label="Due date"
                      className="input date-btn date-btn--form"
                      onCommit={(next) => set({ date: next })}
                    />
                  </div>
                  <TaskPlaceField
                    value={where}
                    onChange={(next) => set({ where: next })}
                    places={places}
                    extra={extraPlace}
                  />
                </div>
                {init.time && <p className="field-note">Tasks have a date, not a time.</p>}
                <div className="quick-links">
                  <Button small icon="link" onClick={() => setLinking(true)}>
                    Link a file…
                  </Button>
                  {links.length > 0 && <TaskLinks links={links} onChange={(next) => set({ links: next })} />}
                </div>
              </>
            ) : (
              <>
                <div className="form-grid-2">
                  <div>
                    <span className="field-label">Date</span>
                    <DateInput value={date || today()} label="Date" className="input date-btn date-btn--form" onCommit={changeDate} />
                  </div>
                  <label className="entry-check-field">
                    <input
                      type="checkbox"
                      checked={allDay}
                      onChange={(e) => set({ allDay: e.target.checked })}
                    />
                    <span>Whole day</span>
                  </label>
                </div>
                {!allDay && (
                  <div className="form-grid-2">
                    <label>
                      <span className="field-label">From</span>
                      <input
                        type="time"
                        className="input"
                        value={time}
                        onChange={(e) => set({ time: e.target.value })}
                      />
                    </label>
                    <label>
                      <span className="field-label">To</span>
                      <input
                        type="time"
                        className="input"
                        value={end}
                        onChange={(e) => set({ end: e.target.value })}
                      />
                    </label>
                  </div>
                )}
                <div className={kind === 'meeting' ? 'form-grid-2' : undefined}>
                  <label>
                    <span className="field-label">Place</span>
                    <input
                      className="input"
                      placeholder="Optional"
                      value={place}
                      onChange={(e) => set({ place: e.target.value })}
                    />
                  </label>
                  {kind === 'meeting' && (
                    <label>
                      <span className="field-label">With (commas between names)</span>
                      <input
                        className="input"
                        placeholder="Optional"
                        value={people}
                        onChange={(e) => set({ people: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                {!base?.series && (
                  <div>
                    <span className="field-label">Repeat</span>
                    <RepeatField
                      key={String(restoreEnd)}
                      date={date || today()}
                      value={repeat}
                      onChange={(r) => set({ repeat: r })}
                      onProblem={setRepeatProblem}
                      initialEndMode={restoreEnd ? 'until' : undefined}
                    />
                  </div>
                )}
                <fieldset className="entry-also">
                  <legend className="field-label">Also add to</legend>
                  <div className="entry-also-row">
                    <label className="entry-check-inline">
                      <input type="checkbox" checked={alsoGoogle} onChange={(e) => set({ alsoGoogle: e.target.checked })} />
                      <span>Google</span>
                    </label>
                    {!repeat ? (
                      <label className="entry-check-inline">
                        <input type="checkbox" checked={alsoOutlook} onChange={(e) => set({ alsoOutlook: e.target.checked })} />
                        <span>Outlook</span>
                      </label>
                    ) : (
                      !onPhone && (
                        <label className="entry-check-inline">
                          <input type="checkbox" checked={alsoIcs} onChange={(e) => set({ alsoIcs: e.target.checked })} />
                          <span>Save as calendar file… (open in Outlook)</span>
                        </label>
                      )
                    )}
                  </div>
                </fieldset>
              </>
            )}
          </fieldset>
          {problem && <ErrorLine>{problem}</ErrorLine>}
        </div>
        <div className="modal-footer">
          <span className="section-meta">Enter saves</span>
          <span className="empty-actions">
            <Button disabled={busy} onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!title.trim() || busy}>
              Save
            </Button>
          </span>
        </div>
      </form>
      {/* Outside the form: its keys are its own. */}
      {linking && <LinkDialog onClose={() => setLinking(false)} onLink={(link) => setWords((w) => ({ ...w, links: [...w.links, link] }))} />}
    </Dialog>
  );
}
