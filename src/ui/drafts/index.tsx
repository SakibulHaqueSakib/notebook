/** The user's own papers and reports: a list by status, and a page for each. */
import type { Desk, DraftNote } from '../../shared/types';
import { Button, Empty, List, plural, report, Screen, shortDate, useApp, useData } from '../parts';
import { DraftPageView } from './DraftPage';
import './drafts.css';
import { KINDS, STATUSES } from './words';

const load = (desk: Desk) => desk.listDrafts();

const about = (d: DraftNote) =>
  [KINDS.find(([k]) => k === d.kind)![1], d.venue, d.due && `due ${shortDate(d.due)}`, d.openEdits && plural(d.openEdits, 'open edit')]
    .filter(Boolean)
    .join(' · ');

function DraftList() {
  const { desk, go } = useApp();
  const { data } = useData(load);
  const add = () =>
    void desk.addDraft({ title: 'Untitled draft' }).then((result) => {
      if (report(result)) go({ screen: 'drafts', id: result.value.id });
    });

  return (
    <Screen
      title="Drafts"
      subtitle={data && plural(data.length, 'draft')}
      actions={
        <Button variant="primary" icon="plus" onClick={add}>
          New draft
        </Button>
      }
    >
      {data?.length === 0 && <Empty>No drafts yet. Add the paper or report you are writing.</Empty>}
      {STATUSES.map(([status, label]) => {
        const drafts = data?.filter((d) => d.status === status);
        if (!drafts?.length) return null;
        return (
          <section key={status} className="task-group" aria-label={label}>
            <div className="task-group-head">
              <h2 className="task-group-title">{label}</h2>
              <span className="section-meta">{drafts.length}</span>
            </div>
            <List>
              {drafts.map((draft) => (
                <li key={draft.id}>
                  <button type="button" data-row className="draft-row" onClick={() => go({ screen: 'drafts', id: draft.id })}>
                    <span className="draft-row-title">{draft.title}</span>
                    <span className="section-meta num">{about(draft)}</span>
                  </button>
                </li>
              ))}
            </List>
          </section>
        );
      })}
    </Screen>
  );
}

export default function Drafts() {
  const { route } = useApp();
  return route.id ? <DraftPageView key={route.id} id={route.id} /> : <DraftList />;
}
