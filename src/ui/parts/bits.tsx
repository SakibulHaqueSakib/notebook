/** Small shared pieces: icon, button, tag, status mark, segmented control, screen frame. */
import { useCallback, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import type { DraftStatus, PaperStatus, Twin, WorkStatus } from '../../shared/types';
import { useApp } from './context';
import { dismiss, MOD, useNotice, useNoticeAction } from './data';
import { onPhone } from './phone';

const ICONS = {
  desk: 'M3 2.5h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM6 2.5v11M8.5 6h3.5M8.5 8.5h2.5',
  today: 'M3.8 3h8.4a1.6 1.6 0 0 1 1.6 1.6v7.6a1.6 1.6 0 0 1-1.6 1.6H3.8a1.6 1.6 0 0 1-1.6-1.6V4.6A1.6 1.6 0 0 1 3.8 3ZM5 1.8v2.4M11 1.8v2.4M2.2 6.4h11.6',
  tasks: 'M2.5 4.2 4 5.7l2.5-2.7M2.5 10.7 4 12.2l2.5-2.7M8.5 4.5h5M8.5 11h5',
  papers: 'M3 2.5h7.2L13 5.3v8.2H3V2.5ZM10 2.5v3h3M5.5 8.5h5M5.5 11h3.5',
  work: 'M2 2.5h3.3v11H2zM6.4 2.5h3.3V10H6.4zM10.8 2.5H14v9.2h-3.2z',
  meetings: 'M8.2 5.5a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0ZM2.2 13a3.8 3.8 0 0 1 7.6 0M12.9 6.2a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 0 1 3.4 0ZM11 10a3 3 0 0 1 2.8 3',
  thoughts: 'M3 3h10v7.5H7.2L4 13v-2.5H3V3Z',
  drafts: 'M11 2.2 13.8 5 6 12.8l-3.6.8.8-3.6L11 2.2ZM9.4 3.8l2.8 2.8M9 13.8h5',
  ailog: 'M8 2.2v11.6M2.2 8h11.6M4 4l8 8M12 4l-8 8',
  summaries: 'M3 2.5h10v11H3zM5.5 5.5h5M5.5 8h5M5.5 10.5h2.5',
  settings: 'M10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0ZM8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1',
  search: 'M11.7 7.2a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM10.7 10.7l3 3',
  plus: 'M8 3v10M3 8h10',
  calendar: 'M3 3.5h10v10H3zM3 6.5h10M5.5 2v3M10.5 2v3',
  bell: 'M8 2a4 4 0 0 0-4 4v3l-1.5 2h11L12 9V6a4 4 0 0 0-4-4ZM6.5 13a1.5 1.5 0 0 0 3 0',
  external: 'M9.5 2.5h4v4M13.3 2.7 7.5 8.5M12 9.5v4H2.5V4h4',
  folder: 'M2 4.2h4.2l1.4 1.5H14v7.5H2V4.2Z',
  chevron: 'm5.5 6.2 2.5 2.8 2.5-2.8',
  back: 'M9.8 3.5 5.2 8l4.6 4.5',
  refresh: 'M13 8a5 5 0 1 1-1.3-3.4M13 2.5v2.8h-2.8',
  undo: 'M5.5 3 2.5 6l3 3M2.8 6h6.4a3.6 3.6 0 0 1 0 7.2H6',
  redo: 'm10.5 3 3 3-3 3M13.2 6H6.8a3.6 3.6 0 0 0 0 7.2H10',
  lock: 'M3.5 7h9v6.5h-9zM5.5 7V5a2.5 2.5 0 0 1 5 0v2',
  more: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11',
  link: 'M12.8 7.4 8 12.2a3 3 0 0 1-4.2-4.2l5.3-5.3a2 2 0 0 1 2.8 2.8l-5.2 5.2a1 1 0 0 1-1.4-1.4L10 4.6',
  alert: 'M8 2.2 14 13H2L8 2.2ZM8 6.4v3.1M8 11.4h.01',
  sidebar: 'M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM6 3v10',
  expand: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  shrink: 'M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5',
  close: 'M4 4l8 8M12 4l-8 8',
  list: 'M3 4h.01M6 4h7.5M3 8h.01M6 8h7.5M3 12h.01M6 12h7.5',
  graph: 'M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0ZM4.4 3.6a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0ZM13.8 4.2a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0ZM4.6 12.6a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0ZM13.6 12a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0ZM6.7 6.8 4.1 4.4M9.4 6.9 11.8 4.9M6.7 9.3 4.3 11.8M9.3 9.2 11.7 11.3',
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, small }: { name: IconName; small?: boolean }) {
  return (
    <svg className={small ? 'icon icon-sm' : 'icon'} viewBox="0 0 16 16" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: 'primary' | 'ghost' | 'danger';
  small?: boolean;
  icon?: IconName;
  /** Show only the icon; children supply the accessible name and tooltip. Defaults to true for `icon="back"`. */
  iconOnly?: boolean;
};

export function Button({ variant, small, icon, iconOnly, className, children, title, 'aria-label': ariaLabel, ...rest }: ButtonProps) {
  const only = iconOnly ?? icon === 'back';
  const text = typeof children === 'string' ? children : undefined;
  const classes = ['btn', variant && `btn-${variant}`, small && 'btn-sm', icon === 'back' && 'btn-back', only && 'btn-icon', className].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={classes}
      aria-label={ariaLabel ?? (only ? text : undefined)}
      title={title ?? (only ? text : undefined)}
      {...rest}
    >
      {icon && <Icon name={icon} small={!only || small} />}
      {!only && children}
    </button>
  );
}

