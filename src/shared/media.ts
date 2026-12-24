import type { Result, Shell } from './types';

const pictures: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const clips: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
const extension = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

export const MiB = 1024 * 1024;
export const MEDIA_CHUNK = MiB;
export function mediaMime(name: string): string | null {
  const ext = extension(name);
  return Object.hasOwn(pictures, ext) ? pictures[ext]! : Object.hasOwn(clips, ext) ? clips[ext]! : null;
}
export const isPicture = (name: string) => mediaMime(name)?.startsWith('image/') ?? false;
export const isMediaName = (name: string) => /^(?!\.)(?!.*[. ]$)[^/\\<>:"|?*\p{Cc}]+$/u.test(name);
export const isMediaPath = (path: string) => path.startsWith('Media/') && isMediaName(path.slice(6));

export function mediaLimit(name: string, size: number, type = ''): string | null {
  const picture = isPicture(name) || /\.(?:svg|bmp|avif|heic|tiff?)$/i.test(name) || type.startsWith('image/');
  const max = picture ? 25 : 200;
  return size > max * MiB ? `Choose a ${picture ? 'picture' : 'file'} up to ${max} MB. Files of 50 MB or more make sync slow.` : null;
}

/** The managed folder is alongside the desk's note folders, or next to Tasks.md. */
export function mediaPath(target: string, notePath?: string): string | null {
  const match = /^(\.\/)?(\.\.\/)*Media\/(.+)$/.exec(target);
  if (!match) return null;
  if (notePath && (match[0].match(/\.\.\//g)?.length ?? 0) !== notePath.split('/').length - 1) return null;
  try {
    const path = 'Media/' + decodeURIComponent(match[3]!);
    return isMediaPath(path) ? path : null;
  } catch { return null; }
}

export const linkLabel = (text: string) => text.replace(/[\\[\]\n\r]/g, char => /\s/.test(char) ? ' ' : '\\' + char);
export const linkTarget = (url: string) => url.replace(/[<>\s\\]/g, char => encodeURIComponent(char));
export const mediaMarkdown = (path: string, name: string, notePath: string) =>
  `${isPicture(path) ? '!' : ''}[${linkLabel(name)}](${'../'.repeat(notePath.split('/').length - 1)}Media/${encodeURIComponent(path.slice(6)).replace(/[()]/g, c => c === '(' ? '%28' : '%29')})`;

const unavailable = async (): Promise<Result<never>> =>
  ({ ok: false, problem: { code: 'notAllowed', message: 'Adding and moving files works in the desktop app.' } });

export const mediaReadOnly: Pick<Shell, 'startMedia' | 'writeMedia' | 'finishMedia' | 'openMedia' | 'unusedMedia' | 'trashMedia'> = {
  startMedia: unavailable,
  writeMedia: unavailable,
  finishMedia: unavailable,
  openMedia: unavailable,
  unusedMedia: unavailable,
  trashMedia: unavailable,
};
