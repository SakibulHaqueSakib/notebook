/**
 * The files and notes a task points at, written in its own line: `link:~/code/plot.py:40`, or
 * `link:desk/<note id>`. Spaces in a path are written as `%20`, as in `at:`.
 */
import { ownId } from './notes';
import type { TaskLink } from '../shared/types';

const TOKEN = /(?:^|\s)link:(\S+)/g;
/** From home, from the top, or from a drive. Never `\\server` or `//server`, never `file:` or another address. */
const FILE = /^(?:~\/|\/(?![/\\])|[A-Za-z]:\/)/;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;

const decode = (text: string) => { try { return decodeURIComponent(text); } catch { return text; /* A lone % stays as typed. */ } };
const encode = (text: string) => text.replace(/%/g, '%25').replace(/\s/g, c => encodeURIComponent(c));

function parse(token: string): TaskLink | null {
  if (token.startsWith('desk/')) {
    const note = decode(token.slice(5));
    return note && !CONTROL.test(note) ? { note } : null;
  }
  const match = /^(.+?)(?::([1-9]\d{0,8}))?$/.exec(token)!;
  const file = decode(match?.[1] ?? '');
  return FILE.test(file) && !CONTROL.test(file) ? { file, line: match[2] ? Number(match[2]) : null } : null;
}

/** One entry from a work note's `links` property: spaces and Windows backslashes allowed, unsafe paths refused. */
export function parseLink(entry: string): TaskLink | null {
  if (!entry) return null;
  return parse(/^(?:[A-Za-z]:|~)\\/.test(entry) ? entry.replace(/\\/g, '/') : entry);
}

export function writeLink(link: TaskLink): string {
  // The id in the file: the one a second file of a note has on the screens goes when the user has chosen.
  if ('note' in link) return 'link:desk/' + encode(ownId(link.note));
  // A name that ends like a line number keeps its colon.
  const file = encode(link.file).replace(/:(?=\d+$)/, '%3A');
  return 'link:' + file + (link.line ? ':' + link.line : '');
}

/** The links of a task's text, and the text without them. What is not a safe link stays as words. */
export function linksIn(text: string): { links: TaskLink[]; rest: string } {
  const links: TaskLink[] = [];
  const rest = text.replace(TOKEN, (all, token: string) => {
    const link = parse(token);
    if (link) links.push(link);
    return link ? '' : all;
  });
  return { links, rest: rest.trim() };
}

/** A path as picked or typed, as it is kept: `/` on Windows, home as `~`. Null if it may not be linked. */
export function cleanLink(link: TaskLink, home: string): TaskLink | null {
  if ('note' in link) return link.note && !CONTROL.test(link.note) ? { note: link.note } : null;
  const windows = /^(?:[A-Za-z]:|~)\\/.test(link.file) || /^[A-Za-z]:/.test(link.file);
  let file = windows ? link.file.replace(/\\/g, '/') : link.file;
  const top = (/^[A-Za-z]:/.test(home) ? home.replace(/\\/g, '/') : home).replace(/\/+$/, '');
  const same = (a: string, b: string) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (top && same(file.slice(0, top.length + 1), top + '/')) file = '~' + file.slice(top.length);
  const line = link.line && Number.isSafeInteger(link.line) && link.line > 0 && link.line < 1e9 ? link.line : null;
  return FILE.test(file) && !CONTROL.test(file) ? { file, line } : null;
}

/** The task's line with these links and no others, before its dates. */
export function withLinks(line: string, links: TaskLink[]): string {
  const task = /^(\s*- \[[ xX]\] )(.*)$/.exec(line);
  if (!task) return line;
  const text = linksIn(task[2]!).rest;
  const dates = /(?:^|\s)(?:due|done):\d{4}-\d{2}-\d{2}(?=\s|$)/.exec(text)?.index ?? text.length;
  const parts = [text.slice(0, dates).trim(), ...new Set(links.map(writeLink)), text.slice(dates).trim()];
  return task[1]! + parts.filter(Boolean).join(' ');
}

/** Does one of these point at that note? */
export const linksTo = (links: TaskLink[] | undefined, id: string) => !!links?.some(link => 'note' in link && ownId(link.note) === ownId(id));

/** The file without its folders. */
export const linkName = (file: string) => file.replace(/\/+$/, '').split('/').at(-1) || file;
