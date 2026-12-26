import { mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import { isLateMorning, localIso, localMs, missedReminders, reminderSettings, shiftLocalDay } from '../core/reminders';
import { APP_NAME, CLI_NAME, LOOSE_TASKS_ID } from '../shared/app';
import type { ReminderTarget } from '../shared/ipc';
import type { Desk, Reminder, Result } from '../shared/types';
import { atomicWrite, isMissing, stateDir, withLock } from '../node/files';
import { notificationIcon, trayImage, type NativeImageFactory } from './trayIcon';

const MAX_AT_ONCE = 3;
const CHECK_EVERY_MS = 60_000;
const LATE_THRESHOLD_MS = 90_000;
const KEEP_SHOWN_MS = 35 * 86_400_000;

export interface NotificationLike {
  on(event: 'click', listener: () => void): void;
  show(): void;
}

export interface NotificationCtor {
  new (options: { title: string; body: string; icon?: NativeImage }): NotificationLike;
  isSupported(): boolean;
}

export interface PowerMonitorLike {
  on(event: 'resume', listener: () => void): void;
  off?(event: 'resume', listener: () => void): void;
  removeListener?(event: 'resume', listener: () => void): void;
}

export interface ReminderSchedulerOptions {
  Notification: NotificationCtor;
  nativeImage?: NativeImageFactory;
  powerMonitor?: PowerMonitorLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  platform?: NodeJS.Platform;
  shownFile?: string;
  onClick: (target: ReminderTarget) => void;
}

function notAllowedMessage(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return `Turn on notifications for ${APP_NAME} in System Settings → Notifications.`;
  if (platform === 'win32') return `Turn on notifications for ${APP_NAME} in Settings → System → Notifications.`;
  return 'System notifications are not available on this desktop.';
}

type ShownMap = Record<string, number>;

async function readShown(file: string): Promise<ShownMap> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ShownMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch (error) {
    if (isMissing(error)) return {};
    return {};
  }
}

export function collapseBatch(reminders: readonly Reminder[]): Reminder[] {
  if (reminders.length <= MAX_AT_ONCE) return [...reminders];
  const shown = reminders.slice(0, MAX_AT_ONCE - 1);
  const rest = reminders.slice(MAX_AT_ONCE - 1);
  const names = rest.slice(0, 2).map((r) => r.title);
  const tail = rest.length > 2 ? `${names.join(', ')} and ${rest.length - 2} more` : names.join(', ');
  return [
    ...shown,
    {
      id: `batch:${rest[0]!.id}`,
      at: rest[0]!.at,
      title: `${rest.length} more reminders`,
      text: tail,
    },
  ];
}

export class ReminderScheduler {
  private readonly desk: Desk;
  private readonly opts: ReminderSchedulerOptions;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly platform: NodeJS.Platform;
  private readonly icon?: NativeImage;

  private unsubscribe: (() => void) | null = null;
  private timer: unknown = null;
  private stopped = false;
  private running = false;
  private again = false;
  private pendingResumed = false;
  private lastCheck: number | null = null;
  /** Looked once with reminders on: from here on a late morning message is not news. */
  private greeted = false;
  private readonly onResume = () => { void this.check(true); };

  constructor(desk: Desk, opts: ReminderSchedulerOptions) {
    this.desk = desk;
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.platform = opts.platform ?? process.platform;
    this.icon = opts.nativeImage ? notificationIcon(opts.nativeImage) : undefined;
  }

