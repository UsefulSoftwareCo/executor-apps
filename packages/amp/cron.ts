// Five-field cron (minute hour day-of-month month day-of-week) evaluated in an IANA time zone.
const NAMES: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};
const RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

type Cron = { sets: Set<number>[]; domAny: boolean; dowAny: boolean };

const value = (s: string, field: number) => {
  const n = NAMES[s.toUpperCase()] ?? Number(s);
  const [lo, hi] = RANGES[field]!;
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`Cron value "${s}" is out of range ${lo}-${hi}.`);
  return n;
};

export function parseCron(expression: string): Cron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Cron needs five fields: minute hour day-of-month month day-of-week.");
  const sets = fields.map((text, field) => {
    const set = new Set<number>();
    for (const part of text.split(",")) {
      const [range, stepText] = part.split("/");
      const step = stepText === undefined ? 1 : Number(stepText);
      if (!Number.isInteger(step) || step < 1) throw new Error(`Bad cron step in "${part}".`);
      let [lo, hi] = RANGES[field]!;
      if (range !== "*") {
        const [a, b] = range!.split("-");
        lo = value(a!, field);
        hi = b === undefined ? (stepText === undefined ? lo : RANGES[field]![1]) : value(b, field);
      }
      for (let n = lo; n <= hi; n += step) set.add(field === 4 && n === 7 ? 0 : n);
    }
    return set;
  });
  return { sets, domAny: fields[2] === "*", dowAny: fields[4] === "*" };
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function checkTimeZone(timeZone: string) {
  new Intl.DateTimeFormat("en-US", { timeZone }); // throws RangeError for an unknown zone
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const wallClock = (epochMs: number, timeZone: string) => {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", minute: "numeric", hour: "numeric", day: "numeric", month: "numeric", weekday: "short",
    });
    formatters.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
  return {
    minute: Number(parts.minute), hour: Number(parts.hour), day: Number(parts.day),
    month: Number(parts.month), weekday: WEEKDAYS[parts.weekday!]!,
  };
};

// Minutes from the wall-clock minute of `epochMs` to the next minute that could fire: 0 when this
// one fires, otherwise a skip to the next hour or next day, less an hour for daylight saving.
function distance(cron: Cron, epochMs: number, timeZone: string) {
  const w = wallClock(epochMs, timeZone);
  const [min, hour, dom, mon, dow] = cron.sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  const domOk = dom.has(w.day);
  const dowOk = dow.has(w.weekday);
  // Standard cron: when both day fields are restricted, either may match.
  const dayOk = mon.has(w.month) && (cron.domAny || cron.dowAny ? domOk && dowOk : domOk || dowOk);
  if (!dayOk) return Math.max(1, (23 - w.hour) * 60 + (60 - w.minute) - 60);
  if (!hour.has(w.hour)) return 60 - w.minute;
  return min.has(w.minute) ? 0 : 1;
}

const MINUTE = 60_000;

// The latest minute in (afterMs, upToMs] at which the cron fires, or null. Looks back at most a day.
export function lastFiring(cron: Cron, timeZone: string, afterMs: number, upToMs: number) {
  const start = Math.max(afterMs, upToMs - 24 * 60 * MINUTE);
  for (let t = Math.floor(upToMs / MINUTE) * MINUTE; t > start; t -= MINUTE) {
    if (distance(cron, t, timeZone) === 0) return t;
  }
  return null;
}

// The first minute after `afterMs` at which the cron fires, within about five years, or null.
export function nextFiring(cron: Cron, timeZone: string, afterMs: number) {
  const end = afterMs + 5 * 366 * 24 * 60 * MINUTE;
  for (let t = Math.floor(afterMs / MINUTE) * MINUTE + MINUTE; t < end; ) {
    const skip = distance(cron, t, timeZone);
    if (skip === 0) return t;
    t += skip * MINUTE;
  }
  return null;
}
