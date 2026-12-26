import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { canLinkSeriesToGoogle, googleCalendarUrl, outlookCalendarUrl } from '../../core/calendarLinks';
import { repeatWords } from '../../core/repeatWords';
import type { CalendarEntry, LinkedCalendar, Meeting, Note } from '../../shared/types';
import { Button, DateInput, Dialog, ErrorLine, Icon, KindIcon, noteRoute, notify, onPhone, report, shortDate, today, undoable, useApp, useOnce } from '../parts';
import { calendarColorVar, entryIcon, entryKindAttr, entryKindName, formatTimeRange, hasPersonalOutlook } from './dates';
import { openTaskInEntry } from './EntryDialog';
import { ONLY_THIS_DATE, removeWithDate, seriesDateOf, type SeriesDate } from './removeDate';

export interface PopoverAnchor {
  entry: CalendarEntry;
  x: number;
  y: number;
  from: HTMLElement;
}

/** Small popover showing details and actions for a clicked calendar entry. */
export function EntryPopover({
  anchor,
  calendars,
  onClose,
}: {
  anchor: PopoverAnchor;
  calendars: readonly LinkedCalendar[];
  onClose: () => void;
}) {
  const { desk, shell, go, openEntry } = useApp();
  // Every action that writes or opens something: once at a time.
  const once = useOnce();
  const { entry } = anchor;
  const ref = useRef<HTMLDivElement>(null);
  const [prevEntry, setPrevEntry] = useState(entry);
  const [sourceNote, setSourceNote] = useState<Note | null>(null);
  const [taskNote, setTaskNote] = useState<Note | null>(null);
  const [taskRef, setTaskRef] = useState(entry.task);
  const [taskDone, setTaskDone] = useState(!!entry.done);
  const [taskDue, setTaskDue] = useState<string>(entry.date);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [seriesHasOwnDates, setSeriesHasOwnDates] = useState(false);
  const [deleting, setDeleting] = useState<{ meeting: Meeting; on: SeriesDate | null } | null>(null);
  const [notice, setNotice] = useState('');

  if (prevEntry !== entry) {
    setPrevEntry(entry);
    setNotice('');
    setSourceNote(null);
    setTaskNote(null);
    setTaskRef(entry.task);
    setTaskDone(!!entry.done);
    setTaskDue(entry.date);
    setMeeting(null);
    setSeriesHasOwnDates(false);
    setDeleting(null);
  }

  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const personalOutlook = hasPersonalOutlook(calendars);
  const targetId = entry.noteId ?? entry.series;

  useEffect(() => {
    let alive = true;
    if (entry.madeFrom) {
      void desk.readNote(entry.madeFrom).then((n) => alive && setSourceNote(n));
    }
    if (entry.kind === 'task' && entry.noteId) {
      void desk.readNote(entry.noteId).then((n) => alive && setTaskNote(n));
    }
    if ((entry.kind === 'meeting' || entry.kind === 'event') && targetId) {
      void desk.getMeeting(targetId).then(async (loaded) => {
        if (!alive) return;
        setMeeting(loaded);
        if (loaded?.repeat) {
          const ics = await desk.calendarFile(loaded.id);
          if (!alive) return;
          const ownDates = ics.ok && (ics.value.split('BEGIN:VEVENT').length > 2 || /(?:^|\n)RECURRENCE-ID[;:]/.test(ics.value));
          setSeriesHasOwnDates(ownDates);
        } else {
          setSeriesHasOwnDates(false);
        }
      });
    }
    return () => { alive = false; };
  }, [desk, entry, targetId]);

  const restoreFocus = useCallback(() => {
    const focusTarget = () => {
      if (anchor.from.isConnected) {
        anchor.from.focus({ preventScroll: true });
        return;
      }
      document.querySelector<HTMLElement>(`[data-cal-day="${entry.date}"]`)?.focus({ preventScroll: true });
    };
    focusTarget();
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) focusTarget();
    });
  }, [anchor, entry.date]);

  const close = useCallback(() => {
    onClose();
    restoreFocus();
  }, [onClose, restoreFocus]);

  useLayoutEffect(() => {
    if (deleting) return;
    const el = ref.current;
    if (!el) return;
    el.showPopover();
    const { offsetWidth: w, offsetHeight: h } = el;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw < 600) {
      el.style.left = `${Math.max(8, Math.round((vw - w) / 2))}px`;
      el.style.top = `${Math.max(8, Math.min(anchor.y, vh - h - 12))}px`;
    } else {
      el.style.left = `${Math.max(8, Math.min(anchor.x, vw - w - 8))}px`;
      el.style.top = `${Math.max(8, Math.min(anchor.y, vh - h - 8))}px`;
    }
    el.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [anchor, deleting]);

  useEffect(() => {
    if (deleting) return;
    const el = ref.current;
    if (!el) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!el.contains(target)) onClose();
    };
    const hidden = (event: Event) => (event as ToggleEvent).newState === 'closed' && onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    el.addEventListener('toggle', hidden);
    el.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', onClose);
    return () => {
      el.removeEventListener('toggle', hidden);
      el.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, deleting, close]);

  const openSource = () => {
    if (!sourceNote) return;
    onClose();
    go(noteRoute(sourceNote.kind, sourceNote.id, sourceNote.paperId));
  };

  const writeNotes = async () => {
    if (!entry.series) return;
    const result = await desk.writeOccurrence(entry.series, entry.date);
    if (!report(result)) return;
    onClose();
    go({ screen: 'meetings', id: result.value.id });
  };

  const changeThisDate = async () => {
    const series = meeting ?? (entry.series ? await desk.getMeeting(entry.series) : null);
    if (!series) {
      notify('That entry is no longer there.');
      close();
      return;
    }
    anchor.from.focus({ preventScroll: true });
    onClose();
    // The note of this date is made on Save. Until then the window holds it under the series' own id.
    openEntry({ edit: { ...series, date: entry.date, series: series.id, occurrence: entry.date, repeat: null, skip: [] } });
  };

  const leaveOut = async () => {
    if (!entry.series) return;
    const ok = await undoable(desk, 'Date left out.', () => desk.skipOccurrence(entry.series!, entry.date, true));
    if (ok) close();
  };

  const makeMeetingNotes = async () => {
    const result = await desk.addMeeting({
      title: entry.title,
      date: entry.date,
      ...(entry.time ? { time: entry.time } : {}),
      ...(entry.time && entry.end ? { end: entry.end } : {}),
      ...(entry.place ? { place: entry.place } : {}),
    });
    if (!report(result)) return;
    onClose();
    go({ screen: 'meetings', id: result.value.id });
  };

  const makeTaskFromLinked = async () => {
    const text = entry.title.trim().replace(/\s*\n\s*/g, ' ') || 'Untitled';
    const ok = await undoable(desk, 'Task added.', () => desk.addTask({ text, due: entry.date }));
    if (ok) close();
  };

  const setDone = async (next: boolean) => {
    if (!taskRef) return;
    setTaskDone(next);
    const result = await desk.setTaskDone(taskRef, next);
    if (!report(result)) {
      setTaskDone(!next);
      return;
    }
    setTaskDone(result.value.done);
    setTaskRef(result.value.ref);
  };

  const changeTaskDue = async (next: string) => {
    if (!taskRef || next === taskDue) return;
    const result = await desk.setTaskDue(taskRef, next || null);
    if (!report(result)) return;
    setTaskDue(next);
    setTaskRef(result.value.ref);
    if (!next) close();
  };

  const openTaskWhere = async () => {
    if (!entry.noteId) {
      onClose();
      go({ screen: 'tasks' });
      return;
    }
    const note = taskNote ?? (await desk.readNote(entry.noteId));
    onClose();
    go(note ? noteRoute(note.kind, note.id, note.paperId) : { screen: 'tasks' });
  };

  const planTaskTime = async () => {
    const note = taskNote ?? (entry.noteId ? await desk.readNote(entry.noteId) : null);
    anchor.from.focus({ preventScroll: true });
    onClose();
    openEntry({
      kind: 'event',
      title: entry.title,
      date: taskDue || entry.date,
      ...(entry.noteId ? { madeFrom: entry.noteId, ...(note ? { madeFromTitle: note.title } : {}) } : {}),
    });
  };

  const addTaskForEntry = () => {
    anchor.from.focus({ preventScroll: true });
    onClose();
    // What is past gives no due date: the task would be overdue at once.
    const day = (entry.endDate ?? entry.date) < today() ? {} : { date: entry.date };
    if (entry.kind === 'meeting' && entry.noteId) {
      openTaskInEntry(openEntry, day, { where: entry.noteId, whereTitle: shownTitle });
    } else if (entry.kind === 'meeting' && entry.series) {
      openTaskInEntry(openEntry, day, {
        pendingOccurrence: { series: entry.series, date: entry.date, title: `${shownTitle} (${shortDate(entry.date)})` },
      });
    } else {
      openTaskInEntry(openEntry, day);
    }
  };

  const editEntry = async () => {
    const target = meeting ?? (targetId ? await desk.getMeeting(targetId) : null);
    if (!target) {
      notify('That entry is no longer there.');
      close();
      return;
    }
    // Hand focus back to the calendar entry first so Dialog returns there on Escape or Cancel.
    anchor.from.focus({ preventScroll: true });
    onClose();
    openEntry({ edit: target });
  };

  const startDelete = async () => {
    if (!entry.noteId) return;
    const shown = meeting ?? (await desk.getMeeting(entry.noteId));
    if (!shown) {
      notify('That entry is no longer there.');
      close();
      return;
    }
    const on = await seriesDateOf(desk, shown);
    setNotice('');
    setDeleting({ meeting: shown, on });
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const { meeting: target, on } = deleting;
    const removed = await removeWithDate(desk, target.id, target.version, on);
    if (!removed.ok) {
      setDeleting(null);
      if (removed.problem.code === 'changed' || removed.problem.code === 'notFound') {
        const fresh = await desk.getMeeting(target.id);
        if (!fresh) {
          notify('That entry is no longer there.');
          close();
          return;
        }
        setMeeting(fresh);
        setNotice('This changed in the meantime. Check the updated details before deleting.');
        return;
      }
      report(removed);
      return;
    }
    setDeleting(null);
    notify('Deleted.');
    onClose();
    // The entry is on its way out: the keyboard goes to its day, once the question is gone.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cal-day="${entry.date}"]`)?.focus({ preventScroll: true }));
  };

  // Reflect freshly loaded fields when a real note was reloaded (e.g. after a delete conflict).
  const isOwnNote = !!entry.noteId;
  const shownTitle = isOwnNote && meeting ? meeting.title : entry.title;
  const shownPlace = isOwnNote && meeting ? (meeting.place ?? '') : (entry.place ?? '');
  const shownWith = isOwnNote && meeting ? meeting.with : (entry.with ?? []);
  const shownTime = isOwnNote && meeting ? (meeting.time ?? undefined) : entry.time;
  const shownEnd = isOwnNote && meeting ? (meeting.end ?? undefined) : entry.end;
  const shownDate = isOwnNote && meeting ? meeting.date : entry.date;
  const isDone = entry.kind === 'task' ? taskDone : !!entry.done;

  // To Google: always export a series from its first date.
  const isSeries = !!meeting?.repeat;
  const googleLinkAllowed = canLinkSeriesToGoogle(meeting, seriesHasOwnDates);
  const linkPayload = isSeries && meeting
    ? {
        title: meeting.title,
        date: meeting.date,
        time: meeting.time ?? null,
        end: meeting.end ?? null,
        place: meeting.place ?? null,
        repeat: meeting.repeat ?? null,
      }
    : {
        title: shownTitle,
        date: shownDate,
        endDate: entry.endDate ?? null,
        time: shownTime ?? null,
        end: shownEnd ?? null,
        place: shownPlace || null,
        repeat: null,
      };

  const saveIcs = async () => {
    if (!targetId) return;
    const r = await shell.saveCalendarFile(targetId);
    if (report(r) && r.value) {
      notify(googleLinkAllowed ? 'Saved. Open the file in Outlook to add it.' : 'Saved. Import the file in Google Calendar or Outlook.');
    }
  };

  const whenText = entry.endDate
    ? `${shortDate(shownDate)} – ${shortDate(entry.endDate)}`
    : shortDate(shownDate);
  const repeatText = meeting?.repeat ? repeatWords(meeting.repeat, meeting.date) : entry.repeats ? 'Repeats' : '';
  const isSeriesNote = !!(meeting?.repeat && entry.noteId === meeting.id);
  const canExport = entry.kind === 'meeting' || entry.kind === 'event';

  return (
    <>
      {!deleting &&
        createPortal(
          <div
            ref={ref}
            popover="manual"
            role="dialog"
            tabIndex={-1}
            aria-label={shownTitle}
            className="cal-popover"
            data-kind={entryKindAttr(entry.kind)}
          >
            <div className="cal-pop-head">
              {cal ? (
                <span className="cal-swatch-tile" style={{ '--cal-color': calendarColorVar(cal.color) } as React.CSSProperties}>
                  <Icon name="calendar" small />
                </span>
              ) : (
                <KindIcon name={entryIcon(entry.kind)} />
              )}
              <div className="cal-pop-title-wrap">
                <h3 className={isDone ? 'cal-pop-title is-done' : 'cal-pop-title'}>{shownTitle}</h3>
                <div className="cal-pop-kind">
                  {cal ? `${cal.name} · read only` : entryKindName(entry.kind)}
                </div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm cal-pop-close" aria-label="Close" onClick={close}>
                ×
              </button>
            </div>

            {notice && <ErrorLine>{notice}</ErrorLine>}

            <dl className="cal-pop-details">
              {entry.kind === 'task' ? (
                <>
                  <div>
                    <dt>Status</dt>
                    <dd>
                      <label className="entry-check-inline">
                        <input
                          type="checkbox"
                          className="task-check"
                          checked={taskDone}
                          onChange={(e) => { const next = e.target.checked; once(() => setDone(next)); }}
                        />
                        <span>Done</span>
                      </label>
                    </dd>
                  </div>
                  <div>
                    <dt>Due</dt>
                    <dd>
                      <DateInput value={taskDue} label="Due date" onCommit={(next) => once(() => changeTaskDue(next))} />
                    </dd>
                  </div>
                  {taskNote && (
                    <div>
                      <dt>In</dt>
                      <dd>
                        <button type="button" className="link" onClick={() => once(openTaskWhere)}>
                          {taskNote.title}
                        </button>
                      </dd>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div>
                    <dt>When</dt>
                    <dd className="num">
                      {whenText} · {formatTimeRange({ time: shownTime, end: shownEnd })}
                      {repeatText && <div className="cal-pop-sub">{repeatText}</div>}
                    </dd>
                  </div>
                  {shownPlace && (
                    <div>
                      <dt>Where</dt>
                      <dd>{shownPlace}</dd>
                    </div>
                  )}
                  {!!shownWith.length && (
                    <div>
                      <dt>With</dt>
                      <dd>{shownWith.join(', ')}</dd>
                    </div>
                  )}
                  {sourceNote && (
                    <div>
                      <dt>From</dt>
                      <dd>
                        <button type="button" className="link" onClick={openSource}>
                          From {sourceNote.title}
                        </button>
                      </dd>
                    </div>
                  )}
                </>
              )}
            </dl>

            <div className="cal-pop-actions">
              {entry.kind === 'meeting' && entry.noteId && (
                <Button small variant="primary" onClick={() => { onClose(); go({ screen: 'meetings', id: entry.noteId }); }}>
                  Open note
                </Button>
              )}
              {entry.series && !entry.noteId && entry.kind === 'meeting' && (
                <>
                  <Button small variant="primary" onClick={() => once(writeNotes)}>
                    Write notes
                  </Button>
                  <Button small onClick={() => once(leaveOut)}>
                    Leave out this date
                  </Button>
                  <Button small onClick={() => { onClose(); go({ screen: 'meetings', id: entry.series }); }}>
                    Open series
                  </Button>
                </>
              )}
              {entry.series && !entry.noteId && entry.kind === 'event' && (
                <>
                  <Button small variant="primary" onClick={() => once(changeThisDate)}>
                    Change this date
                  </Button>
                  <Button small onClick={() => once(leaveOut)}>
                    Leave out
                  </Button>
                </>
              )}
              {entry.kind === 'task' && (
                <>
                  <Button small variant="primary" onClick={() => once(openTaskWhere)}>
                    {entry.noteId ? 'Open note' : 'Open in Tasks'}
                  </Button>
                  <Button small onClick={() => once(planTaskTime)}>
                    Plan a time
                  </Button>
                </>
              )}
              {entry.kind === 'draft' && entry.noteId && (
                <Button small variant="primary" onClick={() => { onClose(); go({ screen: 'drafts', id: entry.noteId }); }}>
                  Open draft
                </Button>
              )}
              {entry.kind === 'linked' && (
                <>
                  <Button small variant="primary" onClick={() => once(makeMeetingNotes)}>
                    Make meeting notes
                  </Button>
                  <Button small onClick={() => once(makeTaskFromLinked)}>
                    Make task
                  </Button>
                </>
              )}
              {canExport && (
                <Button small onClick={() => once(addTaskForEntry)}>
                  Add task
                </Button>
              )}
              {canExport && targetId && (
                <Button small onClick={() => once(editEntry)}>
                  {entry.series && !entry.noteId ? 'Change series' : 'Change'}
                </Button>
              )}
              {canExport && (
                <>
                  {googleLinkAllowed && (
                    <Button small icon="external" onClick={() => once(() => shell.openLink(googleCalendarUrl(linkPayload)).then(report))}>
                      Add to Google
                    </Button>
                  )}
                  {isSeries ? (
                    !onPhone && (
                      <Button
                        small
                        onClick={() => once(saveIcs)}
                        title={googleLinkAllowed ? 'Save an .ics file and open it in Outlook' : 'Save an .ics file for Google Calendar or Outlook'}
                      >
                        Save as calendar file…
                      </Button>
                    )
                  ) : (
                    <Button small icon="external" onClick={() => once(() => shell.openLink(outlookCalendarUrl(linkPayload, { personal: personalOutlook })).then(report))}>
                      Add to Outlook
                    </Button>
                  )}
                </>
              )}
              {canExport && entry.noteId && (
                <Button small variant="danger" onClick={() => once(startDelete)}>
                  Delete
                </Button>
              )}
            </div>
            {canExport && isSeries && !googleLinkAllowed && (
              <p className="cal-pop-hint">
                This series has left-out or changed dates, which a web link cannot include.
                {!onPhone && ' Save as a calendar file and open it in Google Calendar or Outlook.'}
              </p>
            )}
            {canExport && isSeries && googleLinkAllowed && !onPhone && (
              <p className="cal-pop-hint">Outlook on the web takes no repeat. Save as a calendar file and open it in Outlook.</p>
            )}
          </div>,
          document.body,
        )}

      {deleting && (
        <Dialog label="Delete entry" onClose={() => setDeleting(null)}>
          <div className="modal-header">
            <h2 className="modal-title">Delete “{deleting.meeting.title}”?</h2>
          </div>
          <div className="modal-body">
            <p>
              {deleting.on
                ? ONLY_THIS_DATE
                : isSeriesNote
                  ? 'Later dates of this repeating meeting will be removed. Notes you already wrote stay on your desk.'
                  : 'This leaves your desk.'}{' '}
              You can bring it back for 90 days: Settings, Older versions.
            </p>
          </div>
          <div className="modal-footer">
            <span />
            <span className="empty-actions">
              <Button data-autofocus onClick={() => setDeleting(null)}>
                Keep it
              </Button>
              <Button variant="danger" onClick={() => once(confirmDelete)}>
                Delete
              </Button>
            </span>
          </div>
        </Dialog>
      )}
    </>
  );
}
