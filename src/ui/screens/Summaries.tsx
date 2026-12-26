/** What AI agents summed up, one list for all papers. Read only: a new summary is asked for on the paper. */
import type { Desk } from '../../shared/types';
import { Button, Empty, ErrorLine, List, Loading, onPhone, plural, Screen, shortDate, Splitter, TwinMark, useApp, useData, usePane } from '../parts';
import { NoteText } from '../parts/NoteText';

const load = (desk: Desk) => desk.listSummaries();
const OF = { notes: 'My notes', fullText: 'Full paper' } as const;

export function Summaries() {
  const { route, go } = useApp();
  const { data: items, failed } = useData(load);
  const listPane = usePane('summaries:list', { mode: 'px', defaultSize: 276, min: 180, max: 460, otherMin: 360 });
  // A phone shows the list or a summary, never both.
  const id = route.id ?? (onPhone ? undefined : items?.[0]?.id);
  const open = items?.find((i) => i.id === id);
  return (
    <Screen
      title="Summaries"
      subtitle={!!items?.length && plural(items.length, 'summary', 'summaries')}
      bare
      back={
        onPhone && route.id && (
          <Button variant="ghost" icon="back" onClick={() => go({ screen: 'summaries' })}>
            Summaries
          </Button>
        )
      }
      actions={open && <Button onClick={() => go({ screen: 'papers', paper: { id: open.paperId } })}>Open paper</Button>}
    >
      <div className="split-editor" data-show={route.id || !items?.length ? 'note' : 'list'} style={listPane.varStyle('--list-pane-width')}>
        <nav className="note-list-pane" aria-label="Summaries">
          <List>
            {items?.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  data-row
                  className={item.id === id ? 'note-list-item is-active' : 'note-list-item'}
                  aria-current={item.id === id ? 'true' : undefined}
                  onClick={() => go({ screen: 'summaries', id: item.id })}
                >
                  <span className="note-list-title">{item.title}</span>
                  <span className="note-list-meta num">
                    {OF[item.of]} · {shortDate(item.at.slice(0, 10))}
                  </span>
                  <TwinMark of={item} />
                </button>
              </li>
            ))}
          </List>
        </nav>
        <Splitter pane={listPane} orientation="vertical" label="Resize summaries list" />
        <div className="editor-pane">
          <div className="editor-inner">
            {!items && (failed ? <ErrorLine>The summaries could not be read.</ErrorLine> : <Loading />)}
            {open ? (
              <article aria-label="Summary" className="note-layout">
                <div className="note-head">
                  <h2 className="paper-title-serif">{open.title}</h2>
                </div>
                <div className="note-body">
                  <div className="summary-body">
                    <NoteText key={open.id} text={open.text} />
                  </div>
                </div>
                <aside className="note-extra" aria-label="Summary details">
                  <dl className="summary-details">
                    <div>
                      <dt>Kind</dt>
                      <dd>{OF[open.of]}</dd>
                    </div>
                    <div>
                      <dt>Written</dt>
                      <dd>By AI, {shortDate(open.at.slice(0, 10))}</dd>
                    </div>
                  </dl>
                </aside>
              </article>
            ) : (
              items && <Empty>{!items.length ? 'No summaries yet. Tick a box under For AI on a paper, then ask your AI agent.' : route.id ? 'That summary is no longer there.' : 'Choose one from the list.'}</Empty>
            )}
          </div>
        </div>
      </div>
    </Screen>
  );
}
