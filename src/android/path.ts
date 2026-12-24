/** `node:path` on the phone: the functions src/node uses, for `/` paths. The app has no current folder, so `/` is it. */
export const sep = '/';

export function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else if (part === '..' ? !path.startsWith('/') : part && part !== '.') parts.push(part);
  }
  const end = parts.length && path.endsWith('/') ? '/' : '';
  return (path.startsWith('/') ? '/' : '') + parts.join('/') + end || '.';
}
export const join = (...parts: string[]): string => normalize(parts.filter(Boolean).join('/'));

export function resolve(...parts: string[]): string {
  let path = '';
  for (const part of parts) path = part.startsWith('/') ? part : `${path}/${part}`;
  const full = normalize(`/${path}`);
  return full.length > 1 ? full.replace(/\/$/, '') : full;
}
export function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').at(-1)!;
}
export function dirname(path: string): string {
  const cut = path.replace(/\/+$/, '').lastIndexOf('/');
  if (cut < 0) return path.startsWith('/') ? '/' : '.';
  return path.slice(0, cut).replace(/\/+$/, '') || '/';
}
export function extname(path: string): string {
  const name = basename(path);
  return name === '..' ? '' : (/.(\.[^.]*)$/.exec(name)?.[1] ?? '');
}
const all = { sep, normalize, join, resolve, basename, dirname, extname };
/** As in Node, also `path.posix`. */
export const posix = { ...all, posix: all };
export default posix;
