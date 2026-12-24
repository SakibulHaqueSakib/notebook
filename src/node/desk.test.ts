import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile, rename } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeZoteroDatabase } from '../../tests/fixtures/zotero';
import { deskStateDir, readHistory, hashBytes, removeFile, withLock } from './files';
import * as zotero from './zotero';
import { SyncService } from './sync';
import type { Result, SyncState } from '../shared/types';
import { createDesk } from './desk';
import { indexWorkspace, openWorkspace } from './workspace';

let temp: string;
beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'desk-test-')); vi.stubEnv('NOTEBOOK_STATE',join(temp,'state')); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(temp,{recursive:true,force:true}); });
it('serializes task writes, refuses stale references, watches edits, and shows two files of one note', async () => {
  const desk = createDesk({who:'user'});
  const root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  const results = await Promise.all([desk.addTask({text:'One'}),createDesk({who:'user'}).addTask({text:'Two'})]);
  expect(results.every(r=>r.ok)).toBe(true);
  expect((await desk.listTasks({})).map(t=>t.text).sort()).toEqual(['One','Two']);
  const first=(await desk.listTasks({}))[0]!;
  expect((await desk.setTaskDue(first.ref,'2030-01-01')).ok).toBe(true);
  expect(await desk.setTaskDone(first.ref,true)).toMatchObject({ok:false,problem:{code:'changed'}});
  let notified=false;
  const unsubscribe=desk.subscribe(()=> { notified=true; });
  try {
    await new Promise(r=>setTimeout(r,150));
    const note='---\nid: duplicate\ndate: 2030-01-01\n---\nMade outside';
    await writeFile(join(root,'Thoughts','One.md'),note);
    await vi.waitFor(()=>expect(notified).toBe(true));
    expect(await desk.readNote('duplicate')).toMatchObject({body:'Made outside'});
    await writeFile(join(root,'Thoughts','Two.md'),note);
    expect(await desk.readNote('duplicate')).toMatchObject({title:'One',twin:'One.md'});
    expect((await desk.listThoughts()).map(t=>t.twin).sort()).toEqual(['One.md','Two.md']);
    expect(await desk.listBrokenFiles()).toEqual([]);
  } finally { unsubscribe(); }
});
it('indexes a thousand invented notes within two seconds', async () => {
  const desk=createDesk({who:'user'}),root=join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  for(let start=0;start<1000;start+=50) await Promise.all(Array.from({length:50},(_,offset)=> {
    const i=start+offset;
    return writeFile(join(root,'Thoughts',i+'.md'),'---\nid: id-'+i+'\ndate: 2030-01-01\n---\nInvented text');
  }));
  const ctx=await openWorkspace(root);
  const start=performance.now(),idx=await indexWorkspace(ctx);
  const elapsed=performance.now()-start;
  console.log('1000 notes indexed in',Math.round(elapsed),'ms');
  expect(idx.notes).toHaveLength(1001);
  expect(elapsed).toBeLessThan(process.env['CI'] ? 10_000 : 2000);
});

it('keeps task additions from two separate processes', async () => {
  const desk = createDesk({who:'user'});
  expect((await desk.createDesk(join(temp,'desk'))).ok).toBe(true);
  const source = `import { registerHooks } from 'node:module';
    registerHooks({ resolve(s,c,n) { try { return n(s,c); } catch(error) {
      if (s.startsWith('.') && !s.endsWith('.ts')) return n(s+'.ts',c);
      throw error;
    } } });
    const { createDesk } = await import('./src/node/desk.ts');
    const result = await createDesk({who:'user'}).addTask({text:process.argv[1]});
    if (!result.ok) throw new Error(result.problem.message);
    console.log(result.value.text);`;
  const run = promisify(execFile);
  const child = (text: string) => run(process.execPath,['--experimental-transform-types','--input-type=module','-e',source,text]);
  const results = await Promise.all([child('Process one'),child('Process two')]);
  expect(results).toHaveLength(2);
  expect((await desk.listTasks({})).map(t=>t.text).sort()).toEqual(['Process one','Process two']);
});
it('undoes agent edits only at the recorded version', async () => {
  const user=createDesk({who:'user'}),agent=createDesk({who:'agent'});
  expect((await user.createDesk(join(temp,'desk'))).ok).toBe(true);
  await user.updateSettings({agentAccess:'write'});
  const added=await agent.addThought({title:'Original',body:'Draft'});
  if(!added.ok) throw new Error(added.problem.message);
  const updated=await agent.updateThought(added.value.id,{title:'Renamed',body:{text:'Edited',version:added.value.version}});
  expect(updated.ok).toBe(true);
  const activity=(await user.listActivity())[0]!;
  expect(activity.canUndo).toBe(true);
  expect((await user.undoActivity(activity.id)).ok).toBe(true);
  expect(await user.readNote(added.value.id)).toMatchObject({title:'Original',body:'Draft'});
  const current=await user.readNote(added.value.id);
  expect((await user.updateThought(added.value.id,{body:{text:'User edit',version:current!.version}})).ok).toBe(true);
  expect((await user.listActivity()).every(r=>!r.canUndo)).toBe(true);
});


it('compares the properties from the loaded version, including filename titles and outside edits', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  await desk.createDesk(root);
  const added = await desk.addMeeting({title:'Original',with:['One']});
  if (!added.ok) throw new Error(added.problem.message);
  const {id, version} = added.value;
  const file = join(root,'Meetings','Original.md');
  await writeFile(file,(await readFile(file,'utf8')) + '\nOutside words');
  expect(await desk.updateMeeting(id,{with:['Two'],version})).toMatchObject({ok:true,value:{with:['Two']}});
  expect((await desk.readNote(id))?.body).toContain('Outside words');
  expect(await desk.updateMeeting(id,{with:['Stale'],version})).toMatchObject({ok:false,problem:{code:'changed'}});
  const loaded = (await desk.listMeetings())[0]!;
  await rename(file,join(root,'Meetings','Outside name.md'));
  expect(await desk.updateMeeting(id,{title:'Stale name',version:loaded.version})).toMatchObject({ok:false,problem:{code:'changed'}});
  expect((await desk.listMeetings())[0]?.title).toBe('Outside name');
});

it('rejects reserved note names before creation or rename', async () => {
  const desk = createDesk({who:'user'});
  await desk.createDesk(join(temp,'desk'));
  const added = await desk.addThought({title:'Original',body:'Keep these words'});
  if (!added.ok) throw new Error(added.problem.message);
  for (const title of ['Example (conflict discussion)', '.notebook-tmp-example']) {
    expect(await desk.updateThought(added.value.id,{title})).toMatchObject({ok:false});
    expect(await desk.addThought({title,body:'New'})).toMatchObject({ok:false});
    expect(await desk.readNote(added.value.id)).toMatchObject({title:'Original',body:'Keep these words'});
  }
});

it('enforces agent access on an existing service', async () => {
  const user = createDesk({who:'user'}), agent = createDesk({who:'agent'});
  await user.createDesk(join(temp,'desk'));
  expect(await agent.addTask({text:'Denied'})).toMatchObject({ok:false,problem:{code:'notAllowed'}});
  await expect(agent.listTasks({})).rejects.toThrow('Change agent access');
  await user.updateSettings({agentAccess:'read'});
  expect(await agent.listTasks({})).toEqual([]);
  expect(await agent.addTask({text:'Denied'})).toMatchObject({ok:false,problem:{code:'notAllowed'}});
  await user.updateSettings({agentAccess:'write'});
  expect(await agent.addTask({text:'Allowed'})).toMatchObject({ok:true});
  await user.updateSettings({agentAccess:'off'});
  await expect(agent.overview()).rejects.toThrow('Change agent access');
  expect(await agent.addTask({text:'Denied again'})).toMatchObject({ok:false,problem:{code:'notAllowed'}});
});

