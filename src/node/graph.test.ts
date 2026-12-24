/** The graph's data and the colour meanings, on a real desk in a temporary folder. */
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDesk } from './desk';
import { defaultSettings, saveSettings } from './settings';
import { SyncService } from './sync';
import { openWorkspace } from './workspace';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'desk-graph-'));
  vi.stubEnv('NOTEBOOK_STATE', join(dir, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const user = () => createDesk({ who: 'user' });
const meaningsFile = async (root: string) => JSON.parse(await readFile(join(root, 'Highlights/legend.json'), 'utf8')) as { importedAt: string; legend: { yellow: string; red: string } };

test('the graph has every paper file, similar links once, and Zotero tags from the imported notes', async () => {
  const desk = user();
  const root = join(dir, 'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  const note = (id: string, extra: string) => `---\nid: ${id}\ntitle: Paper ${id}\n${extra}---\n`;
  await writeFile(join(root, 'Papers/a.md'), note('aaaa', 'tags: [soil]\nsimilar: [bbbb]\nstatus: read\n'));
  await writeFile(join(root, 'Papers/b.md'), note('bbbb', 'similar: [aaaa]\n'));
  await writeFile(join(root, 'Papers/c.md'), note('cccc', ''));
  await writeFile(join(root, 'Highlights/a.json'), JSON.stringify({ paperId: 'aaaa', importedAt: '2026-01-01T00:00:00Z', tags: ['water'], annotations: [] }));
  const graph = await desk.getPaperGraph();
  expect(graph.similar).toEqual([['aaaa', 'bbbb']]);
  expect(graph.papers.map((p) => [p.id, p.status, p.tags, p.zoteroTags])).toEqual([['aaaa', 'read', ['soil'], ['water']], ['bbbb', null, [], []], ['cccc', null, [], []]]);
});

test('meanings live in the desk, take over the old setting once, and may be empty', async () => {
  const desk = user();
  const root = join(dir, 'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  // Untouched defaults are not worth a file.
  expect((await desk.getSettings()).legend).toEqual(defaultSettings().legend);
  await expect(meaningsFile(root)).rejects.toThrow();

  await saveSettings({ legend: { ...defaultSettings().legend, yellow: 'quote me' } });
  expect((await desk.getSettings()).legend.yellow).toBe('quote me');
  expect((await meaningsFile(root)).importedAt).toBe('1970-01-01T00:00:00.000Z');

  const result = await desk.updateSettings({ legend: { ...defaultSettings().legend, yellow: '' }, theme: 'dark' });
  expect(result.ok && [result.value.legend.yellow, result.value.theme]).toEqual(['', 'dark']);
  expect((await desk.getSettings()).legend.yellow).toBe('');
  expect((await meaningsFile(root)).importedAt > '2026').toBe(true);
});

test('two computers: the later change wins, without a conflict copy', async () => {
  const desk = user();
  const root = join(dir, 'desk');
  const remote = join(dir, 'remote');
  await mkdir(remote);
  expect((await desk.createDesk(root)).ok).toBe(true);
  const ctx = await openWorkspace(root);
  const sync = new SyncService(ctx, { deviceName: 'test' });
  const change = (red: string) => desk.updateSettings({ legend: { ...defaultSettings().legend, red } });
  await change('first');
  expect((await sync.connectStorage({ kind: 'folder', path: remote })).ok).toBe(true);

  // Both changed; the other computer's change is older, then newer.
  const other = (importedAt: string, red: string) => writeFile(join(remote, 'Highlights/legend.json'), JSON.stringify({ importedAt, legend: { red } }));
  await change('mine');
  await other('2000-01-01T00:00:00.000Z', 'older');
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await meaningsFile(remote)).legend.red).toBe('mine');

  await change('mine again');
  await other('2999-01-01T00:00:00.000Z', 'theirs');
  expect((await sync.syncNow()).ok).toBe(true);
  expect((await desk.getSettings()).legend.red).toBe('theirs');
  expect(await sync.listConflicts()).toEqual([]);

  // A change made after seeing it wins, however far ahead that computer's clock is.
  await change('last word');
  expect(Date.parse((await meaningsFile(root)).importedAt)).toBeGreaterThan(Date.parse('2999-01-01T00:00:00.000Z'));
});

test('an imported paper called legend does not get the meanings file as its highlights', async () => {
  const desk = user();
  const root = join(dir, 'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  await mkdir(join(dir, 'vault/PhD/Papers'), { recursive: true });
  await writeFile(join(dir, 'vault/PhD/Papers/Legend.md'), '---\nstatus: Reading\n---\n');
  expect((await desk.runVaultImport(join(dir, 'vault'))).ok).toBe(true);
  const [paper] = await desk.listPapers({});
  expect((await desk.readNote(paper!.id!))!.path).toMatch(/^Papers\/Legend .{8}\.md$/);
});

test('the graph of the work reads links, tasks and drafts from their files; agents may read it', async () => {
  const desk = user();
  const root = join(dir, 'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  await writeFile(join(root, 'Work/Rig.md'), '---\nid: rig\nstatus: now\nlinks: [desk/p1, "~/code/plot.py:40"]\n---\n## To do\n- [ ] Fix it\n');
  await writeFile(join(root, 'Work/Old.md'), '---\nid: old\nstatus: done\nlinks: [desk/p1]\n---\n');
  await writeFile(join(root, 'Papers/p.md'), '---\nid: p1\ntitle: Paper\n---\n');
  await writeFile(join(root, 'Drafts/d.md'), '---\nid: d1\nwork: rig\n---\n');
  await writeFile(join(root, 'Tasks.md'), '- [ ] Plot link:~/code/plot.py link:desk/old\n');
  const graph = await desk.getWorkGraph();
  expect(graph.dots.map((d) => [d.id, !!d.done]).sort()).toEqual([['d1', false], ['file:~/code/plot.py', false], ['old', true], ['p1', false], ['rig', false], ['task:rig:Fix it', false], ['task:tasks:Plot', false]]);
  expect(graph.lines).toHaveLength(7);

  const agent = createDesk({ who: 'agent' });
  await expect(agent.getWorkGraph()).rejects.toThrow();
  await saveSettings({ agentAccess: 'read' });
  expect((await agent.getWorkGraph()).lines).toHaveLength(7);
});

test('things added through setWorkLink: shared tasks, papers, files, drafts, mutual work items and twin files', async () => {
  const { homedir } = await import('node:os');
  const { allWork, around, linkWords } = await import('../core/deskGraph');
  const desk = user();
  const root = join(dir, 'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);

  const w1 = (await desk.addWork({ title: 'Rig' }));
  const w2 = (await desk.addWork({ title: 'Chapter' }));
  const w3 = (await desk.addWork({ title: 'Slides' }));
  expect(w1.ok && w2.ok && w3.ok).toBe(true);
  if (!w1.ok || !w2.ok || !w3.ok) return;

  // Paper added to three work items.
  await writeFile(join(root, 'Papers/p1.md'), '---\nid: p1\ntitle: Shared Paper\n---\n');
  for (const w of [w1.value.id, w2.value.id, w3.value.id]) {
    expect((await desk.setWorkLink(w, { note: 'p1' }, true)).ok).toBe(true);
  }

  // One task added to two work items.
  const addedTask = await desk.addTask({ text: 'Check calibration' });
  expect(addedTask.ok).toBe(true);
  if (!addedTask.ok) return;
  expect((await desk.setWorkLink(w1.value.id, { task: addedTask.value.ref }, true)).ok).toBe(true);
  const afterFirst = (await desk.listTasks({})).find((t) => t.text === 'Check calibration')!;
  expect((await desk.setWorkLink(w2.value.id, { task: afterFirst.ref }, true)).ok).toBe(true);

  // Same file with and without line, with ~ and with full home path.
  const home = homedir();
  const fullFile = join(home, 'code/plot.py');
  expect((await desk.setWorkLink(w1.value.id, { file: fullFile, line: 42 }, true)).ok).toBe(true);
  expect((await desk.setWorkLink(w2.value.id, { file: '~/code/plot.py', line: null }, true)).ok).toBe(true);
  const fileTask = await desk.addTask({ text: 'Run plot', links: [{ file: fullFile, line: null }, { file: '~/code/plot.py', line: 7 }] });
  expect(fileTask.ok).toBe(true);

  // Draft added in both ways: first via work links, then via draft.work property too.
  const draft = await desk.addDraft({ title: 'Thesis draft' });
  expect(draft.ok).toBe(true);
  if (!draft.ok) return;
  expect((await desk.setWorkLink(w1.value.id, { note: draft.value.id }, true)).ok).toBe(true);
  expect((await desk.updateDraft(draft.value.id, { work: w1.value.id, version: draft.value.version })).ok).toBe(true);

  // Two work items inside each other.
  expect((await desk.setWorkLink(w1.value.id, { note: w2.value.id }, true)).ok).toBe(true);
  expect((await desk.setWorkLink(w2.value.id, { note: w1.value.id }, true)).ok).toBe(true);

  // Second file of one note (?file=).
  await writeFile(join(root, 'Work/Rig2.md'), `---\nid: ${w1.value.id}\nstatus: now\nlinks: []\n---\n## To do\n- [ ] Only in copy\n`);

  const graph = await desk.getWorkGraph();
  const words = linkWords(graph);
  // One paper in three work items.
  expect(words('p1').find(([label]) => label === 'Belongs to')?.[1].map((d) => d.label).sort()).toEqual(['Chapter', 'Rig', 'Slides']);
  // One task in two work items.
  const taskDot = graph.dots.find((d) => d.kind === 'task' && d.label === 'Check calibration')!;
  expect(words(taskDot.id).find(([label]) => label === 'Belongs to')?.[1].map((d) => d.label).sort()).toEqual(['Chapter', 'Rig']);
  // Same file is one dot regardless of line or ~ vs full home path.
  const plotDots = graph.dots.filter((d) => d.kind === 'file');
  expect(plotDots).toHaveLength(1);
  expect(plotDots[0]!.id).toBe('file:~/code/plot.py');
  // Draft added in both ways appears once in each direction.
  expect(words(draft.value.id)).toEqual([['Belongs to', [expect.objectContaining({ id: w1.value.id })]]]);
  expect(words(w1.value.id).find(([label]) => label === 'Drafts')?.[1]).toHaveLength(1);
  // Two work items inside each other show both Belongs to and Work items on both sides.
  expect(words(w1.value.id).find(([label]) => label === 'Belongs to')?.[1].map((d) => d.id)).toEqual([w2.value.id]);
  expect(words(w1.value.id).find(([label]) => label === 'Work items')?.[1].map((d) => d.id)).toEqual([w2.value.id]);
  expect(words(w2.value.id).find(([label]) => label === 'Belongs to')?.[1].map((d) => d.id)).toEqual([w1.value.id]);
  expect(words(w2.value.id).find(([label]) => label === 'Work items')?.[1].map((d) => d.id)).toEqual([w1.value.id]);
  expect(allWork(graph).links.filter((l) => [l.source, l.target].sort().join() === [w1.value.id, w2.value.id].sort().join())).toHaveLength(1);
  // Second file of one note: one work dot, tasks from second file included, and around() accepts its ?file= id.
  expect(graph.dots.filter((d) => d.id === w1.value.id)).toHaveLength(1);
  expect(graph.dots.some((d) => d.label === 'Only in copy')).toBe(true);
  const works = await desk.listWork();
  const twin = works.find((w) => w.id.includes('?file='))!;
  expect(twin).toBeDefined();
  expect(around(graph, twin.id)?.nodes.some((n) => n.id === w1.value.id)).toBe(true);
});
