// Puts the planner, phone help and town events behind the Talk button, and keeps track of follow-ups like
// "take me there", "call the first one" and yes/no answers.
import type { TownEvents } from "./events";
import { INTRO } from "./greeting";
import type { LatLon } from "./geo";
import type { IncomingText, PhoneHelper, TextAppointment } from "./phone";
import type { Planner } from "./planner";
import type { Place } from "./tomtom";
import { pick, type Command } from "./voice";
import { parseWhen, sayTime } from "./when";

export interface AssistResult {
  say: string;
  /** Start directions here: a found place, or a name to search for. */
  goTo?: Place | string;
  /** Listen again right after speaking, for the answer to a question. */
  listen?: boolean;
}

type Pending = { kind: "textAppointment"; appointment: TextAppointment } | { kind: "afterCall" } | null;
type ListKind = "business" | "event" | "planner" | null;

/** A call this long or longer gets "did you book anything?" when the app comes back. */
export const CALL_ASK_MIN_MS = 20_000;
const CALL_ASK_MAX_MS = 3 * 60 * 60_000;
const AFTER_CALL_SAY = "Did you book anything on that call? Say it like dentist Friday at 3 at Sanford, or say no.";

export class Assistant {
  pending: Pending = null;
  private lastList: ListKind = null;

  constructor(
    readonly planner: Planner,
    readonly phone: PhoneHelper,
    readonly events: TownEvents,
    private readonly now: () => number = Date.now,
  ) {}

  /** Handles a command if it's one of these, otherwise null so directions handle it. */
  async handle(cmd: Command, car: LatLon | null): Promise<AssistResult | null> {
    const loose = cmd.kind === "unknown" ? cmd.heard : cmd.kind === "navigate" && cmd.guessed ? cmd.place : null;
    if (loose != null && this.pending && NO_START.test(loose)) return this.confirm(false, "", car);
    if (loose != null && this.phone.choices.length) {
      // The answer to "which one?" after "call Mike".
      const i = pick(loose);
      if (i != null) return { say: await this.phone.callPick(i) };
      if (this.phone.matchesChoice(loose)) return { say: await this.phone.call(loose, car) };
    }
    // "I need a follow-up Friday at 3" answers "did you book anything?"; it isn't a place to go.
    if (this.pending?.kind === "afterCall" && (cmd.kind === "unknown" || cmd.kind === "navigate")) {
      const heard = cmd.kind === "unknown" ? cmd.heard : cmd.place;
      if (parseWhen(heard, this.now())) return this.addAfterCall(heard, car);
    }
    switch (cmd.kind) {
      case "addAppointment": {
        if (/^add (?:it|that|this|the (?:\w+) one) to my (?:calendar|planner|schedule|appointments)/.test(cmd.text) && this.lastList === "event") {
          const i = /the (\w+) one/.exec(cmd.text)?.[1];
          const e = this.events.pick(i ? ORDINAL[i] ?? null : null);
          if (!e) return { say: "Ask what's going on in town first." };
          if (e.start <= this.now()) return { say: `${e.name} is already going on${e.end ? `, until ${sayTime(e.end, this.now())}` : ""}. Say take me there to go now.` };
          const r = await this.planner.addParsed({ title: e.name, start: e.start, place: e.venue }, car);
          return { say: r.say };
        }
        this.pending = null;
        const r = await this.planner.add(cmd.text, car);
        if (r.ok) this.lastList = "planner";
        return { say: r.say };
      }
      case "agenda":
        this.lastList = "planner";
        return { say: await this.planner.agenda(cmd.day, car) };
      case "removeAppointment":
        return { say: this.planner.remove(cmd.what) };
      case "events": {
        const say = await this.events.say(cmd.when);
        if (this.events.found.length) this.lastList = "event";
        return { say };
      }
      case "readTexts":
        return { say: this.phone.readLast() };
      case "help":
        return { say: INTRO };
      case "lookup": {
        const say = await this.phone.lookup(cmd.query, car);
        if (this.phone.found.length) this.lastList = "business";
        return { say };
      }
      case "call": {
        const say = await this.phone.call(cmd.who, car);
        if (this.phone.found.length) this.lastList = "business";
        return { say };
      }
      case "callPick":
        return { say: await this.phone.callPick(cmd.index) };
      case "saveContact":
        return { say: await this.phone.save(cmd.index) };
      case "goThere":
        return this.goThere(cmd.index);
      case "confirm":
        return this.confirm(cmd.yes, cmd.extra, car);
      default:
        return null;
    }
  }

