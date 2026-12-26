import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { googleCalendarUrl, outlookCalendarUrl } from '../../core/calendarLinks';
import { repeatWords } from '../../core/repeatWords';
import type { CalendarEntry, LinkedCalendar, Meeting, Note } from '../../shared/types';
import { Button, Dialog, Icon, KindIcon, noteRoute, notify, onPhone, report, shortDate, undoable, useApp } from '../parts';
import { calendarColorVar, entryIcon, entryKindAttr, entryKindName, formatTimeRange, hasPersonalOutlook } from './dates';

export interface PopoverAnchor {
  entry: CalendarEntry;
  x: number;
  y: number;
  from: HTMLElement;
}

/** Load the full Meeting object for editing or repeat info. */
async function loadMeetingFor(desk: ReturnType<typeof useApp>['desk'], entry: CalendarEntry): Promise<Meeting | null> {
  const id = entry.noteId ?? entry.series;
  if (!id) return null;
  const meetings = await desk.listMeetings();
  const found = meetings.find((m) => m.id === id);
  if (found) return found;
  const raw = await desk.readNote(id);
  if (!raw) return null;
  let repeat: string | null = null;
  if (entry.repeats) {
    const ics = await desk.calendarFile(id);
    if (ics.ok) repeat = /^RRULE:(.+)$/m.exec(ics.value)?.[1]?.trim() ?? null;
  }
  return {
    id: raw.id,
    title: raw.title,
    date: entry.date,
    with: entry.with ?? [],
    body: raw.body,
    version: raw.version,
    time: entry.time ?? null,
    end: entry.end ?? null,
    place: entry.place,
    repeat,
    event: entry.kind === 'event',
    madeFrom: entry.madeFrom ?? null,
  };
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
  const { entry } = anchor;
  const ref = useRef<HTMLDivElement>(null);
  const [sourceNote, setSourceNote] = useState<Note | null>(null);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [deleting, setDeleting] = useState(false);

  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const personalOutlook = hasPersonalOutlook(calendars);

  useEffect(() => {
    let alive = true;
    if (entry.madeFrom) {
      void desk.readNote(entry.madeFrom).then((n) => alive && setSourceNote(n));
    }
    if (entry.kind === 'meeting' || entry.kind === 'event') {
      void loadMeetingFor(desk, entry).then((m) => alive && setMeeting(m));
    }
    return () => { alive = false; };
  }, [desk, entry]);

  const close = () => {
    anchor.from.focus({ preventScroll: true });
    onClose();
  };

  useLayoutEffect(() => {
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
  }, [anchor]);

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
        anchor.from.focus({ preventScroll: true });
        onClose();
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
  }, [anchor, onClose, deleting]);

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

  const toggleTask = async () => {
    if (!entry.task) return;
    const result = await desk.setTaskDone(entry.task, !entry.done);
    if (report(result)) close();
  };

  const editEntry = async () => {
    const target = meeting ?? (await loadMeetingFor(desk, entry));
    if (!target) return notify('That entry is no longer there.');
    onClose();
    openEntry({ edit: target });
  };

  const confirmDelete = async () => {
    const id = entry.noteId;
    if (!id) return;
    const note = await desk.readNote(id);
    if (!note) {
      setDeleting(false);
      onClose();
      return notify('That entry is no longer there.');
    }
    setDeleting(false);
    const ok = await undoable(desk, 'Deleted.', () => desk.removeNote(id, note.version));
    if (ok) close();
  };

  const linkPayload = {
    title: entry.title,
    date: entry.date,
    endDate: entry.endDate ?? null,
    time: entry.time ?? null,
    end: entry.end ?? null,
    place: entry.place ?? null,
    repeat: meeting?.repeat ?? null,
  };

  const saveIcs = async () => {
    const id = entry.noteId ?? entry.series;
    if (!id) return;
    const r = await shell.saveCalendarFile(id);
    if (report(r) && r.value) notify('Saved. Open the file in Outlook to add it.');
  };

  const whenText = entry.endDate
    ? `${shortDate(entry.date)} – ${shortDate(entry.endDate)}`
    : shortDate(entry.date);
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
            aria-label={entry.title}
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
                <h3 className={entry.done ? 'cal-pop-title is-done' : 'cal-pop-title'}>{entry.title}</h3>
                <div className="cal-pop-kind">
                  {cal ? `${cal.name} · read only` : entryKindName(entry.kind)}
                </div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm cal-pop-close" aria-label="Close" onClick={close}>
                ×
              </button>
            </div>

            <dl className="cal-pop-details">
              <div>
                <dt>When</dt>
                <dd className="num">
                  {whenText} · {formatTimeRange(entry)}
                  {repeatText && <div className="cal-pop-sub">{repeatText}</div>}
                </dd>
              </div>
              {entry.place && (
                <div>
                  <dt>Where</dt>
                  <dd>{entry.place}</dd>
                </div>
              )}
              {!!entry.with?.length && (
                <div>
                  <dt>With</dt>
                  <dd>{entry.with.join(', ')}</dd>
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
            </dl>

            <div className="cal-pop-actions">
              {entry.kind === 'meeting' && entry.noteId && (
                <Button small variant="primary" onClick={() => { onClose(); go({ screen: 'meetings', id: entry.noteId }); }}>
                  Open note
                </Button>
              )}
              {entry.series && !entry.noteId && (
                <>
                  <Button small variant="primary" onClick={() => void writeNotes()}>
                    Write notes
                  </Button>
                  <Button small onClick={() => void leaveOut()}>
                    Leave out this date
                  </Button>
                  {entry.kind === 'meeting' && (
                    <Button small onClick={() => { onClose(); go({ screen: 'meetings', id: entry.series }); }}>
                      Open series
                    </Button>
                  )}
                </>
              )}
              {entry.kind === 'task' && (
                <>
                  <Button small variant="primary" onClick={() => void toggleTask()}>
                    {entry.done ? 'Mark open' : 'Mark done'}
                  </Button>
                  {entry.noteId && (
                    <Button small onClick={() => {
                      void desk.readNote(entry.noteId!).then((n) => {
                        onClose();
                        go(n ? noteRoute(n.kind, n.id, n.paperId) : { screen: 'tasks' });
                      });
                    }}>
                      Open note
                    </Button>
                  )}
                </>
              )}
              {entry.kind === 'draft' && entry.noteId && (
                <Button small variant="primary" onClick={() => { onClose(); go({ screen: 'drafts', id: entry.noteId }); }}>
                  Open draft
                </Button>
              )}
              {entry.kind === 'linked' && (
                <Button small variant="primary" onClick={() => void makeMeetingNotes()}>
                  Make meeting notes
                </Button>
              )}
              {canExport && (entry.noteId || entry.series) && (
                <Button small onClick={() => void editEntry()}>
                  {entry.series && !entry.noteId ? 'Change series' : 'Change'}
                </Button>
              )}
              {canExport && (
                <>
                  <Button small icon="external" onClick={() => void shell.openLink(googleCalendarUrl(linkPayload)).then(report)}>
                    Add to Google
                  </Button>
                  {meeting?.repeat ? (
                    !onPhone && (
                      <Button small onClick={() => void saveIcs()} title="Save an .ics file and open it in Outlook">
                        Save as calendar file…
                      </Button>
                    )
                  ) : (
                    <Button small icon="external" onClick={() => void shell.openLink(outlookCalendarUrl(linkPayload, { personal: personalOutlook })).then(report)}>
                      Add to Outlook
                    </Button>
                  )}
                </>
              )}
              {canExport && entry.noteId && (
                <Button small variant="danger" onClick={() => setDeleting(true)}>
                  Delete
                </Button>
              )}
            </div>
            {canExport && meeting?.repeat && !onPhone && (
              <p className="cal-pop-hint">Outlook on the web takes no repeat. Save as a calendar file and open it in Outlook.</p>
            )}
          </div>,
          document.body,
        )}

      {deleting && (
        <Dialog label="Delete entry" onClose={() => setDeleting(false)}>
          <div className="modal-header">
            <h2 className="modal-title">Delete “{entry.title}”?</h2>
          </div>
          <div className="modal-body">
            <p>
              {isSeriesNote
                ? 'Later dates of this repeating meeting will be removed. Notes you already wrote stay on your desk.'
                : 'This leaves your desk.'}{' '}
              You can bring it back for 90 days: Settings, Older versions.
            </p>
          </div>
          <div className="modal-footer">
            <span />
            <span className="empty-actions">
              <Button data-autofocus onClick={() => setDeleting(false)}>
                Keep it
              </Button>
              <Button variant="danger" onClick={() => void confirmDelete()}>
                Delete
              </Button>
            </span>
          </div>
        </Dialog>
      )}
    </>
  );
}
