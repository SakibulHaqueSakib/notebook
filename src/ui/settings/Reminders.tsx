import { useEffect, useState } from 'react';
import { reminderSettings } from '../../core/reminders';
import type { PhoneReminders } from '../../shared/phoneReminders';
import type { ClockTime, ReminderSettings, WorkspaceSettings } from '../../shared/types';
import { Button, ErrorLine, MOD, notify, onPhone, report, Segmented, useApp } from '../parts';
import { Row, Section } from './parts';

const BEFORE_OPTIONS: readonly (readonly [number, string])[] = [
  [0, 'At start time'],
  [5, '5 minutes before'],
  [10, '10 minutes before'],
  [15, '15 minutes before'],
  [30, '30 minutes before'],
  [60, '1 hour before'],
  [1440, '1 day before'],
];

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

function usePhoneHeld(): ReturnType<PhoneReminders['held']> {
  const [held, setHeld] = useState<ReturnType<PhoneReminders['held']>>(() => (onPhone ? window.phoneReminders?.held() ?? null : null));
  useEffect(() => {
    if (!onPhone || !window.phoneReminders) return;
    const refresh = () => setHeld(window.phoneReminders?.held() ?? null);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return held;
}

export function Reminders({ settings }: { settings: WorkspaceSettings }) {
  const { desk, shell } = useApp();
  const rem = reminderSettings(settings.reminders);
  const on = rem.on === true;
  const [lastMorning, setLastMorning] = useState<ClockTime>(rem.morning ?? '08:00');
  const [problem, setProblem] = useState('');
  const [testing, setTesting] = useState(false);
  const held = usePhoneHeld();

  const save = async (patch: Partial<ReminderSettings>) => {
    setProblem('');
    const next: ReminderSettings = { ...rem, ...patch };
    const result = await desk.updateSettings({ reminders: next });
    if (!result.ok) setProblem(result.problem.message);
  };

  const test = async () => {
    if (testing) return;
    setTesting(true);
    setProblem('');
    try {
      const result = await shell.tryReminder();
      if (!result.ok) {
        setProblem(result.problem.message);
        return;
      }
      notify('Reminder shown.');
    } finally {
      setTesting(false);
    }
  };

  const beforeChoices = BEFORE_OPTIONS.some(([mins]) => mins === rem.before)
    ? BEFORE_OPTIONS
    : [...BEFORE_OPTIONS, [rem.before, `${rem.before} minutes before`] as const];

  const problemSettingsScreen: 'notifications' | 'app' = problem.toLowerCase().includes('battery') ? 'app' : 'notifications';

  return (
    <Section
      icon="bell"
      title="Reminders"
      about={
        onPhone
          ? 'Each device reminds by itself from the desk it holds. Nothing is sent anywhere. Your phone knows what it last synced.'
          : 'Each device reminds by itself from the desk it holds. Nothing is sent anywhere. Notebook must be running on this computer.'
      }
    >
      <Row label="Reminders" help={on ? 'On for this device.' : 'Off on this device.'}>
        <Segmented
          label="Reminders"
          options={[
            ['off', 'Off'],
            ['on', 'On'],
          ]}
          value={on ? 'on' : 'off'}
          onChange={(value) => void save({ on: value === 'on' })}
        />
      </Row>

      {on && (
        <>
          <Row label="Before a meeting or event" help="How early to show a reminder for items with a time.">
            <select
              className="select reminder-select"
              aria-label="Before a meeting or event"
              value={String(rem.before)}
              onChange={(e) => void save({ before: Number(e.target.value) })}
            >
              {beforeChoices.map(([mins, label]) => (
                <option key={mins} value={mins}>
                  {label}
                </option>
              ))}
            </select>
          </Row>

          <Row
            label="Morning summary"
            help="One message each morning with due and overdue tasks, drafts, and whole-day events."
          >
            <Segmented
              label="Morning summary"
              options={[
                ['off', 'Off'],
                ['on', 'On'],
              ]}
              value={rem.morning ? 'on' : 'off'}
              onChange={(value) => {
                if (value === 'on') {
                  void save({ morning: lastMorning });
                } else {
                  if (rem.morning) setLastMorning(rem.morning);
                  void save({ morning: null });
                }
              }}
            />
            {rem.morning && (
              <input
                type="time"
                className="input reminder-time"
                aria-label="Morning summary time"
                value={rem.morning}
                onChange={(e) => {
                  const val = e.target.value;
                  if (CLOCK.test(val)) {
                    setLastMorning(val);
                    void save({ morning: val });
                  }
                }}
              />
            )}
          </Row>

          <Row
            label="Events from linked calendars"
            help="Also remind for events from Google, Outlook, and other linked calendars."
          >
            <Segmented
              label="Events from linked calendars"
              options={[
                ['off', 'Off'],
                ['on', 'On'],
              ]}
              value={rem.linked ? 'on' : 'off'}
              onChange={(value) => void save({ linked: value === 'on' })}
            />
          </Row>

          <Row label="Test reminder" help="Shows a sample reminder now to check that notifications work here.">
            <Button disabled={testing} onClick={() => void test()}>
              Show one now
            </Button>
          </Row>
        </>
      )}

      {onPhone && on && held && !problem && (
        <Row
          label="Battery setting"
          help={
            held === 'restricted'
              ? 'Android restricts Notebook in the background, so reminders may not come.'
              : 'Android may hold reminders back to save power.'
          }
        >
          {window.phoneReminders && (
            <Button small onClick={() => window.phoneReminders?.openSettings('app')}>
              Open app settings
            </Button>
          )}
        </Row>
      )}

      {problem && (
        <div className="reminder-problem">
          <ErrorLine>{problem}</ErrorLine>
          {onPhone && window.phoneReminders && (
            <Button small onClick={() => window.phoneReminders?.openSettings(problemSettingsScreen)}>
              {problemSettingsScreen === 'notifications' ? 'Open notification settings' : 'Open app settings'}
            </Button>
          )}
        </div>
      )}

      {!onPhone && (
        <>
          <Row
            label="Keep running in the background"
            help={`Closing the window hides Notebook in the tray for reminders and sync; if there is no tray, open it again and press ${MOD}Q to quit.`}
          >
            <Segmented
              label="Keep running in the background"
              options={[
                ['off', 'Off'],
                ['on', 'On'],
              ]}
              value={settings.background ? 'on' : 'off'}
              onChange={(value) => void desk.updateSettings({ background: value === 'on' }).then(report)}
            />
          </Row>

          <Row
            label="Start with this computer"
            help="Opens Notebook hidden in the background when you sign in."
          >
            <Segmented
              label="Start with this computer"
              options={[
                ['off', 'Off'],
                ['on', 'On'],
              ]}
              value={settings.startWithComputer ? 'on' : 'off'}
              onChange={(value) => void desk.updateSettings({ startWithComputer: value === 'on' }).then(report)}
            />
          </Row>
        </>
      )}
    </Section>
  );
}
