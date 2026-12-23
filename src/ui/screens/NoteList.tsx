/** A list of notes beside the open one. */
import { useState, type ReactNode } from 'react';
import type { NoteId } from '../../shared/types';
import { Button, Empty, List, onPhone, Screen, useApp, type ScreenName } from '../parts';

export function NoteList<T extends { id: NoteId; title: string }>({
  screen,
  title,
  addLabel,
  onAdd,
  empty,
  items,
  meta,
  children,
}: {
  screen: ScreenName;
  title: string;
  addLabel: string;
  onAdd: () => void;
  empty: string;
  items: T[] | undefined;
  meta: (item: T) => string;
  children: (item: T) => ReactNode;
}) {
  const { route, go } = useApp();
  // Without a choice, the first one; and it stays, even if the order changes.
  const [first, setFirst] = useState<NoteId>();
  if (!route.id && !items?.some((i) => i.id === first) && items?.[0]) setFirst(items[0].id);
  // A phone shows the list or a note, never both.
  const id = route.id ?? (onPhone ? undefined : first);
  const open = items?.find((i) => i.id === id);

  return (
    <Screen
      title={title}
      bare
      actions={
        <>
          {onPhone && route.id && (
            <Button icon="back" onClick={() => go({ screen })}>
              {title}
            </Button>
          )}
          <Button variant="primary" icon="plus" onClick={onAdd}>
            {addLabel}
          </Button>
        </>
      }
    >
      <div className="split-editor" data-show={route.id || !items?.length ? 'note' : 'list'}>
        <nav className="note-list-pane" aria-label={title}>
          <List>
            {items?.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  data-row
                  className={item.id === id ? 'note-list-item is-active' : 'note-list-item'}
                  aria-current={item.id === id ? 'true' : undefined}
                  onClick={() => go({ screen, id: item.id })}
                >
                  <span className="note-list-title">{item.title}</span>
                  <span className="note-list-meta num">{meta(item)}</span>
                </button>
              </li>
            ))}
          </List>
        </nav>
        <div className="editor-pane">
          <div className="editor-inner">
            {open ? children(open) : items && <Empty>{!items.length ? empty : route.id ? 'That note is no longer there.' : 'Choose one from the list.'}</Empty>}
          </div>
        </div>
      </div>
    </Screen>
  );
}
