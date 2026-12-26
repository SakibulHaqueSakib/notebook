import type { Desk } from '../../shared/types';
import { Field, noteDraft, shortDate, useApp, useData, WorkTags } from '../parts';
import { NoteList } from './NoteList';
import { NoteEditor, NoteMenu, NoteTasks } from './NoteParts';

const load = (desk: Desk) => desk.listThoughts();

export function Thoughts() {
  const { desk, quickAdd } = useApp();
  const { data, failed } = useData(load);
  return (
    <NoteList
      screen="thoughts"
      title="Thoughts"
      addLabel="New thought"
      onAdd={() => quickAdd('thought')}
      empty="No thoughts yet."
      items={data}
      failed={failed}
      meta={(t) => shortDate(t.date)}
    >
      {(thought) => (
        <div key={thought.id} className="note-layout">
          <div className="note-head">
            <div className="title-row">
              <Field
                {...noteDraft(desk, 'thought', thought.id, thought.title, 'title')}
                label="Title"
                value={thought.title}
                className="editor-title-input"
              />
              <NoteMenu kind="thought" note={thought} />
            </div>
            <WorkTags id={thought.id} />
          </div>
          <div className="note-body">
            <NoteEditor kind="thought" note={thought} />
          </div>
          <div className="note-extra">
            <NoteTasks noteId={thought.id} />
          </div>
        </div>
      )}
    </NoteList>
  );
}
