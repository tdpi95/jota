import type { ScheduleEvent } from '../types';

/** "09:00–10:30" on `date`; a side that falls on another day is left open
 * ("22:00–", "–08:00"), and an event covering the whole day says so. */
export function eventTime(event: ScheduleEvent, date: string, allDay: string): string {
  if (event.allDay) return allDay;
  const startsToday = event.start.slice(0, 10) === date;
  const endsToday = event.end.slice(0, 10) === date;
  if (!startsToday && !endsToday) return allDay;
  const start = startsToday ? event.start.slice(11) : '';
  const end = endsToday ? event.end.slice(11) : '';
  return start === end ? start : `${start}–${end}`;
}

/** Whether the event is on that day; ending at midnight isn't the next day. */
export function isOnDay(event: ScheduleEvent, date: string): boolean {
  if (event.start.slice(0, 10) === date) return true;
  if (event.start.slice(0, 10) > date) return false;
  return event.allDay ? event.end >= date : event.end > `${date}T00:00`;
}
