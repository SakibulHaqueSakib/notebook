import type { Desk, Meeting } from '../../shared/types';
import { DateInput, Field, noteDraft, report, shortDate, today, useApp, useData, WorkTags } from '../parts';
import { NoteList } from './NoteList';
import { NoteEditor, NoteMenu, NoteTasks } from './NoteParts';

const load = (desk: Desk) => desk.listMeetings();

export function Meetings() {
  const { desk, go } = useApp();
  const { data, failed } = useData(load);

  const add = () =>
    void desk.addMeeting({ title: `Meeting ${shortDate(today())}` }).then((result) => {
      if (report(result)) go({ screen: 'meetings', id: result.value.id });
    });

  const setDate = (meeting: Meeting, date: string) => {
    if (date) void desk.updateMeeting(meeting.id, { date, version: meeting.version }).then(report);
  };

  return (
    <NoteList
      screen="meetings"
      title="Meetings"
      addLabel="New meeting"
      onAdd={add}
      empty="No meetings yet."
      items={data}
      failed={failed}
      meta={(m) => [shortDate(m.date), m.with.join(', ')].filter(Boolean).join(' · ')}
    >
      {(meeting) => (
        <div key={meeting.id}>
          <div className="title-row">
            <Field
              {...noteDraft(desk, 'meeting', meeting.id, meeting.title, 'title')}
              label="Title"
              value={meeting.title}
              className="editor-title-input"
            />
            <NoteMenu kind="meeting" note={meeting} />
          </div>
          <WorkTags id={meeting.id} />
          <div className="props-strip">
            <div className="prop-field">
              <span className="prop-label">Date</span>
              <DateInput value={meeting.date} label="Date" onCommit={(date) => setDate(meeting, date)} />
            </div>
            <div className="prop-field">
              <span className="prop-label">With (commas between names)</span>
              <Field
                {...noteDraft(desk, 'meeting', meeting.id, meeting.title, 'with')}
                label="With"
                value={meeting.with.join(', ')}
                className="input"
              />
            </div>
          </div>
          <NoteEditor kind="meeting" note={meeting} />
          <NoteTasks noteId={meeting.id} />
        </div>
      )}
    </NoteList>
  );
}
