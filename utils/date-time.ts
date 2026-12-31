const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_24H_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidCalendarDate(value: string): boolean {
  const m = CALENDAR_DATE_RE.exec(value.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTimeOfDay(value: string): boolean {
  return TIME_24H_RE.test(value.trim());
}

export function timeToMinutes(value: string): number {
  const m = TIME_24H_RE.exec(value.trim());
  if (!m) {
    throw new Error(`Invalid HH:mm time "${value}".`);
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

export function getTodayIstCalendarDate(nowMs: number = Date.now()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date(nowMs));
}

export function addDaysToCalendarDate(
  calendarDate: string,
  deltaDays: number,
): string {
  const m = CALENDAR_DATE_RE.exec(calendarDate.trim());
  if (!m) {
    throw new Error(`Invalid calendar date "${calendarDate}".`);
  }
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  const dt = new Date(utc);
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

export function calendarDateDifferenceDays(
  fromDate: string,
  toDate: string,
): number {
  const mFrom = CALENDAR_DATE_RE.exec(fromDate.trim());
  const mTo = CALENDAR_DATE_RE.exec(toDate.trim());
  if (!mFrom || !mTo) {
    throw new Error('Invalid calendar dates for difference calculation.');
  }
  const tFrom = Date.UTC(Number(mFrom[1]), Number(mFrom[2]) - 1, Number(mFrom[3]));
  const tTo = Date.UTC(Number(mTo[1]), Number(mTo[2]) - 1, Number(mTo[3]));
  return Math.round((tTo - tFrom) / 86_400_000);
}
