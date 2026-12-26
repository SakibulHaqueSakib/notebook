/** The user's own papers and reports: a list by status, and a page for each. */
import type { Desk, DraftNote } from '../../shared/types';
import { Button, DueLabel, ErrorLine, List, Loading, MenuButton, onPhone, plural, report, Screen, SectionHead, StageGlyph, Tag, TwinMark, useApp, useData, WorkTags } from '../parts';
import { choices, useNewArea, useRowMenu } from '../screens/actions';
import { DraftPageView } from './DraftPage';
import './drafts.css';
import { KINDS, STATUSES } from './words';

const load = (desk: Desk) => desk.listDrafts();
const kindLabel = (kind: DraftNote['kind']) => KINDS.find(([k]) => k === kind)![1];

function Row({ draft }: { draft: DraftNote }) {
  const { desk, shell, go } = useApp();
  const { menu, dialog } = useRowMenu('draft', draft, {
    extra: [
      ...(onPhone || draft.pdfOnly ? [] : [{ label: 'Open folder', run: () => void shell.openDraftFolder(draft.id).then(report) }]),
      ...choices('Status', STATUSES, draft.status, (status) => void desk.updateDraft(draft.id, { status, version: draft.version }).then(report)),
    ],
  });
  return (
    <li className="has-menu has-menu--corner" onContextMenu={menu.onContextMenu}>
      <button type="button" data-row className="draft-row" onClick={() => go({ screen: 'drafts', id: draft.id })}>
        <span className="draft-row-main">
          <span className="draft-row-title">{draft.title}</span>
          {draft.venue && <span className="draft-row-venue">{draft.venue}</span>}
          <TwinMark of={draft} />
        </span>
        <span className="draft-row-meta num">
          <Tag>{kindLabel(draft.kind)}</Tag>
          {draft.pdfOnly && <Tag>PDF only</Tag>}
          {draft.openEdits > 0 && <span className="section-meta">{plural(draft.openEdits, 'open edit')}</span>}
          <DueLabel due={draft.due} />
        </span>
      </button>
      <WorkTags id={draft.id} also={draft.work} />
      <MenuButton name={draft.title} menu={menu} />
      {menu.menu}
      {dialog}
    </li>
  );
}

function DraftList() {
  const { desk, go } = useApp();
  const { data, failed } = useData(load);
  const area = useNewArea('draft');
  const add = () =>
    void desk.addDraft({ title: 'Untitled draft' }).then((result) => {
      if (report(result)) go({ screen: 'drafts', id: result.value.id });
    });

  return (
    <Screen
      title="Drafts"
      subtitle={data && data.length > 0 ? plural(data.length, 'draft') : undefined}
      actions={
        data?.length !== 0 && (
          <Button variant="primary" icon="plus" iconOnly onClick={add}>
            New draft
          </Button>
        )
      }
    >
      <div className="list-area drafts-grid" onContextMenu={area.onContextMenu}>
        {!data && (failed ? <ErrorLine>The drafts could not be read.</ErrorLine> : <Loading />)}
        {data?.length === 0 && (
          <div className="empty-state">
            <h2 className="empty-title">No drafts yet</h2>
            <p className="empty-desc">Keep your own papers, reports, thesis chapters and slides alongside their LaTeX files and PDF.</p>
            <div className="empty-actions">
              <Button variant="primary" icon="plus" onClick={add}>
                New draft
              </Button>
            </div>
          </div>
        )}
        {STATUSES.map(([status, label]) => {
          const drafts = data?.filter((d) => d.status === status);
          if (!drafts?.length) return null;
          return (
            <section key={status} className="sheet" data-kind={status === 'done' ? 'none' : 'drafts'} aria-label={label}>
              <SectionHead title={label} mark={<StageGlyph stage={status} />} count={drafts.length} />
              <List>
                {drafts.map((draft) => (
                  <Row key={draft.id} draft={draft} />
                ))}
              </List>
            </section>
          );
        })}
        {area.menu}
      </div>
    </Screen>
  );
}

export default function Drafts() {
  const { route } = useApp();
  return route.id ? <DraftPageView key={route.id} id={route.id} /> : <DraftList />;
}