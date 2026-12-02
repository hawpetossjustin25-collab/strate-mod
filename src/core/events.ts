// What's going on in Fargo-Moorhead: concerts, games and shows from Ticketmaster, and special events from the
// Downtown Fargo calendar. Read out when a drive starts and when asked.
import { FARGO_MOORHEAD, type LatLon } from "./geo";
import type { EventsWhen } from "./voice";
import { sayTime, startOfDay } from "./when";

export interface TownEvent {
  id: string;
  name: string;
  start: number;
  /** Set for events that run over several days. */
  end: number | null;
  venue: string | null;
  at: LatLon | null;
  kind: string;
  source: string;
}

export interface EventSource {
  readonly name: string;
  fetch(from: number, to: number): Promise<TownEvent[]>;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const DAY_MS = 86_400_000;
const CACHE_MS = 30 * 60_000;
export const SAY_AT_MOST = 5;
const RADIUS_MILES = 20;

export class TicketmasterSource implements EventSource {
  readonly name = "Ticketmaster";
  constructor(
    private readonly key: string,
    private readonly fetchFn: Fetch,
    private readonly near: LatLon = FARGO_MOORHEAD,
  ) {}

  async fetch(from: number, to: number): Promise<TownEvent[]> {
    const q = new URLSearchParams({
      apikey: this.key,
      latlong: `${this.near.lat},${this.near.lon}`,
      radius: String(RADIUS_MILES),
      unit: "miles",
      startDateTime: isoSeconds(from),
      endDateTime: isoSeconds(to),
      size: "50",
      sort: "date,asc",
    });
    const res = await this.fetchFn(`https://app.ticketmaster.com/discovery/v2/events.json?${q}`);
    if (!res.ok) throw new Error(`Ticketmaster answered ${res.status}`);
    const body = (await res.json()) as TicketmasterBody;
    return (body._embedded?.events ?? []).flatMap((e): TownEvent[] => {
      const start = e.dates?.start;
      const when = start?.dateTime ? Date.parse(start.dateTime) : start?.localDate ? localDate(start.localDate, start.localTime) : NaN;
      if (!e.name || !Number.isFinite(when) || start?.dateTBD || start?.timeTBA) return [];
      const v = e._embedded?.venues?.[0];
      const lat = Number(v?.location?.latitude);
      const lon = Number(v?.location?.longitude);
      return [{
        id: `tm:${e.id}`,
        name: e.name.trim(),
        start: when,
        end: null,
        venue: v?.name?.trim() ?? null,
        at: Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? { lat, lon } : null,
        kind: e.classifications?.[0]?.segment?.name ?? "Event",
        source: this.name,
      }];
    });
  }
}

/** SeatGeek's events API (platform.seatgeek.com): concerts, games and shows, with a free client_id. */
export class SeatGeekSource implements EventSource {
  readonly name = "SeatGeek";
  constructor(
    private readonly clientId: string,
    private readonly fetchFn: Fetch,
    private readonly near: LatLon = FARGO_MOORHEAD,
  ) {}