  start(): void {
    this.stopped = false;
    this.lastCheck = this.now();
    this.unsubscribe = this.desk.subscribe(() => { void this.check(false); });
    this.opts.powerMonitor?.on('resume', this.onResume);
    void this.check(false);
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.opts.powerMonitor?.off) this.opts.powerMonitor.off('resume', this.onResume);
    else this.opts.powerMonitor?.removeListener?.('resume', this.onResume);
  }

  async check(resumed = false): Promise<void> {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      if (resumed) this.pendingResumed = true;
      return;
    }
    this.running = true;
    let isResume = resumed;
    try {
      do {
        this.again = false;
        this.pendingResumed = false;
        const before = this.lastCheck;
        try {
          await this.runOnce(isResume);
        } catch (error) {
          // The next look, in a minute, takes in what this one missed.
          console.error(error);
          this.lastCheck = before;
          this.arm(null, this.now());
        }
        isResume = this.pendingResumed;
      } while (!this.stopped && this.again);
    } finally {
      this.running = false;
    }
  }

  private async runOnce(resumed: boolean): Promise<void> {
    const settings = await this.desk.getSettings();
    const rem = reminderSettings(settings.reminders);
    const nowMs = this.now();
    const prevCheck = this.lastCheck;
    this.lastCheck = nowMs;

    if (rem.on !== true) {
      this.arm(null, nowMs);
      return;
    }

    const upcoming = (await this.desk.listReminders()).filter((r) => !this.greeted || !isLateMorning(r, nowMs));
    const due: Reminder[] = upcoming.filter((r) => r.at <= nowMs + 1000);
    const seenIds = new Set(due.map((r) => r.id));

    // Check reminders whose time fell between the last check and now (e.g. while sleeping).
    const late = resumed || (prevCheck !== null && nowMs - prevCheck > LATE_THRESHOLD_MS);
    if (prevCheck !== null && (late || nowMs > prevCheck)) {
      const nowDate = new Date(nowMs);
      const todayIso = localIso(nowDate);
      const fromDay = shiftLocalDay(todayIso, -1);
      const toDay = shiftLocalDay(todayIso, 1);
      const entries = await this.desk.listCalendar(fromDay, toDay);
      // Include older overdue tasks/drafts when today's morning summary fell in the missed window.
      if (rem.morning) {
        const morningMs = localMs(todayIso, rem.morning);
        if (morningMs >= prevCheck && morningMs <= nowMs) {
          const [openTasks, drafts] = await Promise.all([
            this.desk.listTasks({ includeDone: false }),
            this.desk.listDrafts(),
          ]);
          for (const t of openTasks) {
            if (t.due && t.due < fromDay) {
              entries.push({
                kind: 'task',
                key: `task:${t.ref.noteId}:${t.ref.line}`,
                ...(t.ref.noteId !== LOOSE_TASKS_ID ? { noteId: t.ref.noteId } : {}),
                title: t.text,
                date: t.due,
                task: t.ref,
                done: false,
              });
            }
          }
          for (const d of drafts) {
            if (d.due && d.due < fromDay && !['submitted', 'done'].includes(d.status)) {
              entries.push({ kind: 'draft', key: `draft:${d.id}`, noteId: d.id, title: d.title, date: d.due });
            }
          }
        }
      }
      for (const missed of missedReminders(entries, rem, new Date(prevCheck), nowDate)) {
        if (!seenIds.has(missed.id)) {
          seenIds.add(missed.id);
          due.push(missed);
        }
      }
    }

    if (due.length && this.opts.Notification.isSupported()) {
      const fresh = await this.claimUnshown(settings.deskId ?? 'default', due, nowMs);
      for (const item of collapseBatch(fresh)) {
        this.fire(item);
      }
    }

    this.greeted = true;
    const next = upcoming.find((r) => r.at > nowMs + 1000)?.at ?? null;
    this.arm(next, nowMs);
  }

  private arm(nextAt: number | null, nowMs: number): void {
    if (this.stopped) return;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    const wait = nextAt !== null ? Math.max(1000, Math.min(CHECK_EVERY_MS, nextAt - nowMs)) : CHECK_EVERY_MS;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.check(false);
    }, wait);
  }

  private async claimUnshown(deskKey: string, candidates: readonly Reminder[], nowMs: number): Promise<Reminder[]> {
    const file = this.opts.shownFile ?? join(stateDir(), 'reminders-shown.json');
    return withLock('__reminders__', async () => {
      const shown = await readShown(file);
      const fresh: Reminder[] = [];
      for (const r of candidates) {
        const key = `${deskKey}:${r.id}`;
        if (shown[key] !== undefined) continue;
        shown[key] = nowMs;
        fresh.push(r);
      }
      if (!fresh.length) return [];
      const cutoff = nowMs - KEEP_SHOWN_MS;
      for (const [k, at] of Object.entries(shown)) {
        if (at < cutoff) delete shown[k];
      }
      await atomicWrite(file, Buffer.from(JSON.stringify(shown)));
      return fresh;
    });
  }

  private fire(reminder: Reminder): void {
    const n = new this.opts.Notification({
      title: reminder.title,
      body: reminder.text,
      ...(this.icon && this.platform !== 'darwin' ? { icon: this.icon } : {}),
    });
    const target: ReminderTarget = {
      ...(reminder.date ? { date: reminder.date } : {}),
      ...(reminder.noteId ? { noteId: reminder.noteId } : {}),
    };
    n.on('click', () => this.opts.onClick(target));
    n.show();
  }

  async tryReminder(): Promise<Result> {
    if (!this.opts.Notification.isSupported()) {
      return { ok: false, problem: { code: 'notAllowed', message: notAllowedMessage(this.platform) } };
    }
    try {
      const n = new this.opts.Notification({
        title: APP_NAME,
        body: 'Reminders are working on this computer.',
        ...(this.icon && this.platform !== 'darwin' ? { icon: this.icon } : {}),
      });
      n.on('click', () => this.opts.onClick({}));
      n.show();
      return { ok: true, value: null };
    } catch {
      return { ok: false, problem: { code: 'notAllowed', message: notAllowedMessage(this.platform) } };
    }
  }
}