it('drops a failed or superseded Zotero snapshot', async () => {
  const desk = createDesk({who:'user'}), folder = join(temp,'zotero');
  await mkdir(folder); makeZoteroDatabase(folder).close();
  await desk.createDesk(join(temp,'desk'));
  await desk.updateSettings({zoteroFolder:folder});
  expect(await desk.checkZotero()).toMatchObject({ok:true});
  expect(await desk.listZoteroCollections()).toHaveLength(3);
  const ref = {zotero:{groupId:null,key:'TEST0001'}};
  const original = await zotero.checkZotero(folder);
  let finish!: (r: Awaited<ReturnType<typeof zotero.checkZotero>>) => void;
  let started!: () => void;
  const checking = new Promise<void>(resolve => { started=resolve; });
  const spy = vi.spyOn(zotero,'checkZotero').mockImplementationOnce(() => new Promise(resolve => { finish=resolve; started(); }));
  try {
    const older = desk.checkZotero(); await checking;
    await desk.updateSettings({zoteroFolder:join(temp,'missing')});
    expect(await desk.checkZotero()).toMatchObject({ok:false});
    finish(original);
    expect(await older).toMatchObject({ok:false,problem:{code:'changed'}});
    expect(await desk.listZoteroCollections()).toEqual([]);
    expect(await desk.importPaperNotes(ref)).toMatchObject({ok:false,problem:{code:'zoteroMissing'}});
  } finally { spy.mockRestore(); }
});

it('checks highlights ownership, preserves removed imports and rebuilds annotation links', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  await desk.createDesk(root);
  const paper = join(root,'Papers','Example.md'), highlights = join(root,'Highlights','Example.json');
  const body = '---\nid: new-paper\ntitle: New\nstatus: planned\n---\n## My notes\n';
  await writeFile(paper,body);
  const imported = {paperId:'old-paper',importedAt:'2030-01-01T00:00:00Z',tags:[],annotations:[]};
  await writeFile(highlights,JSON.stringify(imported));
  expect(await desk.getPaper({id:'new-paper'})).toMatchObject({paper:{hasNotes:false},imported:null});
  const valid = {...imported,paperId:'new-paper',annotations:[{key:'ANNO0001',attachment:{groupId:42,key:'FILE0001'},page:3,link:'zotero://unexpected/unchecked'}]};
  const raw = JSON.stringify(valid);
  await writeFile(highlights,raw);
  expect(await desk.getPaper({id:'new-paper'})).toMatchObject({imported:{annotations:[{link:'zotero://open-pdf/groups/42/items/FILE0001?page=3&annotation=ANNO0001'}]}});
  const note = await desk.readNote('new-paper');
  expect(await desk.removeNote('new-paper',note!.version)).toMatchObject({ok:true});
  await expect(readFile(highlights)).rejects.toMatchObject({code:'ENOENT'});
  expect((await readHistory(await openWorkspace(root),hashBytes(Buffer.from(raw))))?.toString()).toBe(raw);
});

it('keeps arbitrary headings inside My notes and demotes reserved headings on save and append', async () => {
  const desk = createDesk({who:'user'}),root = join(temp,'desk');
  await desk.createDesk(root);
  await writeFile(join(root,'Papers','Example.md'),'---\nid: p\ntitle: Example\nstatus: planned\n---\n## My notes\nOld\n## To do\n- [ ] Keep\n## To explore\n');
  const ref = {id:'p'}, page = (await desk.getPaper(ref))!;
  const text = 'Opening\n## New heading\nMy words\n## To do\nInside notes\n';
  const saved = await desk.saveMyNotes(ref,{text,version:page.myNotesVersion});
  expect(saved).toMatchObject({ok:true,value:{myNotes:text.replace('## To do','### To do')}});
  if (!saved.ok) throw new Error(saved.problem.message);
  expect(await desk.saveMyNotes(ref,{text:saved.value.myNotes+'More\n',version:saved.value.myNotesVersion})).toMatchObject({ok:true});
  expect(await desk.addPaperNote(ref,'## To explore\nStill notes')).toMatchObject({ok:true});
  const now = (await desk.getPaper(ref))!;
  expect(now.myNotes).toContain('### To explore\nStill notes');
  expect(now.tasks.map(t=>t.text)).toEqual(['Keep']);
  expect((await desk.readNote('p'))?.body.match(/## New heading/g)).toHaveLength(1);
});

it('refuses stale paper and note drafts after switching desks even with matching ids and empty notes', async () => {
  const desk = createDesk({who:'user'}), a=join(temp,'a'), b=join(temp,'b');
  await desk.createDesk(a);
  const raw='---\nid: same-paper\ntitle: Example\nstatus: planned\n---\n## My notes\n';
  await writeFile(join(a,'Papers','Example.md'),raw);
  const ref={id:'same-paper'}, old=(await desk.getPaper(ref))!;
  const id=(await desk.getSettings()).deskId;
  await desk.createDesk(b);
  await writeFile(join(b,'Papers','Example.md'),raw);
  expect((await desk.getSettings()).deskId).not.toBe(id);
  expect(await desk.saveMyNotes(ref,{text:'A only',version:old.myNotesVersion})).toMatchObject({ok:false,problem:{code:'changed'}});
  expect(await readFile(join(b,'Papers','Example.md'),'utf8')).toBe(raw);
  await desk.openDesk(a);
  expect(await desk.saveMyNotes(ref,{text:'A only',version:old.myNotesVersion})).toMatchObject({ok:true});
});


it('merges concurrent settings patches and refuses a connection that finished for an older desk', async () => {
  const user = createDesk({who:'user'});
  await user.createDesk(join(temp,'a'));
  await user.updateSettings({agentAccess:'write'});
  await Promise.all([user.updateSettings({agentAccess:'off'}),createDesk({who:'user'}).updateSettings({theme:'dark'})]);
  expect(await user.getSettings()).toMatchObject({agentAccess:'off',theme:'dark'});
  let done!: (r: Result<SyncState>) => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const spy = vi.spyOn(SyncService.prototype,'connectStorage').mockImplementationOnce(() => new Promise(resolve => { done = resolve; start(); }));
  try {
    const pending = user.connectStorage({kind:'folder',path:join(temp,'remote')});
    await started;
    await user.createDesk(join(temp,'b'));
    done({ok:true,value:{status:'idle',lastSyncAt:null,problem:null,removals:null,conflicts:0}});
    expect(await pending).toMatchObject({ok:false,problem:{code:'changed'}});
    expect(await user.getSettings()).toMatchObject({folder:join(temp,'b'),storage:null,agentAccess:'off',theme:'dark'});
  } finally { spy.mockRestore(); }
});


it('scopes the empty version of a Zotero paper without a desk file', async () => {
  const user = createDesk({who:'user'}), folder=join(temp,'zotero');
  await mkdir(folder); makeZoteroDatabase(folder).close();
  await user.createDesk(join(temp,'a'));
  await user.updateSettings({zoteroFolder:folder});
  expect(await user.checkZotero()).toMatchObject({ok:true});
  const ref={zotero:{groupId:null,key:'TEST0001'}};
  const before = (await user.getPaper(ref))!;
  expect(before.paper.id).toBeNull();
  await user.createDesk(join(temp,'b'));
  expect(await user.saveMyNotes(ref,{text:'Only desk A',version:before.myNotesVersion})).toMatchObject({ok:false,problem:{code:'changed'}});
  expect((await user.getPaper(ref))?.paper.id).toBeNull();
  await user.openDesk(join(temp,'a'));
  expect(await user.saveMyNotes(ref,{text:'Only desk A',version:before.myNotesVersion})).toMatchObject({ok:true});
});

it('lists, reads and restores older versions, also of a removed note', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  const made = await desk.addThought({title:'Idea', body:'first'});
  if (!made.ok) throw new Error();
  const id = made.value.id;
  const edited = await desk.updateThought(id, {body:{text:'second', version:made.value.version}});
  if (!edited.ok) throw new Error();
  const [older] = await desk.listHistory(id);
  expect(older).toMatchObject({title:'Idea', kind:'thought', why:'changed', gone:false});
  expect(await desk.readOldVersion(older!.id)).toMatchObject({text:'first'});

  // Over an existing note: the current version goes into history first.
  expect(await desk.restoreVersion(older!.id)).toMatchObject({ok:true, value:{id, body:'first'}});
  expect((await desk.readOldVersion((await desk.listHistory(id))[0]!.id))!.text).toBe('second');

  // A rename is a change, and restoring keeps the new name.
  const now = (await desk.readNote(id))!;
  expect((await desk.updateThought(id, {title:'Better idea', version:now.version})).ok).toBe(true);
  expect((await desk.listHistory(id))[0]).toMatchObject({why:'changed', title:'Better idea', gone:false});

  expect((await desk.removeNote(id, (await desk.readNote(id))!.version)).ok).toBe(true);
  const removed = (await desk.listHistory(null)).find(v => v.noteId === id)!;
  expect(removed).toMatchObject({why:'removed', gone:true});
  expect(await desk.restoreVersion(removed.id)).toMatchObject({ok:true, value:{id, body:'first', path:'Thoughts/Better idea.md'}});
  expect((await desk.listHistory(id))[0]!.gone).toBe(false);
});

it('brings a removed paper back with its highlights, and marks agent changes', async () => {
  const user = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await user.createDesk(root)).ok).toBe(true);
  await writeFile(join(root,'Papers','p.md'), '---\nid: p1\ntitle: A paper\n---\n## My notes\n\nmine\n');
  const highlights = JSON.stringify({paperId:'p1', importedAt:'2030-01-01T00:00:00Z', tags:[], annotations:[]});
  await writeFile(join(root,'Highlights','p.json'), highlights);
  expect((await user.removeNote('p1', (await user.readNote('p1'))!.version)).ok).toBe(true);
  const [removed] = await user.listHistory('p1');
  expect((await user.restoreVersion(removed!.id)).ok).toBe(true);
  expect(await readFile(join(root,'Highlights','p.json'),'utf8')).toBe(highlights);

  expect((await user.updateSettings({agentAccess:'write'})).ok).toBe(true);
  const agent = createDesk({who:'agent'});
  expect((await agent.addPaperNote({id:'p1'}, 'from the agent')).ok).toBe(true);
  expect((await user.listHistory('p1'))[0]).toMatchObject({why:'agent'});
  // User only.
  expect(await agent.restoreVersion(removed!.id)).toMatchObject({ok:false, problem:{code:'notAllowed'}});
  expect(await agent.listHistory(null)).toMatchObject({ok:false});
  expect(await agent.readOldVersion(removed!.id)).toMatchObject({ok:false});
});

