// Turns spoken dates and times ("tomorrow at 3", "friday at 9:30 in the morning", "in 20 minutes") into a time.
// All times are the phone's local time.

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_SHORT = MONTHS.map((m) => m.slice(0, 3));
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty five": 45, "forty-five": 45, an: 1, a: 1,
};

export interface When {
  /** Milliseconds since 1970, local time. */
  at: number;
  /** The words that said it, so the rest of the sentence can be read without them. */
  spans: [number, number][];
}

const ORD = "(?:st|nd|rd|th)?";
/** "The 13th Avenue clinic" is a street, not the 13th. */
const STREET = "avenue|ave|street|st|road|rd|drive|dr|place|pl|lane|ln|way|boulevard|blvd|court|ct|parkway|pkwy|circle|cir|highway|hwy";
/** Dates before weekdays, so "Friday December 11" means December 11. */
const DAY_PATTERNS: { re: RegExp; day: (m: RegExpExecArray, now: Date) => Date | null }[] = [
  { re: /\b(?:the )?day after tomorrow\b/, day: (_m, n) => addDays(n, 2) },
  { re: /\btomorrow(?: morning| afternoon| evening| night)?\b|\btmrw\b/, day: (_m, n) => addDays(n, 1) },
  { re: /\b(?:today|tonight|this (?:morning|afternoon|evening))\b/, day: (_m, n) => startOfDay(n) },
  {
    re: new RegExp(`\\b(?:on )?(${MONTHS.join("|")}|${MONTH_SHORT.join("|")})\\.? (\\d{1,2})${ORD}\\b(?:,? (\\d{4})\\b)?`),
    day: (m, n) => monthDay(n, MONTH_SHORT.indexOf(m[1]!.slice(0, 3)), Number(m[2]), false, m[3]),
  },
  {
    re: new RegExp(`\\b(?:on )?the (\\d{1,2})${ORD}(?! (?:${STREET})\\b)(?: of (${MONTHS.join("|")}))?\\b`),
    day: (m, n) => monthDay(n, m[2] ? MONTHS.indexOf(m[2]) : n.getMonth(), Number(m[1]), !m[2]),
  },
  { re: /\b(?:on )?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/, day: (m, n) => monthDay(n, Number(m[1]) - 1, Number(m[2]), false, m[3]) },
  {
    re: new RegExp(`\\b(?:on )?(?:(next|this) )?(${DAYS.join("|")})s?\\b`),
    day: (m, n) => {
      const want = DAYS.indexOf(m[2]!);
      let ahead = (want - n.getDay() + 7) % 7;
      if (m[1] === "next" && ahead === 0) ahead = 7;
      return addDays(n, ahead);
    },
  },
];

