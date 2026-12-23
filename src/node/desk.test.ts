import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDesk } from './desk';
import { indexWorkspace, openWorkspace } from './workspace';

let temp: string;
beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'desk-test-')); vi.stubEnv('THESIS_DESK_STATE',join(temp,'state')); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(temp,{recursive:true,force:true}); });
it('serializes task writes, refuses stale references, watches edits, and hides broken ids', async () => {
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
    expect(await desk.readNote('duplicate')).toBeNull();
    expect(await desk.listBrokenFiles()).toHaveLength(2);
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
  expect(elapsed).toBeLessThan(2000);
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
