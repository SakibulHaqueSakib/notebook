/** The tries of `attach`, without a phone: the emulator's tests run only on GitHub. */
import { beforeEach, expect, test, vi } from 'vitest';

const webView = vi.fn();
vi.mock('node:child_process', () => ({ execFileSync: () => '' }));
vi.mock('@playwright/test', () => ({
  expect: vi.fn(),
  // A new device object each time, as after `close`.
  _android: { devices: async () => [{ serial: () => undefined, close: async () => undefined, webView }] },
}));
const { attach, open } = await import('./device');
const page = { setDefaultTimeout: vi.fn() };
const view = { page: async () => page };
const late = new Error('Timeout 20000ms exceeded while waiting for event "webview"');

beforeEach(() => { webView.mockReset(); vi.spyOn(console, 'log').mockImplementation(() => undefined); });

test('a page that does not come is tried again, and said', async () => {
  webView.mockRejectedValueOnce(late).mockResolvedValue(view);
  const again = vi.fn();
  expect(await attach(again)).toBe(page);
  expect(webView).toHaveBeenCalledTimes(2);
  expect(again).toHaveBeenCalledTimes(1);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('try 1 of 3'));
});

test('one that never comes fails after three tries', async () => {
  webView.mockRejectedValue(late);
  await expect(open()).rejects.toMatchObject({ message: expect.stringContaining('three tries') as string, cause: late });
  expect(webView).toHaveBeenCalledTimes(3);
});
