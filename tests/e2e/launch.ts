/** Start the built app with its own HOME, so a test never reaches the user's files or programs. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';

/**
 * Ubuntu 23.10+ blocks the user namespaces Chromium's sandbox needs, unless its helper is
 * setuid root (installed packages) or the restriction is off (CI). Without either, an
 * unpacked Electron only starts with --no-sandbox. CI must never take that path.
 */
function systemCanSandbox(): boolean {
  const restriction = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
  if (!existsSync(restriction) || readFileSync(restriction, 'utf8').trim() === '0') return true;
  const helper = statSync(resolve(__dirname, '../../node_modules/electron/dist/chrome-sandbox'));
  return helper.uid === 0 && (helper.mode & 0o4000) !== 0;
}

/** Answer the folder dialog with `folder` and press it: the app takes only folders picked this way. */
export async function pick(app: ElectronApplication, page: Page, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, folder);
  await page.evaluate(() => (window as unknown as { shell: { pickFolder(): Promise<unknown> } }).shell.pickFolder());
}

export async function launch(reuseHome?: string): Promise<{ app: ElectronApplication; close: () => Promise<void> }> {
  const home = reuseHome ?? mkdtempSync(join(tmpdir(), 'notebook-e2e-'));
  const own = (name: string) => {
    const path = join(home, name);
    mkdirSync(path, { mode: 0o700, recursive: true });
    return path;
  };

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // No route to the user's session: its bus, its Wayland display or a dev server URL.
    if (value !== undefined && !/^(XDG_|DBUS_|WAYLAND_|ELECTRON_)/.test(key)) env[key] = value;
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: own('appdata'),
    XDG_CONFIG_HOME: own('config'),
    XDG_DATA_HOME: own('data'),
    XDG_CACHE_HOME: own('cache'),
    XDG_STATE_HOME: own('state'),
    XDG_RUNTIME_DIR: own('runtime'),
    NOTEBOOK_STATE: own('deskState'),
  });

  // NOTEBOOK_TEST_BINARY drives an installed app instead of this checkout.
  const executablePath = process.env['NOTEBOOK_TEST_BINARY'];
  const args = [...(executablePath ? [] : [resolve(__dirname, '../..')]), `--user-data-dir=${own('userData')}`];
  // xvfb is an X server; never fall through to a real Wayland one.
  if (process.platform === 'linux') args.push('--ozone-platform=x11');
  const chromiumSandbox = !!process.env['CI'] || systemCanSandbox();
  if (!chromiumSandbox) {
    console.warn('e2e: this system cannot run the Chromium sandbox; starting with --no-sandbox.');
  }
  const app = await _electron.launch({ executablePath, args, env, chromiumSandbox }).catch(error => {
    if (!reuseHome) rmSync(home, { recursive: true, force: true });
    throw error;
  });
  // A Mac and Windows find the home folder without HOME; without this a test would write in the real one.
  await app.evaluate(({ app }, path) => app.setPath('home', path), home);

  return {
    app,
    close: async () => {
      await app.close();
      if (!reuseHome) rmSync(home, { recursive: true, force: true });
    },
  };
}