async function freshDesk() {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  return { desk, root };
}
const paperFile = (id: string, body = '## My notes\n\nmine\n', extra = '') => '---\nid: ' + id + '\ntitle: Paper ' + id + '\n' + extra + '---\n' + body;
const highlightsOf = (id: string) => JSON.stringify({paperId:id, importedAt:'2030-01-01T00:00:00Z', tags:[], annotations:[]});

it('keeps a discarded conflict copy findable in Older versions', async () => {
  const { desk, root } = await freshDesk();
  const meeting = (text: string) => '---\nid: m1\ndate: 2030-01-01\n---\n' + text;
  await writeFile(join(root,'Meetings','Lab.md'), meeting('Office words'));
  const copy = 'Meetings/Lab (conflict Train 2030-01-01 0000 abcdef).md';
  await writeFile(join(root,copy), meeting('Train words'));
  const ctx = await openWorkspace(root);
  expect((await withLock(ctx.deskId, () => removeFile(ctx, copy, hashBytes(Buffer.from(meeting('Train words')))))).ok).toBe(true);
  const [old] = await desk.listHistory('m1');
  expect(old).toMatchObject({title:'Lab', gone:false});
  expect(await desk.readOldVersion(old!.id)).toMatchObject({text:'Train words'});
  expect(await desk.restoreVersion(old!.id)).toMatchObject({ok:true, value:{path:'Meetings/Lab.md', body:'Train words'}});
});

it('brings highlights back also when another paper used the file name since', async () => {
  const { desk, root } = await freshDesk();
  const make = async (id: string) => {
    await writeFile(join(root,'Papers','same.md'), paperFile(id));
    await writeFile(join(root,'Highlights','same.json'), highlightsOf(id));
  };
  const remove = async (id: string) => expect((await desk.removeNote(id, (await desk.readNote(id))!.version)).ok).toBe(true);
  await make('p1'); await remove('p1');
  await make('p2'); await remove('p2');
  const restore = async () => desk.restoreVersion((await desk.listHistory('p1')).find(v => v.why === 'removed')!.id);
  expect(await restore()).toMatchObject({ok:true});
  expect(await readFile(join(root,'Highlights','same.json'),'utf8')).toBe(highlightsOf('p1'));

  // Another paper's highlights lie there with no note: keep them, and use another name.
  await remove('p1');
  await writeFile(join(root,'Highlights','same.json'), highlightsOf('p2'));
  expect(await restore()).toMatchObject({ok:true, value:{path:'Papers/same p1.md'}});
  expect(await readFile(join(root,'Highlights','same p1.json'),'utf8')).toBe(highlightsOf('p1'));
  expect(await readFile(join(root,'Highlights','same.json'),'utf8')).toBe(highlightsOf('p2'));
});

it('restores a note that is in two files into one of them, not into a third', async () => {
  const { desk, root } = await freshDesk();
  const note = '---\nid: tid\ndate: 2030-01-01\n---\ntext';
  await writeFile(join(root,'Thoughts','Original.md'), note);
  expect((await desk.updateThought('tid', {body:{text:'edited', version:(await desk.readNote('tid'))!.version}})).ok).toBe(true);
  const [old] = await desk.listHistory('tid');
  await rename(join(root,'Thoughts','Original.md'), join(root,'Thoughts','Renamed1.md'));
  await writeFile(join(root,'Thoughts','Renamed2.md'), note);
  expect(await desk.restoreVersion(old!.id)).toMatchObject({ok:true, value:{path:'Thoughts/Renamed1.md'}});
  expect(await desk.listThoughts()).toHaveLength(2);
});