const WEEKDAY = new RegExp(`\\b(?:on )?(?:(?:next|this) )?(?:${DAYS.join("|")})s?\\b`);
const AMPM = "(a\\.? ?m\\.?|p\\.? ?m\\.?)";
const PART = "(in the morning|in the afternoon|in the evening|at night|tonight)";
/** "At 5 Main Street": a house number, not a time. */
const ADDRESS_AFTER = new RegExp(`^ (?:[a-z0-9']+ ){0,2}(?:${STREET})\\b`);
const TIME_PATTERNS: { re: RegExp; time: (m: RegExpExecArray, s: string) => { h: number; min: number; sure: boolean } | null }[] = [
  { re: /\b(?:at )?noon\b|\bmidday\b/, time: () => ({ h: 12, min: 0, sure: true }) },
  { re: /\b(?:at )?midnight\b/, time: () => ({ h: 0, min: 0, sure: true }) },
  {
    re: new RegExp(`\\b(?:at )?(half past|quarter past|quarter to|quarter till) (\\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")})(?: ${AMPM})?(?: ${PART})?`),
    time: (m) => {
      const base = toNumber(m[2]!);
      if (base == null || base < 1 || base > 12) return null;
      const [h, min] = m[1] === "half past" ? [base, 30] : m[1] === "quarter past" ? [base, 15] : [base, -15];
      return withMeridiem(h, min, m[3], m[4]);
    },
  },
  {
    re: new RegExp(`\\b(?:at |by |around |for )?(\\d{1,2})(?::(\\d{2})| (\\d{2})(?= ?(?:a\\.? ?m|p\\.? ?m)))? ?(?:o'?clock)? ?${AMPM}?(?: ${PART})?(?=$|[ ,.!?])`),
    time: (m, s) => {
      const h = Number(m[1]);
      const min = Number(m[2] ?? m[3] ?? 0);
      if (min > 59) return null;
      const bare = !m[2] && !m[3] && !m[4] && !m[5] && !/o'?clock/.test(m[0]);
      if (bare && !/^(?:at|by|around|for) /.test(m[0].trim())) return null;
      // "At 23 Broadway" and "at 5 Main Street" are addresses; a 24-hour time comes with minutes.
      if (bare && (h > 12 || ADDRESS_AFTER.test(s.slice(m.index + m[0].length)))) return null;
      if (h > 23) return null;
      if (h > 12) return m[4] ? null : { h, min, sure: true };
      return withMeridiem(h, min, m[4], m[5]);
    },
  },
  {
    re: new RegExp(`\\b(?:at )(${Object.keys(NUMBER_WORDS).filter((w) => NUMBER_WORDS[w]! <= 12 && w.length > 2).join("|")})(?: o'?clock)?(?: ${AMPM})?(?: ${PART})?\\b`),
    time: (m) => withMeridiem(NUMBER_WORDS[m[1]!]!, 0, m[2], m[3]),
  },
];
const RELATIVE = new RegExp(
  `\\bin (?:about )?(\\d+|${Object.keys(NUMBER_WORDS).join("|")}|half an?)(?: and a half)? (minutes?|mins?|hours?|hrs?)\\b`,
);
/** When there's no a.m. or p.m., 1 to 6 means afternoon and 7 to 11 means morning. */
const PM_UNTIL = 6;

/** Finds the date and time in what was said; null if no time was said. */
export function parseWhen(text: string, nowMs: number): When | null {
  const s = text.toLowerCase();
  const now = new Date(nowMs);
  const spans: [number, number][] = [];
  const rel = RELATIVE.exec(s);
  if (rel) {
    const n = rel[1]!.startsWith("half") ? 0.5 : (toNumber(rel[1]!) ?? 0) + (rel[0].includes("and a half") ? 0.5 : 0);
    const minutes = rel[2]!.startsWith("h") ? n * 60 : n;
    if (minutes > 0) return { at: nowMs + Math.round(minutes * 60_000), spans: [[rel.index, rel.index + rel[0].length]] };
  }
  let day: Date | null = null;
  let dayWord = "";
  for (const p of DAY_PATTERNS) {
    const m = p.re.exec(s);
    if (!m) continue;
    day = p.day(m, now);
    if (!day) continue;
    dayWord = m[0];
    spans.push([m.index, m.index + m[0].length]);
    break;
  }
  let time: { h: number; min: number; sure: boolean } | null = null;
  for (const p of TIME_PATTERNS) {
    // A time with a.m., p.m. or minutes beats a bare hour said earlier in the sentence.
    let guess: { t: { h: number; min: number; sure: boolean }; span: [number, number] } | null = null;
    const re = new RegExp(p.re.source, "g");
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (overlaps(spans, m.index, m.index + m[0].length)) continue;
      const t = p.time(m, s);
      if (!t) continue;
      if (t.sure) {
        guess = { t, span: [m.index, m.index + m[0].length] };
        break;
      }
      guess ??= { t, span: [m.index, m.index + m[0].length] };
    }
    if (guess) {
      time = guess.t;
      spans.push(guess.span);
      break;
    }
  }
  if (!time) return null;
  if (!day || !WEEKDAY.test(dayWord)) {
    const wd = WEEKDAY.exec(s);
    if (wd && day && !overlaps(spans, wd.index, wd.index + wd[0].length)) spans.push([wd.index, wd.index + wd[0].length]);
  }
  if (!time.sure) {
    // A bare hour: the day's own words decide morning or evening before the usual guess does.
    const h = time.h === 12 ? 12 : time.h;
    if (/tonight|evening|night|afternoon/.test(dayWord)) time = { ...time, h: (h % 12) + 12, sure: true };
    else if (/morning/.test(dayWord)) time = { ...time, h, sure: true };
    else time = { ...time, h: h === 12 ? 12 : h <= PM_UNTIL ? h + 12 : h };
  }
  const base = day ?? startOfDay(now);
  let at = atTime(base, time.h, time.min);
  if (!day && at <= nowMs) {
    // "at 9" said at 10 a.m. means 9 tonight if that's still to come, otherwise tomorrow.
    const later = time.sure ? null : atTime(base, time.h + 12, time.min);
    at = later != null && time.h < 12 && later > nowMs ? later : atTime(addDays(base, 1), time.h, time.min);
  }
  return { at, spans };
}

