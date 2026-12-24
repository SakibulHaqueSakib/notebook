import { expect, test } from 'vitest';
import { isMediaPath, mediaLimit, mediaMarkdown, mediaPath, MiB } from '../shared/media';
import { mediaInNote } from './media';

test('identifies only local Markdown attachments at the desk root', () => {
  const note = 'Thoughts/Diagram.md';
  const file = 'Media/A diagram (1).png';
  const embed = mediaMarkdown(file, 'A [diagram]', note);
  expect(embed).toBe('![A \\[diagram\\]](../Media/A%20diagram%20%281%29.png)');
  expect(mediaInNote([
    embed,
    '[reference][attachment]',
    '[attachment]: ../Media/clip.mp4',
    '![remote](https://example.invalid/Media/external.png)',
    '![escape](../Media/%2e%2e%2Fsecret.png)',
    '`![code](../Media/code.png)`',
    '![wrong depth](Media/other.png)',
    '[duplicate](../Media/clip.mp4)',
  ].join('\n\n'), note)).toEqual([file, 'Media/clip.mp4']);
  expect(mediaPath('Media/clip.mp4', 'Tasks.md')).toBe('Media/clip.mp4');
  for (const path of ['Media/..', 'Media/.hidden.png', 'Media/folder/file.jpg', 'Media/\\\\server', 'file:///Media/pic.png', '/Media/image.png']) {
    expect(isMediaPath(path), path).toBe(false);
  }
});

test('pictures and other files have separate size limits', () => {
  expect(mediaLimit('image.png', 25 * MiB)).toBeNull();
  expect(mediaLimit('image.png', 25 * MiB + 1)).toMatch(/25 MB.*50 MB/);
  expect(mediaLimit('pasted', 25 * MiB + 1, 'image/png')).toMatch(/25 MB/);
  expect(mediaLimit('large.webm', 200 * MiB)).toBeNull();
  expect(mediaLimit('large.webm', 200 * MiB + 1)).toMatch(/200 MB.*50 MB/);
});
