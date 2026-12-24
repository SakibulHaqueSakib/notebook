/** Zotero's collections, nested, one block per library. */
import type { KeyboardEvent } from 'react';
import type { ZoteroCollection, ZoteroRef } from '../../shared/types';
import { arrowList, Icon, report, useApp } from '../parts';

export const ALL_ZOTERO = 'zotero';
export const collectionId = (ref: ZoteroRef) => `${ref.groupId ?? 0}/${ref.key}`;

interface Props {
  collections: ZoteroCollection[];
  /** Chosen collection id, or '' for the desk list. */
  chosen: string;
  /** Opened collections and closed libraries. */
  toggled: ReadonlySet<string>;
  toggle: (id: string) => void;
  choose: (id: string) => void;
  deskCount: number;
  hasZotero?: boolean;
}

export function Tree({ collections, chosen, toggled, toggle, choose, deskCount, hasZotero = true }: Props) {
  const { shell } = useApp();
  const libraries = [...new Set(collections.map((c) => c.ref.groupId))].sort((a, b) => Number(a !== null) - Number(b !== null));

  const branch = (groupId: number | null, parentKey: string | null, depth: number) => {
    const here = collections.filter((c) => c.ref.groupId === groupId && c.parentKey === parentKey);
    return here.map((c) => {
      const id = collectionId(c.ref);
      const parent = collections.some((k) => k.ref.groupId === groupId && k.parentKey === c.ref.key);
      const open = parent && toggled.has(id);
      const onKey = (event: KeyboardEvent) => {
        if (!parent || (event.key === 'ArrowRight' && open) || (event.key === 'ArrowLeft' && !open)) return;
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          toggle(id);
        }
      };
      return (
        <li key={id}>
          <div className={chosen === id ? 'tree-item-wrap is-active' : 'tree-item-wrap'} style={{ paddingLeft: depth * 12 }}>
            {parent ? (
              // The arrow keys do the same from the name.
              <button
                type="button"
                className="tree-twist"
                tabIndex={-1}
                aria-label={`${open ? 'Close' : 'Open'} ${c.name}`}
                onClick={() => toggle(id)}
              >
                <Icon name="chevron" small />
              </button>
            ) : (
              <span className="tree-twist" />
            )}
            <button
              type="button"
              className="tree-btn"
              data-row
              title={c.name}
              aria-current={chosen === id ? 'page' : undefined}
              aria-expanded={parent ? open : undefined}
              onClick={() => choose(id)}
              onKeyDown={onKey}
            >
              <Icon name="folder" small />
              <span className="tree-name">{c.name}</span>
              <span className="tree-count">{c.count}</span>
            </button>
            <button
              type="button"
              className="tree-zotero-btn"
              aria-label={`Open ${c.name} in Zotero`}
              title="Open in Zotero"
              onClick={() => void shell.openLink(c.link).then(report)}
            >
              <Icon name="external" small />
            </button>
          </div>
          {open && <ul>{branch(groupId, c.ref.key, depth + 1)}</ul>}
        </li>
      );
    });
  };

  return (
    // The arrow keys move between the buttons inside.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <nav className="collection-tree" aria-label="Collections" data-list onKeyDown={arrowList}>
      <div>
        <div className="tree-section-label">On your desk</div>
        <div className={chosen ? 'tree-item-wrap' : 'tree-item-wrap is-active'}>
          <button type="button" className="tree-btn" data-row aria-current={chosen ? undefined : 'page'} onClick={() => choose('')}>
            <Icon name="papers" small />
            <span className="tree-name">My papers</span>
            <span className="tree-count">{deskCount}</span>
          </button>
        </div>
      </div>
      {hasZotero && (
        <div>
          <div className="tree-section-label">Zotero</div>
          <div className={chosen === ALL_ZOTERO ? 'tree-item-wrap is-active' : 'tree-item-wrap'}>
            <button type="button" className="tree-btn" data-row aria-current={chosen === ALL_ZOTERO ? 'page' : undefined} onClick={() => choose(ALL_ZOTERO)}>
              <Icon name="folder" small />
              <span className="tree-name">All of Zotero</span>
            </button>
          </div>
        </div>
      )}
      {libraries.map((groupId) => {
        const name = collections.find((c) => c.ref.groupId === groupId)!.libraryName;
        const id = `library:${groupId ?? 0}`;
        return (
          <details
            key={id}
            open={!toggled.has(id)}
            onToggle={(event) => {
              if (event.currentTarget.open === toggled.has(id)) toggle(id);
            }}
          >
            <summary className="tree-section-label">{name}</summary>
            <ul>{branch(groupId, null, 0)}</ul>
          </details>
        );
      })}
    </nav>
  );
}
