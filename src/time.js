// Namibia uses UTC+2 for the full year.
const OFFSET = 2 * 3600_000;
const DAY = 86_400_000;

export const hourOf = (ms) => new Date(ms + OFFSET).getUTCHours();
export const startOfDay = (ms) => Math.floor((ms + OFFSET) / DAY) * DAY - OFFSET;
/** 2026-01-31T08:30, the format of <input type="datetime-local"> */
export const toLocalInput = (ms) => new Date(ms + OFFSET).toISOString().slice(0, 16);
export const formatTime = (ms) => (ms ? toLocalInput(ms).replace('T', ' ') : '');
export function fromLocalInput(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value)) return NaN;
  return Date.parse(value.slice(0, 16) + ':00+02:00');
}

export const inSendingHours = (ms, start, end) =>
  start === end || (start < end ? hourOf(ms) >= start && hourOf(ms) < end : hourOf(ms) >= start || hourOf(ms) < end);
