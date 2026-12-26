/** A list of notes beside the open one. */
import { useState, type ReactNode } from 'react';
import type { NoteId, Twin } from '../../shared/types';
import { Button, Empty, ErrorLine, List, Loading, MenuButton, onPhone, plural, Screen, Splitter, TwinMark, useApp, usePane, WorkTags } from '../parts';
import { useNewArea, useRowMenu } from './actions';

const KIND = { thoughts: 'thought', meetings: 'meeting' } as const;

function Row({ screen, item, open, meta }: { screen: keyof typeof KIND; item: { id: NoteId; title: string; twin?: Twin['twin']; repeat?: string | null }; open: boolean; meta: string }) {
  const { go } = useApp();
  const { menu, dialog } = useRowMenu(KIND[screen], item, { open });
  return (
    <li className="has-menu has-menu--corner" onContextMenu={menu.onContextMenu}>
      <button
        type="button"
        data-row
        className={open ? 'note-list-item is-active' : 'note-list-item'}
        aria-current={open ? 'true' : undefined}
        onClick={() => go({ screen, id: item.id })}
      >
        <span className="note-list-title">{item.title}</span>
        <span className="note-list-meta num">{meta}</span>
        <TwinMark of={item} />
      </button>
      <WorkTags id={item.id} />
      <MenuButton name={item.title} menu={menu} />
      {menu.menu}
      {dialog}
    </li>
  );
}

export function NoteList<T extends Twin & { id: NoteId; title: string }>({
  screen,
  title,
  addLabel,
  onAdd,
  empty,
  items,
  failed,
  meta,
  children,
}: {
  screen: keyof typeof KIND;
  title: string;
  addLabel: string;
  onAdd: () => void;
  empty: string;
  items: T[] | undefined;
  failed: boolean;
  meta: (item: T) => string;
  children: (item: T) => ReactNode;
}) {
  const { route, go, back } = useApp();
  const listPane = usePane(`${screen}:list`, { mode: 'px', defaultSize: 276, min: 180, max: 460, otherMin: 360 });
  // Without a choice, the first one; and it stays, even if the order changes.
  const [first, setFirst] = useState<NoteId>();
  if (!route.id && !items?.some((i) => i.id === first) && items?.[0]) setFirst(items[0].id);
  // A phone shows the list or a note, never both.
  const id = route.id ?? (onPhone ? undefined : first);
  const open = items?.find((i) => i.id === id);
  const area = useNewArea(KIND[screen]);

  return (
    <Screen
      title={title}
      subtitle={!!items?.length && plural(items.length, title.toLowerCase().slice(0, -1))}
      bare
      back={
        route.fromGraph ? (
          <Button variant="ghost" icon="back" onClick={back}>
            Back to graph
          </Button>
        ) : (
          onPhone && route.id && (
            <Button variant="ghost" icon="back" onClick={() => go({ screen })}>
              {title}
            </Button>
          )
        )
      }
      actions={
        <Button variant="primary" icon="plus" iconOnly onClick={onAdd}>
          {addLabel}
        </Button>
      }
    >
      <div className="split-editor" data-show={route.id || !items?.length ? 'note' : 'list'} style={listPane.varStyle('--list-pane-width')}>
        <nav className="note-list-pane" aria-label={title} onContextMenu={area.onContextMenu}>
          <List>
            {items?.map((item) => (
              <Row key={item.id} screen={screen} item={item} open={item.id === id} meta={meta(item)} />
            ))}
          </List>
          {area.menu}
        </nav>
        <Splitter pane={listPane} orientation="vertical" label={`Resize ${title.toLowerCase()} list`} />
        <div className="editor-pane">
          <div className="editor-inner">
            {!items && (failed ? <ErrorLine>The notes could not be read.</ErrorLine> : <Loading />)}
            {open ? children(open) : items && <Empty>{!items.length ? empty : route.id ? 'That note is no longer there.' : 'Choose one from the list.'}</Empty>}
          </div>
        </div>
      </div>
    </Screen>
  );
}
