/** Name and ids. To rename, see README. */
export const APP_NAME = 'Notebook';
export const APP_ID = 'app.notebook';
export const CLI_NAME = 'notebook';

/** Version written to `desk.json`. */
export const DESK_VERSION = 1;

/** Fixed note id of `Tasks.md` (loose tasks), which has no properties of its own. */
export const LOOSE_TASKS_ID = 'tasks';

/** Versions sent to screens also identify the desk that supplied them. */
export function deskIdForVersion(version: string): string | null {
  return /^desk:([a-zA-Z0-9_-]+):/.exec(version)?.[1] ?? null;
}
