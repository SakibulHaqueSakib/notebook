import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localIso } from '../core/reminders';
import { createDesk } from '../node/desk';
import type { ReminderTarget } from '../shared/ipc';
import type { CalendarEntry, Desk, Reminder, WorkspaceSettings } from '../shared/types';
import { createFakeDesk } from './fakeDesk';
import { applyStartWithComputer, collapseBatch, ReminderScheduler, TrayController, type NotificationLike, type TrayLike } from './reminders';

class FakeNotification extends EventEmitter implements NotificationLike {
  static supported = true;
  static created: FakeNotification[] = [];
  readonly options: { title: string; body: string; icon?: NativeImage };
  shown = false;

  constructor(options: { title: string; body: string; icon?: NativeImage }) {
    super();
    this.options = options;
    FakeNotification.created.push(this);
  }

  static isSupported(): boolean {
    return FakeNotification.supported;
  }

  show(): void {
    this.shown = true;
  }
}

const temps: string[] = [];
async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  FakeNotification.created = [];
  FakeNotification.supported = true;
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

function stubDesk(opts: {
  settings: WorkspaceSettings;
  reminders: () => Reminder[];
  calendar?: () => CalendarEntry[];
}): { desk: Desk; notifyDesk: () => void } {
  const base = createFakeDesk({ empty: true });
  const listeners = new Set<() => void>();
  const desk: Desk = {
    ...base,
    getSettings: async () => opts.settings,
    listReminders: async () => opts.reminders(),
    listCalendar: async () => opts.calendar?.() ?? [],
    listTasks: async () => [],
    listDrafts: async () => [],
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return { desk, notifyDesk: () => listeners.forEach((l) => l()) };
}

describe('ReminderScheduler', () => {
  it('fires due reminders, deduplicates across restarts/windows, and routes clicks', async () => {
    const dir = await makeTemp('nb-rem-');
    const shownFile = join(dir, 'reminders-shown.json');
    const nowMs = new Date(2026, 3, 6, 13, 50).getTime();
    const reminder: Reminder = {
      id: 'timed:m1:2026-04-06:14:00',
      at: nowMs,
      title: 'Lab meeting in 10 minutes',
      text: '2:00 PM–3:00 PM · Room 304',
      date: '2026-04-06',
      noteId: 'm1',
    };
    const settings: WorkspaceSettings = {
      ...(await createFakeDesk({ empty: true }).getSettings()),
      deskId: 'desk-a',
      reminders: { on: true, before: 10, linked: true, morning: '08:00' },
    };
    const { desk } = stubDesk({ settings, reminders: () => [reminder] });
    const clicks: ReminderTarget[] = [];

    const first = new ReminderScheduler(desk, {
      Notification: FakeNotification,
      now: () => nowMs,
      setTimer: () => 1,
      clearTimer: () => undefined,
      shownFile,
      onClick: (t) => clicks.push(t),
    });
    await first.check();
    expect(FakeNotification.created).toHaveLength(1);
    expect(FakeNotification.created[0]!.options).toMatchObject({
      title: 'Lab meeting in 10 minutes',
      body: '2:00 PM–3:00 PM · Room 304',
    });
    expect(FakeNotification.created[0]!.shown).toBe(true);

    // Clicking emits the validated target.
    FakeNotification.created[0]!.emit('click');
    expect(clicks).toEqual([{ date: '2026-04-06', noteId: 'm1' }]);

    // A second scheduler (simulating restart or a second window) does not show it again.
    const second = new ReminderScheduler(desk, {
      Notification: FakeNotification,
      now: () => nowMs + 5000,
      setTimer: () => 2,
      clearTimer: () => undefined,
      shownFile,
      onClick: (t) => clicks.push(t),
    });
    await second.check();
    expect(FakeNotification.created).toHaveLength(1);
  });

  it('caps notifications at 3 at once and folds the rest into one summary', async () => {
    const dir = await makeTemp('nb-rem-batch-');
    const shownFile = join(dir, 'reminders-shown.json');
    const nowMs = new Date(2026, 3, 6, 9, 50).getTime();
    const list: Reminder[] = [1, 2, 3, 4, 5].map((i) => ({
      id: `timed:m${i}:2026-04-06:10:00`,
      at: nowMs,
      title: `Meeting ${i} in 10 minutes`,
      text: '10:00–10:30',
      date: '2026-04-06',
      noteId: `m${i}`,
    }));
    expect(collapseBatch(list.slice(0, 3))).toHaveLength(3);
    expect(collapseBatch(list)).toHaveLength(3);

    const settings: WorkspaceSettings = {
      ...(await createFakeDesk({ empty: true }).getSettings()),
      deskId: 'desk-b',
      reminders: { on: true, before: 10, linked: true, morning: null },
    };
    const { desk } = stubDesk({ settings, reminders: () => list });
    const scheduler = new ReminderScheduler(desk, {
      Notification: FakeNotification,
      now: () => nowMs,
      setTimer: () => 1,
      clearTimer: () => undefined,
      shownFile,
      onClick: () => undefined,
    });
    await scheduler.check();
    expect(FakeNotification.created).toHaveLength(3);
    expect(FakeNotification.created[0]!.options.title).toBe('Meeting 1 in 10 minutes');
    expect(FakeNotification.created[1]!.options.title).toBe('Meeting 2 in 10 minutes');
    expect(FakeNotification.created[2]!.options.title).toBe('3 more reminders');
    expect(FakeNotification.created[2]!.options.body).toContain('and 1 more');
  });

  it('shows missed reminders on powerMonitor resume only if the meeting has not ended', async () => {
    const dir = await makeTemp('nb-rem-sleep-');
    const shownFile = join(dir, 'reminders-shown.json');
    let clock = new Date(2026, 3, 6, 13, 45).getTime();
    const power = new EventEmitter();
    const entries: CalendarEntry[] = [
      { key: 'meeting:ongoing:2026-04-06', kind: 'meeting', title: 'Ongoing', date: '2026-04-06', time: '14:00', end: '15:00', noteId: 'ongoing' },
      { key: 'meeting:ended:2026-04-06', kind: 'meeting', title: 'Ended', date: '2026-04-06', time: '14:00', end: '14:15', noteId: 'ended' },
    ];
    const settings: WorkspaceSettings = {
      ...(await createFakeDesk({ empty: true }).getSettings()),
      deskId: 'desk-c',
      reminders: { on: true, before: 10, linked: true, morning: null },
    };
    const { desk } = stubDesk({ settings, reminders: () => [], calendar: () => entries });

    const scheduler = new ReminderScheduler(desk, {
      Notification: FakeNotification,
      powerMonitor: power,
      now: () => clock,
      setTimer: () => 1,
      clearTimer: () => undefined,
      shownFile,
      onClick: () => undefined,
    });
    scheduler.start();
    await scheduler.check();
    expect(FakeNotification.created).toHaveLength(0);

    // Computer wakes at 14:20: Ongoing (ends 15:00) shows; Ended (ended 14:15) does not.
    clock = new Date(2026, 3, 6, 14, 20).getTime();
    power.emit('resume');
    await vi.waitFor(() => expect(FakeNotification.created).toHaveLength(1));
    expect(FakeNotification.created[0]!.options.title).toBe('Ongoing now');
    scheduler.stop();
  });

  it('brings a late morning message at the start only, and looks again after a failed look', async () => {
    const dir = await makeTemp('nb-rem-late-');
    let nowMs = new Date(2026, 3, 6, 10, 0).getTime();
    const morning = (day: number): Reminder => ({ id: `morning:2026-04-0${day}`, at: new Date(2026, 3, day, 8, 0).getTime(), title: 'Today: 1 task due', text: 'Email Sam' });
    let list: Reminder[] = [];
    let broken = false;
    const settings: WorkspaceSettings = {
      ...(await createFakeDesk({ empty: true }).getSettings()),
      reminders: { on: true, before: 10, linked: true, morning: '08:00' },
    };
    const { desk } = stubDesk({ settings, reminders: () => { if (broken) throw new Error('not now'); return list; } });
    const timers: number[] = [];
    const make = () => new ReminderScheduler(desk, {
      Notification: FakeNotification, now: () => nowMs, setTimer: (_fn, ms) => timers.push(ms), clearTimer: () => undefined,
      shownFile: join(dir, 'shown.json'), onClick: () => undefined,
    });
    const open = make();
    await open.check();
    list = [morning(6)];
    await open.check();
    expect(FakeNotification.created).toHaveLength(0);
    await make().check();
    expect(FakeNotification.created).toHaveLength(1);

    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    broken = true;
    timers.length = 0;
    nowMs = new Date(2026, 3, 7, 8, 0).getTime();
    await open.check();
    expect(timers).toEqual([60_000]);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    broken = false;
    list = [morning(7)];
    nowMs += 60_000;
    await open.check();
    expect(FakeNotification.created).toHaveLength(2);
  });

  it('handles tryReminder when supported and when blocked', async () => {
    const desk = createFakeDesk({ empty: true });
    const clicks: ReminderTarget[] = [];
    const scheduler = new ReminderScheduler(desk, {
      Notification: FakeNotification,
      platform: 'darwin',
      onClick: (t) => clicks.push(t),
    });

    expect(await scheduler.tryReminder()).toEqual({ ok: true, value: null });
    expect(FakeNotification.created).toHaveLength(1);
    FakeNotification.created[0]!.emit('click');
    expect(clicks).toEqual([{}]);

    FakeNotification.supported = false;
    const blocked = await scheduler.tryReminder();
    expect(blocked).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
    if (!blocked.ok) expect(blocked.problem.message).toContain('System Settings');
  });
});

describe('TrayController', () => {
  it('builds Open, Sync, Quit menu, uses a macOS template image, and survives missing trays', () => {
    const actions = { open: 0, sync: 0, quit: 0 };
    let menuTemplate: MenuItemConstructorOptions[] = [];
    let templateSet = false;
    const trays: Array<EventEmitter & TrayLike & { destroyed: boolean }> = [];

    class FakeTray extends EventEmitter implements TrayLike {
      destroyed = false;
      tip = '';
      menu: unknown = null;
      constructor(public image: NativeImage) {
        super();
        trays.push(this);
      }
      setToolTip(tip: string): void { this.tip = tip; }
      setContextMenu(menu: unknown): void { this.menu = menu; }
      destroy(): void { this.destroyed = true; }
      isDestroyed(): boolean { return this.destroyed; }
    }

    const fakeNativeImage = {
      createEmpty: () =>
        ({
          addRepresentation: () => undefined,
          setTemplateImage: (flag: boolean) => { templateSet = flag; },
        }) as unknown as NativeImage,
      createFromBuffer: () => ({}) as unknown as NativeImage,
    };

    const controller = new TrayController({
      Tray: FakeTray,
      Menu: {
        buildFromTemplate: (t) => {
          menuTemplate = t;
          return t;
        },
      },
      nativeImage: fakeNativeImage,
      platform: 'darwin',
      onOpen: () => actions.open++,
      onSync: () => actions.sync++,
      onQuit: () => actions.quit++,
    });

    controller.setVisible(true);
    expect(controller.active).toBe(true);
    expect(templateSet).toBe(true);
    expect(menuTemplate.map((i) => i.label).filter(Boolean)).toEqual(['Open', 'Sync', 'Quit']);

    const callLabel = (label: string) => {
      const item = menuTemplate.find((i) => i.label === label);
      item?.click?.(undefined as never, undefined, undefined as never);
    };
    callLabel('Open');
    callLabel('Sync');
    callLabel('Quit');
    trays[0]!.emit('click');
    expect(actions).toEqual({ open: 2, sync: 1, quit: 1 });

    controller.setVisible(false);
    expect(controller.active).toBe(false);
    expect(trays[0]!.destroyed).toBe(true);

    // Desktop without a tray: constructor throws, controller stays quiet.
    const broken = new TrayController({
      Tray: class {
        constructor() { throw new Error('No tray'); }
        setToolTip() { /* noop */ }
        setContextMenu() { /* noop */ }
        on() { /* noop */ }
        destroy() { /* noop */ }
      },
      Menu: { buildFromTemplate: (t) => t },
      nativeImage: fakeNativeImage,
      onOpen: () => undefined,
      onSync: () => undefined,
      onQuit: () => undefined,
    });
    expect(() => broken.setVisible(true)).not.toThrow();
    expect(broken.active).toBe(false);
  });
});

describe('applyStartWithComputer', () => {
  it('writes and removes the Linux autostart file only when packaged, preferring APPIMAGE', async () => {
    const dir = await makeTemp('nb-autostart-');
    const env = { XDG_CONFIG_HOME: join(dir, 'config') };
    const desktopFile = join(dir, 'config', 'autostart', 'notebook.desktop');

    // Never writes when running from source.
    await applyStartWithComputer(true, { isPackaged: false, platform: 'linux', execPath: '/opt/notebook', env, home: dir });
    expect(existsSync(desktopFile)).toBe(false);

    // Writes when packaged, preferring APPIMAGE path and quoting spaces.
    await applyStartWithComputer(true, {
      isPackaged: true,
      platform: 'linux',
      execPath: '/tmp/mount/notebook',
      env: { ...env, APPDIR: '/tmp/mount', APPIMAGE: '/home/user/My Apps/Notebook.AppImage' },
      home: dir,
    });
    const text = await readFile(desktopFile, 'utf8');
    expect(text).toContain('Exec="/home/user/My Apps/Notebook.AppImage" --hidden');
    expect(text).toContain('X-GNOME-Autostart-enabled=true');

    // Started from inside another program's AppImage: that one's name is not ours.
    await applyStartWithComputer(true, {
      isPackaged: true, platform: 'linux', execPath: '/opt/Notebook/notebook', home: dir,
      env: { ...env, APPDIR: '/tmp/mount', APPIMAGE: '/home/user/Editor.AppImage' },
    });
    expect(await readFile(desktopFile, 'utf8')).toContain('Exec=/opt/Notebook/notebook --hidden');

    // Removes when switched off.
    await applyStartWithComputer(false, { isPackaged: true, platform: 'linux', execPath: '/opt/notebook', env, home: dir });
    expect(existsSync(desktopFile)).toBe(false);
  });

  it('uses setLoginItemSettings on Windows and macOS only when packaged', async () => {
    const calls: unknown[] = [];
    const setLoginItemSettings = (s: unknown) => calls.push(s);

    await applyStartWithComputer(true, { isPackaged: false, platform: 'win32', execPath: 'C:\\Notebook.exe', setLoginItemSettings });
    expect(calls).toHaveLength(0);

    await applyStartWithComputer(true, { isPackaged: true, platform: 'win32', execPath: 'C:\\Notebook.exe', setLoginItemSettings });
    await applyStartWithComputer(false, { isPackaged: true, platform: 'win32', execPath: 'C:\\Notebook.exe', setLoginItemSettings });
    await applyStartWithComputer(true, { isPackaged: true, platform: 'darwin', execPath: '/Applications/Notebook.app', setLoginItemSettings });
    expect(calls).toEqual([
      { openAtLogin: true, path: 'C:\\Notebook.exe', args: ['--hidden'] },
      { openAtLogin: false, path: 'C:\\Notebook.exe', args: [] },
      { openAtLogin: true, args: ['--hidden'] },
    ]);
  });
});

describe('desk.listReminders (user only)', () => {
  it('returns upcoming timed reminders and overdue morning items for user, and refuses agents', async () => {
    const dir = await makeTemp('nb-desk-rem-');
    const prevState = process.env['NOTEBOOK_STATE'];
    process.env['NOTEBOOK_STATE'] = join(dir, 'state');
    try {
      const user = createDesk({ who: 'user' });
      const agent = createDesk({ who: 'agent' });
      const created = await user.createDesk(join(dir, 'desk'));
      expect(created.ok).toBe(true);
      await user.updateSettings({ agentAccess: 'full', reminders: { on: true, before: 10, linked: true, morning: '08:00' } });

      const tomorrow = localIso(new Date(Date.now() + 86_400_000));
      const yesterday = localIso(new Date(Date.now() - 86_400_000));
      await user.addMeeting({ title: 'Lab catchup', date: tomorrow, time: '14:00', end: '15:00', place: 'Room 2' });
      await user.addTask({ text: 'Overdue chore', due: yesterday });

      const reminders = await user.listReminders();
      expect(reminders.some((r) => r.title === 'Lab catchup in 10 minutes' && r.text.includes('Room 2'))).toBe(true);
      expect(reminders.some((r) => r.id.startsWith('morning:') && r.text.includes('Overdue chore'))).toBe(true);

      await expect(agent.listReminders()).rejects.toThrow();
    } finally {
      if (prevState === undefined) delete process.env['NOTEBOOK_STATE'];
      else process.env['NOTEBOOK_STATE'] = prevState;
    }
  });
});
