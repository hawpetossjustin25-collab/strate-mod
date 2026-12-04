// Phone help while driving: business phone numbers from TomTom, calling contacts or businesses by name, saving a
// business to the phone's (Google) contacts, and reading incoming texts out loud.
import type { LatLon } from "./geo";
import { distanceM, miles } from "./geo";
import { findKind, plausible, rankPlaces, resolvePlace } from "./places";
import type { Place, Router } from "./tomtom";
import { parseWhen, sayTime } from "./when";

export interface Contact {
  id: string;
  name: string;
  phones: { number: string; label: string }[];
}

/** The phone's contacts and dialer. Each throws with a plain reason when Android says no. */
export interface PhonePort {
  contacts(): Promise<Contact[]>;
  /** Saves to the phone's Google account when it has one; returns that account or null. */
  save(c: { name: string; phone: string; address: string }): Promise<{ account: string | null }>;
  /** Places the call ("direct"), or opens the dialer with the number in it when calling isn't allowed ("dialer"). */
  call(number: string): Promise<"direct" | "dialer">;
}

export interface IncomingText {
  app: string;
  /** The app's name as the phone shows it, so a message from another app isn't read as a text. */
  appName?: string;
  from: string;
  text: string;
  at: number;
}

/** An appointment found in a text, waiting for a yes. */
export interface TextAppointment {
  title: string;
  start: number;
  place: string | null;
}

export const MAX_RESULTS = 3;
const SMS_APPS = new Set(["com.google.android.apps.messaging", "com.samsung.android.messaging", "com.android.mms", "com.android.messaging"]);
const MAX_READ_CHARS = 320;
/** Contact name matches scoring below this are ignored. */
export const MATCH_MIN = 0.72;
/** Two contacts this close in score are both offered. */
const TIE = 0.04;

export class PhoneHelper {
  /** The last businesses read out, for "call the first one", "save that number" and "take me there". */
  found: Place[] = [];
  /** Contacts offered when a name matched more than one. */
  choices: { name: string; number: string }[] = [];
  /** The business last called from the list, so "save that number" and "take me there" mean that one. */
  private picked = 0;
  lastText: IncomingText | null = null;
  lastCallAt: number | null = null;
  private contactCache: { at: number; list: Contact[] } | null = null;

