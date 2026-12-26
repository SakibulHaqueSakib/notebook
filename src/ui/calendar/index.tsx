import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { CalendarEntry, Desk, IsoDate, LinkedCalendar } from '../../shared/types';
import { Button, Dialog, formatClock, Icon, Loading, onPhone, Screen, Segmented, shortDate, today, useApp, useData } from '../parts';
import {
  addDays,
  addMonths,
  calendarColorVar,
  dayAriaLabel,
  dayHeading,
  entriesOnDay,
  entryIcon,
  entryKindAttr,
  entryKindName,
  firstDayOfWeek,
  formatTimeRange,
  isWholeDay,
  layoutOverlap,
  monthGrid,
  monthTitle,
  weekDays,
  weekdayHeaders,
  weekTitle,
} from './dates';
import { EntryPopover, type PopoverAnchor } from './Popover';
import './calendar.css';

type CalendarView = 'month' | 'week' | 'list';

const VIEW_KEY = 'notebook:calendar:view';
const HIDE_KEY = 'notebook:calendar:hide';

function savedView(): CalendarView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'month' || v === 'week' || v === 'list') return v;
  } catch { /* ignore */ }
  return onPhone ? 'list' : 'month';
}

function savedHidden(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(HIDE_KEY) ?? '[]');
    if (Array.isArray(raw)) return new Set(raw.filter((x): x is string => typeof x === 'string'));
  } catch { /* ignore */ }
  return new Set();
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const HOUR_HEIGHT = 48;

const KIND_FILTERS: readonly (readonly [string, string, string])[] = [
  ['kind:meeting', 'Meetings', 'meetings'],
  ['kind:event', 'Entries', 'calendar'],
  ['kind:task', 'Tasks', 'tasks'],
  ['kind:draft', 'Drafts', 'drafts'],
];

function entryStyle(entry: CalendarEntry, calendars: readonly LinkedCalendar[]) {
  if (entry.calendar) {
    const cal = calendars.find((c) => c.id === entry.calendar);
    if (cal) return { '--entry-color': calendarColorVar(cal.color) } as React.CSSProperties;
  }
  return undefined;
}

function entryLabel(entry: CalendarEntry, calendars: readonly LinkedCalendar[]): string {
  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const who = cal ? cal.name : entryKindName(entry.kind);
  return [entry.title, formatTimeRange(entry), entry.place, who].filter(Boolean).join(' · ');
}

function EntryChip({
  entry,
  calendars,
  compact = false,
  onSelect,
}: {
  entry: CalendarEntry;
  calendars: readonly LinkedCalendar[];
  compact?: boolean;
  onSelect: (entry: CalendarEntry, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const label = entryLabel(entry, calendars);
  return (
    <button
      type="button"
      className={['cal-chip', entry.done && 'is-done', cal && 'is-linked', compact && 'is-compact'].filter(Boolean).join(' ')}
      data-kind={entryKindAttr(entry.kind)}
      style={entryStyle(entry, calendars)}
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(entry, e);
      }}
    >
      <span className="cal-chip-mark" aria-hidden="true">
        {cal ? <span className="cal-dot" /> : <Icon name={entryIcon(entry.kind)} small />}
      </span>
      {entry.time && !compact && <span className="cal-chip-time num">{formatClock(entry.time, true)}</span>}
      <span className="cal-chip-title">{entry.title}</span>
    </button>
  );
}

