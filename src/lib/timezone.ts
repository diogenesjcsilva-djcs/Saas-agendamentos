/**
 * Calendar-time helpers for provider IANA time zones.
 *
 * Booking timestamps remain UTC instants in PostgreSQL. Weekly rules and
 * exceptions are interpreted as wall-clock values in the provider's zone.
 */
export interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  date: string;
  time: string;
  weekday: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let value = formatterCache.get(timeZone);
  if (!value) {
    value = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
    formatterCache.set(timeZone, value);
  }
  return value;
}

export function getZonedDateTimeParts(instant: Date, timeZone: string): ZonedDateTimeParts {
  if (!Number.isFinite(instant.getTime())) throw new RangeError("Invalid instant");
  const parts = formatter(timeZone).formatToParts(instant);
  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = Number(part.value);
  }
  const { year, month, day, hour, minute, second } = values;
  return {
    year, month, day, hour, minute, second,
    date: `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`,
    time: `${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  };
}

export function getWeekdayForDate(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function addCalendarDays(date: string, amount: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + amount));
  return `${next.getUTCFullYear().toString().padStart(4, "0")}-${(next.getUTCMonth() + 1).toString().padStart(2, "0")}-${next.getUTCDate().toString().padStart(2, "0")}`;
}

/**
 * Converts a provider-local wall time into a UTC instant.
 * Nonexistent DST times return null. For a repeated wall time during the
 * autumn clock change, the earlier instant is chosen deterministically.
 */
export function localDateTimeToUtc(date: string, time: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time);
  if (!match || !clock) return null;

  const [, ys, mos, ds] = match;
  const [, hs, mis, ss = "0"] = clock;
  const year = Number(ys), month = Number(mos), day = Number(ds);
  const hour = Number(hs), minute = Number(mis), second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const checkDate = new Date(wallAsUtc);
  if (checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() !== month - 1 || checkDate.getUTCDate() !== day) return null;

  const candidates = new Set<number>();
  // Sampling both sides of the target captures the zone offsets on either
  // side of DST transitions, including non-hour offsets.
  for (let delta = -36 * 60; delta <= 36 * 60; delta += 30) {
    const sample = new Date(wallAsUtc + delta * 60_000);
    const local = getZonedDateTimeParts(sample, timeZone);
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const offset = localAsUtc - sample.getTime();
    candidates.add(wallAsUtc - offset);
  }

  const matches = [...candidates]
    .filter(timestamp => {
      const local = getZonedDateTimeParts(new Date(timestamp), timeZone);
      return local.date === date && local.time === time.slice(0, 5) && local.second === second;
    })
    .sort((a, b) => a - b);

  return matches.length ? new Date(matches[0]) : null;
}

export function getLocalDayBounds(date: string, timeZone: string): { start: Date; end: Date } | null {
  const start = localDateTimeToUtc(date, "00:00", timeZone);
  const end = localDateTimeToUtc(addCalendarDays(date, 1), "00:00", timeZone);
  return start && end ? { start, end } : null;
}
