import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canLinkSeriesToGoogle, googleCalendarUrl, outlookCalendarUrl } from '../../core/calendarLinks';
import { isRepeat, repeatDates } from '../../core/repeat';
import { followDate, repeatWords, withUntil } from '../../core/repeatWords';
import type { Desk, IsoDate, Meeting, Note } from '../../shared/types';
import { addDays, formatTimeRange, hasPersonalOutlook } from '../calendar/dates';
import { RepeatField } from '../calendar/RepeatField';
import { Button, DateInput, Field, formatClock, noteDraft, noteRoute, notify, onPhone, report, shortDate, today, undoable, useApp, useData, useOnce, WorkTags, type MenuItem } from '../parts';
import { NoteList } from './NoteList';
import { NoteEditor, NoteMenu, NoteTasks } from './NoteParts';

const load = async (desk: Desk) => {
  const [meetings, calendars] = await Promise.all([desk.listMeetings(), desk.listCalendars()]);
  return { meetings, calendars };
};

function nextOccurrenceDate(meeting: Meeting, from: IsoDate): IsoDate | null {
  if (!meeting.repeat || !isRepeat(meeting.repeat)) return null;
  const dates = repeatDates(meeting.repeat, meeting.date, from, addDays(from, 366), meeting.skip ?? []);
  return dates[0] ?? null;
}

function MadeFrom({ id }: { id: string }) {
  const { desk, go } = useApp();
  const [note, setNote] = useState<Note | null>(null);
  useEffect(() => {
    let alive = true;
    void desk.readNote(id).then((n) => alive && setNote(n));
    return () => { alive = false; };
  }, [desk, id]);
  if (!note) return null;
  return (
    <p className="entry-from-note">
      <button type="button" className="link" onClick={() => go(noteRoute(note.kind, note.id, note.paperId))}>
        From {note.title}
      </button>
    </p>
  );
}

function OccurrenceBanner({ meeting, all }: { meeting: Meeting; all: readonly Meeting[] }) {
  const { desk, go } = useApp();
  const once = useOnce();
  const series = all.find((m) => m.id === meeting.series);
  if (!series) return null;
  const occDate = meeting.occurrence ?? meeting.date;
  const written = all.filter((m) => m.series === series.id && m.occurrence);
  const byOcc = new Map<IsoDate, Meeting>([[series.date, series], ...written.map((m) => [m.occurrence!, m] as const)]);

  const allDates = series.repeat && isRepeat(series.repeat)
    ? repeatDates(series.repeat, series.date, series.date, addDays(occDate, 366), series.skip ?? [])
    : [series.date];
  const mergedDates = [...new Set([...allDates, ...byOcc.keys()])].sort();
  const idx = mergedDates.indexOf(occDate);
  const prevDate = idx > 0 ? mergedDates[idx - 1] : undefined;
  const nextDate = idx >= 0 && idx < mergedDates.length - 1 ? mergedDates[idx + 1] : undefined;
  const prevNote = prevDate ? byOcc.get(prevDate) : undefined;
  const nextNote = nextDate ? byOcc.get(nextDate) : undefined;

  const openOrWrite = async (date: IsoDate) => {
    const existing = byOcc.get(date);
    if (existing) return go({ screen: 'meetings', id: existing.id });
    const result = await desk.writeOccurrence(series.id, date);
    if (report(result)) go({ screen: 'meetings', id: result.value.id });
  };

  return (
    <div className="series-banner">
      <span>
        Part of{' '}
        <button type="button" className="link" onClick={() => go({ screen: 'meetings', id: series.id })}>
          {series.title}
        </button>
      </span>
      <span className="series-nav">
        {prevDate && (
          <Button small variant="ghost" onClick={() => once(() => openOrWrite(prevDate))}>
            ← {prevNote ? shortDate(prevNote.date) : `Write ${shortDate(prevDate)}`}
          </Button>
        )}
        {nextDate && (
          <Button small variant="ghost" onClick={() => once(() => openOrWrite(nextDate))}>
            {nextNote ? `${shortDate(nextNote.date)} →` : `Write ${shortDate(nextDate)} →`}
          </Button>
        )}
      </span>
    </div>
  );
}

