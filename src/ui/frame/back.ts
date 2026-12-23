/**
 * What Back closes before it leaves the page: an open dialog, an open menu, or whatever marks its
 * own closing button with `data-back`. True if there was something.
 */
export function goBack(): boolean {
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  const menu = document.querySelector<HTMLElement>('[popover]:popover-open');
  const close = document.querySelector<HTMLElement>('[data-back]');
  if (dialog) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  else if (menu) menu.hidePopover();
  else close?.click();
  return !!(dialog ?? menu ?? close);
}