  async fetch(from: number, to: number): Promise<TownEvent[]> {
    const q = new URLSearchParams({
      client_id: this.clientId,
      lat: String(this.near.lat),
      lon: String(this.near.lon),
      range: `${RADIUS_MILES}mi`,
      "datetime_utc.gte": isoSeconds(from).replace(/Z$/, ""),
      "datetime_utc.lte": isoSeconds(to).replace(/Z$/, ""),
      per_page: "50",
      sort: "datetime_utc.asc",
    });
    const res = await this.fetchFn(`https://api.seatgeek.com/2/events?${q}`);
    if (!res.ok) throw new Error(`SeatGeek answered ${res.status}`);
    const body = (await res.json()) as SeatGeekBody;
    return (body.events ?? []).flatMap((e): TownEvent[] => {
      const when = e.datetime_utc ? Date.parse(`${e.datetime_utc}Z`) : NaN;
      const name = (e.short_title || e.title)?.trim();
      if (!name || !Number.isFinite(when) || e.datetime_tbd || e.time_tbd) return [];
      const lat = Number(e.venue?.location?.lat);
      const lon = Number(e.venue?.location?.lon);
      return [{
        id: `sg:${e.id}`,
        name,
        start: when,
        end: null,
        venue: e.venue?.name?.trim() ?? null,
        at: Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? { lat, lon } : null,
        kind: e.type === "concert" ? "Music" : e.taxonomies?.some((t) => t.name === "sports") ? "Sports" : "Event",
        source: this.name,
      }];
    });
  }
}

interface SeatGeekBody {
  events?: {
    id: number;
    title?: string;
    short_title?: string;
    datetime_utc?: string;
    datetime_tbd?: boolean;
    time_tbd?: boolean;
    type?: string;
    taxonomies?: { name?: string }[];
    venue?: { name?: string; location?: { lat?: number; lon?: number } };
  }[];
}

interface TicketmasterBody {
  _embedded?: {
    events?: {
      id: string;
      name?: string;
      dates?: { start?: { dateTime?: string; localDate?: string; localTime?: string; dateTBD?: boolean; timeTBA?: boolean } };
      classifications?: { segment?: { name?: string } }[];
      _embedded?: { venues?: { name?: string; location?: { latitude?: string; longitude?: string } }[] };
    }[];
  };
}

/** The Downtown Fargo events calendar (downtownfargo.com/events), read from its list pages. */
export class DowntownFargoSource implements EventSource {
  readonly name = "Downtown Fargo";
  constructor(
    private readonly fetchFn: Fetch,
    private readonly pages = 2,
  ) {}

  async fetch(from: number, to: number): Promise<TownEvent[]> {
    const out: TownEvent[] = [];
    for (let page = 1; page <= this.pages; page++) {
      const res = await this.fetchFn(`https://downtownfargo.com/events/${page > 1 ? `?Page=${page}` : ""}`);
      if (!res.ok) throw new Error(`Downtown Fargo answered ${res.status}`);
      const found = parseDowntownFargo(await res.text());
      out.push(...found);
      if (!found.length || found.every((e) => e.start >= to)) break;
    }
    return out.filter((e) => (e.end ?? e.start) >= from && e.start < to);
  }
}

/** Events in a Downtown Fargo list page. */
export function parseDowntownFargo(html: string): TownEvent[] {
  const out: TownEvent[] = [];
  for (const block of html.split(/<div class="event" role="listitem">/).slice(1)) {
    const start = /title="Starts ([^"]+)"/.exec(block)?.[1];
    const end = /title="Ends ([^"]+)"/.exec(block)?.[1];
    const name = /c-event-date-stub__event-name[^>]*>([\s\S]*?)<\/strong>/.exec(block)?.[1];
    const slug = /href="\/events\/([^"?]+)"/.exec(block)?.[1];
    const s = start ? parseStamp(start) : NaN;
    if (!name || !slug || !Number.isFinite(s)) continue;
    const e = end ? parseStamp(end) : NaN;
    out.push({
      id: `dtf:${slug}`,
      name: decode(name),
      start: s,
      end: Number.isFinite(e) ? e + (new Date(e).getHours() === 0 && new Date(e).getMinutes() === 0 ? DAY_MS - 1 : 0) : null,
      venue: "Downtown Fargo",
      at: null,
      kind: "Downtown",
      source: "Downtown Fargo",
    });
  }
  return out;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "December 2, 2026 at 5:30 PM" in local time. */
export function parseStamp(s: string): number {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})(?: at (\d{1,2}):(\d{2}) ?([AP]M))?$/i.exec(s.trim());
  if (!m) return NaN;
  const month = MONTHS.indexOf(m[1]!.toLowerCase());
  if (month < 0) return NaN;
  let h = m[4] ? Number(m[4]) % 12 : 0;
  if (m[6]?.toUpperCase() === "PM") h += 12;
  return new Date(Number(m[3]), month, Number(m[2]), h, Number(m[5] ?? 0)).getTime();
}

export class TownEvents {
  /** The events last read out, for "take me to the first one" and "add it to my planner". */
  found: TownEvent[] = [];
  private picked = 0;
  errors: string[] = [];
  private cache = new Map<string, { at: number; list: TownEvent[] }>();
  private briefedDay = -1;

  constructor(
    private readonly sources: readonly EventSource[],
    private readonly now: () => number = Date.now,
  ) {}

  get ready(): boolean {
    return this.sources.length > 0;
  }

