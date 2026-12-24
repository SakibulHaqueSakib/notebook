import { describe, expect, it } from 'vitest';
import { parseNote, setBody, setProperty, unsetProperty } from './notes';
import { changeLine, changeTask, tasksIn } from './tasks';

const raw = '\uFEFF---\r\nid: "test-id" # keep\r\nstatus: "next" # keep too\r\nunknown: [1, 2]\r\n---\r\n- [ ] Try 🧪 due:2030-01-02\r\n```md\r\n- [ ] Ignore\r\n```\r\nLast line';
const note = () => parseNote('Work/Example.md', raw, 'v')!;
describe('exact edits', () => {
  it('preserves BOM, CRLF, comments, unknown fields and final newline', () => {
    expect(setProperty(note(), 'status', 'now')).toBe(raw.replace('"next"', '"now"'));
    expect(setBody(note(), 'New 🧪')).toBe(raw.slice(0, note().bodyStart) + 'New 🧪');
    const task = tasksIn(note())[0]!;
    expect(tasksIn(note())).toHaveLength(1);
    expect(changeLine(note(), task.ref, changeTask(task.ref, 'done', '2030-01-03'))).toBe(raw.replace('- [ ] Try 🧪 due:2030-01-02', '- [x] Try 🧪 due:2030-01-02 done:2030-01-03'));
    expect(changeLine(note(), { ...task.ref, text: 'Old text' }, 'new')).toBeNull();
  });
  it('refuses duplicate keys and invalid properties', () => {
    expect(parseNote('Work/Example.md', raw.replace('unknown:', 'status:'), 'v')).toBeNull();
    expect(parseNote('Work/Example.md', raw.replace('"next"', '"bad"'), 'v')).toBeNull();
  });
  it('edits a block list while retaining other properties', () => {
    const text = '---\r\nid: x\r\ndate: 2030-01-01\r\nwith:\r\n  - "A"\r\nunknown: yes # keep\r\n---\r\nbody';
    const n = parseNote('Meetings/Test.md', text, 'v')!;
    const updated = setProperty(n, 'with', ['B']);
    expect(updated).toBe(text.replace('  - "A"', '  - "B"'));
    expect(parseNote(n.path, updated, 'v')?.properties['with']).toEqual(['B']);
  });
});


it('grows commented block and flow lists without losing comments, and refuses lossy shrink or clear', () => {
  const block='\uFEFF---\r\nid: x\r\ndate: 2030-01-01\r\nwith:\r\n  - A # first\r\n  # between\r\n  - B # last\r\nunknown: yes # keep\r\n---\r\nbody';
  const flow=block.replace('with:\r\n  - A # first\r\n  # between\r\n  - B # last','with: [A, # first\r\n  # between\r\n  B] # last');
  for (const raw of [block,flow]) {
    const note=parseNote('Meetings/Test.md',raw,'v')!;
    const grown=setProperty(note,'with',['A','B','C']);
    expect(parseNote(note.path,grown,'v')?.properties['with']).toEqual(['A','B','C']);
    for (const comment of ['# first','# between','# last','# keep']) expect(grown).toContain(comment);
    expect(grown.startsWith('\uFEFF---\r\n')).toBe(true);
    expect(grown.endsWith('---\r\nbody')).toBe(true);
    expect(setProperty(parseNote(note.path,grown,'v')!,'with',['A','B'])).toBe(raw);
    expect(()=>setProperty(note,'with',['A'])).toThrow('comments');
    expect(()=>setProperty(note,'with',[])).toThrow('comments');
  }
});


it('shrinks and clears a list without comments while keeping unrelated text', () => {
  for (const list of ['with: [A, B]','with:\r\n  - A\r\n  - B']) {
    const raw='\uFEFF---\r\nid: x\r\ndate: 2030-01-01\r\n'+list+'\r\nunknown: yes # keep\r\n---\r\nbody';
    const n=parseNote('Meetings/Test.md',raw,'v')!;
    for (const value of [['A'],[]]) {
      const updated=setProperty(n,'with',value);
      expect(parseNote(n.path,updated,'v')?.properties['with']).toEqual(value);
      expect(updated.endsWith('unknown: yes # keep\r\n---\r\nbody')).toBe(true);
    }
  }
});


it('does not mistake a quoted hash for a comment and can grow an empty commented list', () => {
  const base='---\nid: x\ndate: 2030-01-01\nwith: ["A # value", B]\n---\nbody';
  const n=parseNote('Meetings/Test.md',base,'v')!;
  expect(parseNote(n.path,setProperty(n,'with',[]),'v')?.properties['with']).toEqual([]);
  const empty = parseNote(n.path,base.replace('["A # value", B]','[ # keep\n  ]'),'v')!;
  const grown = setProperty(empty,'with',['A']);
  expect(grown).toContain('# keep');
  expect(parseNote(n.path,grown,'v')?.properties['with']).toEqual(['A']);
});