  constructor(
    private readonly router: Router,
    private readonly phone: PhonePort | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** "Find a plumber near me": the closest few with their numbers. */
  async lookup(query: string, car: LatLon | null): Promise<string> {
    const found = await this.search(query, car);
    if (typeof found === "string") return found;
    this.found = found;
    this.picked = 0;
    this.choices = [];
    const lines = found.map((p, i) => `${i + 1}, ${p.name}${car ? `, ${miles(distanceM(car, p.at))}` : ""}, ${p.phone ? sayNumber(p.phone) : "no phone number listed"}.`);
    const n = found.length === 1 ? "one place" : `${found.length} places`;
    return `I found ${n}. ${lines.join(" ")} Say call the first one, save that number, or take me there.`;
  }

  /** "Call Mom", "call Hornbacher's", "call a plumber". Contacts first, then businesses. */
  async call(who: string, car: LatLon | null): Promise<string> {
    if (/^(?:a|an|some|any) /.test(who)) return this.lookup(who.replace(/^(?:a|an|some|any) /, ""), car);
    const chosen = this.choices.length ? matchChoices(who, this.choices) : null;
    if (chosen) return this.dial(chosen.name, chosen.number);
    if (this.phone) {
      let contacts: Contact[] = [];
      try {
        contacts = await this.contacts();
      } catch (e) {
        if (!(e instanceof Error && /denied/i.test(e.message))) return "I couldn't open your contacts right now.";
      }
      const hits = matchContacts(who, contacts);
      if (hits.length > 1) {
        this.choices = hits.map((h) => ({ name: h.name, number: h.number }));
        const same = new Set(hits.map((h) => h.name)).size < hits.length;
        const said = hits.map((h) => (same ? `${h.name} ending in ${sayNumber(h.number.replace(/\D/g, "").slice(-4))}` : h.name));
        return `I found ${said.join(" and ")}. Which one? Say the first one or the second one.`;
      }
      if (hits[0]) return this.dial(hits[0].name, hits[0].number);
    }
    const fromList = this.found.find((p) => p.phone && sameWords(p.name, who));
    if (fromList) {
      this.picked = this.found.indexOf(fromList);
      return this.dial(fromList.name, fromList.phone!, fromList.address);
    }
    const found = await this.search(who, car);
    if (typeof found === "string") return `I don't have ${who} in your contacts, and ${lowerFirst(found).replace(/^i /, "I ")}`;
    this.found = found;
    this.picked = Math.max(0, found.findIndex((p) => p.phone));
    const best = found.find((p) => p.phone);
    if (!best) return `I found ${found[0]!.name}, but there's no phone number listed for it.`;
    return this.dial(best.name, best.phone!, best.address);
  }

  /** "Call the first one": from the businesses or contacts just read out. */
  async callPick(index: number): Promise<string> {
    if (this.choices.length) {
      const c = at(this.choices, index);
      return c ? this.dial(c.name, c.number) : `I only found ${this.choices.length}.`;
    }
    const p = at(this.found, index);
    if (!p) return this.found.length ? `I only found ${this.found.length}.` : "Search for a business first, like find a plumber near me.";
    this.picked = this.found.indexOf(p);
    if (!p.phone) return `There's no phone number listed for ${p.name}.`;
    return this.dial(p.name, p.phone, p.address);
  }

  /** "Save that number": adds a business just read out to the phone's contacts. */
  async save(index: number | null): Promise<string> {
    const p = at(this.found, index ?? this.picked);
    if (!p) return "Search for a business first, like find a plumber near me. Then say save that number.";
    if (!p.phone) return `There's no phone number listed for ${p.name}, so there's nothing to save.`;
    if (!this.phone) return "Saving contacts only works in the app on your phone.";
    try {
      const { account } = await this.phone.save({ name: p.name, phone: p.phone, address: p.address });
      this.contactCache = null;
      return account ? `Saved ${p.name} to your Google contacts.` : `Saved ${p.name} to your phone's contacts. There's no Google account on this phone, so it won't show in Gmail.`;
    } catch (e) {
      return e instanceof Error && /denied/i.test(e.message)
        ? "I need permission to use your contacts. Allow it when your phone asks, then say save that number again."
        : `I couldn't save ${p.name}.`;
    }
  }

  /** Directions started with a list of places like it: "call the second one", "take me to the third one". */
  offer(list: readonly Place[]): void {
    this.found = [...list];
    this.picked = 0;
    this.choices = [];
  }

  /** Whether this names one of the contacts just offered. */
  matchesChoice(said: string): boolean {
    return matchChoices(said, this.choices) != null;
  }

  /** A business just read out, for "take me there". */
  pick(index: number | null): Place | null {
    return at(this.found, index ?? this.picked) ?? null;
  }

  /** What to say for a new text; also returns an appointment if the text looks like one. */
  hearText(t: IncomingText): { say: string; appointment: TextAppointment | null } {
    this.lastText = t;
    const body = t.text.length > MAX_READ_CHARS ? `${t.text.slice(0, MAX_READ_CHARS).replace(/\s+\S*$/, "")}...` : t.text;
    const appointment = appointmentInText(t);
    const ask = appointment ? ` That sounds like an appointment, ${sayTime(appointment.start, this.now())}. Want me to add it to your planner?` : "";
    const end = ask && !/[.!?…]$/.test(body) ? "." : "";
    const what = SMS_APPS.has(t.app) || !t.appName ? "Text" : `${t.appName} message`;
    return { say: `${what} from ${t.from}: ${body}${end}${ask}`, appointment };
  }

  readLast(): string {
    const t = this.lastText;
    return t ? `The last text was from ${t.from}: ${t.text}` : "No texts since the app opened.";
  }

  private async dial(name: string, number: string, address?: string): Promise<string> {
    if (!this.phone) return `${name}'s number is ${sayNumber(number)}. Calling only works in the app on your phone.`;
    this.choices = [];
    try {
      const how = await this.phone.call(number);
      this.lastCallAt = this.now();
      const where = address ? `, ${address.split(",")[0]}` : "";
      return how === "direct" ? `Calling ${name}${where}.` : `Opening the dialer for ${name}${where}. Tap the green button to call.`;
    } catch {
      return `I couldn't start the call to ${name}. The number is ${sayNumber(number)}.`;
    }
  }

  private async contacts(): Promise<Contact[]> {
    if (this.contactCache && this.now() - this.contactCache.at < 10 * 60_000) return this.contactCache.list;
    const list = await this.phone!.contacts();
    this.contactCache = { at: this.now(), list };
    return list;
  }

  private async search(query: string, car: LatLon | null): Promise<Place[] | string> {
    if (!car) return "I don't have your location yet. Try again once the map shows your car.";
    const q = resolvePlace(query);
    let kind: Awaited<ReturnType<typeof findKind>> = null;
    try {
      kind = await findKind(this.router, q.query, car);
    } catch {
      kind = null;
    }
    let found: Place[];
    try {
      found = kind ? kind.places : await this.router.search(q.query, car);
    } catch {
      return "I can't reach the map service right now. Try again in a minute.";
    }
    const isPoi = (p: Place) => p.poi !== false;
    const ranked = kind ? found : rankPlaces(found.filter((p) => isPoi(p) && plausible(p, q, isPoi)), q, car, isPoi);
    const withPhone = ranked.filter((p) => p.phone);
    const list = (withPhone.length ? [...withPhone, ...ranked.filter((p) => !p.phone)] : ranked).slice(0, MAX_RESULTS);
    return list.length ? list : `I couldn't find ${query} around Fargo-Moorhead.`;
  }
}

/** "701-555-1234" read digit by digit in groups, so the voice doesn't say "seven hundred one". */
export function sayNumber(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  const groups = d.length === 10 ? [d.slice(0, 3), d.slice(3, 6), d.slice(6)] : d.length === 7 ? [d.slice(0, 3), d.slice(3)] : [d];
  return groups.map((g) => g.split("").join(" ")).join(", ");
}

const LABEL = /(?:'s)? (?:(cell|mobile|work|home|office)(?: phone| number)?|at (work|home)|on (?:his |her |their )?(cell|mobile))$/;
const NICK: Record<string, string[]> = {
  mom: ["mom", "mother", "mommy", "ma", "mama"],
  dad: ["dad", "father", "daddy", "pa", "papa", "pops"],
  grandma: ["grandma", "grandmother", "nana", "granny", "gma"],
  grandpa: ["grandpa", "grandfather", "papa", "gpa"],
};

/** Contacts whose name sounds like what was said, best first; two or more only when they tie. */
export function matchContacts(said: string, contacts: readonly Contact[]): { name: string; number: string; score: number }[] {
  let who = norm(said).replace(/^(?:my|the) /, "");
  const label = LABEL.exec(who);
  const want = label ? (label[1] ?? label[2] ?? label[3])! : null;
  if (label) who = who.slice(0, label.index).trim();
  who = who.replace(/'s$/, "");
  if (!who) return [];
  const scored = contacts
    .filter((c) => c.phones.length)
    .map((c) => ({ c, score: nameScore(who, norm(c.name)) }))
    .filter((x) => x.score >= MATCH_MIN)
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top) return [];
  const topNumber = choosePhone(top.c, want);
  const ties = scored.filter((x) => x.c !== top.c && top.score - x.score <= TIE && choosePhone(x.c, want) !== topNumber).slice(0, 2);
  return [top, ...ties].map(({ c, score }) => ({ name: c.name, number: choosePhone(c, want), score }));
}

function nameScore(who: string, name: string): number {
  if (!name) return 0;
  if (name === who) return 1;
  const nick = Object.values(NICK).find((n) => n.includes(who));
  if (nick && nick.includes(name)) return 0.98;
  const nw = name.split(" ");
  const ww = who.split(" ");
  if (ww.every((w) => nw.includes(w))) return 0.95 - 0.02 * (nw.length - ww.length);
  if (nw[0] === ww[0] && ww.length === 1) return 0.9;
  const whole = similarity(who, name);
  const parts = ww.reduce((s, w) => s + Math.max(...nw.map((n) => similarity(w, n))), 0) / ww.length;
  return Math.max(whole, parts * 0.92);
}

function choosePhone(c: Contact, want: string | null): string {
  const label = want === "cell" ? "mobile" : want === "office" ? "work" : want;
  return (label && c.phones.find((p) => p.label.includes(label))) ? c.phones.find((p) => p.label.includes(label!))!.number : (c.phones.find((p) => p.label.includes("mobile")) ?? c.phones[0]!).number;
}

function matchChoices(said: string, choices: readonly { name: string; number: string }[]) {
  const who = norm(said);
  const hits = choices.filter((c) => sameWords(c.name, who));
  // "Mike" when both offered contacts are Mike still doesn't say which one.
  return hits.length === 1 ? hits[0]! : null;
}

/** Levenshtein similarity from 0 to 1. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length]! / Math.max(a.length, b.length);
}

const CUE = /\b(?:appointment|appt|scheduled|schedule|confirm(?:ed|ation)?|booked|booking|reservation|reserved|visit)\b/i;
const NAMED = /\b(?:appointment|appt|visit|reservation) (?:with|at|for) ((?:dr\.? |doctor )?[A-Z][\w.'&-]*(?: [A-Z][\w.'&-]*){0,3})/;
const NOT_PLACE_WORD = "(?!(?:Today|Tonight|Tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\b)";
const AT_PLACE = new RegExp(`\\b(?:at|@) ((?!\\d)${NOT_PLACE_WORD}[A-Z][\\w'&.-]*(?: (?:of |the |& )?${NOT_PLACE_WORD}[A-Z][\\w'&.-]*){0,4})`);

/** "Your appointment at Sanford is confirmed for Dec 5 at 3:00 PM": the appointment in a text, if it is one. */
export function appointmentInText(t: IncomingText): TextAppointment | null {
  if (!CUE.test(t.text)) return null;
  const when = parseWhen(t.text, t.at);
  if (!when || when.at <= t.at) return null;
  const named = NAMED.exec(t.text)?.[1]?.trim() ?? null;
  const place = AT_PLACE.exec(t.text)?.[1]?.trim() ?? null;
  const title = named && named !== place ? `appointment with ${named}` : `${t.from} appointment`;
  return { title, start: when.at, place };
}

const norm = (s: string) => s.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9' ]/g, " ").replace(/\s+/g, " ").trim();
const sameWords = (a: string, b: string) => {
  const aw = norm(a).split(" ");
  const bw = norm(b).replace(/^(?:the|a) /, "").split(" ");
  return bw.length > 0 && bw.every((w) => aw.includes(w));
};
const at = <T,>(list: readonly T[], index: number): T | undefined => (index < 0 ? list[list.length + index] : list[index]);
const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);
