/**
 * The other side of Reminders.java: the phone is told what to remind of after each change, so that
 * Android can show it with the app closed, and a tapped notification opens what it is about.
 */
import { isLateMorning } from '../core/reminders';
import type { PhoneReminders } from '../shared/phoneReminders';
import type { Desk, Reminder, Result, Shell } from '../shared/types';
import type { Route } from '../ui/parts/context';
import { phone } from './native';

/** Changes come at each key: the list is made once for a few of them. */
const GATHER = 3000;

/** What Java calls (MainActivity.java). */
type Page = { goBack?: unknown; reminderOpened?: () => void; notificationsAnswered?: () => void };
const page = () => window as Page;

/** As `showInMain` does for a second window (src/ui/parts/mainWindow.ts): the screens listen to this. */
function show(route: Route): void {
  // The screens set `goBack` once they listen; a tap that started the app is here before them.
  if (!page().goBack) return void setTimeout(() => show(route), 100);
  dispatchEvent(Object.assign(new Event('storage'), { key: 'notebook:go', newValue: JSON.stringify(route) }));
}

async function routeOf(desk: Desk, { date, noteId }: Pick<Reminder, 'date' | 'noteId'>): Promise<Route> {
  if (date) return { screen: 'calendar', date, id: noteId };
  if (noteId) {
    const lists = [['meetings', () => desk.listMeetings()], ['thoughts', () => desk.listThoughts()], ['work', () => desk.listWork()], ['drafts', () => desk.listDrafts()]] as const;
    for (const [screen, list] of lists) if ((await list()).some((note) => note.id === noteId)) return { screen, id: noteId };
  }
  return { screen: 'today' };
}

export function phoneReminders(desk: Desk) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<void> = Promise.resolve();
  /** The phone was told once with reminders on (`isLateMorning`). */
  let greeted = false;
  /** One after the other, so that the newest list stays. A desk that cannot be read leaves what the phone has. */
  function handOver(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    last = last.then(async () => {
      const on = (await desk.getSettings()).reminders?.on === true;
      const list = await desk.listReminders();
      phone().remind(JSON.stringify(greeted ? list.filter((one) => !isLateMorning(one, Date.now())) : list));
      greeted = on;
    }).catch(() => undefined);
    return last;
  }
  // Out of sight there is little time left.
  desk.subscribe(() => { timer ??= setTimeout(() => void handOver(), document.hidden ? 200 : GATHER); });
  // Before the app is left, and when it is back: the time zone may be another one.
  document.addEventListener('visibilitychange', () => void handOver());
  void handOver();

  let asking: Promise<void> | undefined;
  const ask = () => asking ??= new Promise<void>((done) => {
    page().notificationsAnswered = () => { asking = undefined; done(); };
    phone().askNotifications();
  // What was due while nothing could be shown comes now.
  }).then(() => { greeted = false; return handOver(); });

  const openTapped = async () => {
    const tapped = phone().openedReminder();
    if (tapped) show(await routeOf(desk, JSON.parse(tapped) as Pick<Reminder, 'date' | 'noteId'>));
  };
  page().reminderOpened = () => void openTapped();
  void openTapped();

  const refused = (message: string): Result => ({ ok: false, problem: { code: 'notAllowed', message } });
  return {
    /** Android asks about notifications when the user turns reminders on. */
    updateSettings: async (patch: Parameters<Desk['updateSettings']>[0]) => {
      const turnedOn = patch.reminders?.on === true && (await desk.getSettings()).reminders?.on !== true;
      const result = await desk.updateSettings(patch);
      if (turnedOn && result.ok) void ask();
      return result;
    },
    tryReminder: async (): ReturnType<Shell['tryReminder']> => {
      await ask();
      if (!phone().tryReminder()) return refused('Android does not let Notebook show notifications. Allow them in Android’s Settings, under Apps → Notebook → Notifications.');
      if (phone().reminderHeld() === 'restricted') return refused('Android restricts Notebook in the background, so reminders may not come. Change it in Android’s Settings, under Apps → Notebook → Battery.');
      return { ok: true, value: null };
    },
    system: {
      held: () => (phone().reminderHeld() || null) as ReturnType<PhoneReminders['held']>,
      openSettings: (screen) => phone().openReminderSettings(screen === 'notifications'),
    } satisfies PhoneReminders,
  };
}