it('never shows the letters that keep two file names apart', () => {
  const raw = '---\nid: abcdef1234567890\ndate: 2026-01-01\n---\n';
  expect(parseNote('Thoughts/Idea abcdef12.md', raw, '')?.title).toBe('Idea');
  expect(parseNote('Thoughts/Idea 12345678.md', raw, '')?.title).toBe('Idea 12345678');
});

it('uses an explicit title property on named notes and falls back to the file name', () => {
  const cases: [string, string][] = [
    ['Thoughts/rig.md', '---\nid: t1\ndate: 2030-01-01\ntitle: Rig\n---\n'],
    ['Meetings/rig.md', '---\nid: m1\ndate: 2030-01-01\ntitle: Rig\n---\n'],
    ['Work/rig.md', '---\nid: w1\nstatus: next\ntitle: Rig\n---\n'],
    ['Drafts/rig.md', '---\nid: d1\nkind: paper\nstatus: writing\ntitle: Rig\n---\n'],
  ];
  for (const [path, text] of cases) {
    expect(parseNote(path, text, '')?.title).toBe('Rig');
    expect(parseNote(path, text.replace('title: Rig\n', ''), '')?.title).toBe('rig');
  }
});

it('quotes what would break a list written on one line', () => {
  const n = parseNote('Meetings/Test.md', '---\nid: x\ndate: 2030-01-01\nwith: [A, B]\n---\n', 'v')!;
  for (const value of [['A, Jr', 'B'], ['see [1]', 'B'], ['A', 'B', '{x}, y'], ['C', 'B']]) {
    const raw = setProperty(n, 'with', value);
    expect(parseNote(n.path, raw, 'v')?.properties['with'], raw).toEqual(value);
  }
  // A plain name stays plain.
  expect(setProperty(n, 'with', ['C', 'B'])).toContain('[C, B]');
});

it('clears a summary request while keeping the other paper properties and comments', () => {
  const raw = '\uFEFF---\r\nid: p1 # first\r\ntitle: "Invented"\r\naiNotes: wanted # keep this\r\nunknown: [1, 2]\r\n---\r\nMy words';
  const cleared = unsetProperty(parseNote('Papers/p.md', raw, 'v')!, 'aiNotes');
  expect(cleared).toBe(raw.replace('aiNotes: wanted', ''));
  expect(parseNote('Papers/p.md', cleared, 'v')?.properties).not.toHaveProperty('aiNotes');
  const flow = '---\n{id: p1, aiNotes: wanted, title: "Invented"}\n---\n';
  expect(unsetProperty(parseNote('Papers/p.md', flow, 'v')!, 'aiNotes')).toBe(flow.replace(', aiNotes: wanted', ''));
});

it('removes an earlier list item without moving or dropping comments on other items', () => {
  const keepLater = '\uFEFF---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n  - "desk/a"\r\n  - desk/b # keep\r\n---\r\n';
  const removed = setProperty(parseNote('Work/W.md', keepLater, 'v')!, 'links', ['desk/b']);
  expect(removed).toBe('\uFEFF---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n  - desk/b # keep\r\n---\r\n');

  const keepMiddle = '---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n  - desk/a # first\r\n  - desk/b\r\n  - desk/c # third\r\n---\r\n';
  expect(setProperty(parseNote('Work/W.md', keepMiddle, 'v')!, 'links', ['desk/a', 'desk/c'])).toBe(
    '---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n  - desk/a # first\r\n  - desk/c # third\r\n---\r\n',
  );

  // Removing an item that carries its own comment refuses rather than moving the comment onto its neighbour.
  const firstCommented = '---\r\nid: w1\r\nstatus: now\r\nlinks:\r\n  - desk/a # first\r\n  - desk/b\r\n---\r\n';
  expect(() => setProperty(parseNote('Work/W.md', firstCommented, 'v')!, 'links', ['desk/b'])).toThrow('comments');

  const flowKeep = '---\r\nid: w1\r\nstatus: now\r\nlinks: [desk/a, desk/b # keep\r\n]\r\n---\r\n';
  expect(setProperty(parseNote('Work/W.md', flowKeep, 'v')!, 'links', ['desk/b'])).toBe(
    '---\r\nid: w1\r\nstatus: now\r\nlinks: [desk/b # keep\r\n]\r\n---\r\n',
  );
  const flowFirstCommented = '---\r\nid: w1\r\nstatus: now\r\nlinks: [desk/a, # first\r\n  desk/b]\r\n---\r\n';
  expect(() => setProperty(parseNote('Work/W.md', flowFirstCommented, 'v')!, 'links', ['desk/b'])).toThrow('comments');
});

it('empties a list that stands at the margin', () => {
  for (const eol of ['\n', '\r\n']) {
    const raw = ['---', 'id: w', 'status: now', 'links:', '- desk/a', '---', 'Text', ''].join(eol);
    expect(parseNote('Work/a.md', setProperty(parseNote('Work/a.md', raw, 'v')!, 'links', []), 'v')).toMatchObject({ properties: { links: [] }, body: 'Text' + eol });
  }
});