/** A short label. `hash` is a tag the user can give and take: #methods. */
export function Tag({ children, accent, hash }: { children: ReactNode; accent?: boolean; hash?: boolean }) {
  return <span className={['tag', accent && 'tag-accent', hash && 'tag-hash'].filter(Boolean).join(' ')}>{children}</span>;
}

export const STATUS_LABEL: Record<PaperStatus, string> = { planned: 'Planned', reading: 'Reading', read: 'Read' };

/** What a thing is, by its screen's icon. The hue comes with it (`data-kind`, tokens.css); other icons take the hue around them. */
export function KindIcon({ name }: { name: IconName }) {
  return (
    <span className="kind-icon" data-kind={name}>
      <Icon name={name} />
    </span>
  );
}

const TICK = 'M4.6 7.1 6.3 8.8 9.6 5.3';
/** A stage as a shape: circles for papers, squares for work, a page that fills for drafts. Always beside its word. */
export function StageGlyph({ stage }: { stage: PaperStatus | WorkStatus | DraftStatus }) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 };
  return (
    <svg className="status-glyph" data-stage={stage} viewBox="0 0 14 14" aria-hidden="true">
      {stage === 'planned' && <circle cx="7" cy="7" r="5" {...line} strokeDasharray="2.4 1.8" />}
      {stage === 'reading' && (
        <>
          <circle cx="7" cy="7" r="5" {...line} />
          <path d="M7 2a5 5 0 0 0 0 10V2Z" fill="currentColor" />
        </>
      )}
      {stage === 'read' && <circle cx="7" cy="7" r="5.5" fill="currentColor" />}
      {stage === 'later' && <rect x="2" y="2" width="10" height="10" rx="2" {...line} strokeDasharray="2.6 2.1" />}
      {(stage === 'next' || stage === 'now') && <rect x="2" y="2" width="10" height="10" rx="2" {...line} />}
      {stage === 'now' && <rect x="4.5" y="4.5" width="5" height="5" rx="0.5" fill="currentColor" />}
      {stage === 'done' && <rect x="1.5" y="1.5" width="11" height="11" rx="2.5" fill="currentColor" />}
      {(stage === 'read' || stage === 'done') && <path d={TICK} fill="none" stroke="var(--bg-surface)" strokeWidth="1.6" />}
      {(stage === 'writing' || stage === 'review' || stage === 'submitted') && (
        <>
          <path d={{ writing: 'M3 9h8v3.5H3z', review: 'M3 5.5h8v7H3z', submitted: 'M3 1.5h8v11H3z' }[stage]} fill="currentColor" />
          <rect x="3" y="1.5" width="8" height="11" rx="1" {...line} />
        </>
      )}
    </svg>
  );
}

/** Paper status: always a shape and a word, never colour alone. */
export function StatusMark({ status }: { status: PaperStatus | null }) {
  if (!status) return <span className="section-meta">No status</span>;
  return (
    <span className={`status-pill status-pill--${status}`}>
      <StageGlyph stage={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}

/** One of a few. `tabs` change what the page shows, `filters` make a list shorter; without `as` it sets something. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  as,
  iconOnly,
}: {
  label: string;
  /** Value, words, and an optional icon before them. */
  options: readonly (readonly [T, string, ReactNode?])[];
  as?: 'tabs' | 'filters';
  /** Show only the icon; each option's words supply the accessible name and tooltip. */
  iconOnly?: boolean;
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div className={[as ? `segmented segmented--${as}` : 'segmented', iconOnly && 'segmented--icons'].filter(Boolean).join(' ')} role="group" aria-label={label}>
      {options.map(([key, text, icon]) => (
        <button
          key={key}
          type="button"
          className="seg-btn"
          aria-pressed={key === value}
          aria-label={iconOnly ? text : undefined}
          title={iconOnly ? text : undefined}
          onClick={() => onChange(key)}
        >
          {icon}
          {!iconOnly && text}
        </button>
      ))}
    </div>
  );
}