it('refuses a paper change made from a page that is out of date', async () => {
  const { desk, root } = await freshDesk();
  await writeFile(join(root,'Papers','p.md'), paperFile('p1', '## My notes\n', 'tags: [methods]\nstatus: planned\n'));
  expect((await desk.updatePaper({id:'p1'}, {tags:['methods','important'], expected:'methods'})).ok).toBe(true);
  expect(await desk.updatePaper({id:'p1'}, {tags:['methods','ch3'], expected:'methods'})).toMatchObject({ok:false, problem:{code:'changed'}});
  expect(await desk.updatePaper({id:'p1'}, {status:'read', expected:'reading'})).toMatchObject({ok:false, problem:{code:'changed'}});
  expect(await desk.updatePaper({id:'p1'}, {status:'read', expected:'planned'})).toMatchObject({ok:true, value:{status:'read', tags:['methods','important']}});
});

it('saves My notes under its heading when the file ends at the heading', async () => {
  const { desk, root } = await freshDesk();
  await writeFile(join(root,'Papers','eof.md'), paperFile('p1', '## My notes'));
  const page = (await desk.getPaper({id:'p1'}))!;
  expect(await desk.saveMyNotes({id:'p1'}, {text:'My important thought', version:page.myNotesVersion})).toMatchObject({ok:true, value:{myNotes:'My important thought'}});
  expect((await desk.readNote('p1'))!.body).toBe('## My notes\nMy important thought');
});

it('reads the activity list past a line cut off by a crash', async () => {
  const { desk } = await freshDesk();
  await desk.updateSettings({agentAccess:'write'});
  const agent = createDesk({who:'agent'});
  expect((await agent.addTask({text:'One'})).ok).toBe(true);
  const file = join(temp,'state','desks',(await desk.getSettings()).deskId!,'activity.jsonl');
  await appendFile(file, '{"id":"half');
  expect((await agent.addTask({text:'Two'})).ok).toBe(true);
  const listed = await desk.listActivity();
  expect(listed).toHaveLength(2);
  expect((await desk.undoActivity(listed[0]!.id)).ok).toBe(true);
  expect((await desk.listTasks({})).map(t => t.text)).toEqual(['One']);
});

it('searches the words inside older versions', async () => {
  const { desk } = await freshDesk();
  const made = await desk.addThought({title:'Idea', body:'Seals LEAK at night'});
  if (!made.ok) throw new Error();
  expect((await desk.updateThought(made.value.id, {body:{text:'Fixed', version:made.value.version}})).ok).toBe(true);
  const [old] = await desk.listHistory(made.value.id);
  expect(await desk.searchHistory(['leak', 'night', 'missing'])).toEqual([[old!.id], [old!.id], []]);
});

it('says plainly why a desk cannot be made', async () => {
  const { desk, root } = await freshDesk();
  expect(await desk.createDesk(root)).toMatchObject({ok:false, problem:{message:'Choose an empty folder.'}});
});

it('brings highlights that are gone back with an older version of their paper', async () => {
  const { desk, root } = await freshDesk();
  await writeFile(join(root,'Papers','p.md'), paperFile('p1'));
  await writeFile(join(root,'Highlights','p.json'), highlightsOf('p1'));
  expect((await desk.addPaperNote({id:'p1'}, 'more')).ok).toBe(true);
  // What a sync on the other computer did: the highlights went, the paper stayed.
  const ctx = await openWorkspace(root);
  expect((await withLock(ctx.deskId, () => removeFile(ctx, 'Highlights/p.json', hashBytes(Buffer.from(highlightsOf('p1')))))).ok).toBe(true);
  const [older] = await desk.listHistory('p1');
  expect((await desk.restoreVersion(older!.id)).ok).toBe(true);
  expect(await readFile(join(root,'Highlights','p.json'),'utf8')).toBe(highlightsOf('p1'));
});

it('gives the paper page the code blocks under To explore', async () => {
  const { desk, root } = await freshDesk();
  await writeFile(join(root,'Papers','p.md'), paperFile('p1', '## My notes\n```\nnot this\n```\n## To explore\n- A method\n\n```py\nfit(x)\n```\n- A survey\n'));
  const page = (await desk.getPaper({id:'p1'}))!;
  expect(page.toExplore.map(item => item.text)).toEqual(['A method', 'A survey']);
  expect(page.exploreCode).toBe('```py\nfit(x)\n```');
});

it('serves AI requests, saves summaries, keeps a changed request waiting and restores a removed paper', async () => {
  const user = createDesk({ who: 'user' }), agent = createDesk({ who: 'agent' }), root = join(temp, 'desk');
  await user.createDesk(root);
  await writeFile(join(root, 'Papers', 'p.md'), paperFile('p1'));
  const ref = { id: 'p1' };
  await user.updatePaper(ref, { aiNotes: 'wanted' });
  await expect(agent.listAiRequests()).rejects.toThrow('Change agent access');
  await user.updateSettings({ agentAccess: 'read' });
  expect(await agent.listAiRequests()).toMatchObject([{ of: 'notes', paper: { id: 'p1' } }]);
  const source = await agent.getPaperNotes(ref);
  if (!source.ok) throw new Error(source.problem.message);
  expect(await agent.savePaperSummary(ref, 'notes', source.value.source, 'First summary')).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });
  await user.updateSettings({ agentAccess: 'write' });
  await user.addPaperNote(ref, 'New words');
  expect(await agent.savePaperSummary(ref, 'notes', source.value.source, 'First summary')).toMatchObject({ ok: true, value: { waiting: true } });
  expect(await user.getPaper(ref)).toMatchObject({ summaries: { notes: { outOfDate: true } }, paper: { aiNotes: 'wanted' } });
  const fresh = await agent.getPaperNotes(ref);
  if (!fresh.ok) throw new Error(fresh.problem.message);
  expect(await agent.savePaperSummary(ref, 'notes', fresh.value.source, 'New summary')).toMatchObject({ ok: true, value: { waiting: false } });
  expect(await agent.listAiRequests()).toEqual([]);
  expect(await readFile(join(root, 'Papers', 'p.md'), 'utf8')).not.toContain('aiNotes:');
  const hits = await user.search('New summary');
  expect(hits).toMatchObject([{ paperId: 'p1', kind: 'summary' }]);
  expect(await agent.readNote(hits[0]!.id)).toMatchObject({ body: 'New summary', paperId: 'p1' });
  expect(await user.listPapers({})).toHaveLength(1);
  expect(await user.getPaper(ref)).toMatchObject({ summaries: { notes: { text: 'New summary', outOfDate: false } } });
  const note = await user.readNote('p1');
  expect(await user.removeNote('p1', note!.version)).toMatchObject({ ok: true });
  expect(await user.search('New summary')).toEqual([]);
  const previous = (await user.listHistory('p1'))[0]!;
  expect(await user.restoreVersion(previous.id)).toMatchObject({ ok: true });
  expect(await user.getPaper(ref)).toMatchObject({ summaries: { notes: { text: 'New summary' } } });
});

