/** Beside the canvas, for every graph: the same links as a list, and what was picked in words. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { GraphNode } from '../../core/graph';
import { Button } from '../parts';

/** Words for a kind of link, and what is at the other end. */
export type LinkGroup<T> = readonly [string, readonly T[]];

/** Every link of the graph in words, for the keyboard and screen readers. */
export function GraphList({ sections }: { sections: { label: string; title: string; rows: [id: string, ReactNode][] }[] }) {
  return (
    // Reachable by keyboard, so it can be scrolled.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="graph-list" tabIndex={0}>
      {sections.map(({ label, title, rows }) => (
        <section key={title} aria-label={label}>
          <h2 className="section-label">{title}</h2>
          <ul className="rows">
            {rows.map(([id, row]) => (
              <li key={id} className="graph-row">
                {row}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** One dot in the list: its name, a mark at the far end, and its links. */
export function GraphRow<T extends { id: string; label: string }>({ node, mark, groups, open }: { node: T; mark?: ReactNode; groups: readonly LinkGroup<T>[]; open: (node: T) => void }) {
  return (
    <>
      <div className="graph-row-head">
        <button type="button" className="graph-row-title" data-dot={node.id} onClick={() => open(node)}>
          {node.label}
        </button>
        {mark}
      </div>
      {groups.map(
        ([label, nodes]) =>
          nodes.length > 0 && (
            <div key={label} className="graph-links">
              <span>{label}:</span>
              {nodes.map((n) => (
                <button key={n.id} type="button" className="link" onClick={() => open(n)}>
                  {n.label}
                </button>
              ))}
            </div>
          ),
      )}
    </>
  );
}

/** What was picked, in words: a finger has no hover, and a name on the canvas may be cut or left out. */
export function Picked<T extends Pick<GraphNode, 'id' | 'label'>>({
  node,
  about,
  actions,
  groups,
  pick,
  close,
  takesFocus,
  className = '',
}: {
  node: T;
  /** What it is, under its name. */
  about?: ReactNode;
  actions: ReactNode;
  groups: readonly LinkGroup<T>[];
  pick: (node: T) => void;
  close: () => void;
  /** The keyboard goes on here when something is picked. */
  takesFocus?: boolean;
  className?: string;
}) {
  const name = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (takesFocus) name.current?.focus({ preventScroll: true });
  }, [takesFocus, node.id]);
  return (
    <section className={`graph-picked ${className}`} aria-label="Picked">
      <div className="graph-row-head">
        <h2 ref={name} tabIndex={-1} className="graph-picked-name">
          {node.label}
        </h2>
        {actions}
        <Button small variant="ghost" data-back aria-label="Close" onClick={close}>
          ×
        </Button>
      </div>
      {about}
      {groups.map(
        ([label, nodes]) =>
          nodes.length > 0 && (
            <div key={label}>
              {label && <h3 className="graph-picked-label">{label}</h3>}
              <div className="graph-picked-links">
                {nodes.map((n) => (
                  <Button key={n.id} small title={n.label} onClick={() => pick(n)}>
                    {n.label}
                  </Button>
                ))}
              </div>
            </div>
          ),
      )}
    </section>
  );
}