  /** Directions started and other places like it were read out: "the second one" now means that list. */
  offer(list: readonly Place[]): void {
    this.phone.offer(list);
    if (list.length) this.lastList = "business";
  }

  /** A new text came in: what to say, and remember any appointment in it for a yes. */
  hearText(t: IncomingText): AssistResult {
    const { say, appointment } = this.phone.hearText(t);
    if (appointment) this.pending = { kind: "textAppointment", appointment };
    return { say, listen: appointment != null };
  }

  /** The app came back on screen; after a call placed from here, ask what was booked. */
  cameBack(): AssistResult | null {
    const at = this.phone.lastCallAt;
    if (at == null) return null;
    const took = this.now() - at;
    if (took < CALL_ASK_MIN_MS) return null;
    this.phone.lastCallAt = null;
    if (took > CALL_ASK_MAX_MS) return null;
    this.pending = { kind: "afterCall" };
    return { say: AFTER_CALL_SAY, listen: true };
  }

  /** When a drive starts: what's left in the planner today, then what's going on in town. */
  async driveStarted(car: LatLon | null): Promise<string | null> {
    const [plan, town] = await Promise.all([this.planner.briefing(car), this.events.briefing().catch(() => null)]);
    if (plan) this.lastList = "planner";
    else if (town) this.lastList = "event";
    return [plan, town].filter(Boolean).join(" ") || null;
  }

  /** Leave reminders; call about once a minute. */
  async tick(car: LatLon | null): Promise<string[]> {
    const said = await this.planner.tick(car);
    if (said.length) this.lastList = "planner";
    return said;
  }

  private goThere(index: number | null): AssistResult {
    if (this.lastList === "business") {
      const p = this.phone.pick(index);
      if (p) return { say: "", goTo: p };
    }
    if (this.lastList === "event") {
      const e = this.events.pick(index);
      if (e) return { say: "", goTo: e.at ? { name: e.venue ?? e.name, address: e.venue ?? "", at: e.at, poi: true } : (e.venue ?? e.name) };
    }
    if (this.planner.lastPlace) return { say: "", goTo: this.planner.lastPlace };
    return { say: "Where to? Say take me to, then the place." };
  }

  private async confirm(yes: boolean, extra: string, car: LatLon | null): Promise<AssistResult> {
    const p = this.pending;
    if (!p) return { say: yes ? "I'm not waiting on an answer right now." : "Okay." };
    if (!yes) {
      this.pending = null;
      return { say: "Okay." };
    }
    if (p.kind === "textAppointment") {
      this.pending = null;
      const r = await this.planner.addParsed(p.appointment, car);
      return { say: r.say };
    }
    if (extra && parseWhen(extra, this.now())) return this.addAfterCall(extra, car);
    return { say: "What did you book, and when? Like dentist Friday at 3.", listen: true };
  }

  private async addAfterCall(text: string, car: LatLon | null): Promise<AssistResult> {
    const r = await this.planner.add(text, car);
    if (r.ok) {
      this.pending = null;
      this.lastList = "planner";
      return { say: r.say };
    }
    return { say: r.say, listen: true };
  }
}

/** "No, they couldn't fit me in tomorrow at 3" is a no, even though it names a time. */
const NO_START = /^(?:no|nope|nah|not really|nothing|i didn't|we didn't|they couldn't|they didn't|didn't)\b/;

const ORDINAL: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, "1st": 0, "2nd": 1, "3rd": 2, "4th": 3, "5th": 4, last: -1 };
