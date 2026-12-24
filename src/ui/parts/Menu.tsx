/** The one menu: under its button, or at the mouse. */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { KindIcon, type IconName } from './bits';

export type MenuItem =
  /** `checked` makes it one of a set of choices. */
  | { label: string; run: () => void; danger?: boolean; checked?: boolean; icon?: IconName }
  /** A line between parts, with an optional small heading. */
  | { line: string };

interface At {
  x: number;
  y: number;
  /** Where the focus goes back to. */
  from: HTMLElement;
  /** `x` is the right edge of the menu, not its left. */
  end?: boolean;
}

/** Arrow up and down (round), Home and End between `items`. */
export function menuKeys(event: { key: string; target: EventTarget | null; preventDefault: () => void }, items: HTMLElement[]): void {
  const now = items.indexOf(event.target as HTMLElement);
  const to = { ArrowDown: now + 1, ArrowUp: now < 0 ? -1 : now - 1, Home: 0, End: -1 }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  items[(to + items.length) % items.length]?.focus();
}

/**
 * `popover="manual"`: an automatic popover opened by a right click closes again when the button
 * comes up, so outside presses and Escape are handled here.
 */
function Menu({ label, kind, items, at, onClose }: { label: string; kind?: IconName; items: MenuItem[]; at: At; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const buttons = () => [...ref.current!.querySelectorAll('button')];
  const close = () => {
    at.from.focus({ preventScroll: true });
    onClose();
  };

  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.showPopover();
    // Inside the window, whatever was pressed.
    const { offsetWidth: width, offsetHeight: height } = menu;
    menu.style.left = `${Math.max(4, Math.min(at.end ? at.x - width : at.x, window.innerWidth - width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(at.y, window.innerHeight - height - 4))}px`;
    buttons()[0]?.focus({ preventScroll: true });
  }, [at]);

  useEffect(() => {
    const outside = (event: Event) => {
      const to = event.target as Node;
      // Its own button closes it by itself.
      if (!ref.current?.contains(to) && !(at.end && at.from.contains(to))) onClose();
    };
    // The phone's Back button hides it without telling React.
    const hidden = (event: Event) => (event as ToggleEvent).newState === 'closed' && onClose();
    const menu = ref.current!;
    menu.addEventListener('toggle', hidden);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('wheel', outside, true);
    window.addEventListener('resize', onClose);
    return () => {
      menu.removeEventListener('toggle', hidden);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('wheel', outside, true);
      window.removeEventListener('resize', onClose);
    };
  }, [at, onClose]);

  return createPortal(
    // Keys and clicks stay here: the row around the menu (in React's tree) must not hear them.
    <div
      ref={ref}
      popover="manual"
      role="menu"
      tabIndex={-1}
      aria-label={label}
      className="menu-popover"
      data-kind={kind}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          close();
        } else menuKeys(event, buttons());
      }}
    >
      {items.map((item, i) =>
        'line' in item ? (
          <div key={i} role="separator" className="menu-line">
            {item.line}
          </div>
        ) : (
          <button
            key={item.label}
            type="button"
            tabIndex={-1}
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            // A screen reader hears what a choice is a choice of.
            aria-description={item.checked === undefined ? undefined : items.slice(0, i).flatMap((x) => ('line' in x && x.line ? [x.line] : [])).at(-1)}
            className={item.danger ? 'menu-item is-danger' : 'menu-item'}
            onClick={() => {
              // First back to where we were, so that a dialog opened by this returns there too.
              close();
              item.run();
            }}
          >
            {item.icon && <KindIcon name={item.icon} />}
            {item.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

/**
 * A menu for a row, a button or an empty place. `onContextMenu` goes on what can be right
 * clicked, `toggle` on a button, and `menu` anywhere in the tree. `kind` gives it the hue of what it is about.
 */
export function useMenu(label: string, items: MenuItem[], kind?: IconName) {
  const [at, setAt] = useState<At | null>(null);
  const [close] = useState(() => () => setAt(null));

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    // Words being typed keep what the system offers for them.
    if (!items.length || target.closest('input:not([type=checkbox]), textarea, [contenteditable=true]')) return;
    event.preventDefault();
    event.stopPropagation();
    const area = event.currentTarget;
    // Back to what was pressed, to the row it is in, or to where the focus already was.
    const from =
      target.closest<HTMLElement>('button, input, select') ??
      (area.matches('.has-menu') ? area.querySelector<HTMLElement>('[data-row]') : (document.activeElement as HTMLElement | null)) ??
      area;
    // The menu key of a keyboard may give no place.
    const box = from.getBoundingClientRect();
    const mouse = event.clientX || event.clientY;
    setAt({ x: mouse ? event.clientX : box.left, y: mouse ? event.clientY : box.bottom, from });
  };
  const toggle = (event: MouseEvent<HTMLElement>) => {
    const from = event.currentTarget;
    const box = from.getBoundingClientRect();
    setAt((now) => (now ? null : { x: box.right, y: box.bottom + 4, from, end: true }));
  };

  return { onContextMenu, toggle, open: !!at, menu: at && <Menu label={label} kind={kind} items={items} at={at} onClose={close} /> };
}

/** The ⋯ of a row, seen on hover, focus and the open row (`.has-menu` around it). */
export function MenuButton({ name, menu }: { name: string; menu: ReturnType<typeof useMenu> }) {
  return (
    <button type="button" className="row-menu" aria-label={`Actions for ${name}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}>
      ⋯
    </button>
  );
}