it('reads stored and linked PDFs by annotation count, and clears a full text request only for the current PDF', async () => {
  const root = join(temp, 'desk'), library = join(temp, 'library'), linked = join(temp, 'linked');
  const user = createDesk({ who: 'user' }), agent = createDesk({ who: 'agent' });
  await mkdir(library); await mkdir(linked);
  const db = makeZoteroDatabase(library);
  db.exec(`ALTER TABLE itemAttachments ADD COLUMN path TEXT;
    ALTER TABLE itemAttachments ADD COLUMN contentType TEXT;
    UPDATE itemAttachments SET path='storage:paper.pdf', contentType='application/pdf' WHERE itemID=6;
    UPDATE itemAttachments SET path='attachments:other.pdf', contentType='application/pdf' WHERE itemID=10;`);
  db.close();
  const stored = join(library, 'storage', 'FILE0001');
  await mkdir(stored, { recursive: true });
  const pdf = '%PDF-1.7\ninvented';
  await writeFile(join(stored, 'paper.pdf'), pdf);
  await writeFile(join(linked, 'other.pdf'), '%PDF-1.7\nother');
  await user.createDesk(root);
  await user.updateSettings({ zoteroFolder: library, linkedPdfFolder: linked, agentAccess: 'write' });
  await user.checkZotero();
  const ref = { zotero: { groupId: null, key: 'TEST0001' } };
  const requested = await user.updatePaper(ref, { aiFullText: 'wanted' });
  if (!requested.ok) throw new Error(requested.problem.message);
  const snapshot = await zotero.checkZotero(library);
  if (!snapshot.ok) throw new Error(snapshot.problem.message);
  expect(await zotero.paperPdfs(snapshot.value, requested.value.zoteroKeys, linked)).toMatchObject([
    { path: join(stored, 'paper.pdf'), annotations: 2 },
    { path: join(linked, 'other.pdf'), annotations: 1 },
  ]);
  const paper = { id: requested.value.id! };
  const source = hashBytes(Buffer.from(pdf));
  expect(await agent.savePaperSummary(paper, 'fullText', source, 'Full summary')).toMatchObject({ ok: true, value: { waiting: false } });
  await user.updatePaper(paper, { aiFullText: 'wanted' });
  await writeFile(join(stored, 'paper.pdf'), pdf + ' changed');
  expect(await agent.savePaperSummary(paper, 'fullText', source, 'Old source')).toMatchObject({ ok: true, value: { waiting: true } });
  expect(await user.getPaper(paper)).toMatchObject({ summaries: { fullText: { outOfDate: true } } });

  // The Markdown Docling made: of the attachment, the newest, and without Zotero of the summary's PDF.
  expect(await user.getPaperTextFile(paper)).toBeNull();
  const { deskId } = await user.getSettings();
  const made = async (name: string, age: number) => {
    const file = join(deskStateDir(deskId!), 'fulltext', name, 'paper.md');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, 'Text');
    await utimes(file, age, age);
    return file;
  };
  await made('OTHER001-abc', 5000);
  const older = await made('FILE0001-' + source, 1000), newer = await made('FILE0001-changed', 2000);
  expect(await user.getPaperTextFile(paper)).toBe(newer);
  expect(await createDesk({ who: 'user' }).getPaperTextFile(paper)).toBe(older);
  expect(await agent.getPaperTextFile(paper)).toMatchObject({ ok: false, problem: { code: 'notAllowed' } });

  const [summary] = await user.listSummaries();
  expect(summary).toMatchObject({ paperId: paper.id, of: 'fullText', text: 'Old source' });
  expect(await user.getPaper(paper)).toMatchObject({ summaries: { fullText: { id: summary!.id } } });
  const note = await user.readNote(paper.id);
  await rm(join(root, note!.path));
  expect(await user.listSummaries()).toEqual([]);
});

