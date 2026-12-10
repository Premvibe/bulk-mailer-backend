import { config } from '../config.js';

// Daily caps reset at midnight in the organisation's timezone (IST), not UTC.
export function dayKey(date = new Date(), timeZone = config.timezone) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export const minutesAgo = (n, now = new Date()) => new Date(now.getTime() - n * 60_000);
export const daysFrom = (n, from = new Date()) => new Date(from.getTime() + n * 86_400_000);
