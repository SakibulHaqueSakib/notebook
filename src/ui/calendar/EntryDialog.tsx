import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { googleCalendarUrl, outlookCalendarUrl } from '../../core/calendarLinks';
import { followDate } from '../../core/repeatWords';
import type { Desk, IsoDate, Meeting, MeetingPatch, NoteId, TaskLink } from '../../shared/types';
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

interface StashedEntry {
  reopenInit: EntryInit;
  base: Meeting | null;
  kind: EntryKind;
  title: string;
  date: string;
  allDay: boolean;
  time: string;
  end: string;
  place: string;
  people: string;
  repeat: string | null;
  repeatPendingEnd: boolean;
  alsoGoogle: boolean;
  alsoOutlook: boolean;
  alsoIcs: boolean;
  where: string;
  extraPlace: TaskPlace | null;
  pendingOccurrence: TaskEntryPreset['pendingOccurrence'] | null;
  links: TaskLink[];
}

let stashedDraft: StashedEntry | null = null;
let restoreStashed = false;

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

  const [restored] = useState<StashedEntry | null>(() => {
    if (restoreStashed && stashedDraft) {
      restoreStashed = false;
      const d = stashedDraft;
      stashedDraft = null;
      return d;
    }
    restoreStashed = false;
    return null;
  });

  const [taskPreset] = useState<TaskEntryPreset | null>(() => {
    if (restored) {
      pendingTaskPreset = null;
      return null;
    }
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

  const [base, setBase] = useState<Meeting | null>(() => restored?.base ?? init.edit ?? null);
  const editing = base !== null;
  const origDate = base?.date ?? init.date ?? today();
  const origTime = base ? (base.time ?? '') : (init.time ?? '');
  const origEnd = base ? (base.end ?? '') : (init.end ?? '');
  const origAllDay = !origTime;
  const origTitle = base?.title ?? init.title ?? '';
  const origPlace = base?.place ?? init.place ?? '';
  const origPeople = (base?.with ?? init.with ?? []).join(', ');
  const origRepeat = base?.repeat ?? init.repeat ?? null;
  const origKind: EntryKind = base
    ? (base.event ? 'event' : 'meeting')
    : taskPreset
      ? 'task'
      : (init.kind ?? savedKind());
  const origWhere = taskPreset?.where ?? (taskPreset?.pendingOccurrence ? PENDING_OCC_VALUE : '');
  const origExtraPlace: TaskPlace | null = taskPreset?.pendingOccurrence
    ? { id: PENDING_OCC_VALUE, title: taskPreset.pendingOccurrence.title }
    : taskPreset?.where && taskPreset.whereTitle
      ? { id: taskPreset.where, title: taskPreset.whereTitle }
      : null;

  const [kind, setKind] = useState<EntryKind>(() => restored?.kind ?? origKind);
  const [title, setTitle] = useState(() => restored?.title ?? origTitle);
  const [date, setDate] = useState(() => restored?.date ?? origDate);
  const [allDay, setAllDay] = useState(() => restored?.allDay ?? origAllDay);
  const [time, setTime] = useState(() => restored?.time ?? origTime);
  const [end, setEnd] = useState(() => restored?.end ?? origEnd);
  const [place, setPlace] = useState(() => restored?.place ?? origPlace);
  const [people, setPeople] = useState(() => restored?.people ?? origPeople);
  const [repeat, setRepeat] = useState<string | null>(() => (restored ? restored.repeat : origRepeat));
  const [repeatProblem, setRepeatProblem] = useState<string | null>(null);
  const [alsoGoogle, setAlsoGoogle] = useState(() => restored?.alsoGoogle ?? false);
  const [alsoOutlook, setAlsoOutlook] = useState(() => restored?.alsoOutlook ?? false);
  const [alsoIcs, setAlsoIcs] = useState(() => restored?.alsoIcs ?? false);
  const [where, setWhere] = useState(() => restored?.where ?? origWhere);
  const [extraPlace] = useState<TaskPlace | null>(() => (restored ? restored.extraPlace : origExtraPlace));
  const [pendingOccurrence] = useState<TaskEntryPreset['pendingOccurrence'] | null>(
    () => (restored ? restored.pendingOccurrence : (taskPreset?.pendingOccurrence ?? null)),
  );
  const [links, setLinks] = useState<TaskLink[]>(() => restored?.links ?? []);
  const [linking, setLinking] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const madeFrom = base?.madeFrom ?? init.madeFrom ?? null;
  const [fromTitle, setFromTitle] = useState(init.madeFromTitle ?? '');
  useEffect(() => {
    if (!madeFrom || init.madeFromTitle) return;
    let alive = true;
    void desk.readNote(madeFrom).then((note) => {
      if (alive && note) setFromTitle(note.title);
    });
    return () => { alive = false; };
  }, [desk, madeFrom, init.madeFromTitle]);

  const busyRef = useRef(false);
  const onRepeatProblem = useCallback((msg: string | null) => {
    setRepeatProblem(msg);
  }, []);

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
    const origStartVal = origAllDay ? null : (origTime || null);
    const origEndVal = origAllDay || !origStartVal ? null : (origEnd || null);
    return {
      kind: !editing && kind !== origKind,
      title: title.trim() !== origTitle.trim(),
      date: date !== origDate,
      time: kind !== 'task' && nextStart !== origStartVal,
      end: kind !== 'task' && nextEnd !== origEndVal,
      place: kind !== 'task' && place.trim() !== origPlace.trim(),
      people: kind === 'meeting' && people !== origPeople,
      repeat: kind !== 'task' && (repeat ?? null) !== (origRepeat ?? null),
      where: kind === 'task' && where !== origWhere,
      links: kind === 'task' && links.length > 0,
    };
  };

  const requestClose = () => {
    if (busyRef.current) return;
    const dirty = dirtySet();
    const hasUnsaved = Object.values(dirty).some(Boolean) || (kind !== 'task' && repeatProblem === 'Choose an end date.');
    if (hasUnsaved) {
      stashedDraft = {
        reopenInit: init,
        base,
        kind,
        title,
        date,
        allDay,
        time,
        end,
        place,
        people,
        repeat,
        repeatPendingEnd: repeatProblem === 'Choose an end date.',
        alsoGoogle,
        alsoOutlook,
        alsoIcs,
        where,
        extraPlace,
        pendingOccurrence,
        links,
      };
      finishClose();
      notify('Not saved', {
        label: 'Open again',
        run: () => {
          if (!stashedDraft) return;
          restoreStashed = true;
          openEntry(stashedDraft.reopenInit);
        },
      });
      return;
    }
    finishClose();
  };

  const changeDate = (nextDate: string) => {
    if (!nextDate) return;
    setProblem('');
    setDate(nextDate);
    setRepeat((r) => followDate(r, nextDate));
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
        stashedDraft = null;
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
    const effectiveDate = date || init.date || today();

    try {
      let saved: Meeting;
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
          saved = base;
        } else {
          const result = await desk.updateMeeting(base.id, patch);
          if (!result.ok) {
            if (result.problem.code === 'changed') {
              const fresh = await desk.getMeeting(base.id);
              if (!fresh) {
                setProblem('This entry was removed on another device.');
                return;
              }
              setBase(fresh);
              if (!dirty.title) setTitle(fresh.title);
              if (!dirty.date) setDate(fresh.date);
              if (!dirty.time && !dirty.end) {
                setAllDay(!fresh.time);
                setTime(fresh.time ?? '');
                setEnd(fresh.end ?? '');
              } else if (!dirty.time) {
                setTime(fresh.time ?? '');
              } else if (!dirty.end) {
                setEnd(fresh.end ?? '');
              }
              if (!dirty.place) setPlace(fresh.place ?? '');
              if (!dirty.people) setPeople(fresh.with.join(', '));
              if (!dirty.repeat) setRepeat(fresh.repeat ?? null);
              setProblem('This was changed on another device. Your changes are still here. Save again to keep them.');
              return;
            }
            setProblem(result.problem.message);
            return;
          }
          saved = result.value;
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
        saved = result.value;
      }

      stashedDraft = null;
      const linkEvent = {
        title: saved.title,
        date: saved.date,
        time: saved.time ?? null,
        end: saved.end ?? null,
        place: saved.place ?? '',
        repeat: saved.repeat ?? null,
      };
      if (alsoGoogle) void shell.openLink(googleCalendarUrl(linkEvent)).then(report);
      if (alsoOutlook && !saved.repeat) {
        void shell.openLink(outlookCalendarUrl(linkEvent, { personal: hasPersonalOutlook(calendars) })).then(report);
      }
      if (alsoIcs && saved.repeat && !onPhone) {
        void shell.saveCalendarFile(saved.id).then((r) => {
          if (report(r) && r.value) notify('Saved. Open the file in Outlook to add it.');
        });
      } else {
        notify(editing ? 'Saved.' : 'Added.');
      }
      onSaved?.(saved);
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
                setProblem('');
                setKind(next);
                rememberKind(next);
                if (next !== 'task' && !date) setDate(init.date ?? today());
              }}
            />
          )}
        </div>
        <div className="modal-body entry-form">
          <fieldset
            disabled={busy}
            style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
          >
            {kind !== 'task' && fromTitle && <p className="entry-from-note">From {fromTitle}</p>}
            <label>
              <span className="field-label">Title</span>
              <input
                className="input"
                data-autofocus
                required
                value={title}
                onChange={(e) => {
                  setProblem('');
                  setTitle(e.target.value);
                }}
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
                      onCommit={(next) => {
                        setProblem('');
                        setDate(next);
                      }}
                    />
                  </div>
                  <TaskPlaceField
                    value={where}
                    onChange={(next) => {
                      setProblem('');
                      setWhere(next);
                    }}
                    places={places}
                    extra={extraPlace}
                  />
                </div>
                {init.time && <p className="field-note">Tasks have a date, not a time.</p>}
                <div className="quick-links">
                  <Button small icon="link" onClick={() => setLinking(true)}>
                    Link a file…
                  </Button>
                  {links.length > 0 && <TaskLinks links={links} onChange={setLinks} />}
                </div>
              </>
            ) : (
              <>
                <div className="form-grid-2">
                  <div>
                    <span className="field-label">Date</span>
                    <DateInput value={date} label="Date" className="input date-btn date-btn--form" onCommit={changeDate} />
                  </div>
                  <label className="entry-check-field">
                    <input
                      type="checkbox"
                      checked={allDay}
                      onChange={(e) => {
                        setProblem('');
                        setAllDay(e.target.checked);
                      }}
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
                        onChange={(e) => {
                          setProblem('');
                          setTime(e.target.value);
                        }}
                      />
                    </label>
                    <label>
                      <span className="field-label">To</span>
                      <input
                        type="time"
                        className="input"
                        value={end}
                        onChange={(e) => {
                          setProblem('');
                          setEnd(e.target.value);
                        }}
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
                      onChange={(e) => setPlace(e.target.value)}
                    />
                  </label>
                  {kind === 'meeting' && (
                    <label>
                      <span className="field-label">With (commas between names)</span>
                      <input
                        className="input"
                        placeholder="Optional"
                        value={people}
                        onChange={(e) => setPeople(e.target.value)}
                      />
                    </label>
                  )}
                </div>
                {!base?.series && (
                  <div>
                    <span className="field-label">Repeat</span>
                    <RepeatField
                      date={date || init.date || today()}
                      value={repeat}
                      onChange={(r) => {
                        setProblem('');
                        setRepeat(r);
                      }}
                      onProblem={onRepeatProblem}
                      initialEndMode={restored?.repeatPendingEnd ? 'until' : undefined}
                    />
                  </div>
                )}
                <fieldset className="entry-also">
                  <legend className="field-label">Also add to</legend>
                  <div className="entry-also-row">
                    <label className="entry-check-inline">
                      <input type="checkbox" checked={alsoGoogle} onChange={(e) => setAlsoGoogle(e.target.checked)} />
                      <span>Google</span>
                    </label>
                    {!repeat ? (
                      <label className="entry-check-inline">
                        <input type="checkbox" checked={alsoOutlook} onChange={(e) => setAlsoOutlook(e.target.checked)} />
                        <span>Outlook</span>
                      </label>
                    ) : (
                      !onPhone && (
                        <label className="entry-check-inline">
                          <input type="checkbox" checked={alsoIcs} onChange={(e) => setAlsoIcs(e.target.checked)} />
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
      {linking && <LinkDialog onClose={() => setLinking(false)} onLink={(link) => setLinks((cur) => [...cur, link])} />}
    </Dialog>
  );
}
