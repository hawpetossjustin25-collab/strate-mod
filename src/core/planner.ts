// The daily planner: appointments said out loud or typed, plus the phone's own calendar. When driving starts it
// reads out what's left today, and before each appointment it says when to leave, going by TomTom's live traffic.
import { FARGO_MOORHEAD, type LatLon } from "./geo";
import { plausible, rankPlaces, resolvePlace } from "./places";
import type { KeyValue } from "./radio";
import type { Place, Router } from "./tomtom";
import { parseWhen, sayTime, startOfDay, withoutWhen } from "./when";

export interface Appointment {
  id: string;
  title: string;
  /** Local time in milliseconds. */
  start: number;
  /** Where it is, as said or as written in the phone's calendar. */
  place: string | null;
  /** Where TomTom found it; null when it couldn't. */
  spot: Place | null;
  source: "planner" | "phone";
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: number;
  location: string | null;
  allDay: boolean;
}

/** The phone's calendar. Both throw when the phone won't allow it. */
export interface CalendarPort {
  events(from: number, to: number): Promise<CalendarEvent[]>;
  /** Saves an event in the phone's calendar and returns its id. */
  create(e: { title: string; start: number; end: number; location: string | null }): Promise<string>;
}

/** Appointments are saved in the phone's calendar as this long. */
export const APPOINTMENT_MS = 60 * 60_000;

export const LEAVE_BUFFER_MS = 5 * 60_000;
export const HEADS_UP_MS = 10 * 60_000;
/** With no place to drive to, the reminder comes this long before. */
export const NO_PLACE_REMIND_MS = 15 * 60_000;
/** A new drive gets a briefing at most this often. */
export const BRIEF_EVERY_MS = 2 * 60 * 60_000;
/** Drive times are asked for again this often. */
export const RETIME_MS = 5 * 60_000;
const KEY = "strate-mod.planner";
const DAY_MS = 86_400_000;

interface Saved {
  items: Appointment[];
  /** Appointment id -> which reminders were said ("heads-up", "leave"). */
  said: Record<string, string[]>;
  briefedAt: number;
}

export type AddResult = { ok: true; item: Appointment; say: string } | { ok: false; say: string };

export class Planner {
  private saved: Saved;
  private phone: Appointment[] = [];
  private driveS = new Map<string, { s: number; at: number }>();
  private spots = new Map<string, Place | null>();
  private listeners: (() => void)[] = [];
  /** The appointment the last reminder was about, for "take me there". */
  lastPlace: Place | null = null;
  phoneError: string | null = null;