function SeriesUpcoming({ meeting, all }: { meeting: Meeting; all: readonly Meeting[] }) {
  const { desk, go } = useApp();
  const once = useOnce();
  if (!meeting.repeat || !isRepeat(meeting.repeat)) return null;
  const from = today();
  const dates = repeatDates(meeting.repeat, meeting.date, from, addDays(from, 366), meeting.skip ?? [])
    .filter((d) => d !== meeting.date)
    .slice(0, 6);
  const writtenByOcc = new Map(
    all.filter((m) => m.series === meeting.id && m.occurrence).map((m) => [m.occurrence!, m]),
  );
  const nextDate = dates[0];
  const restDates = dates.slice(1);
  const nextNote = nextDate ? writtenByOcc.get(nextDate) : undefined;

  const writeNotes = async (date: IsoDate) => {
    const result = await desk.writeOccurrence(meeting.id, date);
    if (report(result)) go({ screen: 'meetings', id: result.value.id });
  };

  const leaveOut = (date: IsoDate) =>
    once(() => undoable(desk, 'Date left out.', () => desk.skipOccurrence(meeting.id, date, true)));

  const putBack = (date: IsoDate) =>
    once(() => undoable(desk, 'Date put back.', () => desk.skipOccurrence(meeting.id, date, false)));

  const stopRepeating = () => {
    if (!nextDate || !meeting.repeat) return;
    const until = addDays(nextDate, -1);
    const nextRule = withUntil(meeting.repeat, until);
    once(() => undoable(desk, 'Stopped repeating.', () =>
      desk.updateMeeting(meeting.id, { repeat: nextRule, version: meeting.version }),
    ));
  };

  const dateRow = (date: IsoDate) => {
    const note = writtenByOcc.get(date);
    return (
      <li key={date} className="series-date-row">
        <span className="num">
          {shortDate(date)}
          {meeting.time ? ` · ${formatClock(meeting.time)}` : ''}
          {note && note.date !== date ? ` (moved to ${shortDate(note.date)})` : ''}
        </span>
        <span className="series-date-actions">
          {note ? (
            <Button small onClick={() => go({ screen: 'meetings', id: note.id })}>
              Open notes
            </Button>
          ) : (
            <>
              <Button small onClick={() => once(() => writeNotes(date))}>
                Write notes
              </Button>
              <Button small variant="ghost" onClick={() => leaveOut(date)}>
                Leave out
              </Button>
            </>
          )}
        </span>
      </li>
    );
  };

  const hasMore = !!nextDate || !!meeting.skip?.length;

  return (
    <section className="series-upcoming" aria-label="Upcoming dates">
      <div className="series-next-row">
        {nextDate ? (
          <>
            <span className="series-next-label num">
              Next: {shortDate(nextDate)}
              {meeting.time ? ` · ${formatClock(meeting.time)}` : ''}
              {nextNote && nextNote.date !== nextDate ? ` (moved to ${shortDate(nextNote.date)})` : ''}
            </span>
            <span className="series-date-actions">
              {nextNote ? (
                <Button small onClick={() => go({ screen: 'meetings', id: nextNote.id })}>
                  Open notes
                </Button>
              ) : (
                <>
                  <Button small onClick={() => once(() => writeNotes(nextDate))}>
                    Write notes
                  </Button>
                  <Button small variant="ghost" onClick={() => leaveOut(nextDate)}>
                    Leave out
                  </Button>
                </>
              )}
            </span>
          </>
        ) : (
          <span className="field-note">No more dates scheduled.</span>
        )}
      </div>
      {hasMore && (
        <details className="series-more">
          <summary>More dates</summary>
          <div className="series-more-body">
            {restDates.length > 0 && <ul className="series-dates">{restDates.map(dateRow)}</ul>}
            {!!meeting.skip?.length && (
              <p className="field-note">
                Left out:{' '}
                {meeting.skip.map((d, i) => (
                  <span key={d}>
                    {i > 0 && ', '}
                    {shortDate(d)}{' '}
                    <button type="button" className="link" onClick={() => putBack(d)}>
                      Put back
                    </button>
                  </span>
                ))}
              </p>
            )}
            {nextDate && (
              <div>
                <Button small onClick={stopRepeating}>
                  Stop repeating
                </Button>
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  );
}

/**
 * Native time input. It saves only what the user typed, not at each digit: when the field is left, at Enter, and when it
 * goes away (another screen or meeting, the window closing). Until then it follows the desk.
 */
function TimeInput({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onCommit: (next: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const typed = useRef<string | null>(null);
  const latest = useRef({ value, onCommit });
  useLayoutEffect(() => {
    latest.current = { value, onCommit };
  });
  useEffect(() => {
    if (ref.current && typed.current === null) ref.current.value = value;
  }, [value]);
  const commit = useCallback(() => {
    const next = typed.current;
    typed.current = null;
    if (next !== null && next !== latest.current.value) latest.current.onCommit(next);
  }, []);
  useEffect(() => {
    // As for typed words (App.tsx): a closing window, and a phone that puts the app out of sight.
    const hidden = () => document.hidden && commit();
    window.addEventListener('beforeunload', commit);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('beforeunload', commit);
      document.removeEventListener('visibilitychange', hidden);
      commit();
    };
  }, [commit]);
  return (
    <input
      ref={ref}
      type="time"
      className="input"
      aria-label={label}
      disabled={disabled}
      defaultValue={value}
      onChange={(e) => (typed.current = e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          typed.current = null;
          e.currentTarget.value = value;
        }
      }}
    />
  );
}

function MeetingProps({
  meeting,
  onDate,
  onTime,
  onEnd,
  onRepeat,
}: {
  meeting: Meeting;
  onDate: (date: string) => void;
  onTime: (time: string) => void;
  onEnd: (end: string) => void;
  onRepeat: (repeat: string | null) => void;
}) {
  const { desk } = useApp();
  const [extraOpen, setExtraOpen] = useState(false);
  const summary = [
    meeting.time ? formatTimeRange({ time: meeting.time, end: meeting.end ?? undefined }) : '',
    meeting.place,
    meeting.repeat ? repeatWords(meeting.repeat, meeting.date) : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className={extraOpen ? 'props-strip is-extra-open' : 'props-strip'}>
      <div className="prop-field">
        <span className="prop-label">Date</span>
        <DateInput value={meeting.date} label="Date" onCommit={onDate} />
      </div>
      <div className="prop-field">
        <span className="prop-label">With (commas between names)</span>
        <Field
          {...noteDraft(desk, 'meeting', meeting.id, meeting.title, 'with')}
          label="With"
          value={meeting.with.join(', ')}
          className="input"
        />
      </div>
      <button
        type="button"
        className="meeting-extra-toggle"
        aria-expanded={extraOpen}
        onClick={() => setExtraOpen((open) => !open)}
      >
        <span>{summary || 'Add time, place, or repeat'}</span>
        <span className="section-meta">{extraOpen ? 'Hide' : 'Edit'}</span>
      </button>
      <div className="prop-field prop-field--extra prop-field--time">
        <span className="prop-label">Time</span>
        <div className="meeting-time-pair">
          <TimeInput label="Start time" value={meeting.time ?? ''} onCommit={onTime} />
          <TimeInput label="End time" disabled={!meeting.time} value={meeting.end ?? ''} onCommit={onEnd} />
        </div>
      </div>
      <div className="prop-field prop-field--extra">
        <span className="prop-label">Place</span>
        <Field
          {...noteDraft(desk, 'meeting', meeting.id, meeting.title, 'place')}
          label="Place"
          value={meeting.place ?? ''}
          className="input"
        />
      </div>
      {!meeting.series && (
        <div className="prop-field prop-field--wide prop-field--extra">
          <span className="prop-label">Repeat</span>
          <RepeatField date={meeting.date} value={meeting.repeat} onChange={onRepeat} />
        </div>
      )}
    </div>
  );
}

export function Meetings() {
  const { desk, shell, go } = useApp();
  const { data, failed } = useData(load);
  const meetings = data?.meetings;
  const personalOutlook = hasPersonalOutlook(data?.calendars ?? []);
  const now = today();

  const add = () =>
    void desk.addMeeting({ title: `Meeting ${shortDate(today())}` }).then((result) => {
      if (report(result)) go({ screen: 'meetings', id: result.value.id });
    });

  const setDate = (meeting: Meeting, date: string) => {
    if (!date) return;
    const nextRepeat = meeting.repeat ? followDate(meeting.repeat, date) : undefined;
    void desk.updateMeeting(meeting.id, {
      date,
      ...(nextRepeat !== undefined && nextRepeat !== meeting.repeat ? { repeat: nextRepeat } : {}),
      version: meeting.version,
    }).then(report);
  };

  const setTime = (meeting: Meeting, time: string) => {
    void desk.updateMeeting(meeting.id, {
      time: time || null,
      ...(!time ? { end: null } : {}),
      version: meeting.version,
    }).then(report);
  };

  const setEnd = (meeting: Meeting, end: string) => {
    if (!meeting.time) return;
    void desk.updateMeeting(meeting.id, { end: end || null, version: meeting.version }).then(report);
  };

  const setRepeat = (meeting: Meeting, repeat: string | null) => {
    void desk.updateMeeting(meeting.id, { repeat, version: meeting.version }).then(report);
  };

  const listMeta = (m: Meeting) => {
    const rep = m.repeat ? repeatWords(m.repeat, m.date) : '';
    const next = m.repeat ? nextOccurrenceDate(m, now) : null;
    return [
      shortDate(m.date),
      m.time ? formatClock(m.time) : '',
      rep,
      next && next !== m.date ? `next ${shortDate(next)}` : '',
      m.with.join(', '),
    ].filter(Boolean).join(' · ');
  };

  const exportItems = (m: Meeting): MenuItem[] => {
    const payload = { title: m.title, date: m.date, time: m.time ?? null, end: m.end ?? null, place: m.place ?? '', repeat: m.repeat ?? null };
    const hasOwnDates = !!meetings?.some((o) => o.series === m.id);
    const canGoogle = canLinkSeriesToGoogle(m, hasOwnDates);
    return [
      ...(canGoogle
        ? [{ label: 'Add to Google Calendar', icon: 'external' as const, run: () => void shell.openLink(googleCalendarUrl(payload)).then(report) }]
        : []),
      ...(m.repeat
        ? (!onPhone
            ? [{
                label: 'Save as calendar file…',
                run: () => void shell.saveCalendarFile(m.id).then((r) => {
                  if (report(r) && r.value) {
                    notify(canGoogle ? 'Saved. Open the file in Outlook to add it.' : 'Saved. Import the file in Google Calendar or Outlook.');
                  }
                }),
              }]
            : [])
        : [{ label: 'Add to Outlook', icon: 'external' as const, run: () => void shell.openLink(outlookCalendarUrl(payload, { personal: personalOutlook })).then(report) }]),
    ];
  };

  return (
    <NoteList
      screen="meetings"
      title="Meetings"
      addLabel="New meeting"
      onAdd={add}
      empty="No meetings yet."
      items={meetings}
      failed={failed}
      meta={listMeta}
    >
      {(meeting) => (
        <div key={meeting.id} className="note-layout">
          <div className="note-head">
            <div className="title-row">
              <Field
                {...noteDraft(desk, 'meeting', meeting.id, meeting.title, 'title')}
                label="Title"
                value={meeting.title}
                className="editor-title-input"
              />
              <NoteMenu kind="meeting" note={meeting} extra={exportItems(meeting)} />
            </div>
            <WorkTags id={meeting.id} />
            {meeting.madeFrom && <MadeFrom id={meeting.madeFrom} />}
            {meeting.series && meetings && <OccurrenceBanner meeting={meeting} all={meetings} />}
          </div>
          <div className="note-props">
            <MeetingProps
              meeting={meeting}
              onDate={(date) => setDate(meeting, date)}
              onTime={(time) => setTime(meeting, time)}
              onEnd={(end) => setEnd(meeting, end)}
              onRepeat={(r) => setRepeat(meeting, r)}
            />
            {meeting.repeat && (
              <p className="field-note">Date, time and place change the whole series. Dates with their own notes stay as they are.</p>
            )}
            {meeting.repeat && meetings && <SeriesUpcoming meeting={meeting} all={meetings} />}
          </div>
          <div className="note-body">
            <NoteEditor kind="meeting" note={meeting} />
          </div>
          <div className="note-extra">
            <NoteTasks noteId={meeting.id} />
          </div>
        </div>
      )}
    </NoteList>
  );
}