// ---------- Tray ----------

export interface TrayLike {
  setToolTip(tip: string): void;
  setContextMenu(menu: unknown): void;
  on(event: 'click', listener: () => void): void;
  destroy(): void;
  isDestroyed?(): boolean;
}

export interface TrayControllerOptions {
  Tray: new (image: NativeImage) => TrayLike;
  Menu: { buildFromTemplate(template: MenuItemConstructorOptions[]): unknown };
  nativeImage: NativeImageFactory;
  platform?: NodeJS.Platform;
  onOpen: () => void;
  onSync: () => void;
  onQuit: () => void;
}

export class TrayController {
  private tray: TrayLike | null = null;
  private readonly opts: TrayControllerOptions;

  constructor(opts: TrayControllerOptions) {
    this.opts = opts;
  }

  setVisible(visible: boolean): void {
    if (visible) {
      if (this.tray && !this.tray.isDestroyed?.()) return;
      try {
        const icon = trayImage(this.opts.nativeImage, this.opts.platform);
        const tray = new this.opts.Tray(icon);
        tray.setToolTip(APP_NAME);
        tray.setContextMenu(
          this.opts.Menu.buildFromTemplate([
            { label: 'Open', click: () => this.opts.onOpen() },
            { label: 'Sync', click: () => this.opts.onSync() },
            { type: 'separator' },
            { label: 'Quit', click: () => this.opts.onQuit() },
          ]),
        );
        tray.on('click', () => this.opts.onOpen());
        this.tray = tray;
      } catch {
        // Desktop environments without a status notifier / tray: keep running silently.
        this.tray = null;
      }
    } else {
      this.destroy();
    }
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed?.()) this.tray.destroy();
    this.tray = null;
  }

  get active(): boolean {
    return !!this.tray && !this.tray.isDestroyed?.();
  }
}

// ---------- Start with computer ----------

export interface AutostartOptions {
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  setLoginItemSettings?: (settings: { openAtLogin: boolean; path?: string; args?: string[] }) => void;
}

/** The file of this AppImage. A program started from inside another AppImage inherits that one's name. */
export function ownAppImage(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): string | undefined {
  return env['APPDIR'] && execPath.startsWith(`${env['APPDIR']}/`) ? env['APPIMAGE'] : undefined;
}

function escapeDesktopExecArg(arg: string): string {
  if (!/[\s"'`\\$<>~|&;*?#()]/.test(arg)) return arg;
  return `"${arg.replace(/([\\"`$])/g, '\\$1')}"`;
}

export function linuxAutostartPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const configHome = env['XDG_CONFIG_HOME'] || join(home, '.config');
  return join(configHome, 'autostart', `${CLI_NAME}.desktop`);
}

export async function applyStartWithComputer(on: boolean, opts: AutostartOptions): Promise<void> {
  // Never register an autostart entry when running from a source checkout.
  if (!opts.isPackaged) return;
  const platform = opts.platform ?? process.platform;
  const execPath = opts.execPath ?? process.execPath;
  const env = opts.env ?? process.env;

  if (platform === 'darwin') {
    opts.setLoginItemSettings?.({
      openAtLogin: on,
      args: on ? ['--hidden'] : [],
    });
    return;
  }
  if (platform === 'win32') {
    opts.setLoginItemSettings?.({
      openAtLogin: on,
      path: execPath,
      args: on ? ['--hidden'] : [],
    });
    return;
  }
  if (platform === 'linux') {
    const file = linuxAutostartPath(env, opts.home);
    if (!on) {
      await rm(file, { force: true });
      return;
    }
    const target = ownAppImage(env, execPath) || execPath;
    const content = [
      '[Desktop Entry]',
      'Type=Application',
      'Version=1.0',
      `Name=${APP_NAME}`,
      'Comment=Tasks, papers and AI activity for researchers',
      `Exec=${escapeDesktopExecArg(target)} --hidden`,
      `Icon=${CLI_NAME}`,
      'Terminal=false',
      'StartupNotify=false',
      'X-GNOME-Autostart-enabled=true',
      '',
    ].join('\n');
    await mkdir(join(file, '..'), { recursive: true });
    await atomicWrite(file, Buffer.from(content, 'utf8'));
  }
}
