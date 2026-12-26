/** The page's side of the phone's reminders, with a pretended phone and desk. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { phoneReminders } from '../../src/android/reminders';
import type { Desk, Reminder, WorkspaceSettings } from '../../src/shared/types';
import type { Route } from '../../src/ui/parts/context';
import { onShowInMain } from '../../src/ui/parts/mainWindow';

const phone = {
  handed: [] as string[],
  asked: 0,
  allowed: true,
  held: '',
  tapped: '',
  remind: (list: string) => { phone.handed.push(list); },
  askNotifications: () => { phone.asked++; queueMicrotask(() => view.notificationsAnswered!()); },
  tryReminder: () => phone.allowed,
  openedReminder: () => { const { tapped } = phone; phone.tapped = ''; return tapped; },
  reminderHeld: () => phone.held,
  openReminderSettings: () => undefined,
};
let view: { goBack?: () => boolean; reminderOpened?: () => void; notificationsAnswered?: () => void };
let doc: EventTarget & { hidden: boolean };
let routes: Route[];
let stop: () => void;

const reminder: Reminder = { id: 'a', at: 1, title: 'Lab meeting now', text: 'Room 2', date: '2027-01-04', noteId: 'meeting-1' };
let list: Reminder[] | Error;
let settings: Partial<WorkspaceSettings>;
let changed: () => void;
const desk = {
  subscribe: (listener: () => void) => { changed = listener; return () => undefined; },
  listReminders: async () => { if (list instanceof Error) throw list; return list; },
  getSettings: async () => settings,
  updateSettings: async (patch: Partial<WorkspaceSettings>) => { Object.assign(settings, patch); return { ok: true, value: settings }; },
  listMeetings: async () => [],
  listThoughts: async () => [{ id: 'thought-1' }],
  listWork: async () => [],
  listDrafts: async () => [],
} as unknown as Desk;
const rest = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(phone, { handed: [], asked: 0, allowed: true, held: '', tapped: '' });
  list = [reminder];
  settings = {};
  view = {};
  doc = Object.assign(new EventTarget(), { hidden: false });
  const events = new EventTarget();
  vi.stubGlobal('phone', phone);
  vi.stubGlobal('window', view);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
  vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events));
  vi.stubGlobal('dispatchEvent', events.dispatchEvent.bind(events));
  routes = [];
  stop = onShowInMain((route) => routes.push(route));
});
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test('the list goes to the phone at the start, once for many changes, and at once when the app is left', async () => {
  phoneReminders(desk);
  await rest();
  expect(phone.handed).toEqual([JSON.stringify([reminder])]);
  for (let i = 0; i < 20; i++) { changed(); await vi.advanceTimersByTimeAsync(100); }
  expect(phone.handed).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(phone.handed).toHaveLength(2);
  list = [];
  changed();
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  await rest();
  expect(phone.handed.at(-1)).toBe('[]');
  await vi.advanceTimersByTimeAsync(5000);
  expect(phone.handed).toHaveLength(3);
});

test('a desk that cannot be read leaves what the phone has, and the next list still goes', async () => {
  list = new Error('gone');
  phoneReminders(desk);
  await rest();
  expect(phone.handed).toEqual([]);
  list = [];
  changed();
  await vi.advanceTimersByTimeAsync(3000);
  expect(phone.handed).toEqual(['[]']);
});

test('Android is asked when reminders are turned on, not at every change of them', async () => {
  const reminders = phoneReminders(desk);
  const on = { on: true, before: 10, linked: true, morning: null };
  await reminders.updateSettings({ theme: 'dark' });
  await reminders.updateSettings({ reminders: { ...on, on: false } });
  expect(phone.asked).toBe(0);
  await reminders.updateSettings({ reminders: on });
  await reminders.updateSettings({ reminders: { ...on, before: 5 } });
  expect(phone.asked).toBe(1);
});

test('Show one now asks, and says what Android refuses', async () => {
  const reminders = phoneReminders(desk);
  expect(await reminders.tryReminder()).toEqual({ ok: true, value: null });
  phone.allowed = false;
  expect(await reminders.tryReminder()).toMatchObject({ ok: false, problem: { code: 'notAllowed', message: expect.stringContaining('Notifications') as string } });
  phone.allowed = true;
  phone.held = 'optimised';
  expect((await reminders.tryReminder()).ok).toBe(true);
  phone.held = 'restricted';
  expect(await reminders.tryReminder()).toMatchObject({ ok: false, problem: { message: expect.stringContaining('Battery') as string } });
  expect(reminders.system.held()).toBe('restricted');
  expect(phone.asked).toBe(4);
});

test('a tap that started the app opens its entry once the screens are there', async () => {
  phone.tapped = JSON.stringify({ date: reminder.date, noteId: reminder.noteId });
  phoneReminders(desk);
  await vi.advanceTimersByTimeAsync(500);
  expect(routes).toEqual([]);
  view.goBack = () => false;
  await vi.advanceTimersByTimeAsync(100);
  expect(routes).toEqual([{ screen: 'calendar', date: '2027-01-04', id: 'meeting-1' }]);
});

test('a tap while the app runs: a note, or Today', async () => {
  view.goBack = () => false;
  phoneReminders(desk);
  for (const tapped of [{ noteId: 'thought-1' }, {}]) {
    phone.tapped = JSON.stringify(tapped);
    view.reminderOpened!();
    await rest();
  }
  view.reminderOpened!();
  await rest();
  expect(routes).toEqual([{ screen: 'thoughts', id: 'thought-1' }, { screen: 'today' }]);
});