/** One line for "nothing here". */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty-line">{children}</p>;
}

export function Loading() {
  return <p className="empty-line" role="status">Loading…</p>;
}

/** One line for a problem that stays on screen. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p className="error-line" role="alert">
      {children}
    </p>
  );
}

/**
 * The headline of a section: icon, words, how many. `children` go to the far end. Put it first in an
 * element with class `sheet`, whose `data-kind` gives the hue.
 */
export function SectionHead({ title, icon, mark, count, children }: { title: string; icon?: IconName; mark?: ReactNode; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="section-head">
      {icon && <KindIcon name={icon} />}
      {mark && <span className="kind-icon">{mark}</span>}
      <h2 className="section-label">{title}</h2>
      {count !== undefined && count !== null && <span className="section-count num">{count}</span>}
      {children && <span className="section-meta">{children}</span>}
    </div>
  );
}

/** The headline of a group inside a section. */
export function GroupHead({ title, mark, count, children }: { title: string; mark?: ReactNode; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="group-head">
      {mark}
      <h3 className="group-label">{title}</h3>
      {count !== undefined && <span className="group-count num">{count}</span>}
      {children}
    </div>
  );
}

/** Top bar with the screen title, then the screen. `bare` leaves out the scrolling wrapper. */
export function Screen({
  title,
  subtitle,
  back,
  actions,
  bare,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  back?: ReactNode;
  actions?: ReactNode;
  bare?: boolean;
  children: ReactNode;
}) {
  const { screen } = useApp().route;
  return (
    <section className="screen" aria-label={title}>
      <header className="screen-topbar">
        {back}
        <div className="screen-title-group">
          <KindIcon name={screen} />
          <h1 className="screen-title">{title}</h1>
          {subtitle && <span className="screen-subtitle num">{subtitle}</span>}
        </div>
        {actions && <div className="topbar-actions">{actions}</div>}
      </header>
      {bare ? (
        children
      ) : (
        // Reachable by keyboard, so a long screen with nothing to focus can still be scrolled.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <div className="screen-scroll" tabIndex={0}>
          <div className="content-wrap">{children}</div>
        </div>
      )}
    </section>
  );
}

/** Short feedback message, with an optional action (Undo/Redo) and a close button. */
export function Toast() {
  const notice = useNotice();
  const action = useNoticeAction();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!onPhone || !el) return;
    if (!notice) {
      el.style.removeProperty('--toast-top');
      return;
    }
    const bar = document.querySelector<HTMLElement>('.screen-topbar');
    const bottom = bar ? Math.round(bar.getBoundingClientRect().bottom) : 0;
    if (bottom > 0) el.style.setProperty('--toast-top', `${bottom + 6}px`);
    else el.style.removeProperty('--toast-top');
  }, [notice]);
  const run = useCallback(() => {
    dismiss();
    action?.run();
  }, [action]);
  return (
    <div ref={box} className={notice ? 'toast is-shown' : 'toast'} role="status">
      {notice && (
        <>
          <span className="toast-text">{notice}</span>
          {action && (
            <button type="button" className="btn btn-sm toast-action" title={`${action.label} (${MOD}${action.label === 'Redo' ? 'Shift+' : ''}Z)`} onClick={run}>
              <span className="toast-btn-face">{action.label}</span>
            </button>
          )}
          <button type="button" className="toast-close" aria-label="Close" title="Close" onClick={dismiss}>
            <Icon name="close" small />
          </button>
        </>
      )}
    </div>
  );
}

/** A note renamed on one computer and changed on another: two files until the user chooses, under Sync conflicts. */
export const twinWords = ({ twin }: Twin) => (twin ? `In two files: ${twin.replace(/\.md$/, '')}` : '');
export function TwinMark({ of }: { of: Twin }) {
  return of.twin ? <span className="tag twin-mark">{twinWords(of)}</span> : null;
}
