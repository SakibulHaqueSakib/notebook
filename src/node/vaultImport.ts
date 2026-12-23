import { readdir, realpath, lstat, readFile, rm } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { appendSection, createNote, parseNote, setBody, type Properties } from '../core/notes';
import { convertTasks, emptyCounts, list, literatureNote, paperStatus, splitVaultNote, text, wikiTarget } from '../core/vaultImport';
import { atomicWrite, deskStateDir, hashBytes, isMissing, readBytes, replaceFile, type FileContext } from './files';
import type { VaultImportPreview, VaultImportReport, VaultItemKind, VaultProblem } from '../shared/types';

interface SourceFile { path: string; kind: VaultItemKind; bytes: Buffer; hash: string }
interface RecordEntry { hash: string; id: string; path: string }
type Records = Record<string, RecordEntry>;
interface Output { path: string; bytes: Buffer; expected: string | null }
interface Item { file: SourceFile; id: string; path: string; outputs: Output[]; extra?: VaultItemKind[] }
const folders = { Thoughts: 'thoughts', Meetings: 'meetings', Work: 'work', Papers: 'papers', 'To explore': 'toExplore', 'AI log': 'aiLog' } as const;
const date = (value: unknown) => /^\d{4}-\d\d-\d\d$/.test(text(value)) ? text(value) : null;
const idFor = (source: string, path: string) => hashBytes(Buffer.from(source + '\0' + path));
const stem = (path: string) => basename(path, '.md');
const safeName = (value: string) => [...value.normalize('NFC')].map(c => c.charCodeAt(0) < 32 ? ' ' : c).join('').replace(/[<>:"/\\|?*]/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 100) || 'Note';
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0;; attempt++) {
    try { return await fn(); } catch (e) { if (attempt === 2) throw e; await delay(100 * (attempt + 1)); }
  }
}
async function scan(source: string, problems: VaultProblem[]) {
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
      }
    } catch (e) { if (!isMissing(e)) problems.push({ path, message: 'Cannot read folder.' }); }
  }
  const prefix = await lstat(join(source, 'PhD')).then(s => s.isDirectory() ? 'PhD/' : '', () => '');
  for (const [name, kind] of Object.entries(folders)) await folder(prefix + name, kind);
  const loose = prefix + 'Tasks.md';
  try { if ((await lstat(join(source, loose))).isFile()) files.push({ path: loose, kind: 'tasks' }); }
  catch (e) { if (!isMissing(e)) problems.push({ path: loose, message: 'Cannot find tasks.' }); }
  await folder('literature_notes', 'highlights');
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
  const files = await scan(source, problems);
  const toAdd = emptyCounts(), alreadyThere = emptyCounts();
  const items: Item[] = [];
  const targets = new Map<string, { id: string; path: string }>();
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
  for (const f of files.filter(f => f.kind === 'papers' && parsed.has(f))) {
    const p = parsed.get(f)!;
    const ref = wikiTarget(p.properties['zotero_note']);
    const lit = literature.find(l => l.path.replace(/\.md$/, '') === ref || stem(l.path) === text(p.properties['citekey']));
    const previous = records[key(f)];
    if (previous) { if (lit) linked.set(lit, previous); continue; }
    const meaningful = p.body.split(/\r?\n/).some(l => l.trim() && !/^##?\s|^!\[\[Paper links\.base/.test(l.trim()));
    if (!lit && !paperStatus(p.properties['status']) && !meaningful && !text(p.properties['why'])) {
      leftOut.push({ path: f.path, message: 'Paper has no notes or reading status.' }); continue;
    }
    const id = idFor(source, f.path);
    const path = 'Papers/' + safeName(text(p.properties['citekey']) || stem(f.path)) + ' ' + id.slice(0, 10) + '.md';
    targets.set(f.path.replace(/\.md$/, ''), { id, path });
    if (lit) linked.set(lit, { id, path });
  }
  // A literature note can exist without a card.
  for (const f of pending.filter(f => f.kind === 'highlights')) {
    if (linked.has(f)) continue;
    const id = idFor(source, f.path);
    linked.set(f, { id, path: 'Papers/' + safeName(stem(f.path)) + ' ' + id.slice(0, 10) + '.md' });
  }
  function paperProps(p: Properties, title: string, id: string): Properties {
    const zotero = /(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})/.exec(text(p['zotero']));
    const key = text(p['zotero_key']);
    return { ...p, id, title: text(p['title'] ?? p['Title']) || title, authors: list(p['authors'] ?? p['Authors']),
      year: /^\d{4}$/.test(text(p['year'] ?? p['Year'])) ? Number(p['year'] ?? p['Year']) : null,
      venue: text(p['venue']), doi: text(p['doi']).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, ''),
      zoteroKeys: zotero ? [(zotero[1] ? zotero[1] + '/' : '') + zotero[2]] : /^[A-Z0-9]{8}$/.test(key) ? [key] : [],
      citekeys: [...new Set([...list(p['citekeys']), ...list(p['citekey'])])], status: paperStatus(p['status']),
      tags: list(p['topics'] ?? p['tags']), similar: list(p['similar']).map(wikiTarget).flatMap(s => targets.get(s)?.id ?? []),
      why: text(p['why']), added: date(p['added']) };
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
        const props = paperProps(p, stem(f.path), id);
        const unmapped = list(p['similar']).filter(s => !targets.has(wikiTarget(s)));
        const content = body.replace(/^## References to explore\s*$/gm, '## To explore');
        await note(item, props, unmapped.length ? appendSection(content, 'My notes', unmapped.join('\n')) : content);
      } else if (f.kind === 'highlights') {
        const target = linked.get(f)!;
        item = itemFor(f, target.path, target.id);
        const lit = literatureNote(f.bytes.toString(), target.id, '1970-01-01T00:00:00.000Z');
        const existing = virtual.get(target.path)?.bytes ?? (await readBytes(root, target.path))?.bytes;
        if (existing) {
          const n = parseNote(target.path, existing.toString(), '');
          if (!n || n.id !== target.id) throw new Error('Cannot find paper.');
          if (lit.notes.trim()) {
            const raw = setBody(n, appendSection(n.body, 'My notes', 'From ' + f.path + ':\n' + lit.notes));
            item.outputs.push({ path: target.path, bytes: Buffer.from(raw), expected: hashBytes(existing) });
            virtual.set(target.path, item.outputs.at(-1)!);
          }
        } else {
          await note(item, paperProps({ ...lit.meta, citekey: stem(f.path) }, stem(f.path), target.id), '## My notes\nFrom ' + f.path + ':\n' + lit.notes + '\n## To do\n## To explore\n');
          item.extra = ['papers'];
        }
        for (const [identity, path] of lit.pictures) {
          try {
            const full = resolve(source, path);
            if (!full.startsWith(source + sep) || await realpath(full) !== full || !(await lstat(full)).isFile()) throw new Error('Unsafe picture.');
            const bytes = await retry(() => readFile(full));
            const name = hashBytes(bytes) + '-' + safeName(basename(path));
            await output(item, 'Highlights/pictures/' + name, bytes);
            const annotation = lit.imported.annotations.find(a => identity.endsWith('/' + a.key));
            if (annotation) annotation.picture = name;
            (item.extra ??= []).push('pictures');
          } catch { leftOut.push({ path, message: 'Cannot read picture.' }); }
        }
        await output(item, 'Highlights/' + basename(target.path, '.md') + '.json', Buffer.from(JSON.stringify(lit.imported, null, 2)));
        for (const message of lit.omitted) leftOut.push({ path: f.path, message });
      } else if (f.kind === 'toExplore') {
        const target = targets.get(wikiTarget(p['from']));
        const old = target && (virtual.get(target.path)?.bytes ?? (await readBytes(root, target.path))?.bytes);
        const n = old && target ? parseNote(target.path, old.toString(), '') : null;
        item = itemFor(f, n?.path ?? 'Tasks.md', n?.id ?? id);
        const content = convertTasks(body.trim() || '- [ ] ' + text(p['text'])) + '\n' + Object.entries(p).filter(([k]) => k !== 'type').map(([k,v]) => k + ': ' + text(v)).join('\n');
        if (n && old) {
          const raw = setBody(n, appendSection(n.body, 'To explore', content));
          item.outputs.push({ path: n.path, bytes: Buffer.from(raw), expected: hashBytes(old) });
          virtual.set(n.path, item.outputs.at(-1)!);
        } else await output(item, 'Tasks.md', Buffer.from(content + '\n'), true);
      } else if (f.kind === 'tasks') {
        item = itemFor(f, 'Tasks.md');
        await output(item, 'Tasks.md', Buffer.from(convertTasks(f.bytes.toString())), true);
      } else {
        const folder = Object.entries(folders).find(([, kind]) => kind === f.kind)![0];
        item = itemFor(f, folder + '/' + safeName(stem(f.path)) + ' ' + id.slice(0, 10) + '.md');
        const props: Properties = { ...p, id };
        let content = body;
        if (f.kind === 'work') Object.assign(props, { status: text(p['status']).toLowerCase(), about: text(p['about']), area: text(p['area']), started: date(p['started']), finished: date(p['finished']) });
        if (f.kind === 'thoughts' || f.kind === 'meetings') props['date'] = date(p['date']) ?? date(stem(f.path));
        if (f.kind === 'meetings') props['with'] = list(p['with']);
        if (f.kind === 'aiLog') {
          Object.assign(props, { when: text(p['when']), done: text(p['done']), check: text(p['check']), project: text(p['project']) });
          if (text(p['check']) && !linesHaveTask(content)) content = appendSection(content, null, '- [ ] ' + text(p['check']));
        }
        await note(item, props, content);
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
    p.records[p.source + '/' + item.file.path] = { hash: item.file.hash, id: item.id, path: item.path };
    const pending = { stateFile: p.stateFile, records: p.records, outputs: item.outputs.map(out => ({ ...out, bytes: out.bytes.toString('base64') })) };
    await atomicWrite(journal, Buffer.from(JSON.stringify(pending)));
    await finish(pending);
    added[item.file.kind]++;
    for (const extra of item.extra ?? []) added[extra]++;
  }
  return { source: p.source, finishedAt: new Date().toISOString(), added, alreadyThere: p.alreadyThere, leftOut: [...p.leftOut, ...p.problems], problems: p.problems };
}