  constructor(
    private readonly router: Router,
    private readonly kv: KeyValue,
    private readonly calendar: CalendarPort | null = null,
    private readonly now: () => number = Date.now,
  ) {
    this.saved = load(kv);
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Planner and phone appointments that start in [from, to), soonest first; the phone's copy of a duplicate is dropped. */
  list(from: number, to: number): Appointment[] {
    const mine = this.saved.items.filter((a) => a.start >= from && a.start < to);
    const theirs = this.phone.filter((p) => p.start >= from && p.start < to && !mine.some((m) => sameAppointment(m, p)));
    return [...mine, ...theirs].sort((a, b) => a.start - b.start);
  }

  /** Reads the phone's calendar for today through the next week. */
  async refreshPhone(): Promise<void> {
    if (!this.calendar) return;
    const from = startOfDay(new Date(this.now())).getTime();
    try {
      const events = await this.calendar.events(from, from + 8 * DAY_MS);
      this.phone = events
        .filter((e) => !e.allDay && e.title.trim())
        .map((e) => ({ id: `phone:${e.id}:${e.start}`, title: e.title.trim(), start: e.start, place: e.location?.trim() || null, spot: null, source: "phone" as const }));
      this.phoneError = null;
    } catch (e) {
      this.phoneError = e instanceof Error ? e.message : String(e);
    }
    this.emit();
  }

  /** "Dentist tomorrow at 3 at Sanford": saves it and says what was saved. */
  async add(text: string, car: LatLon | null): Promise<AddResult> {
    const parsed = parseAppointment(text, this.now());
    if (!parsed.ok) return parsed;
    return this.addParsed(parsed, car);
  }

  /** Saves an appointment already split into title, time and place (from a text, an event or the planner form). */
  async addParsed(parsed: { title: string; start: number; place: string | null }, car: LatLon | null): Promise<AddResult> {
    if (parsed.start <= this.now()) return { ok: false, say: "That time has already passed." };
    const spot = parsed.place ? await this.locate(parsed.place, car) : null;
    const item: Appointment = {
      id: `a${this.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      title: parsed.title,
      start: parsed.start,
      place: parsed.place,
      spot,
      source: "planner",
    };
    this.saved.items.push(item);
    this.prune();
    this.persist();
    const inCalendar = await this.toCalendar(item);
    const where = parsed.place ? (spot ? ` at ${spot.name}` : ` at ${parsed.place}`) : "";
    const lost = parsed.place && !spot ? " I couldn't find that place on the map, so I'll remind you 15 minutes before." : "";
    const cal = inCalendar ? " It's in your phone's calendar too." : "";
    return { ok: true, item, say: `Added ${item.title}, ${sayTime(item.start, this.now())}${where}.${lost}${cal}` };
  }

  private async toCalendar(item: Appointment): Promise<boolean> {
    if (!this.calendar) return false;
    try {
      const location = item.spot ? `${item.spot.name}, ${item.spot.address}` : item.place;
      await this.calendar.create({ title: capital(item.title), start: item.start, end: item.start + APPOINTMENT_MS, location });
      return true;
    } catch (e) {
      this.phoneError = e instanceof Error ? e.message : String(e);
      return false;
    }
  }

  /** Removes the planner appointment whose title best matches; phone calendar entries stay in the phone's calendar. */
  remove(what: string): string {
    const words = keyWords(what);
    const now = this.now();
    const hit = this.saved.items
      .filter((a) => a.start >= now - 60 * 60_000)
      .map((a) => ({ a, n: keyWords(a.title).filter((w) => words.includes(w)).length }))
      .filter((x) => x.n > 0)
      .sort((x, y) => y.n - x.n || x.a.start - y.a.start)[0];
    if (!hit) {
      const onPhone = this.phone.some((p) => keyWords(p.title).some((w) => words.includes(w)));
      return onPhone ? "That one is in your phone's calendar. Remove it there." : `I don't have an appointment called ${what}.`;
    }
    return this.drop(hit.a);
  }

  /** Removes the exact planner appointment, for the Remove button. */
  removeId(id: string): string {
    const a = this.saved.items.find((x) => x.id === id);
    return a ? this.drop(a) : "That appointment is already gone.";
  }

  private drop(a: Appointment): string {
    this.saved.items = this.saved.items.filter((x) => x !== a);
    delete this.saved.said[a.id];
    this.persist();
    return `Removed ${a.title}, ${sayTime(a.start, this.now())}.`;
  }

  /** What's on a day: 0 today (only what's still ahead), 1 tomorrow. */
  async agenda(dayOffset: number, car: LatLon | null): Promise<string> {
    const now = this.now();
    const dayStart = startOfDay(new Date(now)).getTime() + dayOffset * DAY_MS;
    const items = this.list(dayOffset === 0 ? now : dayStart, dayStart + DAY_MS);
    const when = dayOffset === 0 ? "today" : dayOffset === 1 ? "tomorrow" : "that day";
    if (!items.length) return dayOffset === 0 ? "No more appointments today." : `Nothing in your planner ${when}.`;
    const lines = await Promise.all(items.map((a) => this.line(a, car, dayOffset === 0)));
    return `${items.length === 1 ? "One appointment" : `${items.length} appointments`} ${when}. ${lines.join(" ")}`;
  }

  /** Said once when a drive starts (at most every 2 hours): what's left today. Null when there's nothing to say. */
  async briefing(car: LatLon | null): Promise<string | null> {
    const now = this.now();
    if (now - this.saved.briefedAt < BRIEF_EVERY_MS) return null;
    await this.refreshPhone();
    const left = this.list(now, startOfDay(new Date(now)).getTime() + DAY_MS);
    this.saved.briefedAt = now;
    this.persist();
    if (!left.length) return null;
    return this.agenda(0, car);
  }

  /** Call every minute or so. Returns reminders to say now: a heads-up 10 minutes before it's time to leave, then "time to leave". */
  async tick(car: LatLon | null): Promise<string[]> {
    const now = this.now();
    const out: string[] = [];
    for (const a of this.list(now, now + 6 * 60 * 60_000)) {
      const said = (this.saved.said[a.id] ??= []);
      if (said.includes("leave")) continue;
      const travel = await this.travelMs(a, car);
      const leaveAt = travel == null ? a.start - NO_PLACE_REMIND_MS : a.start - travel - LEAVE_BUFFER_MS;
      if (now >= leaveAt) {
        said.push("leave", "heads-up");
        const spot = await this.spotFor(a, car);
        if (spot) this.lastPlace = spot;
        out.push(
          travel == null
            ? `Reminder: ${a.title} at ${sayTime(a.start, now)}${a.place ? `, ${a.place}` : ""}.`
            : `Time to leave for ${a.title} at ${sayTime(a.start, now)}. ${spot!.name} is ${minutes(travel)} away. Say take me there.`,
        );
      } else if (now >= leaveAt - HEADS_UP_MS && !said.includes("heads-up")) {
        said.push("heads-up");
        out.push(`Heads up: ${a.title} at ${sayTime(a.start, now)}. Leave in ${minutes(leaveAt - now)}.`);
      }
    }
    if (out.length) this.persist();
    return out;
  }

  private async line(a: Appointment, car: LatLon | null, withLeave: boolean): Promise<string> {
    const now = this.now();
    const spot = await this.spotFor(a, car);
    const where = spot ? ` at ${spot.name}` : a.place ? ` at ${a.place}` : "";
    if (!withLeave || !spot) return `${capital(a.title)} at ${sayTime(a.start, now)}${where}.`;
    const travel = await this.travelMs(a, car);
    if (travel == null) return `${capital(a.title)} at ${sayTime(a.start, now)}${where}.`;
    const leaveAt = a.start - travel - LEAVE_BUFFER_MS;
    const leave = leaveAt <= now ? "Leave now." : `Leave by ${sayTime(leaveAt, now)}.`;
    return `${capital(a.title)} at ${sayTime(a.start, now)}${where}, ${minutes(travel)} away. ${leave}`;
  }

  private async spotFor(a: Appointment, car: LatLon | null): Promise<Place | null> {
    if (a.spot) return a.spot;
    if (!a.place) return null;
    if (!this.spots.has(a.place)) this.spots.set(a.place, await this.locate(a.place, car));
    return this.spots.get(a.place) ?? null;
  }

  /** Drive time from the car, asked again every 5 minutes; null without a place, a car or a route. */
  private async travelMs(a: Appointment, car: LatLon | null): Promise<number | null> {
    const spot = await this.spotFor(a, car);
    if (!spot || !car) return null;
    const known = this.driveS.get(a.id);
    if (known && this.now() - known.at < RETIME_MS) return known.s * 1000;
    try {
      const r = await this.router.route(car, spot.at);
      this.driveS.set(a.id, { s: r.timeS, at: this.now() });
      return r.timeS * 1000;
    } catch {
      return known ? known.s * 1000 : null;
    }
  }

  private async locate(place: string, car: LatLon | null): Promise<Place | null> {
    const q = resolvePlace(place);
    const near = car ?? FARGO_MOORHEAD;
    try {
      const found = await this.router.search(q.query, near);
      const isPoi = (p: Place) => p.poi !== false;
      return rankPlaces(found.filter((p) => plausible(p, q, isPoi)), q, near, isPoi)[0] ?? null;
    } catch {
      return null;
    }
  }

  /** Keeps a week of history. */
  private prune(): void {
    const keepFrom = this.now() - 7 * DAY_MS;
    this.saved.items = this.saved.items.filter((a) => a.start >= keepFrom);
    const ids = new Set([...this.saved.items.map((a) => a.id), ...this.phone.map((a) => a.id)]);
    for (const id of Object.keys(this.saved.said)) if (!ids.has(id)) delete this.saved.said[id];
  }

  private persist(): void {
    this.kv.set(KEY, JSON.stringify(this.saved));
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

export type Parsed = { ok: true; title: string; start: number; place: string | null } | { ok: false; say: string };

const LEAD =
  /^(?:(?:please |can you |could you )?(?:remind me (?:to |about |of |that )?(?:i have )?|set (?:a |an )?(?:reminder|appointment) (?:for |to |about )?|add (?:an? )?(?:appointment|reminder)?(?: for| to| about)? ?|make (?:an? )?(?:appointment|reminder) (?:for |to )?|schedule (?:an? |my )?|book (?:an? |my )?|put (?:an? |my )?|i have (?:an? |my )?|i've got (?:an? )?|i got (?:an? )?))+/;
const TAIL = /\s*(?:to|on|in) (?:my |the )?(?:calendar|planner|appointments?(?: folder)?|schedule)\b/g;
const PLACE = /(?:^| )(?:at|@|over at|down at|out at) (?!(?:noon|midnight|night|half|quarter)\b)(?!\d{1,2}(?::\d{2})?(?: ?[ap]\.? ?m\.?| o'?clock)?(?:$| (?:at|on|for)\b))(.+)$/;
const GO_TO = /^(?:go|drive|head|stop|swing|run|get) (?:to|by|over to) (.+)$/;

/** Splits "dentist tomorrow at 3 at Sanford" into the title, the time and the place. */
export function parseAppointment(text: string, nowMs: number): Parsed {
  const s = text.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  const body = s.replace(LEAD, "").replace(TAIL, "").trim();
  const when = parseWhen(body, nowMs);
  if (!when) return { ok: false, say: "What time is it? Say something like dentist tomorrow at 3 at Sanford." };
  if (when.at <= nowMs) return { ok: false, say: "That time has already passed." };
  let rest = withoutWhen(body, when).replace(/\b(?:at|on|for)$/, "").replace(/^(?:at|on|for) /, "").trim();
  let place: string | null = null;
  const pm = PLACE.exec(rest);
  if (pm) {
    place = pm[1]!.trim();
    rest = rest.slice(0, pm.index).trim();
  }
  const go = GO_TO.exec(rest);
  if (!place && go) place = go[1]!.trim();
  const title = rest.replace(/^(?:an?|my|the) /, "").replace(/ (?:appointment )?(?:with|for)$/, "").trim() || (place ? `going to ${place}` : "appointment");
  return { ok: true, title, start: when.at, place: place && place.length > 1 ? place : null };
}

function load(kv: KeyValue): Saved {
  try {
    const raw = JSON.parse(kv.get(KEY) ?? "null") as Partial<Saved> | null;
    if (raw && Array.isArray(raw.items)) {
      return {
        items: raw.items.filter((a) => typeof a?.id === "string" && typeof a.title === "string" && Number.isFinite(a.start)),
        said: raw.said && typeof raw.said === "object" ? raw.said : {},
        briefedAt: Number.isFinite(raw.briefedAt) ? raw.briefedAt! : 0,
      };
    }
  } catch {
    /* a damaged save starts an empty planner */
  }
  return { items: [], said: {}, briefedAt: 0 };
}

const STOP = new Set(["the", "my", "a", "an", "appointment", "reminder", "at", "with", "for", "to", "of"]);
const keyWords = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w.length > 1 && !STOP.has(w));

function sameAppointment(a: Appointment, b: Appointment): boolean {
  return Math.abs(a.start - b.start) < 60_000 && keyWords(a.title).some((w) => keyWords(b.title).includes(w));
}

const minutes = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m === 1 ? "1 minute" : `${m} minutes`;
};
const capital = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
