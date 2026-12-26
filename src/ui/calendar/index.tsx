import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { CalendarEntry, Desk, IsoDate, LinkedCalendar } from '../../shared/types';
import { Button, Dialog, formatClock, Icon, Loading, onPhone, Screen, Segmented, shortDate, useApp, useData, useNowMinutes, useToday } from '../parts';
import {
  addDays,
  addMonths,
  calendarColorVar,
  dayAriaLabel,
  dayHeading,
  dayMonthLabel,
  dayStartTime,
  defaultDayForPeriod,
  entriesOnDay,
  entryIcon,
  entryKindAttr,
  entryKindName,
  firstDayOfWeek,
  formatTimeRange,
  isWholeDay,
  layoutOverlap,
  minutesToClock,
  monthGrid,
  monthTitle,
  weekColumnLimits,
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

function entryLabel(entry: CalendarEntry, calendars: readonly LinkedCalendar[], date?: IsoDate): string {
  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const who = cal ? cal.name : entryKindName(entry.kind);
  return [entry.title, formatTimeRange(entry, date), entry.place, who].filter(Boolean).join(' · ');
}

function EntryChip({
  entry,
  date,
  calendars,
  compact = false,
  onSelect,
}: {
  entry: CalendarEntry;
  date: IsoDate;
  calendars: readonly LinkedCalendar[];
  compact?: boolean;
  onSelect: (entry: CalendarEntry, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
  const label = entryLabel(entry, calendars, date);
  const startTime = dayStartTime(entry, date);
  return (
    <button
      type="button"
      className={['cal-chip', entry.done && 'is-done', cal && 'is-linked', compact && 'is-compact'].filter(Boolean).join(' ')}
      data-kind={entryKindAttr(entry.kind)}
      data-cal-entry={entry.key}
      data-cal-entry-date={date}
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
      {startTime && !compact && !isWholeDay(entry) && (
        <span className="cal-chip-time num">{formatClock(startTime, true)}</span>
      )}
      <span className="cal-chip-title">{entry.title}</span>
    </button>
  );
}

export default function Calendar() {
  const { route, go, openEntry } = useApp();
  const todayIso = useToday();
  const [view, setView] = useState<CalendarView>(savedView);
  const [anchor, setAnchor] = useState<IsoDate>(() => route.date ?? todayIso);
  const [selectedDay, setSelectedDay] = useState<IsoDate>(() => route.date ?? todayIso);
  const [hidden, setHidden] = useState<Set<string>>(savedHidden);
  const [popover, setPopover] = useState<PopoverAnchor | null>(null);
  const [moreDay, setMoreDay] = useState<IsoDate | null>(null);
  const [pendingOpen, setPendingOpen] = useState<{ id: string; date?: IsoDate } | null>(() =>
    route.id ? { id: route.id, date: route.date } : null,
  );
  const [weekColWidth, setWeekColWidth] = useState(120);
  const weekScrollRef = useRef<HTMLDivElement>(null);
  const pendingFocusDay = useRef<IsoDate | null>(null);

  const [lastRoute, setLastRoute] = useState(route);
  if (route !== lastRoute) {
    setLastRoute(route);
    if (route.date) {
      setAnchor(route.date);
      setSelectedDay(route.date);
    }
    if (route.id) {
      setPendingOpen({ id: route.id, date: route.date });
    }
  }

  const [prevToday, setPrevToday] = useState(todayIso);
  if (todayIso !== prevToday) {
    setPrevToday(todayIso);
    if (anchor === prevToday) setAnchor(todayIso);
    if (selectedDay === prevToday) setSelectedDay(todayIso);
  }

  const firstDay = useMemo(() => firstDayOfWeek(), []);
  const headers = useMemo(() => weekdayHeaders(firstDay), [firstDay]);
  const monthDays = useMemo(() => monthGrid(anchor, firstDay), [anchor, firstDay]);
  const monthRows = useMemo(() => {
    const rows: IsoDate[][] = [];
    for (let i = 0; i < monthDays.length; i += 7) rows.push(monthDays.slice(i, i + 7));
    return rows;
  }, [monthDays]);
  const currentWeek = useMemo(() => weekDays(anchor, firstDay), [anchor, firstDay]);
  const activeMonthDay = monthDays.includes(selectedDay)
    ? selectedDay
    : defaultDayForPeriod('month', anchor, todayIso, firstDay);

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
      return { from: rangeFrom, to: rangeTo, entries, calendars };
    },
    [rangeFrom, rangeTo],
  );
  const { data, failed, loading } = useData(load, { keepPrevious: true });
  const calendars = useMemo(() => data?.calendars ?? [], [data?.calendars]);
  const visibleEntries = useMemo(
    () =>
      (data?.entries ?? []).filter((e) => {
        if (e.calendar) return !hidden.has(`cal:${e.calendar}`);
        return !hidden.has(`kind:${e.kind}`);
      }),
    [data?.entries, hidden],
  );

  // Open an entry's popover when navigated here from search or another screen.
  useEffect(() => {
    if (!pendingOpen || !data || data.from !== rangeFrom || data.to !== rangeTo) return;
    if (pendingOpen.date && (pendingOpen.date < rangeFrom || pendingOpen.date > rangeTo)) return;
    const frame = requestAnimationFrame(() => {
      // A later date of a series has no note of its own: it is known by its series.
      const entry = data.entries.find(
        (e) => (e.noteId === pendingOpen.id || e.series === pendingOpen.id) && (!pendingOpen.date || e.date === pendingOpen.date),
      );
      setPendingOpen(null);
      if (!entry) return;
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(entry.key) : entry.key;
      const target =
        document.querySelector<HTMLElement>(`[data-cal-entry="${escaped}"][data-cal-entry-date="${entry.date}"]`) ??
        document.querySelector<HTMLElement>(`[data-cal-entry="${escaped}"]`) ??
        document.querySelector<HTMLElement>(`[data-cal-day="${entry.date}"]`) ??
        document.querySelector<HTMLElement>('.cal-nav button') ??
        document.querySelector<HTMLElement>('.cal-screen');
      if (!target) return;
      target.scrollIntoView?.({ block: 'nearest' });
      const box = target.getBoundingClientRect();
      const isFallback = target.classList.contains('cal-screen');
      setPopover({
        entry,
        x: isFallback ? Math.max(16, Math.round(box.left + box.width / 2 - 180)) : box.left,
        y: isFallback ? Math.round(box.top + 80) : box.bottom + 6,
        from: target,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingOpen, data, rangeFrom, rangeTo]);

  const changeView = (next: CalendarView) => {
    setView(next);
    setPopover(null);
    setSelectedDay(defaultDayForPeriod(next, anchor, todayIso, firstDay));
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
    const nextAnchor =
      view === 'month'
        ? addMonths(anchor, dir)
        : view === 'week'
          ? addDays(anchor, dir * 7)
          : addDays(anchor, dir * 14);
    const nextDay = defaultDayForPeriod(view, nextAnchor, todayIso, firstDay);
    setAnchor(view === 'list' ? nextAnchor : nextDay);
    setSelectedDay(nextDay);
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

  const showEmptyOffer = !loading && !!data && data.entries.length === 0 && calendars.length === 0;
  const hasWeekGrid = !!data && view === 'week' && !onPhone;

  // Week view opens at working hours (08:00) and tracks column width for readable overlap layout.
  useLayoutEffect(() => {
    const wrap = weekScrollRef.current;
    if (!hasWeekGrid || !wrap) return;
    wrap.scrollTop = 7.5 * HOUR_HEIGHT;
    const measure = () => {
      const col = wrap.querySelector<HTMLElement>('.cal-week-col');
      const w = col ? col.clientWidth : Math.max(60, (wrap.clientWidth - 62) / 7);
      if (w > 0) setWeekColWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [hasWeekGrid]);

  const showNowLine = hasWeekGrid && currentWeek.includes(todayIso);
  const nowMinutes = useNowMinutes(showNowLine);
  const { maxCols, overflowCols } = weekColumnLimits(weekColWidth);

  useLayoutEffect(() => {
    const target = pendingFocusDay.current;
    if (!target) return;
    const cell = document.querySelector<HTMLElement>(`[data-cal-day="${target}"]`);
    if (cell) {
      pendingFocusDay.current = null;
      cell.focus();
    }
  }, [monthDays, selectedDay, view, data]);

  const onMonthDayKey = (event: KeyboardEvent<HTMLElement>, date: IsoDate) => {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const delta = moves[event.key];
    if (delta !== undefined) {
      event.preventDefault();
      const target = addDays(date, delta);
      pendingFocusDay.current = target;
      setSelectedDay(target);
      if (target.slice(0, 7) !== anchor.slice(0, 7)) setAnchor(target);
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
        <Button variant="primary" icon="plus" iconOnly onClick={() => openEntry({ date: selectedDay })}>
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

        {showEmptyOffer && (
          <p className="cal-empty-bar">
            <span>Nothing scheduled here yet.</span>
            {!onPhone && (
              <button type="button" className="link" onClick={() => go({ screen: 'settings', section: 'calendars' })}>
                Add a Google or Outlook calendar
              </button>
            )}
          </p>
        )}

        {!data && !failed && <div className="cal-pad"><Loading /></div>}
        {failed && <p className="error-line cal-pad">Could not read the calendar.</p>}

        {data && view === 'month' && !onPhone && (
          <div className="cal-month-wrap">
            <div className="cal-weekdays" aria-hidden="true">
              {headers.map((h) => (
                <div key={h.short} className="cal-weekday">{h.short}</div>
              ))}
            </div>
            <div
              className="cal-month-grid"
              style={{ '--cal-rows': monthRows.length } as React.CSSProperties}
              role="grid"
              aria-label={monthTitle(anchor)}
            >
              {monthRows.map((row) => (
                <div key={row[0]} className="cal-month-row" role="row">
                  {row.map((date) => {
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
                        tabIndex={date === activeMonthDay ? 0 : -1}
                        data-cal-day={date}
                        aria-label={`${dayAriaLabel(date)}${items.length ? `, ${items.length} ${items.length === 1 ? 'item' : 'items'}` : ''}`}
                        className={['cal-day', outside && 'is-outside', isToday && 'is-today', date === activeMonthDay && 'is-selected'].filter(Boolean).join(' ')}
                        onFocus={() => setSelectedDay(date)}
                        onKeyDown={(e) => onMonthDayKey(e, date)}
                        onClick={() => openEntry({ date })}
                      >
                        <div className="cal-day-head">
                          <span className="cal-day-num num">{Number(date.slice(8))}</span>
                        </div>
                        <div className="cal-day-items">
                          {shown.map((entry) => (
                            <EntryChip key={entry.key} entry={entry} date={date} calendars={calendars} onSelect={selectEntry} />
                          ))}
                          {extra > 0 && (
                            <button
                              type="button"
                              className="cal-more-btn"
                              aria-label={`${extra} more on ${dayMonthLabel(date)}`}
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
              ))}
            </div>
          </div>
        )}

        {data && view === 'month' && onPhone && (
          <div className="cal-phone-month">
            <div className="cal-weekdays" aria-hidden="true">
              {headers.map((h) => (
                <div key={h.short} className="cal-weekday">{h.short.slice(0, 2)}</div>
              ))}
            </div>
            <div className="cal-phone-grid" role="grid" aria-label={monthTitle(anchor)}>
              {monthRows.map((row) => (
                <div key={row[0]} className="cal-phone-row" role="row">
                  {row.map((date) => {
                    const items = entriesOnDay(visibleEntries, date);
                    const outside = date.slice(0, 7) !== monthPrefix;
                    const isToday = date === todayIso;
                    return (
                      <div key={date} className="cal-phone-cell" role="gridcell">
                        <button
                          type="button"
                          tabIndex={date === activeMonthDay ? 0 : -1}
                          data-cal-day={date}
                          aria-pressed={date === activeMonthDay}
                          aria-label={`${dayAriaLabel(date)}${items.length ? `, ${items.length} ${items.length === 1 ? 'item' : 'items'}` : ''}`}
                          className={['cal-phone-day', outside && 'is-outside', isToday && 'is-today', date === activeMonthDay && 'is-selected'].filter(Boolean).join(' ')}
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
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="cal-phone-agenda">
              <div className="cal-day-bar">
                <h3 className="cal-day-heading">{dayHeading(selectedDay, todayIso)}</h3>
                <Button small icon="plus" iconOnly onClick={() => openEntry({ date: selectedDay })}>Add</Button>
              </div>
              {selectedEntries.length ? (
                <ul className="cal-agenda-list">
                  {selectedEntries.map((entry) => (
                    <li key={entry.key}>
                      <ListRow entry={entry} date={selectedDay} calendars={calendars} onSelect={selectEntry} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty-line">Nothing on this day.</p>
              )}
            </div>
          </div>
        )}

        {data && view === 'week' && !onPhone && (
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
                        <EntryChip key={entry.key} entry={entry} date={date} calendars={calendars} compact onSelect={selectEntry} />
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
                  const { placed, overflow } = layoutOverlap(entriesOnDay(visibleEntries, date), date, maxCols, overflowCols);
                  const isToday = date === todayIso;
                  return (
                    <div key={date} className={isToday ? 'cal-week-col is-today' : 'cal-week-col'} data-cal-week-day={date}>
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
                      {placed.map(({ entry, startMin, endMin, col, cols, hasOverflow }) => {
                        const cal = entry.calendar ? calendars.find((c) => c.id === entry.calendar) : undefined;
                        const label = entryLabel(entry, calendars, date);
                        return (
                          <button
                            key={entry.key}
                            type="button"
                            className={['cal-week-event', entry.done && 'is-done', cal && 'is-linked'].filter(Boolean).join(' ')}
                            data-kind={entryKindAttr(entry.kind)}
                            data-cal-entry={entry.key}
                            data-cal-entry-date={date}
                            style={{
                              top: `${(startMin / 60) * HOUR_HEIGHT}px`,
                              height: `${Math.max(24, ((endMin - startMin) / 60) * HOUR_HEIGHT - 2)}px`,
                              left: hasOverflow
                                ? `calc((100% - 38px) * ${col / cols} + 2px)`
                                : `calc(${(col / cols) * 100}% + 2px)`,
                              width: hasOverflow
                                ? `calc((100% - 38px) / ${cols} - 4px)`
                                : `calc(${(1 / cols) * 100}% - 4px)`,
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
                              <span className="cal-week-event-time num">{formatClock(minutesToClock(startMin), true)}</span>
                            </span>
                            <span className="cal-week-event-title">{entry.title}</span>
                          </button>
                        );
                      })}
                      {overflow.map(({ startMin, endMin, count }) => (
                        <button
                          key={`more-${startMin}-${endMin}`}
                          type="button"
                          className="cal-week-more num"
                          style={{
                            top: `${(startMin / 60) * HOUR_HEIGHT}px`,
                            height: `${Math.max(24, ((endMin - startMin) / 60) * HOUR_HEIGHT - 2)}px`,
                          }}
                          aria-label={`${count} more on ${dayMonthLabel(date)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMoreDay(date);
                          }}
                        >
                          +{count}
                        </button>
                      ))}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {data && view === 'week' && onPhone && (
          <div className="cal-list-scroll">
            {currentWeek.map((date) => {
              const items = entriesOnDay(visibleEntries, date);
              return (
                <section key={date} className="cal-list-day" aria-label={dayAriaLabel(date)}>
                  <div className="cal-day-bar">
                    <h3 className={date === todayIso ? 'cal-day-heading is-today' : 'cal-day-heading'}>{dayHeading(date, todayIso)}</h3>
                    <Button small icon="plus" iconOnly onClick={() => openEntry({ date })}>Add</Button>
                  </div>
                  {items.length ? (
                    <ul className="cal-agenda-list">
                      {items.map((entry) => (
                        <li key={entry.key}>
                          <ListRow entry={entry} date={date} calendars={calendars} onSelect={selectEntry} />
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

        {data && view === 'list' && (
          <div className="cal-list-scroll">
            {listDates.length ? (
              <div className="cal-list-grid">
                {listDates.map(({ date, items }) => (
                  <section key={date} className="cal-list-day" aria-label={dayAriaLabel(date)}>
                    <div className="cal-day-bar">
                      <h3 className={date === todayIso ? 'cal-day-heading is-today' : 'cal-day-heading'}>{dayHeading(date, todayIso)}</h3>
                      <Button small variant="ghost" icon="plus" iconOnly onClick={() => openEntry({ date })}>
                        Add
                      </Button>
                    </div>
                    <ul className="cal-agenda-list">
                      {items.map((entry) => (
                        <li key={entry.key}>
                          <ListRow entry={entry} date={date} calendars={calendars} onSelect={selectEntry} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            ) : (
              <p className="empty-line cal-pad">Nothing in the next four weeks.</p>
            )}
          </div>
        )}
      </div>

      {popover && <EntryPopover anchor={popover} calendars={calendars} onClose={() => setPopover((open) => (open === popover ? null : open))} />}

      {moreDay && (
        <Dialog label={dayAriaLabel(moreDay)} onClose={() => setMoreDay(null)}>
          <div className="modal-header">
            <h2 className="modal-title">{dayHeading(moreDay, todayIso)}</h2>
            <Button
              small
              variant="primary"
              icon="plus"
              iconOnly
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
                    date={moreDay}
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
  date,
  calendars,
  onSelect,
}: {
  entry: CalendarEntry;
  date: IsoDate;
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
      data-cal-entry={entry.key}
      data-cal-entry-date={date}
      style={entryStyle(entry, calendars)}
      onClick={(e) => onSelect(entry, e)}
    >
      <span className="cal-list-time num">{formatTimeRange(entry, date)}</span>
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