it('keeps paper attachments through an external rename, update, removal and restore', async () => {
  const { desk, root } = await freshDesk();
  const ref = { id: 'p1' };
  await writeFile(join(root, 'Papers', 'p.md'), paperFile('p1'));
  await writeFile(join(root, 'Highlights', 'p.json'), highlightsOf('p1'));
  const source = await desk.getPaperNotes(ref);
  if (!source.ok) throw new Error(source.problem.message);
  expect((await desk.savePaperSummary(ref, 'notes', source.value.source, 'Invented summary')).ok).toBe(true);
  await rename(join(root, 'Papers', 'p.md'), join(root, 'Papers', 'new.md'));
  expect(await desk.getPaper(ref)).toMatchObject({ imported: { paperId: 'p1' }, summaries: { notes: { text: 'Invented summary' } } });
  expect((await desk.savePaperSummary(ref, 'notes', source.value.source, 'Updated summary')).ok).toBe(true);
  expect(await desk.search('Invented summary')).toEqual([]);
  expect((await desk.removeNote('p1', (await desk.readNote('p1'))!.version)).ok).toBe(true);
  expect(await desk.search('Updated summary')).toEqual([]);
  await expect(readFile(join(root, 'Highlights', 'p.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await desk.restoreVersion((await desk.listHistory('p1'))[0]!.id)).ok).toBe(true);
  expect(await desk.getPaper(ref)).toMatchObject({ imported: { paperId: 'p1' }, summaries: { notes: { text: 'Updated summary' } } });
});

it('restores paper words without restoring old AI requests', async () => {
  const { desk, root } = await freshDesk();
  const ref = { id: 'p1' };
  await writeFile(join(root, 'Papers', 'p.md'), paperFile('p1', '## My notes\nold', 'aiNotes: wanted\n'));
  expect((await desk.updatePaper(ref, { aiNotes: null, aiFullText: 'wanted' })).ok).toBe(true);
  expect((await desk.restoreVersion((await desk.listHistory('p1'))[0]!.id)).ok).toBe(true);
  expect(await desk.getPaper(ref)).toMatchObject({ paper: { aiNotes: null, aiFullText: 'wanted' } });
});

it('keeps the file name when only capitals or Unicode form change, for every named note kind', async () => {
  const { desk, root } = await freshDesk();
  const kinds = [
    {
      folder: 'Thoughts',
      add: (title: string) => desk.addThought({ title, body: 'Notes' }),
      rename: (id: string, title: string, expected?: string) => desk.updateThought(id, { title, expected }),
      list: () => desk.listThoughts(),
    },
    {
      folder: 'Meetings',
      add: (title: string) => desk.addMeeting({ title }),
      rename: (id: string, title: string, expected?: string) => desk.updateMeeting(id, { title, expected }),
      list: () => desk.listMeetings(),
    },
    {
      folder: 'Work',
      add: (title: string) => desk.addWork({ title }),
      rename: (id: string, title: string, expected?: string) => desk.updateWork(id, { title, expected }),
      list: () => desk.listWork(),
    },
    {
      folder: 'Drafts',
      add: (title: string) => desk.addDraft({ title }),
      rename: (id: string, title: string, expected?: string) => desk.updateDraft(id, { title, expected }),
      list: () => desk.listDrafts(),
    },
  ];
  for (const kind of kinds) {
    const made = await kind.add('rig');
    if (!made.ok) throw new Error(made.problem.message);
    const id = made.value.id;

    // Capitals only: keeps rig.md, updates shown title, checks expected.
    expect(await kind.rename(id, 'Rig', 'wrong')).toMatchObject({ ok: false, problem: { code: 'changed' } });
    expect(await kind.rename(id, 'Rig', 'rig')).toMatchObject({ ok: true, value: { title: 'Rig' } });
    expect(await readdir(join(root, kind.folder))).toEqual(['rig.md']);
    expect((await kind.list()).find(n => n.id === id)?.title).toBe('Rig');
    expect((await desk.readNote(id))?.title).toBe('Rig');

    // Back to file's own capitals: keeps rig.md and drops redundant title property.
    expect(await kind.rename(id, 'rig', 'Rig')).toMatchObject({ ok: true, value: { title: 'rig' } });
    expect(await readFile(join(root, kind.folder, 'rig.md'), 'utf8')).not.toContain('title:');

    // Back to Rig, then rename to a genuinely different name: file moves and old title property is cleared.
    expect(await kind.rename(id, 'Rig')).toMatchObject({ ok: true, value: { title: 'Rig' } });
    expect(await kind.rename(id, 'Café')).toMatchObject({ ok: true, value: { title: 'Café' } });
    expect(await readdir(join(root, kind.folder))).toEqual(['Café.md']);
    expect(await readFile(join(root, kind.folder, 'Café.md'), 'utf8')).not.toContain('title:');

    // Unicode form only (NFC -> NFD): keeps Café.md, updates title.
    const nfd = 'Café'.normalize('NFD');
    expect(await kind.rename(id, nfd)).toMatchObject({ ok: true, value: { title: nfd } });
    expect(await readdir(join(root, kind.folder))).toEqual(['Café.md']);

    // Another note cannot be renamed onto a name that differs only in capitals.
    const other = await kind.add('other');
    if (!other.ok) throw new Error(other.problem.message);
    expect(await kind.rename(other.value.id, 'CAFÉ')).toMatchObject({ ok: false, problem: { code: 'exists' } });
  }
});

it('gives the second note a suffix when names differ only in capitals or Unicode, including papers, highlights and summaries', async () => {
  const { desk, root } = await freshDesk();
  const t1 = await desk.addThought({ title: 'rig', body: 'first' });
  const t2 = await desk.addThought({ title: 'Rig', body: 'second' });
  const t3 = await desk.addThought({ title: 'Café'.normalize('NFC'), body: 'nfc' });
  const t4 = await desk.addThought({ title: 'Café'.normalize('NFD'), body: 'nfd' });
  if (!t1.ok || !t2.ok || !t3.ok || !t4.ok) throw new Error('addThought failed');
  const thoughtFiles = (await readdir(join(root, 'Thoughts'))).sort();
  expect(thoughtFiles).toHaveLength(4);
  expect(new Set(thoughtFiles.map(f => f.normalize('NFC').toLowerCase())).size).toBe(4);
  expect((await desk.listThoughts()).map(t => t.title).sort()).toEqual(['Café'.normalize('NFD'), 'Café'.normalize('NFC'), 'Rig', 'rig']);
  // Changing capitals of the suffixed note keeps its own file and does not collide with rig.md.
  expect(await desk.updateThought(t2.value.id, { title: 'RIG' })).toMatchObject({ ok: true, value: { title: 'RIG' } });
  expect((await readdir(join(root, 'Thoughts'))).sort()).toEqual(thoughtFiles);

  // Papers: a clash in Papers/, Highlights/ or Summaries/ (ignoring case) gives the new paper a suffix.
  const folder = join(temp, 'zotero-case');
  await mkdir(folder);
  makeZoteroDatabase(folder).close();
  await desk.updateSettings({ zoteroFolder: folder });
  expect((await desk.checkZotero()).ok).toBe(true);
  await writeFile(join(root, 'Highlights', 'MOSS2025.json'), highlightsOf('other-paper'));
  const added = await desk.updatePaper({ zotero: { groupId: null, key: 'TEST0001' } }, { status: 'planned' });
  if (!added.ok) throw new Error(added.problem.message);
  const paperFiles = await readdir(join(root, 'Papers'));
  expect(paperFiles).toHaveLength(1);
  expect(paperFiles[0]).toMatch(/^moss2025 [a-f0-9]{8}\.md$/);

  // Restoring a removed note when another took its name in different capitals also gets a suffix.
  const removed = await desk.removeNote(t1.value.id, (await desk.readNote(t1.value.id))!.version);
  expect(removed.ok).toBe(true);
  const taker = await desk.addThought({ title: 'RIG', body: 'took the name' });
  if (!taker.ok) throw new Error(taker.problem.message);
  const old = (await desk.listHistory(t1.value.id)).find(v => v.why === 'removed')!;
  const restored = await desk.restoreVersion(old.id);
  expect(restored.ok).toBe(true);
  const afterRestore = await readdir(join(root, 'Thoughts'));
  expect(new Set(afterRestore.map(f => f.normalize('NFC').toLowerCase())).size).toBe(afterRestore.length);

  // Saving a summary when Summaries/ already has another file with different capitals avoids a case clash.
  await writeFile(join(root, 'Papers', 'Beta.md'), paperFile('p-beta'));
  await writeFile(join(root, 'Summaries', 'beta (notes).md'), '---\nid: s-other\npaper: p-other\nof: notes\nat: "2030-01-01"\nsource: x\n---\nOther');
  const src = await desk.getPaperNotes({ id: 'p-beta' });
  if (!src.ok) throw new Error(src.problem.message);
  expect((await desk.savePaperSummary({ id: 'p-beta' }, 'notes', src.value.source, 'Beta summary')).ok).toBe(true);
  const summaryFiles = await readdir(join(root, 'Summaries'));
  expect(summaryFiles).toHaveLength(2);
  expect(new Set(summaryFiles.map(f => f.normalize('NFC').toLowerCase())).size).toBe(2);
});

it('keeps the links of a task in its line, home as ~, and refuses a server', async () => {
  const desk = createDesk({ who: 'user' }), root = join(temp, 'desk');
  await desk.createDesk(root);
  const added = await desk.addTask({ text: 'Fix the plot', due: '2030-01-02', links: [{ file: join(homedir(), 'code', 'plot.py'), line: 4 }] });
  expect(added).toMatchObject({ ok: true, value: { text: 'Fix the plot', links: [{ file: '~/code/plot.py', line: 4 }] } });
  expect(await readFile(join(root, 'Tasks.md'), 'utf8')).toContain('- [ ] Fix the plot link:~/code/plot.py:4 due:2030-01-02');
  if (!added.ok) return;
  expect(await desk.setTaskLinks(added.value.ref, [{ file: '\\\\server\\share\\a.pdf', line: null }])).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  const changed = await desk.setTaskLinks(added.value.ref, [{ note: 'some-note' }]);
  expect(changed).toMatchObject({ ok: true, value: { links: [{ note: 'some-note' }] } });
  expect(await readFile(join(root, 'Tasks.md'), 'utf8')).toContain('- [ ] Fix the plot link:desk/some-note due:2030-01-02');
});
it('an edit keeps its quote and place while its links, date and tick change', async () => {
  const desk=createDesk({who:'user'});
  expect((await desk.createDesk(join(temp,'desk'))).ok).toBe(true);
  const draft=await desk.addDraft({title:'Invented report'}); if(!draft.ok) throw new Error(draft.problem.message);
  const source={at:{kind:'pdf' as const,page:3},quote:'Invented words',comment:'Why?'}, link={file:'/invented/plot 1.py',line:7};
  const made=await desk.addTask({noteId:draft.value.id,text:'Check this',due:'2030-01-02',links:[link],...source});
  expect(made).toMatchObject({ok:true,value:{text:'Check this',due:'2030-01-02',links:[link],...source}});
  let ref=made.ok ? made.value.ref : null!;
  for (const change of [() => desk.setTaskLinks(ref,[]), () => desk.setTaskLinks(ref,[link]), () => desk.setTaskDue(ref,null), () => desk.setTaskDone(ref,true)]) {
    const next=await change(); if(!next.ok) throw new Error(next.problem.message);
    ref=next.value.ref;
  }
  const [edit]=(await desk.getDraft(draft.value.id))!.edits;
  expect(edit).toMatchObject({text:'Check this',due:null,done:true,links:[link],...source});
  const before=(await desk.readNote(draft.value.id))!.body;
  const removed=await desk.removeTask(ref); if(!removed.ok) throw new Error(removed.problem.message);
  expect((await desk.readNote(draft.value.id))!.body).not.toContain('draft-source');
  expect((await desk.undo(null)).ok).toBe(true);
  expect((await desk.readNote(draft.value.id))!.body).toBe(before);
});
it('deletes one task line, which comes back between what was written since; agents cannot', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  await desk.addTask({text:'Keep'});
  await desk.addTask({text:'Drop'});
  const file = () => readFile(join(root,'Tasks.md'),'utf8');
  const before = await file();
  const drop = (await desk.listTasks({})).find(t => t.text === 'Drop')!;
  expect((await desk.updateSettings({agentAccess:'write'})).ok).toBe(true);
  expect(await createDesk({who:'agent'}).removeTask(drop.ref)).toMatchObject({ok:false,problem:{code:'notAllowed'}});

  const removed = await desk.removeTask(drop.ref);
  if (!removed.ok) throw new Error(removed.problem.message);
  expect(await file()).toBe(before.replace('- [ ] Drop\n',''));
  expect(await desk.removeTask(drop.ref)).toMatchObject({ok:false,problem:{code:'changed'}});
  expect(await desk.undo(null)).toEqual({ok:true,value:{name:'Tasks'}});
  expect(await file()).toBe(before);

  const again = await desk.removeTask(drop.ref);
  if (!again.ok) throw new Error(again.problem.message);
  const step = (await desk.undoState()).undo!.id;
  await writeFile(join(root,'Tasks.md'),'- [ ] Written since\n' + await file());
  expect((await desk.undo(step)).ok).toBe(true);
  expect(await file()).toBe('- [ ] Written since\n' + before);
});

it('reads what belongs to a work item, and keeps words that are not a safe link out', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  await writeFile(join(root,'Work','Probe.md'),'---\nid: w1\nstatus: now\nlinks:\n  - desk/p1\n  - ~/code/plot.py:40\n  - //server/share\n---\n## To do\n');
  expect((await desk.listWork())[0]!.links).toEqual([{note:'p1'},{file:'~/code/plot.py',line:40}]);
});

it('puts tasks, papers, notes and files into a work item and takes them out, changing only what names it', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  const note = join(root,'Work','Probe.md');
  const start = '---\nid: w1\nstatus: now # keep me\nlinks:\n  - //server/share\n---\n## To do\n- [ ] Own\n';
  await writeFile(note, start);
  await writeFile(join(root,'Drafts','Report.md'),'---\nid: d1\nwork: w1\n---\n## Notes\n');
  await writeFile(join(root,'Thoughts','Idea.md'),'---\nid: t1\ndate: 2030-01-01\n---\nIdea\n');
  await writeFile(join(root,'Papers','doe2030.md'),'---\nid: p1\ntitle: A paper\n---\n');
  const read = () => readFile(note,'utf8');
  const task = async () => (await desk.listTasks({includeDone:true})).find(t=>t.text==='Loose')!;
  expect((await desk.addTask({text:'Loose',due:'2030-02-02'})).ok).toBe(true);

  expect((await desk.setWorkLink('w1',{task:(await task()).ref},true)).ok).toBe(true);
  expect(await readFile(join(root,'Tasks.md'),'utf8')).toBe('- [ ] Loose link:desk/w1 due:2030-02-02\n');
  expect((await desk.setWorkLink('w1',{task:(await task()).ref},true)).ok).toBe(true);
  expect((await desk.listWork())[0]).toMatchObject({openTasks:2,doneTasks:0});
  await desk.setTaskDone((await task()).ref,true);
  expect((await desk.listWork())[0]).toMatchObject({openTasks:1,doneTasks:1});
  // A task of the work note itself is not counted twice, also when it names the work.
  const own = (await desk.listTasks({})).find(t=>t.text==='Own')!;
  expect((await desk.setWorkLink('w1',{task:own.ref},true)).ok).toBe(true);
  expect(await read()).toBe(start);

  for (const item of [{note:'t1'},{paper:{id:'p1'}},{file:join(homedir(),'code','plot.py'),line:4}]) {
    expect((await desk.setWorkLink('w1',item,true)).ok).toBe(true);
    expect((await desk.setWorkLink('w1',item,true)).ok).toBe(true);
  }
  expect((await desk.listWork())[0]!.links).toEqual([{note:'t1'},{note:'p1'},{file:'~/code/plot.py',line:4}]);
  expect(await read()).toContain('status: now # keep me\nlinks:\n  - //server/share\n');
  // A draft that names the work already belongs.
  const before = await read();
  expect((await desk.setWorkLink('w1',{note:'d1'},true)).ok).toBe(true);
  expect(await read()).toBe(before);
  expect((await desk.setWorkLink('w1',{note:'d1'},false)).ok).toBe(true);
  expect((await desk.listDrafts())[0]!.work).toBe('');
  expect(await desk.setWorkLink('w1',{note:'w1'},true)).toMatchObject({ok:false,problem:{code:'invalid'}});
  expect(await desk.setWorkLink('w1',{note:'nothing'},true)).toMatchObject({ok:false,problem:{code:'notFound'}});
  expect(await desk.setWorkLink('w1',{file:'//server/share',line:null},true)).toMatchObject({ok:false,problem:{code:'invalid'}});

  // A removed note can still be taken out; all of it out again leaves a readable note.
  await rm(join(root,'Thoughts','Idea.md'));
  for (const item of [{note:'t1'},{note:'p1'},{file:'~/code/plot.py',line:4}]) expect((await desk.setWorkLink('w1',item,false)).ok).toBe(true);
  expect((await desk.listWork())[0]!.links).toEqual([]);
  expect(await read()).toContain('//server/share');
  expect((await desk.setWorkLink('w1',{task:(await task()).ref},false)).ok).toBe(true);
  expect(await readFile(join(root,'Tasks.md'),'utf8')).not.toContain('link:');
});

