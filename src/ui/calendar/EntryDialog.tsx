import { useEffect, useState, type FormEvent } from 'react';
import { googleCalendarUrl, outlookCalendarUrl } from '../../core/calendarLinks';
import { followDate } from '../../core/repeatWords';
import type { Desk, Meeting } from '../../shared/types';
import { Button, DateInput, Dialog, ErrorLine, KindIcon, notify, onPhone, report, Segmented, today, useApp, useData, type EntryInit } from '../parts';
import { hasPersonalOutlook } from './dates';
import { RepeatField } from './RepeatField';

const loadCalendars = (desk: Desk) => desk.listCalendars();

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
  const { desk, shell } = useApp();
  const calendars = useData(loadCalendars).data ?? [];
  const editing = init.edit;

  const [kind, setKind] = useState<'meeting' | 'event'>(() =>
    editing ? (editing.event ? 'event' : 'meeting') : (init.kind ?? 'event'),
  );
  const [title, setTitle] = useState(() => editing?.title ?? init.title ?? '');
  const [date, setDate] = useState(() => editing?.date ?? init.date ?? today());
  const initialTime = editing ? (editing.time ?? '') : (init.time ?? '');
  const initialEnd = editing ? (editing.end ?? '') : (init.end ?? '');
  const [allDay, setAllDay] = useState(() => !initialTime);
  const [time, setTime] = useState(() => initialTime || '09:00');
  const [end, setEnd] = useState(() => initialEnd || '10:00');
  const [place, setPlace] = useState(() => editing?.place ?? init.place ?? '');
  const [people, setPeople] = useState(() => (editing?.with ?? init.with ?? []).join(', '));
  const [repeat, setRepeat] = useState<string | null>(() => editing?.repeat ?? init.repeat ?? null);
  const [alsoGoogle, setAlsoGoogle] = useState(false);
  const [alsoOutlook, setAlsoOutlook] = useState(false);
  const [alsoIcs, setAlsoIcs] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const madeFrom = editing?.madeFrom ?? init.madeFrom ?? null;
  const [fromTitle, setFromTitle] = useState(init.madeFromTitle ?? '');
  useEffect(() => {
    if (!madeFrom || init.madeFromTitle) return;
    let alive = true;
    void desk.readNote(madeFrom).then((note) => {
      if (alive && note) setFromTitle(note.title);
    });
    return () => { alive = false; };
  }, [desk, madeFrom, init.madeFromTitle]);

  const changeDate = (nextDate: string) => {
    if (!nextDate) return;
    setProblem('');
    setDate(nextDate);
    setRepeat((r) => followDate(r, nextDate));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || busy) return;
    setBusy(true);
    setProblem('');
    const withList = kind === 'meeting' ? people.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const startTime = allDay ? null : (time || null);
    const endTime = allDay || !startTime ? null : (end || null);
    const cleanPlace = place.trim();

    try {
      const result = editing
        ? await desk.updateMeeting(editing.id, {
            title: cleanTitle,
            date,
            time: startTime,
            end: endTime,
            place: cleanPlace,
            ...(kind === 'meeting' ? { with: withList } : {}),
            repeat: repeat || null,
            version: editing.version,
          })
        : await desk.addMeeting({
            event: kind === 'event',
            title: cleanTitle,
            date,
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

      const saved = result.value;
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
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog label={editing ? 'Edit calendar entry' : 'Add to calendar'} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="modal-header">
          <h2 className="modal-title">{editing ? (kind === 'meeting' ? 'Edit meeting' : 'Edit entry') : 'Add to calendar'}</h2>
          {!editing && (
            <Segmented
              label="Entry kind"
              options={[
                ['event', 'Entry', <KindIcon key="e" name="calendar" />],
                ['meeting', 'Meeting', <KindIcon key="m" name="meetings" />],
              ]}
              value={kind}
              onChange={(next) => {
                setProblem('');
                setKind(next);
              }}
            />
          )}
        </div>
        <div className="modal-body entry-form">
          {fromTitle && <p className="entry-from-note">From {fromTitle}</p>}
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
          <div className="form-grid-2">
            <div>
              <span className="field-label">Date</span>
              <DateInput value={date} label="Date" className="input date-btn date-btn--form" onCommit={changeDate} />
            </div>
            <label className="entry-check-field">
              <input
                type="checkbox"
                checked={allDay}
                onChange={(e) => setAllDay(e.target.checked)}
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
          <div>
            <span className="field-label">Repeat</span>
            <RepeatField date={date} value={repeat} onChange={setRepeat} />
          </div>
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
          {problem && <ErrorLine>{problem}</ErrorLine>}
        </div>
        <div className="modal-footer">
          <span className="section-meta">Enter saves</span>
          <span className="empty-actions">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!title.trim() || busy}>
              Save
            </Button>
          </span>
        </div>
      </form>
    </Dialog>
  );
}