  /** Events in the window, soonest first, one per name and day. */
  async list(when: EventsWhen): Promise<TownEvent[]> {
    const [from, to] = windowFor(when, this.now());
    const key = `${when}:${from}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.list;
    this.errors = [];
    const lists = await Promise.all(
      this.sources.map((s) =>
        s.fetch(from, to).catch((e: unknown) => {
          this.errors.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
          return [] as TownEvent[];
        }),
      ),
    );
    const seen = new Set<string>();
    const list = lists
      .flat()
      .filter((e) => (e.end ?? e.start) >= from && e.start < to)
      .sort((a, b) => (a.end != null) === (b.end != null) ? a.start - b.start : a.end != null ? 1 : -1)
      .filter((e) => {
        const k = `${e.name.toLowerCase()}|${startOfDay(new Date(e.start)).getTime()}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    if (this.errors.length < this.sources.length) this.cache.set(key, { at: this.now(), list });
    return list;
  }

  /** "What's going on tonight". */
  async say(when: EventsWhen): Promise<string> {
    if (!this.sources.length) return "Town events aren't set up in this build yet.";
    const list = await this.list(when);
    const label = LABELS[when];
    if (!list.length) {
      return this.errors.length === this.sources.length ? "I can't reach the event listings right now. Try again in a few minutes." : `I don't see anything listed ${label}.`;
    }
    this.found = list.slice(0, SAY_AT_MOST);
    this.picked = 0;
    const lines = this.found.map((e, i) => `${i + 1}, ${this.line(e)}`);
    const more = list.length > SAY_AT_MOST ? ` And ${list.length - SAY_AT_MOST} more on the screen.` : "";
    return `${list.length === 1 ? "One thing" : `${list.length} things`} going on ${label}. ${lines.join(" ")}${more} Say take me to the first one, or add the first one to my planner.`;
  }

  /** Once a day, when a drive starts: the top few things going on today. */
  async briefing(): Promise<string | null> {
    if (!this.sources.length) return null;
    const day = startOfDay(new Date(this.now())).getTime();
    if (this.briefedDay === day) return null;
    this.briefedDay = day;
    const list = (await this.list("today")).filter((e) => e.end == null).slice(0, 3);
    if (!list.length) return null;
    this.found = list;
    this.picked = 0;
    return `Going on in town today: ${list.map((e) => this.line(e)).join(" ")}`;
  }

  /** The event asked about by number; with no number, the one picked last. */
  pick(index: number | null): TownEvent | null {
    const i = index ?? this.picked;
    this.picked = i;
    return (i < 0 ? this.found[this.found.length + i] : this.found[i]) ?? null;
  }

  private line(e: TownEvent): string {
    const where = e.venue ? ` at ${e.venue}` : "";
    if (e.end != null && e.end - e.start > DAY_MS) return `${e.name}${where}, through ${sayTime(e.end, this.now()).replace(/ at .*$/, "").replace(/^tomorrow$/, "tomorrow")}.`;
    return `${e.name}${where}, ${sayTime(e.start, this.now())}.`;
  }
}

const LABELS: Record<EventsWhen, string> = { today: "today", tonight: "tonight", tomorrow: "tomorrow", weekend: "this weekend", week: "this week" };

/** [from, to) for each way of asking. */
export function windowFor(when: EventsWhen, nowMs: number): [number, number] {
  const today = startOfDay(new Date(nowMs)).getTime();
  const end = today + DAY_MS;
  switch (when) {
    case "today":
      return [nowMs, end];
    case "tonight":
      return [Math.max(nowMs, today + 17 * 3_600_000), end];
    case "tomorrow":
      return [end, end + DAY_MS];
    case "week":
      return [nowMs, today + 7 * DAY_MS];
    case "weekend": {
      const dow = new Date(nowMs).getDay();
      if (dow === 6 || dow === 0) return [nowMs, today + (dow === 6 ? 2 : 1) * DAY_MS];
      const friday = today + (5 - dow) * DAY_MS;
      return [Math.max(nowMs, friday + 17 * 3_600_000), friday + 3 * DAY_MS];
    }
  }
}

function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function localDate(date: string, time?: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = (time ?? "00:00").split(":").map(Number);
  return new Date(y!, mo! - 1, d!, h ?? 0, mi ?? 0).getTime();
}

function decode(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;|&#8217;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}
