/** The find bar's "All files": every line of a draft's text files that has the words. */
import { useEffect, useState, type ReactNode } from 'react';
import { findAll } from '../../core/find';
import { splitLines } from '../../core/texFile';
import type { Desk, NoteId } from '../../shared/types';
import { Button, useApp, type Finder } from '../parts';

const MOST = 200;

interface Line {
  file: string;
  line: number;
  before: string;
  match: string;
  after: string;
}

async function* lookIn(desk: Desk, id: NoteId, files: string[], kept: string | null, words: string, capitals: boolean): AsyncGenerator<Line> {
  for (const file of files) {
    const read = await desk.readDraftFile(id, file, kept);
    if (!read.ok || !findAll(read.value.text, words, capitals).length) continue;
    for (const [i, text] of splitLines(read.value.text).entries()) {
      const [first] = findAll(text, words, capitals);
      if (first) yield { file, line: i + 1, before: text.slice(Math.max(0, first.from - 40), first.from).trimStart(), match: text.slice(first.from, first.to), after: text.slice(first.to, first.to + 120) };
    }
  }
}

export function useAllFiles({ id, files, kept, find, onOpen }: {
  id: NoteId;
  files: string[];
  kept: string | null;
  find: Finder;
  onOpen: (place: { file: string; line: number }) => void;
}): { button: ReactNode; list: ReactNode } {
  const { desk } = useApp();
  const [on, setOn] = useState(false);
  const [result, setResult] = useState<{ asked: string; lines: Line[]; more: boolean }>();
  const { words, capitals } = find;
  const looking = on && find.open && !!words.trim();
  const asked = JSON.stringify([words, capitals]);

  useEffect(() => {
    if (!looking) return;
    let alive = true;
    // Once the typing stops.
    const timer = setTimeout(() => void (async () => {
      const lines: Line[] = [];
      for await (const line of lookIn(desk, id, files, kept, words, capitals)) {
        if (!alive) return;
        if (lines.length === MOST) return setResult({ asked, lines, more: true });
        lines.push(line);
      }
      if (alive) setResult({ asked, lines, more: false });
    })(), 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [looking, desk, id, files, kept, words, capitals, asked]);

  const done = result?.asked === asked;
  return {
    button: files.length > 1 && <Button small aria-pressed={on} title="Search all files of this draft" onClick={() => setOn(!on)}>All files</Button>,
    list: looking && (
      <div className="find-files" role="group" aria-label="Found in all files">
        <p className="section-meta" role="status">
          {!done ? 'Searching…' : !result.lines.length ? 'Not in any file.' : result.more ? `The first ${MOST} lines` : `${result.lines.length} ${result.lines.length === 1 ? 'line' : 'lines'}`}
        </p>
        {result && (
          <ul>
            {result.lines.map(({ file, line, before, match, after }) => (
              <li key={`${file}:${line}`}>
                <button type="button" onClick={() => onOpen({ file, line })}>
                  <span className="find-place mono">{file}:{line}</span>
                  <span className="find-line mono">{before}<mark>{match}</mark>{after}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    ),
  };
}
