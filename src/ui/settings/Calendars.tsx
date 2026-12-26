import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Desk, LinkedCalendar } from '../../shared/types';
import { CALENDAR_COLORS, calendarColorVar } from '../calendar/dates';
import { ago, Button, Dialog, ErrorLine, notify, onPhone, report, useApp, useData } from '../parts';
import { Section } from './parts';

const load = (desk: Desk) => desk.listCalendars();

const SOURCE_NAME: Record<LinkedCalendar['from'], string> = {
  google: 'Google',
  outlook: 'Outlook',
  other: 'Calendar link',
};

function CalendarCard({ calendar }: { calendar: LinkedCalendar }) {
  const { desk } = useApp();
  const [name, setName] = useState(calendar.name);
  const [removing, setRemoving] = useState(false);

  const [lastSaved, setLastSaved] = useState(calendar.name);
  if (calendar.name !== lastSaved) {
    setLastSaved(calendar.name);
    setName(calendar.name);
  }

  const saveName = () => {
    const trimmed = name.trim();
    if (!trimmed) return setName(calendar.name);
    if (trimmed !== calendar.name) void desk.updateCalendar(calendar.id, { name: trimmed }).then(report);
  };

  const canRefresh = calendar.here && !onPhone;

  return (
    <li className="cal-settings-card">
      <div className="cal-settings-head">
        <input
          className="input cal-settings-name"
          aria-label={`Name of ${calendar.name}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <Button small variant="danger" onClick={() => setRemoving(true)}>
          Remove
        </Button>
      </div>
      <div className="cal-color-picker" role="group" aria-label={`Colour for ${calendar.name}`}>
        {CALENDAR_COLORS.map((label, i) => (
          <button
            key={label}
            type="button"
            className="cal-color-btn"
            style={{ background: calendarColorVar(i) }}
            aria-label={`Colour: ${label}`}
            aria-pressed={calendar.color === i}
            title={label}
            onClick={() => void desk.updateCalendar(calendar.id, { color: i }).then(report)}
          />
        ))}
      </div>
      <div className="setting-help">
        {SOURCE_NAME[calendar.from]} ·{' '}
        {canRefresh
          ? calendar.lastLook
            ? `Last checked ${ago(calendar.lastLook)}`
            : 'Not checked yet'
          : `Read on ${calendar.device}`}
      </div>
      {canRefresh && calendar.problem && <ErrorLine>{calendar.problem}</ErrorLine>}

      {removing && (
        <Dialog label="Remove calendar" onClose={() => setRemoving(false)}>
          <div className="modal-header">
            <h2 className="modal-title">Remove “{calendar.name}”?</h2>
          </div>
          <div className="modal-body">
            <p>Its events leave your desk. Nothing is removed at Google or Outlook.</p>
          </div>
          <div className="modal-footer">
            <span />
            <span className="empty-actions">
              <Button data-autofocus onClick={() => setRemoving(false)}>
                Keep it
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setRemoving(false);
                  void desk.removeCalendar(calendar.id).then((r) => report(r) && notify('Calendar removed.'));
                }}
              >
                Remove
              </Button>
            </span>
          </div>
        </Dialog>
      )}
    </li>
  );
}

export function Calendars({ scroll }: { scroll?: boolean }) {
  const { desk } = useApp();
  const calendars = useData(load).data ?? [];
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scroll) ref.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
  }, [scroll]);

  const anyHere = !onPhone && calendars.some((c) => c.here);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setProblem('');
    try {
      const result = await desk.addCalendar({ url: trimmed, ...(name.trim() ? { name: name.trim() } : {}) });
      if (!result.ok) {
        setProblem(result.problem.message);
        return;
      }
      // Never show a saved private link again.
      setUrl('');
      setName('');
      notify('Calendar added.');
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const result = await desk.refreshCalendars();
      if (report(result)) notify('Calendars refreshed.');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div ref={ref}>
      <Section
        icon="calendar"
        title="Calendars"
        about={
          onPhone
            ? 'Linked calendars are read on your computer and arrive here by sync.'
            : 'Bring in Google, Outlook, or other calendars by their private link, read only. Events refresh every 30 minutes; Google or Outlook may add their own delay.'
        }
      >
        {calendars.length > 0 && (
          <>
            {anyHere && (
              <div style={{ marginBottom: 'var(--space-3)' }}>
                <Button small icon="refresh" disabled={refreshing} onClick={() => void refresh()}>
                  {refreshing ? 'Refreshing…' : 'Refresh'}
                </Button>
              </div>
            )}
            <ul className="cal-settings-list">
              {calendars.map((cal) => (
                <CalendarCard key={cal.id} calendar={cal} />
              ))}
            </ul>
          </>
        )}

        {!onPhone && (
          <form className="cal-add-box" onSubmit={(e) => void add(e)}>
            <div className="setting-label">Add a calendar</div>
            <label>
              <span className="field-label">Private calendar link</span>
              <input
                type="url"
                className="input"
                placeholder="https://…"
                autoComplete="off"
                value={url}
                onChange={(e) => {
                  setProblem('');
                  setUrl(e.target.value);
                }}
              />
            </label>
            <label>
              <span className="field-label">Name (optional)</span>
              <input
                className="input"
                placeholder="e.g. Lab calendar"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {problem && <ErrorLine>{problem}</ErrorLine>}
            <div>
              <Button type="submit" variant="primary" disabled={!url.trim() || busy}>
                {busy ? 'Checking link…' : 'Add calendar'}
              </Button>
            </div>
            <ul className="cal-steps">
              <li>
                <strong>Google:</strong> Settings of that calendar → Integrate calendar → Secret address in iCal format.
              </li>
              <li>
                <strong>Outlook:</strong> Settings → Calendar → Shared calendars → Publish a calendar → ICS link.
              </li>
            </ul>
            <p className="setting-help">
              Anyone with this link can read the calendar. A university or workplace may have switched this off. The link stays on this computer and is never shown again.
            </p>
          </form>
        )}

        {onPhone && calendars.length === 0 && (
          <p className="setting-help">No linked calendars yet. Add one in Settings → Calendars on your computer.</p>
        )}
      </Section>
    </div>
  );
}
