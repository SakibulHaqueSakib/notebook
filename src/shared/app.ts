/** Name and ids. Working name: change it here (and in package.json, electron-builder.yml). */
export const APP_NAME = 'Thesis Desk';
export const APP_ID = 'app.thesisdesk';
export const CLI_NAME = 'thesis-desk';

/** Version written to `desk.json`. */
export const DESK_VERSION = 1;

/** Fixed note id of `Tasks.md` (loose tasks), which has no properties of its own. */
export const LOOSE_TASKS_ID = 'tasks';

/** Versions sent to screens also identify the desk that supplied them. */
export function deskIdForVersion(version: string): string | null {
  return /^desk:([a-zA-Z0-9_-]+):/.exec(version)?.[1] ?? null;
}
