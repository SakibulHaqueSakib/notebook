import { useEffect, useState } from 'react';
import { APP_NAME } from '../shared/app';
import type { Desk, Overview } from '../shared/types';

/** Placeholder: proves the data gets through. The real screens replace it. */
export function App({ desk }: { desk: Desk }) {
  const [overview, setOverview] = useState<Overview | null>(null);

  useEffect(() => {
    const load = () => void desk.overview().then(setOverview);
    load();
    return desk.subscribe(load);
  }, [desk]);

  return (
    <main>
      <h1>{APP_NAME}</h1>
      <h2>Do now</h2>
      {overview === null ? (
        <p>Loading…</p>
      ) : overview.doNow.length === 0 ? (
        <p>Nothing due.</p>
      ) : (
        <ul>
          {overview.doNow.map((task) => (
            <li key={`${task.ref.noteId}:${task.ref.line}`}>
              {task.text} ({task.due})
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