/** What's left of the sentence once the date and time words are taken out. */
export function withoutWhen(text: string, w: When): string {
  let out = text;
  for (const [a, b] of [...w.spans].sort((x, y) => y[0] - x[0])) out = `${out.slice(0, a)} ${out.slice(b)}`;
  return out.replace(/\s+/g, " ").trim();
}

/** "3 PM", "9:30 AM", with "tomorrow" or the weekday when it isn't today. */
export function sayTime(atMs: number, nowMs: number): string {
  const d = new Date(atMs);
  const h = d.getHours() % 12 || 12;
  const mm = d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, "0")}` : "";
  const clock = `${h}${mm} ${d.getHours() < 12 ? "AM" : "PM"}`;
  const days = Math.round((startOfDay(d).getTime() - startOfDay(new Date(nowMs)).getTime()) / 86_400_000);
  if (days === 0) return clock;
  if (days === 1) return `tomorrow at ${clock}`;
  if (days > 1 && days < 7) return `${capital(DAYS[d.getDay()]!)} at ${clock}`;
  return `${capital(MONTHS[d.getMonth()]!)} ${d.getDate()} at ${clock}`;
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function monthDay(now: Date, month: number, date: number, thisMonthOnly = false, year?: string): Date | null {
  if (month < 0 || month > 11 || date < 1 || date > 31) return null;
  if (year) {
    const y = year.length === 2 ? 2000 + Number(year) : Number(year);
    const d = new Date(y, month, date);
    return d.getMonth() === month ? d : null;
  }
  let d = new Date(now.getFullYear(), month, date);
  if (d.getMonth() !== month) return null;
  if (d < startOfDay(now)) d = thisMonthOnly ? new Date(now.getFullYear(), month + 1, date) : new Date(now.getFullYear() + 1, month, date);
  return d;
}

function atTime(day: Date, h: number, min: number): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, min).getTime();
}

function withMeridiem(h: number, min: number, ampm: string | undefined, part: string | undefined): { h: number; min: number; sure: boolean } | null {
  if (h < 1 || h > 12) return h === 0 && !ampm ? { h: 0, min, sure: true } : null;
  const pm = ampm ? ampm.startsWith("p") : part ? !/morning/.test(part) : null;
  if (pm == null) return { h, min, sure: false };
  return { h: pm ? (h % 12) + 12 : h % 12, min, sure: true };
}

function toNumber(w: string): number | null {
  if (/^\d+$/.test(w)) return Number(w);
  return NUMBER_WORDS[w] ?? null;
}

function overlaps(spans: [number, number][], a: number, b: number): boolean {
  return spans.some(([x, y]) => a < y && b > x);
}

const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);
