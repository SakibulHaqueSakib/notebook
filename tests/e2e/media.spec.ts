import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Desk, Shell } from '../../src/shared/types';
import { launch, pick } from './launch';

type Bridge = { desk: Desk; shell: Shell };

async function openNote(page: Page, root: string) {
  await page.evaluate(async folder => {
    const { desk } = window as unknown as Bridge;
    await desk.createDesk(folder);
    await desk.updateSettings({ setupDone: true, theme: 'light' });
    await desk.addThought({ title: 'Attachment example', body: 'A reference' });
  }, root);
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Thoughts' }).click();
  await page.getByRole('button', { name: /^Attachment example/ }).click();
  await expect(page.getByRole('textbox', { name: 'Note text' })).toBeVisible();
}

test('pastes a screenshot and web link, shows the picture and reuses the same file', async () => {
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch();
  const temp = await mkdtemp(join(tmpdir(), 'notebook-media-e2e-'));
  const root = join(temp, 'desk');
  try {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (url) => void opened.push(url);
    });
    const page = await app.firstWindow();
    await pick(app, page, root);
    await openNote(page, root);
    const editor = page.getByRole('textbox', { name: 'Note text' });
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await editor.evaluate(node => {
      const data = new DataTransfer();
      data.setData('text/plain', 'https://example.invalid/research');
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const url = page.getByRole('link', { name: 'A reference' });
    await expect(url).toHaveAttribute('title', /click to open in browser/);
    await url.click();
    const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
    expect(await opened()).toEqual([]);
    await url.click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(opened).toEqual(['https://example.invalid/research']);
    const paste = () => editor.evaluate(async node => {
      const canvas = document.createElement('canvas');
      canvas.width = 420;
      canvas.height = 210;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#e5f2ee';
      context.fillRect(0, 0, 420, 210);
      context.fillStyle = '#236477';
      context.fillRect(30, 35, 350, 14);
      context.fillRect(30, 78, 160, 12);
      context.fillRect(30, 103, 290, 12);
      context.fillRect(30, 128, 230, 12);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(result => resolve(result!), 'image/png'));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'Screenshot.png', { type: 'image/png' }));
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.keyboard.press('ControlOrMeta+End');
    await paste();
    await expect(page.getByRole('button', { name: 'View full size: Screenshot.png' })).toBeVisible();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    const names = await readdir(join(root, 'Media'));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^Screenshot \d{4}-.*-[a-f0-9]{16}\.png$/);
    const mediaBytes = await readFile(join(root, 'Media', names[0]!));
    expect(mediaBytes.subarray(1, 4).toString()).toBe('PNG');
    await page.screenshot({ path: test.info().outputPath('media-light.png') });

    await page.keyboard.press('ControlOrMeta+End');
    await paste();
    await expect(page.getByRole('button', { name: 'View full size: Screenshot.png' })).toHaveCount(2);
    expect(await readdir(join(root, 'Media'))).toEqual(names);
    const stored = await page.evaluate(async () => {
      const { desk } = window as unknown as Bridge;
      const [thought] = await desk.listThoughts();
      return desk.readNote(thought!.id);
    });
    expect(stored?.media).toEqual(['Media/' + names[0]]);
    expect(stored?.body).toContain('[A reference](<https://example.invalid/research>)');

    await page.evaluate(() => (window as unknown as Bridge).desk.updateSettings({ theme: 'dark' }));
    await page.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({ path: test.info().outputPath('media-dark.png') });
    await page.getByRole('button', { name: 'View full size: Screenshot.png' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Screenshot.png' });
    await expect(dialog.getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.getByRole('link', { name: 'A reference' }).click();
    await expect.poll(opened).toHaveLength(2);
  } finally {
    await close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('picks a file, drops a clip, blocks unsafe opens and moves unused files only after a click', async () => {
  process.env['NOTEBOOK_FAKE'] = '0';
  const { app, close } = await launch();
  const temp = await mkdtemp(join(tmpdir(), 'notebook-media-e2e-'));
  const root = join(temp, 'desk');
  try {
    await app.evaluate(({ shell }) => {
      const actions: string[] = [];
      Object.assign(globalThis, { actions });
      shell.openPath = async (file) => { actions.push('open ' + file); return ''; };
      shell.showItemInFolder = (file) => { actions.push('show ' + file); };
      shell.trashItem = async (file) => {
        actions.push('trash ' + file);
        await process.getBuiltinModule('fs/promises').unlink(file);
      };
    });
    const page = await app.firstWindow();
    await pick(app, page, root);
    await openNote(page, root);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Add picture or file' }).click();
    await (await chooser).setFiles({ name: 'Handout.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nFixture') });
    await expect(page.getByRole('button', { name: 'Open Handout.pdf' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Handout.pdf' }).click();
    await page.getByRole('button', { name: 'Show in folder: Handout.pdf' }).click();
    const actions = () => app.evaluate(() => (globalThis as unknown as { actions: string[] }).actions);
    await expect.poll(async () => (await actions()).map(line => line.split(' ')[0])).toEqual(['open', 'show']);

    const editor = page.getByRole('textbox', { name: 'Note text' });
    await editor.evaluate(async node => {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      const parts: Blob[] = [];
      recorder.ondataavailable = event => parts.push(event.data);
      const done = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.start();
      context.fillRect(5, 5, 50, 50);
      await new Promise(resolve => setTimeout(resolve, 150));
      context.clearRect(5, 5, 50, 50);
      await new Promise(resolve => setTimeout(resolve, 150));
      recorder.stop();
      await done;
      stream.getTracks().forEach(track => track.stop());
      const data = new DataTransfer();
      data.items.add(new File(parts, 'Demo.webm', { type: 'video/webm' }));
      node.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    const video = page.locator('video[aria-label="Demo.webm"]');
    await expect(video).toBeVisible();
    // A slow computer needs its time to open the clip.
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth), { timeout: 20_000 }).toBe(64);
    expect(await video.evaluate((element: HTMLVideoElement) => element.controls && element.paused && !element.autoplay)).toBe(true);

    const outside = join(temp, 'outside.png');
    await writeFile(outside, 'outside');
    if (process.platform !== 'win32') {
      await symlink(outside, join(root, 'Media', 'linked.png'));
      expect(await page.evaluate(() => (window as unknown as Bridge).shell.mediaUrl('Media/linked.png'))).toBeNull();
      await rm(join(root, 'Media', 'linked.png'));
    }
    await expect(page.evaluate(() => (window as unknown as Bridge).shell.mediaUrl('Media/../desk.json'))).rejects.toThrow();
    await writeFile(join(root, 'Media', 'unused.docx'), 'remove only this file');
    expect(await page.evaluate(() => (window as unknown as Bridge).shell.openMedia('Media/unused.docx', false))).toMatchObject({ ok: false });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('1 file · 1 KB')).toBeVisible();
    expect(await readdir(join(root, 'Media'))).toContain('unused.docx');
    await page.getByRole('button', { name: 'Move unused files to bin' }).click();
    await expect(page.getByText('No unused files.')).toBeVisible();
    expect(await readdir(join(root, 'Media'))).toHaveLength(2);
    expect((await actions()).at(-1)).toBe('trash ' + join(root, 'Media', 'unused.docx'));
  } finally {
    await close();
    await rm(temp, { recursive: true, force: true });
  }
});
