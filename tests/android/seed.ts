/** An invented desk: `papers` papers with ten highlights each, and some of everything else. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COLOURS = ['yellow', 'orange', 'gray', 'red', 'green', 'blue', 'purple', 'magenta'];
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export function writeDesk(root: string, papers: number): void {
  const put = (path: string, text: string | Buffer) => writeFileSync(join(root, path), text);
  for (const folder of ['Thoughts', 'Meetings', 'Work', 'Papers', 'AI log', 'Highlights/pictures']) mkdirSync(join(root, folder), { recursive: true });
  put('desk.json', JSON.stringify({ version: 1, id: 'phone-test-desk' }));
  put('Tasks.md', `- [ ] Order more probes due:${day(-2)}\n- [ ] Book the field station due:${day(3)}\n- [x] Send the abstract done:${day(-1)}\n`);
  // One white dot.
  put('Highlights/pictures/figure.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64'));
  for (let i = 0; i < papers; i++) {
    const key = `ITEM${String(i).padStart(4, '0')}`;
    put(`Papers/author${i}.md`, `---\nid: paper-${i}\ntitle: "Paper ${i}: how soil probes drift in the field over a season"\nauthors: [Ana Example, Bo Sample]\nyear: ${2000 + (i % 25)}\nvenue: Journal of Invented Fields\ndoi: 10.0000/invented.${i}\nzoteroKeys: [${key}]\ncitekeys: [author${i}]\nstatus: ${['planned', 'reading', 'read'][i % 3]}\ntags: [soil, probes]\nsimilar: [${i ? `paper-${i - 1}` : ''}]\nwhy: ""\nadded: ${day(-i)}\n---\n## My notes\nA short note on paper ${i}.\n\n## To do\n- [ ] Compare table ${i}\n\n## To explore\n- Sample & Example ${i}\n`);
    put(`Highlights/author${i}.json`, JSON.stringify({
      paperId: `paper-${i}`, importedAt: '2026-11-01T10:00:00Z', tags: ['soil'],
      annotations: Array.from({ length: 10 }, (_, n) => ({
        key: `ANNO${String(n).padStart(4, '0')}`, attachment: { groupId: null, key: `PDFF${String(i).padStart(4, '0')}` }, type: n === 9 ? 'image' : 'highlight',
        color: COLOURS[n % 8], colorHex: '#ffd400', text: n === 9 ? '' : `Finding ${n}: the probes read four per cent high after a wet week, which the field log explains.`,
        comment: n % 3 ? '' : 'Check this against our own season.', pageLabel: String(n + 1), page: n + 1, sortIndex: String(n).padStart(5, '0'), link: '', picture: n === 9 ? 'figure.png' : null, tags: [],
      })),
    }));
  }
  for (let i = 0; i < Math.ceil(papers / 3); i++) {
    put(`Thoughts/Thought ${i}.md`, `---\nid: thought-${i}\ndate: ${day(-i)}\n---\nA thought about **drift**, number ${i}.\n\n- [ ] Follow up ${i}\n`);
    put(`Meetings/Meeting ${i}.md`, `---\nid: meeting-${i}\ndate: ${day(-i)}\nwith: [Sam Example]\n---\n## Notes\nWe looked at plot ${i}.\n\n## Decided\n\n## To do\n- [ ] Write to Sam about plot ${i} due:${day(i)}\n`);
    put(`Work/Work ${i}.md`, `---\nid: work-${i}\nstatus: ${['now', 'next', 'later', 'done'][i % 4]}\nabout: Field season\narea: Thesis\nstarted: null\nfinished: null\n---\nChapter part ${i}.\n\n## To do\n- [ ] Draft figure ${i}\n`);
  }
  put('AI log/Sorted the reading list.md', `---\nid: ai-1\nwhen: ${new Date(Date.now() - 3_600_000).toISOString()}\ndone: Sorted the reading list\ncheck: Are the first three right?\nproject: Thesis\n---\n- [ ] Are the first three right?\n`);
}
