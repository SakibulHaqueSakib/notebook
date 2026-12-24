/** Set up for the suites of `src/node` that run a second time, over the phone's file layer. */
import { tmpdir } from 'node:os';
import { beforeEach, expect } from 'vitest';
import { known } from '../../src/android/fs';
import { readBytes } from '../../src/node/files';
import { bridge } from './bridge';

// These suites change files behind the service's back, which nothing on a phone can do.
known.set = () => known;

/** Not for a phone: they need Zotero, a home folder, other programs or processes at the desk's files, or put a fault into Node's own `fs`. */
const COMPUTER = [
  'serializes task writes, refuses stale references, watches edits, and shows two files of one note',
  'drops a failed or superseded Zotero snapshot',
  'scopes the empty version of a Zotero paper without a desk file',
  'reads stored and linked PDFs by annotation count, and clears a full text request only for the current PDF',
  'gives the second note a suffix when names differ only in capitals or Unicode, including papers, highlights and summaries',
  'keeps the links of a task in its line, home as ~, and refuses a server',
  'puts tasks, papers, notes and files into a work item and takes them out, changing only what names it',
  'coalesces concurrent Zotero light reads, runs fresh after Check Zotero, and reports unseen open papers',
  'a process started in another time zone and language keeps its lock',
  'remove checks the actual displaced bytes and restores an outside edit',
  'replace refuses an identical file with a different identity',
  'create verifies an ambiguous link and drops only the first part of a failed one',
  'a write that lands right after our rename stays on the desk, and both are kept',
  'a write that lands right after our link stays on the desk, and both are kept',
  'slow storage reads leave a file thread available and report scan progress',
  'folder publication: partial link',
  'folder publication: partial-error link',
  'another computer writing right after our publication keeps its file',
];
beforeEach(({ task, skip }) => skip(COMPUTER.includes(task.name), 'only on a computer'));

// The same bytes are the same, in Node's Buffer or the phone's.
expect.addEqualityTesters([(a, b) => (a instanceof Uint8Array && b instanceof Uint8Array ? Buffer.compare(a, b) === 0 : undefined)]);

let asked = false;
const stat = bridge.stat.bind(bridge);
bridge.stat = (path) => { asked = true; return stat(path); };
await readBytes(tmpdir(), 'none').catch(() => null);
bridge.stat = stat;
if (!asked) throw new Error('The phone project runs on Node\'s files, not on the phone\'s (vitest.config.mts).');
