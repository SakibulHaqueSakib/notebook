import { readdir, realpath, lstat, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isPicture, mediaLimit, mediaMarkdown } from '../shared/media';
import { mediaDestination } from './media';
import { samePaper } from '../core/papers';
import { annotationIdentity } from '../core/highlights';
import { appendPaperSection, appendSection, closeFence, createNote, lines, newline, parseNote, setBody, type Properties } from '../core/notes';
import { addOldNotes, convertTasks, datedName, emptyCounts, list, literatureNote, paperStatus, splitVaultNote, text, tidyMyNotes, wikiTarget } from '../core/vaultImport';
import { atomicWrite, deskStateDir, hashBytes, isMissing, readBytes, replaceFile, type FileContext, safeName, safePath } from './files';
import type { VaultImportPreview, VaultImportReport, VaultItemKind, VaultProblem, PaperCard, ImportedNote } from '../shared/types';

interface SourceFile { path: string; kind: VaultItemKind; bytes: Buffer; hash: string }
interface RecordEntry { hash: string; id: string; path: string }
type Records = Record<string, RecordEntry>;
interface Output { path: string; bytes: Buffer; expected: string | null }
interface Picture { source: string; rel: string; path: string; hash: string }
interface Item { file: SourceFile; id: string; path: string; outputs: Output[]; extra?: VaultItemKind[]; pictures?: Picture[] }
const folders = { Thoughts: 'thoughts', Meetings: 'meetings', Work: 'work', Papers: 'papers', 'To explore': 'toExplore', 'AI log': 'aiLog' } as const;
const date = (value: unknown) => /^\d{4}-\d\d-\d\d$/.test(text(value)) ? text(value) : null;
const idFor = (source: string, path: string) => hashBytes(Buffer.from(source + '\0' + path));
const stem = (path: string) => basename(path, '.md');
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0;; attempt++) {
    try { return await fn(); } catch (e) { if (attempt === 2) throw e; await delay(100 * (attempt + 1)); }
  }
}
async function scan(source: string, problems: VaultProblem[], leftOut: VaultProblem[]) {
  const files: { path: string; kind: VaultItemKind }[] = [];
  async function folder(path: string, kind: VaultItemKind) {
    try {
      const full = join(source, path);
      if (!(await lstat(full)).isDirectory() || await realpath(full) !== full) throw new Error('Unsafe folder.');
      for (const entry of await retry(() => readdir(full, { withFileTypes: true }))) {
        const rel = path + '/' + entry.name;
        if (entry.isDirectory() && kind !== 'highlights') await folder(rel, kind);
        else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push({ path: rel, kind });
        else if (entry.isSymbolicLink()) problems.push({ path: rel, message: 'Link skipped.' });
        else if (!entry.name.startsWith('.')) leftOut.push({ path: rel, message: entry.isDirectory() ? 'Folder not brought in.' : 'Non-paper file not brought in.' });
      }
    } catch (e) { if (!isMissing(e)) problems.push({ path, message: 'Cannot read folder.' }); }
  }
  const prefix = await lstat(join(source, 'PhD')).then(s => s.isDirectory() ? 'PhD/' : '', () => '');
  for (const [name, kind] of Object.entries(folders)) await folder(prefix + name, kind);
  const loose = prefix + 'Tasks.md';
  try { if ((await lstat(join(source, loose))).isFile()) files.push({ path: loose, kind: 'tasks' }); }
  catch (e) { if (!isMissing(e)) problems.push({ path: loose, message: 'Cannot find tasks.' }); }
  await folder('literature_notes', 'highlights');
  // Whatever else sits beside those folders is not read, and is said so.
  const known = new Set([...Object.keys(folders), 'Tasks.md', 'PhD', 'literature_notes']);
  for (const entry of await readdir(join(source, prefix), { withFileTypes: true }).catch(() => [])) {
    if (!known.has(entry.name) && !entry.name.startsWith('.')) leftOut.push({ path: prefix + entry.name, message: entry.isDirectory() ? 'Folder not brought in.' : 'Non-paper file not brought in.' });
  }
  const result: SourceFile[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < files.length) {
      const file = files[next++]!;
      try {
        const full = join(source, file.path);
        if (await realpath(full) !== full || !(await lstat(full)).isFile()) throw new Error('Unsafe file.');
        const bytes = await retry(() => readFile(full));
        if (!Buffer.from(bytes.toString()).equals(bytes)) throw new Error('Invalid text.');
        result.push({ ...file, bytes, hash: hashBytes(bytes) });
      } catch { problems.push({ path: file.path, message: 'Cannot read file.' }); }
    }
  }));
  return result.sort((a, b) => a.path.localeCompare(b.path));
}
async function plan(ctx: FileContext, input: string) {
  const source = await realpath(resolve(input));
  const root = await realpath(ctx.root);
  const inside = (a: string, b: string) => a === b || b.startsWith(a.endsWith(sep) ? a : a + sep);
  if (inside(source, root) || inside(root, source)) throw new Error('Choose separate folders.');
  const stateFile = join(deskStateDir(ctx.deskId), 'import.json');
  const records: Records = await readFile(stateFile, 'utf8').then(s => JSON.parse(s) as Records, e => { if (isMissing(e)) return {}; throw e; });
  const problems: VaultProblem[] = [];
  const leftOut: VaultProblem[] = [];
  const files = await scan(source, problems, leftOut);
  const toAdd = emptyCounts(), alreadyThere = emptyCounts();
  const items: Item[] = [];
  const targets = new Map<string, { id: string; path: string }>();
  /** A wikilink to a paper card: the whole path, the path inside PhD, or a name only one card has. */
  const cardFor = (ref: string) => {
    const exact = targets.get(ref) ?? targets.get('PhD/' + ref);
    if (exact) return exact;
    const named = new Map([...targets].filter(([path]) => /(^|\/)Papers\//.test(path) && basename(path) === ref).map(([, t]) => [t.id, t]));
    return named.size === 1 ? [...named.values()][0] : undefined;
  };
  const parsed = new Map<SourceFile, ReturnType<typeof splitVaultNote>>();
  const key = (f: SourceFile) => source + '/' + f.path;
  const pending: SourceFile[] = [];
  for (const f of files) {
    const previous = records[key(f)];
    if (previous) {
      if (f.kind === 'papers') { try { parsed.set(f, splitVaultNote(f.bytes.toString())); } catch { /* Already imported. */ } }
      targets.set(f.path.replace(/\.md$/, ''), previous);
      if (previous.hash === f.hash) alreadyThere[f.kind]++;
      else leftOut.push({ path: f.path, message: 'Source changed since import.' });
      continue;
    }
    try { parsed.set(f, splitVaultNote(f.bytes.toString())); pending.push(f); }
    catch { problems.push({ path: f.path, message: 'Cannot read properties.' }); }
  }
  const virtual = new Map<string, Output>();
  const omitted = new Map<string, number>(); // message -> notes, so the report has one line for each
  const omit = (message: string) => omitted.set(message, (omitted.get(message) ?? 0) + 1);
  async function output(item: Item, path: string, bytes: Buffer, append = false) {
    const old = virtual.get(path);
    const disk = old ? null : await readBytes(root, path);
    const before = old?.bytes ?? disk?.bytes;
    if (before?.equals(bytes) && !append) return;
    if (before && !append) throw new Error('File already exists.');
    const result = { path, bytes: append && before ? Buffer.concat([before, Buffer.from('\n'), bytes]) : bytes, expected: before ? hashBytes(before) : null };
    item.outputs.push(result);
    virtual.set(path, result);
  }
  const itemFor = (f: SourceFile, path: string, id = idFor(source, f.path)): Item => ({ file: f, path, id, outputs: [] });
  const literature = files.filter(f => f.kind === 'highlights');
  const linked = new Map<SourceFile, { id: string; path: string }>();
  const candidates: { paper: PaperCard; target: { id: string; path: string } }[] = [];
  // Files are named after the title alone. Only a name that is taken gets a few letters of the id,
  // which the title never shows. Compared as a file system without upper case would.
  const fold = (path: string) => path.normalize('NFC').toLowerCase();
  const claimed = new Set<string>();
  const listings = new Map<string, string[]>();
  async function isFree(path: string, id: string): Promise<boolean> {
    if (claimed.has(fold(path))) return false;
    const [folder, file] = path.split('/') as [string, string];
    let names = listings.get(folder);
    if (!names) listings.set(folder, names = await readdir(join(root, folder)).catch(() => []));
    const there = names.find(name => fold(name) === fold(file));
    if (there) {
      // Our own note, when the record of an earlier import is gone.
      const bytes = there === file ? (await readBytes(root, path))?.bytes : undefined;
      return !!bytes && parseNote(path, bytes.toString(), '')?.id === id;
    }
    if (folder !== 'Papers') return true;
    // Its highlights would be the desk's colour meanings (`legend.ts`).
    if (fold(file) === 'legend.md') return false;
    const kept = await readBytes(root, 'Highlights/' + basename(file, '.md') + '.json');
    return !kept || kept.bytes.toString().includes(`"paperId": "${id}"`);
  }
  async function freePath(folder: string, title: string, id: string) {
    const base = folder + '/' + safeName(title);
    const path = await isFree(base + '.md', id) ? base + '.md' : base + ' ' + id.slice(0, 8) + '.md';
    claimed.add(fold(path));
    return path;
  }
  function identity(p: Properties, title: string): PaperCard {
    return { id: null, title: text(p['title'] ?? p['Title']) || title, doi: text(p['doi'] ?? p['DOI']),
      year: /^\d{4}$/.test(text(p['year'] ?? p['Year'])) ? Number(p['year'] ?? p['Year']) : null,
      authors: [], venue: '', zoteroKeys: [], citekeys: [], status: null, tags: [], why: '', added: null,
      hasNotes: false, newNotes: false, zoteroLink: null };
  }
  async function match(p: Properties, title: string, id: string, name: string) {
    const paper = identity(p, title);
    const found = candidates.find(c => samePaper(c.paper, paper));
    if (found) { if (!found.paper.doi) found.paper.doi = paper.doi; return found.target; }
    const target = { id, path: await freePath('Papers', name, id) };
    candidates.push({ paper, target });
    return target;
  }
  let skippedPapers = 0;
  for (const f of files.filter(f => f.kind === 'papers' && parsed.has(f)).sort((a,b) => Number(!!records[key(b)]) - Number(!!records[key(a)]) || Number(!!identity(parsed.get(b)!.properties, '').doi) - Number(!!identity(parsed.get(a)!.properties, '').doi))) {
    const p = parsed.get(f)!;
    const ref = wikiTarget(p.properties['zotero_note']);
    // The note the card names, before one that only has the same citekey.
    const named = literature.filter(l => stem(l.path) === ref);
    const lit = literature.find(l => [ref, 'literature_notes/' + ref].includes(l.path.replace(/\.md$/, '')))
      ?? (named.length === 1 ? named[0] : undefined)
      ?? literature.find(l => stem(l.path) === text(p.properties['citekey']));
    const previous = records[key(f)];
    if (previous) { candidates.push({ paper: identity(p.properties, stem(f.path)), target: previous }); if (lit) linked.set(lit, previous); continue; }
    const meaningful = p.body.split(/\r?\n/).some(l => l.trim() && !/^##?\s|^!\[\[Paper links\.base/.test(l.trim()));
    if (!lit && !paperStatus(p.properties['status']) && !meaningful && !text(p.properties['why'])) {
      skippedPapers++; continue;
    }
    const id = idFor(source, f.path);
    const target = await match(p.properties, stem(f.path), id, text(p.properties['citekey']) || stem(f.path));
    targets.set(f.path.replace(/\.md$/, ''), target);
    if (lit) linked.set(lit, target);
  }
  if (skippedPapers) leftOut.push({ path: 'Papers', message: skippedPapers + ' papers without notes were not brought in.' });
  // A literature note can exist without a card.
  for (const f of pending.filter(f => f.kind === 'highlights')) {
    if (linked.has(f)) continue;
    const id = idFor(source, f.path);
    const lit = literatureNote(f.bytes.toString(), id, '1970-01-01T00:00:00.000Z');
    if (!lit.imported.annotations.length && !text(lit.meta['title'] ?? lit.meta['Title']) && !/%% begin notes %%/.test(f.bytes.toString())) {
      leftOut.push({ path: f.path, message: 'Non-paper file not brought in.' });
      continue;
    }
    linked.set(f, await match(lit.meta, stem(f.path), id, stem(f.path)));
  }
  function paperProps(p: Properties, title: string, id: string): Properties {
    const zotero = /(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})/.exec(text(p['zotero']));
    const key = text(p['zotero_key'] ?? p['zotero key']);
    return { ...p, id, title: text(p['title'] ?? p['Title']) || title, authors: list(p['authors'] ?? p['Authors']),
      year: /^\d{4}$/.test(text(p['year'] ?? p['Year'])) ? Number(p['year'] ?? p['Year']) : null,
      venue: text(p['venue']), doi: text(p['doi'] ?? p['DOI']).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, ''),
      zoteroKeys: zotero ? [(zotero[1] ? zotero[1] + '/' : '') + zotero[2]] : /^[A-Z0-9]{8}$/.test(key) ? [key] : [],
      citekeys: [...new Set([...list(p['citekeys']), ...list(p['citekey'] ?? p['citation key'])])], status: paperStatus(p['status']),
      tags: list(p['topics'] ?? p['tags']), similar: list(p['similar']).map(wikiTarget).flatMap(s => cardFor(s)?.id ?? []),
      why: text(p['why']), added: date(p['added']) };
  }
  /** Puts the words of a card under the headings the paper page shows. */
  function mergePaperBody(before: string, incoming: string) {
    const parts: Record<string, string[]> = { 'My notes': [], 'To do': [], 'To explore': [] };
    let heading = 'My notes';
    for (const line of lines(incoming)) {
      const next = /^## (My notes|To do|To explore)\s*$/.exec(line.text);
      if (!line.fenced && next) { heading = next[1]!; continue; }
      // Any other heading is the user's own: the page shows it under My notes.
      if (!line.fenced && /^## /.test(line.text)) heading = 'My notes';
      // To do shows only tasks, so other words there would not be seen.
      const hidden = heading === 'To do' && line.text.trim() && !/^\s*- \[[ xX]\] /.test(line.text);
      parts[hidden ? 'My notes' : heading]!.push(line.text);
    }
    for (const [name, chunk] of Object.entries(parts)) {
      const words = closeFence(chunk.join(newline(incoming)).replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd());
      if (words) before = appendPaperSection(before, name, words);
    }
    return before;
  }
  const plannedPictures = new Map<string, string>();
  const usedPictures = new Set<string>();
  const countedPictures = new Set<string>();
  async function bringPictures(item: Item, body: string): Promise<string> {
    const image = /!\[\[([^\]]+)\]\]|!\[([^\]]*)\]\((?:<([^<>]+)>|([^)]+))\)/g;
    const rows = [];
    const all = lines(body);
    for (const [index, line] of all.entries()) {
      let words = line.text;
      if (!line.fenced) {
        const code = [...words.matchAll(/(`+).*?\1/g)];
        for (const match of [...words.matchAll(image)].reverse()) {
          const from = match.index;
          if (words[from - 1] === '\\' || code.some(span => from >= span.index && from < span.index + span[0].length)) continue;
          const target = (match[1] ?? match[3] ?? match[4]!).trim();
          try {
            const path = decodeURIComponent(target);
            if (/^([a-z][a-z0-9+.-]*:|[~/])|[\\|?#]/i.test(path) || !isPicture(path)) throw new Error();
            const beside = resolve(source, dirname(item.file.path), path);
            const atRoot = resolve(source, path);
            const candidates = match[1] ? [beside, atRoot] : [beside];
            let picture: Picture | undefined;
            for (const candidate of candidates) {
              if (!inside(source, candidate) || candidate === source) continue;
              const rel = relative(source, candidate).split(sep).join('/');
              const safe = await safePath(source, rel).catch(() => null);
              if (!safe) continue;
              const stat = await lstat(safe).catch(() => null);
              if (!stat?.isFile() || mediaLimit(path, stat.size)) continue;
              const bytes = await readBytes(source, rel);
              if (!bytes || mediaLimit(path, bytes.bytes.length)) continue;
              const dest = plannedPictures.get(bytes.version) ?? await mediaDestination(ctx, basename(path), bytes.version, stat.mtime);
              plannedPictures.set(bytes.version, dest);
              picture = { source, rel, path: dest, hash: bytes.version };
              break;
            }
            if (!picture) throw new Error();
            (item.pictures ??= []).push(picture);
            const label = match[2] || basename(path);
            words = words.slice(0, from) + mediaMarkdown(picture.path, label, item.path) + words.slice(from + match[0].length);
          } catch {
            leftOut.push({ path: item.file.path, message: 'Picture not brought in: ' + target });
          }
        }
      }
      rows.push(words + body.slice(line.end, all[index + 1]?.start ?? body.length));
    }
    return rows.join('');
  }
  async function note(item: Item, properties: Properties, body: string) {
    const raw = createNote(properties, convertTasks(body));
    if (!parseNote(item.path, raw, '')) throw new Error('Cannot read note properties.');
    await output(item, item.path, Buffer.from(raw));
  }
  for (const f of pending.sort((a,b) => ({ highlights: 1, toExplore: 2 }[a.kind as 'highlights' | 'toExplore'] ?? 0) - ({ highlights: 1, toExplore: 2 }[b.kind as 'highlights' | 'toExplore'] ?? 0))) {
    const { properties: p, body } = parsed.get(f)!;
    const id = idFor(source, f.path);
    let item: Item | undefined;
    const before = new Map(virtual);
    try {
      if (f.kind === 'papers') {
        const target = targets.get(f.path.replace(/\.md$/, ''));
        if (!target) continue;
        item = itemFor(f, target.path, target.id);
        const props = paperProps(p, stem(f.path), target.id);
        const unmapped = list(p['similar']).filter(s => !cardFor(wikiTarget(s)));
        // The old dashboard drew these views itself; here they would only clutter My notes.
        let content = body.replace(/^!\[\[[^\]\n]*\.base(?:#[^\]\n]*)?\]\][ \t]*(?:\r?\n|$)/gm, '');
        if (content !== body) {
          omit('Dashboard views not brought in.');
          content = content.replace(/^## Similar papers[ \t]*\r?\n(?=\s*(?:## |$(?![\s\S])))/m, '');
        }
        content = content.replace(/^## References to explore\s*$/gm, '## To explore');
        content = await bringPictures(item, content);
        const contentWithLinks = unmapped.length ? appendSection(content, 'My notes', unmapped.join('\n')) : content;
        const existing = virtual.get(target.path)?.bytes ?? (await readBytes(root, target.path))?.bytes;
        if (existing) {
          const n = parseNote(target.path, existing.toString(), '');
          if (!n || n.id !== target.id) throw new Error('Cannot find paper.');
          const merged = { ...props, ...n.properties };
          for (const k of ['zoteroKeys', 'citekeys', 'tags', 'similar']) merged[k] = [...new Set([...list(n.properties[k]), ...list(props[k])])];
          for (const k of ['status', 'doi']) merged[k] = n.properties[k] || props[k];
          merged['why'] = [...new Set([text(n.properties['why']), text(props['why'])].filter(Boolean))].join('\n');
          const raw = createNote(merged, mergePaperBody(n.body, convertTasks(tidyMyNotes(contentWithLinks))));
          item.outputs.push({ path: target.path, bytes: Buffer.from(raw), expected: hashBytes(existing) });
          virtual.set(target.path, item.outputs.at(-1)!);
        } else {
          const eol = newline(contentWithLinks);
          const empty = ['## My notes', '## To do', '## To explore', ''].join(eol);
          await note(item, props, tidyMyNotes(mergePaperBody(empty, convertTasks(contentWithLinks))));
        }
      } else if (f.kind === 'highlights') {
        const target = linked.get(f);
        if (!target) continue;
        item = itemFor(f, target.path, target.id);
        const lit = literatureNote(f.bytes.toString(), target.id, '1970-01-01T00:00:00.000Z');
        const words = await bringPictures(item, lit.notes);
        const existing = virtual.get(target.path)?.bytes ?? (await readBytes(root, target.path))?.bytes;
        if (existing) {
          const n = parseNote(target.path, existing.toString(), '');
          if (!n || n.id !== target.id) throw new Error('Cannot find paper.');
          if (words.trim()) {
            const raw = setBody(n, addOldNotes(n.body, words));
            item.outputs.push({ path: target.path, bytes: Buffer.from(raw), expected: hashBytes(existing) });
            virtual.set(target.path, item.outputs.at(-1)!);
          }
        } else {
          await note(item, paperProps({ ...lit.meta, citekey: stem(f.path) }, stem(f.path), target.id), addOldNotes('## My notes\n## To do\n## To explore\n', words));
          item.extra = ['papers'];
        }
        for (const [identity, path] of lit.pictures) {
          try {
            const candidates = [resolve(source, path), resolve(source, dirname(f.path), path)];
            let full: string | undefined;
            for (const candidate of candidates) {
              if (candidate.startsWith(source + sep) && await realpath(candidate).catch(() => '') === candidate && (await lstat(candidate)).isFile()) { full = candidate; break; }
            }
            if (!full) throw new Error('Cannot read picture.');
            const bytes = await retry(() => readFile(full));
            const name = hashBytes(bytes) + '-' + safeName(basename(path));
            await output(item, 'Highlights/pictures/' + name, bytes);
            const annotation = lit.imported.annotations.find(a => annotationIdentity(a) === identity);
            if (annotation) annotation.picture = name;
            (item.extra ??= []).push('pictures');
          } catch { leftOut.push({ path, message: 'Cannot read picture.' }); }
        }
        const path = 'Highlights/' + basename(target.path, '.md') + '.json';
        const existingHighlights = virtual.get(path)?.bytes ?? (await readBytes(root, path))?.bytes;
        if (existingHighlights) {
          const old = JSON.parse(existingHighlights.toString()) as ImportedNote;
          lit.imported.annotations = [...new Map([...old.annotations, ...lit.imported.annotations].map(a => [annotationIdentity(a), a])).values()];
          lit.imported.tags = [...new Set([...old.tags, ...lit.imported.tags])];
          item.outputs.push({ path, bytes: Buffer.from(JSON.stringify(lit.imported, null, 2)), expected: hashBytes(existingHighlights) });
          virtual.set(path, item.outputs.at(-1)!);
        } else await output(item, path, Buffer.from(JSON.stringify(lit.imported, null, 2)));
        for (const message of lit.omitted) omit(message);
      } else if (f.kind === 'toExplore') {
        const target = cardFor(wikiTarget(p['from']));
        const old = target && (virtual.get(target.path)?.bytes ?? (await readBytes(root, target.path))?.bytes);
        const n = old && target ? parseNote(target.path, old.toString(), '') : null;
        item = itemFor(f, n?.path ?? 'Tasks.md', n?.id ?? id);
        const content = convertTasks(await bringPictures(item, body.trim() || '- [ ] ' + text(p['text']))) + '\n' + Object.entries(p).filter(([k]) => k !== 'type').map(([k,v]) => k + ': ' + text(v)).join('\n');
        if (n && old) {
          const raw = setBody(n, appendPaperSection(n.body, 'To explore', closeFence(content)));
          item.outputs.push({ path: n.path, bytes: Buffer.from(raw), expected: hashBytes(old) });
          virtual.set(n.path, item.outputs.at(-1)!);
        } else await output(item, 'Tasks.md', Buffer.from(content + '\n'), true);
      } else if (f.kind === 'tasks') {
        item = itemFor(f, 'Tasks.md');
        await output(item, 'Tasks.md', Buffer.from(convertTasks(await bringPictures(item, f.bytes.toString()))), true);
      } else {
        const folder = Object.entries(folders).find(([, kind]) => kind === f.kind)![0];
        const named = ['thoughts', 'meetings', 'aiLog'].includes(f.kind) ? datedName(stem(f.path)) : { title: stem(f.path), date: null, time: null };
        item = itemFor(f, await freePath(folder, named.title, id));
        const props: Properties = { ...p, id };
        let content = await bringPictures(item, body);
        if (f.kind === 'work') Object.assign(props, { status: text(p['status']).toLowerCase(), about: text(p['about']), area: text(p['area']), started: date(p['started']), finished: date(p['finished']) });
        if (f.kind === 'thoughts' || f.kind === 'meetings') props['date'] = date(p['date']) ?? named.date;
        if (f.kind === 'meetings') props['with'] = list(p['with']);
        if (f.kind === 'aiLog') {
          Object.assign(props, { when: text(p['when']) || (named.date ? named.date + (named.time ? 'T' + named.time : '') : ''), done: text(p['done']), check: text(p['check']), project: text(p['project']) });
          if (text(p['check']) && !linesHaveTask(content)) content = appendSection(content, null, '- [ ] ' + text(p['check']));
        }
        await note(item, props, content);
      }
      for (const picture of item.pictures ?? []) {
        usedPictures.add(picture.rel);
        if (!countedPictures.has(picture.path)) {
          countedPictures.add(picture.path);
          (item.extra ??= []).push('pictures');
        }
      }
      items.push(item);
      toAdd[f.kind]++;
      for (const extra of item.extra ?? []) toAdd[extra]++;
    } catch (e) {
      virtual.clear();
      for (const [path, out] of before) virtual.set(path, out);
      problems.push({ path: f.path, message: e instanceof Error ? e.message : 'Cannot import file.' });
    }
  }
  for (const [message, count] of omitted) leftOut.push({ path: 'Notes', message: message.replace(/\.$/, '') + ' (' + count + (count === 1 ? ' note).' : ' notes).') });
  // Also on a later run, when those notes are already there.
  const embedded = files.filter(f => f.kind === 'highlights' && (linked.has(f) || records[key(f)]))
    .flatMap(f => [...f.bytes.toString().matchAll(/!\[\[([^\]\n]+\.(?:png|jpe?g|webp))\]\]/gi)].flatMap(m => [m[1]!, dirname(f.path) + '/' + m[1]!]));
  for (let i = leftOut.length - 1; i >= 0; i--) {
    const entry = leftOut[i]!;
    if (usedPictures.has(entry.path) && entry.message === 'Non-paper file not brought in.') leftOut.splice(i, 1);
  }
  embedded.push(...usedPictures);
  for (const entry of leftOut) {
    if (entry.message === 'Folder not brought in.' && embedded.some(p => p.startsWith(entry.path + '/'))) entry.message = 'Only the pictures your notes use were brought in.';
  }
  return { source, stateFile, records, items, toAdd, alreadyThere, problems, leftOut };
}
function linesHaveTask(body: string) { return /^\s*- \[[ xX]\] /m.test(body); }
export async function previewVaultImport(ctx: FileContext, source: string): Promise<VaultImportPreview> {
  const p = await plan(ctx, source);
  return { source: p.source, toAdd: p.toAdd, alreadyThere: p.alreadyThere, problems: [...p.problems, ...p.leftOut] };
}
export async function runVaultImport(ctx: FileContext, source: string): Promise<VaultImportReport> {
  const journal = join(deskStateDir(ctx.deskId), 'import-pending.json');
  type Pending = { stateFile: string; records: Records; outputs: { path: string; bytes: string; expected: string | null }[] };
  async function finish(pending: Pending) {
    for (const out of pending.outputs) {
      const bytes = Buffer.from(out.bytes, 'base64');
      const current = await readBytes(ctx.root, out.path);
      if (current?.version === hashBytes(bytes)) continue;
      const result = await replaceFile(ctx, out.path, bytes, out.expected);
      if (!result.ok) throw new Error(result.problem.message);
    }
    await atomicWrite(pending.stateFile, Buffer.from(JSON.stringify(pending.records)));
    await rm(journal, { force: true });
  }
  const unfinished = await readFile(journal, 'utf8').then(s => JSON.parse(s) as Pending, e => { if (isMissing(e)) return null; throw e; });
  if (unfinished) await finish(unfinished);
  const p = await plan(ctx, source);
  const added = emptyCounts();
  for (const item of p.items) {
    for (const picture of item.pictures ?? []) {
      if ((await readBytes(ctx.root, picture.path))?.version === picture.hash) continue;
      const data = await readBytes(picture.source, picture.rel);
      if (data?.version !== picture.hash) throw new Error('A picture changed during import. Try again.');
      const result = await replaceFile(ctx, picture.path, data.bytes, null);
      if (!result.ok) throw new Error(result.problem.message);
    }
    p.records[p.source + '/' + item.file.path] = { hash: item.file.hash, id: item.id, path: item.path };
    const pending = { stateFile: p.stateFile, records: p.records, outputs: item.outputs.map(out => ({ ...out, bytes: out.bytes.toString('base64') })) };
    await atomicWrite(journal, Buffer.from(JSON.stringify(pending)));
    await finish(pending);
    added[item.file.kind]++;
    for (const extra of item.extra ?? []) added[extra]++;
  }
  return { source: p.source, finishedAt: new Date().toISOString(), added, alreadyThere: p.alreadyThere, leftOut: [...p.leftOut, ...p.problems], problems: p.problems };
}
