import { expect, it } from 'vitest';
import { parseNote } from './notes';
import { removeLine, tasksIn } from './tasks';

it('takes out one task line and nothing else', () => {
  const head = '\uFEFF---\r\nid: "test-id" # keep\r\nstatus: next\r\n---\r\n';
  for (const [body, left] of [['- [ ] One\r\n- [ ] Two\r\nText\r\n', '- [ ] One\r\nText\r\n'], ['Text\n- [ ] Two', 'Text'], ['- [ ] Two', ''], ['- [ ] Two\n', '']]) {
    const raw = head + body;
    const note = parseNote('Work/Example.md', raw, 'v')!;
    const task = tasksIn(note).find((t) => t.text === 'Two')!;
    const gone = removeLine(note, task.ref);
    // The last line takes the line ending before it.
    expect(gone).toBe(head + left);
    expect(removeLine(note, { ...task.ref, text: '- [ ] Changed' })).toBeNull();
  }
});
