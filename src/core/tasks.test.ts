import { expect, it } from 'vitest';
import { parseNote } from './notes';
import { removeLine, tasksIn } from './tasks';

it('takes out one task line and nothing else, and can put it back byte for byte', () => {
  const head = '\uFEFF---\r\nid: "test-id" # keep\r\nstatus: next\r\n---\r\n';
  for (const body of ['- [ ] One\r\n- [ ] Two\r\nText\r\n', 'Text\n- [ ] Two', '- [ ] Two', '- [ ] Two\n']) {
    const raw = head + body;
    const note = parseNote('Work/Example.md', raw, 'v')!;
    const task = tasksIn(note).find((t) => t.text === 'Two')!;
    const gone = removeLine(note, task.ref)!;
    expect(gone.raw).not.toContain('Two');
    expect(gone.raw.startsWith(head)).toBe(true);
    expect(gone.raw.slice(0, gone.at) + gone.cut + gone.raw.slice(gone.at)).toBe(raw);
    // The last line takes the line ending before it, not a second one after.
    if (body === 'Text\n- [ ] Two') expect(gone.raw).toBe(head + 'Text');
    expect(removeLine(note, { ...task.ref, text: '- [ ] Changed' })).toBeNull();
  }
});