export default function Calendar() {
  const { route, go, openEntry } = useApp();
  const todayIso = today();
  const [view, setView] = useState<CalendarView>(savedView);
  const [anchor, setAnchor] = useState<IsoDate>(() => route.date ?? todayIso);
  const [selectedDay, setSelectedDay] = useState<IsoDate>(() => route.date ?? todayIso);
  const [hidden, setHidden] = useState<Set<string>>(savedHidden);
  const [popover, setPopover] = useState<PopoverAnchor | null>(null);
  const [moreDay, setMoreDay] = useState<IsoDate | null>(null);
  const weekScrollRef = useRef<HTMLDivElement>(null);

  const [lastRouteDate, setLastRouteDate] = useState(route.date);
  if (route.date && route.date !== lastRouteDate) {
    setLastRouteDate(route.date);
    setAnchor(route.date);
    setSelectedDay(route.date);
  }

  const firstDay = useMemo(() => firstDayOfWeek(), []);
  const headers = useMemo(() => weekdayHeaders(firstDay), [firstDay]);
  const monthDays = useMemo(() => monthGrid(anchor, firstDay), [anchor, firstDay]);
  const currentWeek = useMemo(() => weekDays(anchor, firstDay), [anchor, firstDay]);

  const [rangeFrom, rangeTo] = useMemo<[IsoDate, IsoDate]>(() => {
    if (view === 'month') return [monthDays[0]!, monthDays.at(-1)!];
    if (view === 'week') return [currentWeek[0]!, currentWeek[6]!];
    return [anchor, addDays(anchor, 27)];
  }, [view, monthDays, currentWeek, anchor]);

  const load = useCallback(
    async (desk: Desk) => {
      const [entries, calendars] = await Promise.all([
        desk.listCalendar(rangeFrom, rangeTo),
        desk.listCalendars(),
      ]);
      return { entries, calendars };
    },
    [rangeFrom, rangeTo],
  );
  const { data, failed } = useData(load);
  const calendars = useMemo(() => data?.calendars ?? [], [data?.calendars]);
  const visibleEntries = useMemo(
    () =>
      (data?.entries ?? []).filter((e) => {
        if (e.calendar) return !hidden.has(`cal:${e.calendar}`);
        return !hidden.has(`kind:${e.kind}`);
      }),
    [data?.entries, hidden],
  );

  const changeView = (next: CalendarView) => {
    setView(next);
    setPopover(null);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* ignore */ }
  };

  const toggleHide = (key: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try { localStorage.setItem(HIDE_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  };

  const stepPeriod = (dir: -1 | 1) => {
    setPopover(null);
    setAnchor((cur) => (view === 'month' ? addMonths(cur, dir) : view === 'week' ? addDays(cur, dir * 7) : addDays(cur, dir * 14)));
  };

  const jumpToday = () => {
    setPopover(null);
    setAnchor(todayIso);
    setSelectedDay(todayIso);
  };

  const selectEntry = (entry: CalendarEntry, event: MouseEvent<HTMLButtonElement>) => {
    const from = event.currentTarget;
    const box = from.getBoundingClientRect();
    setPopover({ entry, x: box.left, y: box.bottom + 6, from });
  };

  // Week view opens at working hours (08:00), once the week grid is mounted.
  const isCompletelyEmpty = !!data && data.entries.length === 0 && calendars.length === 0;
  const hasWeekGrid = !!data && !isCompletelyEmpty && view === 'week' && !onPhone;
  useLayoutEffect(() => {
    if (hasWeekGrid && weekScrollRef.current) {
      weekScrollRef.current.scrollTop = 7.5 * HOUR_HEIGHT;
    }
  }, [hasWeekGrid]);

  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();

  const onMonthDayKey = (event: KeyboardEvent<HTMLElement>, date: IsoDate) => {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const delta = moves[event.key];
    if (delta !== undefined) {
      event.preventDefault();
      const target = addDays(date, delta);
      setSelectedDay(target);
      if (target.slice(0, 7) !== anchor.slice(0, 7)) setAnchor(target);
      setTimeout(() => {
        document.querySelector<HTMLElement>(`[data-cal-day="${target}"]`)?.focus();
      }, 0);
    } else if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      if (onPhone) setSelectedDay(date);
      else openEntry({ date });
    }
  };

  const periodTitle = view === 'month' ? monthTitle(anchor) : view === 'week' ? weekTitle(currentWeek) : `From ${shortDate(anchor)}`;
  const monthPrefix = anchor.slice(0, 7);

  const listDates = useMemo(() => {
    const days: { date: IsoDate; items: CalendarEntry[] }[] = [];
    for (let i = 0; i < 28; i++) {
      const d = addDays(anchor, i);
      const items = entriesOnDay(visibleEntries, d);
      if (items.length) days.push({ date: d, items });
    }
    return days;
  }, [anchor, visibleEntries]);

  const selectedEntries = useMemo(() => entriesOnDay(visibleEntries, selectedDay), [visibleEntries, selectedDay]);
  const moreEntries = useMemo(() => (moreDay ? entriesOnDay(visibleEntries, moreDay) : []), [visibleEntries, moreDay]);

  return (
    <Screen
      title="Calendar"
      subtitle={onPhone ? periodTitle : undefined}
      bare
      actions={
        <Button variant="primary" icon="plus" onClick={() => openEntry({ date: selectedDay })}>
          New
        </Button>
      }
    >
      <div className="cal-screen">
        <div className="cal-toolbar">
          <div className="cal-nav">
            <Button small onClick={() => stepPeriod(-1)} aria-label="Previous">
              ←
            </Button>
            <Button small onClick={jumpToday}>
              Today
            </Button>
            <Button small onClick={() => stepPeriod(1)} aria-label="Next">
              →
            </Button>
            <h2 className="cal-period-title">{periodTitle}</h2>
          </div>
          <Segmented
            label="Calendar view"
            options={[
              ['month', 'Month'],
              ['week', 'Week'],
              ['list', 'List'],
            ]}
            value={view}
            onChange={changeView}
          />
        </div>

        <div className="cal-filters" role="group" aria-label="Show on calendar">
          {KIND_FILTERS.map(([key, label, kind]) => (
            <label key={key} className="cal-filter" data-kind={kind}>
              <input type="checkbox" checked={!hidden.has(key)} onChange={() => toggleHide(key)} />
              <span className="cal-filter-swatch" aria-hidden="true" />
              <span>{label}</span>
            </label>
          ))}
          {calendars.map((cal) => (
            <label key={cal.id} className="cal-filter">
              <input type="checkbox" checked={!hidden.has(`cal:${cal.id}`)} onChange={() => toggleHide(`cal:${cal.id}`)} />
              <span className="cal-filter-swatch" style={{ background: calendarColorVar(cal.color) }} aria-hidden="true" />
              <span>{cal.name}</span>
            </label>
          ))}
        </div>

        {!data && !failed && <div className="cal-pad"><Loading /></div>}
        {failed && <p className="error-line cal-pad">Could not read the calendar.</p>}

        {isCompletelyEmpty && (
          <div className="cal-pad">
            <div className="empty-state">
              <h2 className="empty-title">Nothing on your calendar yet</h2>
              <p className="empty-desc">
                {onPhone
                  ? 'Add an entry or a repeating meeting.'
                  : 'Add an entry or a repeating meeting, or bring in a Google or Outlook calendar with its private link.'}
              </p>
              <div className="empty-actions">
                <Button variant="primary" onClick={() => openEntry({ date: todayIso })}>
                  New entry
                </Button>
                {!onPhone && (
                  <Button onClick={() => go({ screen: 'settings', section: 'calendars' })}>
                    Add a Google or Outlook calendar
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        {data && !isCompletelyEmpty && view === 'month' && !onPhone && (
          <div className="cal-month-wrap">
            <div className="cal-weekdays" aria-hidden="true">
              {headers.map((h) => (
                <div key={h.short} className="cal-weekday">{h.short}</div>
              ))}
            </div>
            <div
              className="cal-month-grid"
              style={{ '--cal-rows': monthDays.length / 7 } as React.CSSProperties}
              role="grid"
              aria-label={monthTitle(anchor)}
            >
              {monthDays.map((date) => {
                const items = entriesOnDay(visibleEntries, date);
                const outside = date.slice(0, 7) !== monthPrefix;
                const isToday = date === todayIso;
                const shown = items.slice(0, 3);
                const extra = items.length - shown.length;
                return (
                  // Keyboard: arrows move between days, Enter opens the entry window for that day.
                  <div
                    key={date}
                    role="gridcell"
                    tabIndex={date === selectedDay ? 0 : -1}
                    data-cal-day={date}
                    aria-label={`${dayAriaLabel(date)}${items.length ? `, ${items.length} ${items.length === 1 ? 'item' : 'items'}` : ''}`}
                    className={['cal-day', outside && 'is-outside', isToday && 'is-today', date === selectedDay && 'is-selected'].filter(Boolean).join(' ')}
                    onFocus={() => setSelectedDay(date)}
                    onKeyDown={(e) => onMonthDayKey(e, date)}
                    onClick={() => openEntry({ date })}
                  >
                    <div className="cal-day-head">
                      <span className="cal-day-num num">{Number(date.slice(8))}</span>
                    </div>
                    <div className="cal-day-items">
                      {shown.map((entry) => (
                        <EntryChip key={entry.key} entry={entry} calendars={calendars} onSelect={selectEntry} />
                      ))}
                      {extra > 0 && (
                        <button
                          type="button"
                          className="cal-more-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMoreDay(date);
                          }}
                        >
                          {extra} more
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {data && !isCompletelyEmpty && view === 'month' && onPhone && (
          <div className="cal-phone-month">
            <div className="cal-weekdays" aria-hidden="true">
              {headers.map((h) => (
                <div key={h.short} className="cal-weekday">{h.short.slice(0, 2)}</div>
              ))}
            </div>
            <div className="cal-phone-grid" role="grid" aria-label={monthTitle(anchor)}>
              {monthDays.map((date) => {
                const items = entriesOnDay(visibleEntries, date);
                const outside = date.slice(0, 7) !== monthPrefix;
                const isToday = date === todayIso;
                return (
                  <button
                    key={date}
                    type="button"
                    data-cal-day={date}
                    aria-pressed={date === selectedDay}
                    aria-label={`${dayAriaLabel(date)}${items.length ? `, ${items.length} ${items.length === 1 ? 'item' : 'items'}` : ''}`}
                    className={['cal-phone-day', outside && 'is-outside', isToday && 'is-today', date === selectedDay && 'is-selected'].filter(Boolean).join(' ')}
                    onKeyDown={(e) => onMonthDayKey(e, date)}
                    onClick={() => setSelectedDay(date)}
                  >
                    <span className="cal-day-num num">{Number(date.slice(8))}</span>
                    <span className="cal-phone-dots" aria-hidden="true">
                      {items.slice(0, 4).map((entry) => (
                        <span
                          key={entry.key}
                          className="cal-phone-dot"
                          data-kind={entryKindAttr(entry.kind)}
                          style={entry.calendar ? { background: calendarColorVar(calendars.find((c) => c.id === entry.calendar)?.color ?? 0) } : undefined}
                        />
                      ))}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="cal-phone-agenda">
              <div className="cal-day-bar">
                <h3 className="cal-day-heading">{dayHeading(selectedDay, todayIso)}</h3>
                <Button small icon="plus" onClick={() => openEntry({ date: selectedDay })}>Add</Button>
              </div>
              {selectedEntries.length ? (
                <ul className="cal-agenda-list">
                  {selectedEntries.map((entry) => (
                    <li key={entry.key}>
                      <ListRow entry={entry} calendars={calendars} onSelect={selectEntry} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty-line">Nothing on this day.</p>
              )}
            </div>
          </div>
        )}

        {data && !isCompletelyEmpty && view === 'week' && !onPhone && (
          <div ref={weekScrollRef} className="cal-week-wrap">
            <div className="cal-week-sticky">
              <div className="cal-week-head">
                <div className="cal-gutter" aria-hidden="true" />
                {currentWeek.map((date, i) => {
                  const isToday = date === todayIso;
                  return (
                    <button
                      key={date}
                      type="button"
                      className={isToday ? 'cal-week-col-head is-today' : 'cal-week-col-head'}
                      aria-label={`Add whole-day entry on ${dayAriaLabel(date)}`}
                      onClick={() => openEntry({ date })}
                    >
                      <span className="cal-week-dow">{headers[i]!.short}</span>
                      <span className="cal-week-date num">{Number(date.slice(8))}</span>
                    </button>
                  );
                })}
              </div>
              <div className="cal-week-allday">
                <div className="cal-gutter cal-allday-label">All day</div>
                {currentWeek.map((date) => {
                  const whole = entriesOnDay(visibleEntries, date).filter(isWholeDay);
                  return (
                    <div key={date} className="cal-allday-cell">
                      {whole.map((entry) => (
                        <EntryChip key={entry.key} entry={entry} calendars={calendars} compact onSelect={selectEntry} />
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="cal-week-body" style={{ height: `${24 * HOUR_HEIGHT}px` }}>
                <div className="cal-gutter cal-hours" aria-hidden="true">
                  {HOURS.map((h) => (
                    <div key={h} className="cal-hour-label num" style={{ height: `${HOUR_HEIGHT}px` }}>
                      {h > 0 ? formatClock(`${String(h).padStart(2, '0')}:00`, true) : ''}
                    </div>
                  ))}
                </div>
                {currentWeek.map((date) => {
                  const placed = layoutOverlap(entriesOnDay(visibleEntries, date));
                  const isToday = date === todayIso;
                  return (
                    <div key={date} className={isToday ? 'cal-week-col is-today' : 'cal-week-col'}>
                      {HOURS.map((h) => {
                        const hh = `${String(h).padStart(2, '0')}:00`;
                        const endHh = `${String((h + 1) % 24).padStart(2, '0')}:00`;
                        return (
                          <button
                            key={h}
                            type="button"
                            className="cal-hour-slot"
                            style={{ height: `${HOUR_HEIGHT}px` }}
                            aria-label={`Add entry on ${dayAriaLabel(date)} at ${formatClock(hh)}`}
                            onClick={() => openEntry({ date, time: hh, end: endHh })}
                          />
                        );
                      })}
                      {isToday && (
                        <div className="cal-now-line" style={{ top: `${(nowMinutes / 60) * HOUR_HEIGHT}px` }} aria-hidden="true" />
                      )}
                      {placed.map(({ entry, startMin, endMin, col, cols }) => {
                        const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
                        const label = entryLabel(entry, calendars);
                        return (
                          <button
                            key={entry.key}
                            type="button"
                            className={['cal-week-event', entry.done && 'is-done', cal && 'is-linked'].filter(Boolean).join(' ')}
                            data-kind={entryKindAttr(entry.kind)}
                            style={{
                              top: `${(startMin / 60) * HOUR_HEIGHT}px`,
                              height: `${Math.max(24, ((endMin - startMin) / 60) * HOUR_HEIGHT - 2)}px`,
                              left: `calc(${(col / cols) * 100}% + 2px)`,
                              width: `calc(${(1 / cols) * 100}% - 4px)`,
                              ...entryStyle(entry, calendars),
                            }}
                            title={label}
                            aria-label={label}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectEntry(entry, e);
                            }}
                          >
                            <span className="cal-week-event-head">
                              {cal ? <span className="cal-dot" aria-hidden="true" /> : <Icon name={entryIcon(entry.kind)} small />}
                              <span className="cal-week-event-time num">{entry.time ? formatClock(entry.time, true) : ''}</span>
                            </span>
                            <span className="cal-week-event-title">{entry.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {data && !isCompletelyEmpty && view === 'week' && onPhone && (
          <div className="cal-list-scroll">
            {currentWeek.map((date) => {
              const items = entriesOnDay(visibleEntries, date);
              return (
                <section key={date} className="cal-list-day" aria-label={dayAriaLabel(date)}>
                  <div className="cal-day-bar">
                    <h3 className={date === todayIso ? 'cal-day-heading is-today' : 'cal-day-heading'}>{dayHeading(date, todayIso)}</h3>
                    <Button small icon="plus" onClick={() => openEntry({ date })}>Add</Button>
                  </div>
                  {items.length ? (
                    <ul className="cal-agenda-list">
                      {items.map((entry) => (
                        <li key={entry.key}>
                          <ListRow entry={entry} calendars={calendars} onSelect={selectEntry} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="cal-empty-day">Nothing scheduled.</p>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {data && !isCompletelyEmpty && view === 'list' && (
          <div className="cal-list-scroll">
            {listDates.length ? (
              listDates.map(({ date, items }) => (
                <section key={date} className="cal-list-day" aria-label={dayAriaLabel(date)}>
                  <div className="cal-day-bar">
                    <h3 className={date === todayIso ? 'cal-day-heading is-today' : 'cal-day-heading'}>{dayHeading(date, todayIso)}</h3>
                    <Button small variant="ghost" icon="plus" onClick={() => openEntry({ date })}>
                      Add
                    </Button>
                  </div>
                  <ul className="cal-agenda-list">
                    {items.map((entry) => (
                      <li key={entry.key}>
                        <ListRow entry={entry} calendars={calendars} onSelect={selectEntry} />
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            ) : (
              <p className="empty-line cal-pad">Nothing in the next four weeks.</p>
            )}
          </div>
        )}
      </div>

      {popover && <EntryPopover anchor={popover} calendars={calendars} onClose={() => setPopover(null)} />}

      {moreDay && (
        <Dialog label={dayAriaLabel(moreDay)} onClose={() => setMoreDay(null)}>
          <div className="modal-header">
            <h2 className="modal-title">{dayHeading(moreDay, todayIso)}</h2>
            <Button
              small
              variant="primary"
              icon="plus"
              onClick={() => {
                const d = moreDay;
                setMoreDay(null);
                openEntry({ date: d });
              }}
            >
              New
            </Button>
          </div>
          <div className="modal-body">
            <ul className="cal-agenda-list">
              {moreEntries.map((entry) => (
                <li key={entry.key}>
                  <ListRow
                    entry={entry}
                    calendars={calendars}
                    onSelect={(en, ev) => {
                      setMoreDay(null);
                      selectEntry(en, ev);
                    }}
                  />
                </li>
              ))}
            </ul>
          </div>
          <div className="modal-footer">
            <span />
            <Button onClick={() => setMoreDay(null)}>Close</Button>
          </div>
        </Dialog>
      )}
    </Screen>
  );
}

function ListRow({
  entry,
  calendars,
  onSelect,
}: {
  entry: CalendarEntry;
  calendars: readonly LinkedCalendar[];
  onSelect: (entry: CalendarEntry, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const sub = [entry.place, cal ? cal.name : entryKindName(entry.kind), entry.repeats && 'Repeats'].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      className={['cal-list-row', entry.done && 'is-done', cal && 'is-linked'].filter(Boolean).join(' ')}
      data-kind={entryKindAttr(entry.kind)}
      style={entryStyle(entry, calendars)}
      onClick={(e) => onSelect(entry, e)}
    >
      <span className="cal-list-time num">{formatTimeRange(entry)}</span>
      <span className="cal-list-icon" aria-hidden="true">
        {cal ? <span className="cal-dot" /> : <Icon name={entryIcon(entry.kind)} small />}
      </span>
      <span className="cal-list-main">
        <span className="cal-list-title">{entry.title}</span>
        {sub && <span className="cal-list-sub">{sub}</span>}
      </span>
    </button>
  );
}
