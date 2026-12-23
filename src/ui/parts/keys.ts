import type { KeyboardEvent } from 'react';

/** Move to the row before or after the focused one. Rows are marked `data-row`. */
export function focusRow(from: HTMLElement, step: 1 | -1): boolean {
  const list = from.closest('[data-list]');
  if (!list) return false;
  const rows = [...list.querySelectorAll<HTMLElement>('[data-row]')];
  const next = rows[rows.indexOf(from) + step];
  next?.focus();
  return !!next;
}

/** `onKeyDown` for a `data-list` container: arrow up and down between its rows. */
export function arrowList(event: KeyboardEvent): void {
  const target = event.target as HTMLElement;
  if (!target.hasAttribute('data-row') || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
  event.preventDefault();
  focusRow(target, event.key === 'ArrowDown' ? 1 : -1);
}
