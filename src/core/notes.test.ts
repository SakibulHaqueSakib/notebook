import { describe, expect, it } from 'vitest';
import { parseNote, setBody, setProperty } from './notes';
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
