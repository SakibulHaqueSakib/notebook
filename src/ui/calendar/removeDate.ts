/** Removing a note that stands for one date of a repeating meeting: the same in the calendar and in Meetings. */
import type { Desk, IsoDate, Meeting, NoteId, Result, Version } from '../../shared/types';

export const ONLY_THIS_DATE = 'Only this date goes. The series stays.';

export interface SeriesDate {
  series: NoteId;
  date: IsoDate;
}

/** The date this meeting stands for, while its series is still there. */
export async function seriesDateOf(desk: Desk, meeting: Meeting | null): Promise<SeriesDate | null> {
  if (!meeting?.series || !meeting.occurrence || !(await desk.getMeeting(meeting.series))) return null;
  return { series: meeting.series, date: meeting.occurrence };
}

/** Remove a note. A date of a series is left out too, or it would come back without its note. */
export async function removeWithDate(desk: Desk, id: NoteId, version: Version, on: SeriesDate | null): Promise<Result> {
  // First, so that Undo of the removal, the last step, brings the note back. A date that is gone from the rule needs nothing.
  const left = on ? await desk.skipOccurrence(on.series, on.date, true) : null;
  const removed = await desk.removeNote(id, version);
  if (!removed.ok && on && left?.ok) await desk.skipOccurrence(on.series, on.date, false);
  return removed;
}
