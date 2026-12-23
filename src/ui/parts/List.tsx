import type { ReactNode } from 'react';
import { arrowList } from './keys';

/** A list whose rows (`data-row`) are also reached with the up and down arrows. */
export function List({ className = 'rows', children }: { className?: string; children: ReactNode }) {
  return (
    // The keys only move the focus between the controls inside.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <ul className={className} data-list onKeyDown={arrowList}>
      {children}
    </ul>
  );
}