it('lets an agent link to a work item only with write access, with an undo', async () => {
  const desk = createDesk({who:'user'}), agent = createDesk({who:'agent'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  const a = await desk.addWork({title:'One'}), b = await desk.addWork({title:'Two'});
  if (!a.ok || !b.ok) throw new Error('No work');
  await desk.updateSettings({agentAccess:'read'});
  expect(await agent.setWorkLink(a.value.id,{note:b.value.id},true)).toMatchObject({ok:false,problem:{code:'notAllowed'}});
  await desk.updateSettings({agentAccess:'write'});
  expect((await agent.setWorkLink(a.value.id,{note:b.value.id},true)).ok).toBe(true);
  const [done] = await desk.listActivity();
  expect((await desk.undoActivity(done!.id)).ok).toBe(true);
  expect((await desk.listWork()).find(w=>w.id===a.value.id)!.links).toEqual([]);
});

it('coalesces concurrent Zotero light reads, runs fresh after Check Zotero, and reports unseen open papers', async () => {
  const desk = createDesk({ who: 'user' }), root = join(temp, 'desk'), library = join(temp, 'zotero');
  await mkdir(library);
  const db = makeZoteroDatabase(library);
  const { addReading } = await import('../../tests/fixtures/zotero');
  addReading(db);
  db.close();
  await desk.createDesk(root);
  await desk.updateSettings({ zoteroFolder: library });

  // Rapid concurrent light reads share one underlying read.
  let releaseFirst!: (value: Awaited<ReturnType<typeof zotero.getZoteroReading>>) => void;
  let calls = 0;
  const spy = vi.spyOn(zotero, 'getZoteroReading').mockImplementation(() => {
    calls++;
    if (calls === 1) return new Promise(resolve => { releaseFirst = resolve; });
    return Promise.resolve({
      ok: true,
      value: {
        running: true,
        recorded: true,
        opened: [{ ref: { groupId: null, key: 'NEWPAPER' }, at: '2026-12-24T10:00:00.000Z' }],
        open: [{ groupId: null, key: 'NEWPAPER' }],
      },
    });
  });
  try {
    const a = desk.getZoteroReading();
    const b = desk.getZoteroReading();
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(calls).toBe(1);

    // Check Zotero pressed while light read #1 is still running: next light read must not reuse #1.
    expect((await desk.checkZotero()).ok).toBe(true);
    const c = desk.getZoteroReading();
    // Should still wait for #1 before starting #2 (only one light read at a time).
    expect(calls).toBe(1);
    releaseFirst({ ok: true, value: { running: false, recorded: true, opened: [], open: [{ groupId: null, key: 'TEST0001' }] } });
    expect(await a).toMatchObject({ ok: true, value: { open: [{ groupId: null, key: 'TEST0001' }] } });
    expect(await b).toMatchObject({ ok: true, value: { open: [{ groupId: null, key: 'TEST0001' }] } });
    const fresh = await c;
    expect(calls).toBe(2);
    // NEWPAPER is open now but was not in the last Check Zotero snapshot.
    expect(fresh).toMatchObject({ ok: true, value: { open: [{ groupId: null, key: 'NEWPAPER' }], unseenOpen: 1 } });
  } finally { spy.mockRestore(); }
});

it('handles hand-written work links with spaces, %, Windows drives, comments, CRLF, twins, and concurrent task links', async () => {
  const desk = createDesk({who:'user'}), root = join(temp,'desk');
  expect((await desk.createDesk(root)).ok).toBe(true);
  const workPath = join(root,'Work','Probe.md');
  await writeFile(workPath,
    '\uFEFF---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n'
    + '  - ~/My Folder/50% plot.py:12\r\n'
    + '  - C:\\Users\\kim\\My Plots\\fig.py:7 # keep\r\n'
    + '  - see link:desk/injected\r\n'
    + '---\r\n## To do\r\n',
  );
  await writeFile(join(root,'Work','Other.md'), '---\nid: w2\nstatus: next\n---\n## To do\n');
  // Hand-written links with spaces or Windows backslashes are read whole, and unsafe entries never inject a link.
  expect((await desk.listWork()).find(w => w.id === 'w1')!.links).toEqual([
    { file: '~/My Folder/50% plot.py', line: 12 },
    { file: 'C:/Users/kim/My Plots/fig.py', line: 7 },
  ]);
  // Removing the uncommented entry keeps the commented Windows entry, unsafe entry, BOM and CRLF byte for byte.
  expect((await desk.setWorkLink('w1', { file: '~/My Folder/50% plot.py', line: 12 }, false)).ok).toBe(true);
  expect(await readFile(workPath, 'utf8')).toBe(
    '\uFEFF---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n'
    + '  - C:\\Users\\kim\\My Plots\\fig.py:7 # keep\r\n'
    + '  - see link:desk/injected\r\n'
    + '---\r\n## To do\r\n',
  );

  // Adding or removing the same task twice quickly succeeds without a spurious "changed" error.
  expect((await desk.addTask({ text: 'Quick task', due: '2030-04-01' })).ok).toBe(true);
  const t1 = (await desk.listTasks({}))[0]!;
  expect(await Promise.all([
    desk.setWorkLink('w1', { task: t1.ref }, true),
    desk.setWorkLink('w1', { task: t1.ref }, true),
  ])).toEqual([{ ok: true, value: null }, { ok: true, value: null }]);
  expect(await readFile(join(root, 'Tasks.md'), 'utf8')).toBe('- [ ] Quick task link:desk/w1 due:2030-04-01\n');

  // updateWork counts tasks from elsewhere too, and a task can belong to several work items.
  const t2 = (await desk.listTasks({}))[0]!;
  expect((await desk.setWorkLink('w2', { task: t2.ref }, true)).ok).toBe(true);
  const updated = await desk.updateWork('w1', { about: 'Rain' });
  expect(updated.ok && updated.value.openTasks).toBe(1);
  expect((await desk.listWork()).find(w => w.id === 'w2')!.openTasks).toBe(1);

  // Concurrent removal of the same task succeeds; a task ticked or edited meanwhile is refused.
  const t3 = (await desk.listTasks({}))[0]!;
  expect(await Promise.all([
    desk.setWorkLink('w1', { task: t3.ref }, false),
    desk.setWorkLink('w1', { task: t3.ref }, false),
  ])).toEqual([{ ok: true, value: null }, { ok: true, value: null }]);
  expect(await readFile(join(root, 'Tasks.md'), 'utf8')).toBe('- [ ] Quick task link:desk/w2 due:2030-04-01\n');
  const beforeTick = (await desk.listTasks({}))[0]!;
  await writeFile(join(root, 'Tasks.md'), '- [x] Quick task link:desk/w2 due:2030-04-01 done:2030-04-02\n');
  expect(await desk.setWorkLink('w1', { task: beforeTick.ref }, true)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await desk.setWorkLink('w2', { task: beforeTick.ref }, false)).toMatchObject({ ok: false, problem: { code: 'changed' } });
  expect(await readFile(join(root, 'Tasks.md'), 'utf8')).toBe('- [x] Quick task link:desk/w2 due:2030-04-01 done:2030-04-02\n');

  // Twins: a twin draft holding `work: w1` is cleared when removed; a renamed work item keeps its tasks; a deleted one returns notFound.
  await writeFile(join(root, 'Drafts', 'A.md'), '---\nid: d1\n---\n## Notes\n');
  await writeFile(join(root, 'Drafts', 'B.md'), '---\nid: d1\nwork: w1\n---\n## Notes\n');
  expect((await desk.setWorkLink('w1', { note: 'd1' }, false)).ok).toBe(true);
  expect((await desk.listDrafts()).every(d => d.work === '')).toBe(true);
  const renamed = await desk.updateWork('w2', { title: 'Renamed work' });
  expect(renamed.ok && renamed.value.doneTasks).toBe(1);
  expect((await desk.removeNote('w2', (await desk.readNote('w2'))!.version)).ok).toBe(true);
  expect(await desk.setWorkLink('w2', { note: 'd1' }, true)).toMatchObject({ ok: false, problem: { code: 'notFound' } });
});
