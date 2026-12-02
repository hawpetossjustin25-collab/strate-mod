import { bearingDeg, distanceM, METERS_PER_MILE, miles, nearestOnPath, type LatLon } from "./geo";
import { freeDriveAround, planAround, PULL_OVER_SAY, remainingTimeS } from "./guidance";
import type { ReportStore } from "./reports";
import type { Place, Route, Router } from "./tomtom";
import { findKind, isSavedPlaceWord, placesLike, plausible, rankPlaces, resolvePlace, sayOthers, streetOf } from "./places";
import { bestCommand, parseCommand, request, typedPlace, type Command } from "./voice";
import type { AssistResult } from "./assistant";
import type { BrainReply } from "./conversation";

/** Ordinary questions and conversation (src/core/conversation.ts). */
export interface Chat {
  ask(text: string): Promise<BrainReply>;
  /** Right after an answer, so a short follow-up isn't taken for a place name. */
  readonly active: boolean;
  forget(): void;
  /** Memory requests like "remember that ...": the spoken answer, or null for ordinary conversation. */
  command?(said: string): string | null;
}

export interface Fix {
  at: LatLon;
  /** Meters per second, null when the phone doesn't know. */
  speedMps: number | null;
  headingDeg: number | null;
  time: number;
}

export interface Speaker {
  say(text: string): void;
}

/** Driving starts above about 10 mph held for 8 seconds and ends after 3 minutes below about 3 mph. */
export const DRIVING_MPS = 4.5;
export const DRIVING_HOLD_MS = 8_000;
export const STOPPED_MPS = 1.4;
export const STOPPED_HOLD_MS = 3 * 60_000;
export const ARRIVED_M = 40;
export const OFF_ROUTE_M = 70;
export const ANNOUNCE_TURN_M = 250;
/** How often reports are checked again while moving. */
export const CHECK_EVERY_MS = 15_000;
export const NEARBY_M = 2 * METERS_PER_MILE;

export type Mode = "idle" | "navigating" | "pulledOver";

export interface NavState {
  mode: Mode;
  driving: boolean;
  car: LatLon | null;
  headingDeg: number | null;
  destination: Place | null;
  route: Route | null;
  /** Short way around in free drive. */
  detour: Route | null;
  lastSaid: string | null;
}

export class Navigator {
  private s: NavState = {
    mode: "idle",
    driving: false,
    car: null,
    headingDeg: null,
    destination: null,
    route: null,
    detour: null,
    lastSaid: null,
  };
  private fastSince: number | null = null;
  private slowSince: number | null = null;
  private prev: Fix | null = null;
  private suggest: ((list: Place[]) => void) | null = null;
  private lastCheck = -Infinity;
  private warned = new Set<string>();
  private spokenTurns = new Set<number>();
  private offRouteFixes = 0;
  private busy: Promise<void> = Promise.resolve();
  private listeners: ((s: NavState) => void)[] = [];
  private selfTest: (() => Promise<string>) | null = null;
  private assist: ((cmd: Command, car: LatLon | null) => Promise<AssistResult | null>) | null = null;
  private listenAgain: (() => void) | null = null;
  private chat: Chat | null = null;

  constructor(
    private readonly router: Router,
    private readonly reports: ReportStore,
    private readonly speaker: Speaker,
  ) {}

  get state(): Readonly<NavState> {
    return this.s;
  }

  onChange(fn: (s: NavState) => void): void {
    this.listeners.push(fn);
  }

  /** What "run a self test" does (Dark RSI's full round). */
  setSelfTest(fn: () => Promise<string>): void {
    this.selfTest = fn;
  }

  /** Gets the list read out after directions start ([the destination, ...places like it]) for "the second one". */
  setSuggestions(fn: (list: Place[]) => void): void {
    this.suggest = fn;
  }

  /** The planner, phone and town events: tried before directions for every command. */
  setAssistant(fn: (cmd: Command, car: LatLon | null) => Promise<AssistResult | null>, listen: () => void): void {
    this.assist = fn;
    this.listenAgain = listen;
  }

  /** Questions and conversation go here instead of "didn't understand". */
  setChat(chat: Chat): void {
    this.chat = chat;
  }

  /** Speaks a result from the assistant (a reminder, a text) and follows it up. */
  async deliver(r: AssistResult): Promise<void> {
    if (r.say) this.say(r.say);
    if (r.goTo) await (typeof r.goTo === "string" ? this.navigateTo(r.goTo) : this.navigateToPlace(r.goTo));
    if (r.listen) this.listenAgain?.();
  }

  /** Gets the route to the current destination again from where the car is. Throws if the service can't. */
  async refreshRoute(): Promise<void> {
    const car = this.s.car;
    const dest = this.s.destination;
    if (!car || !dest) throw new Error("no destination");
    this.s.route = await this.router.route(car, dest.at);
    this.spokenTurns.clear();
    this.offRouteFixes = 0;
    this.lastCheck = -Infinity;
    this.emit();
  }

  /** Waits for any route request still running. */
  settle(): Promise<void> {
    return this.busy;
  }

  async hear(heard: string): Promise<Command> {
    const cmd = parseCommand(heard);
    await this.run(cmd);
    return cmd;
  }

  /** Runs the best of the phone's guesses at what was said. */
  async hearAny(alternatives: readonly string[]): Promise<Command> {
    const cmd = bestCommand(alternatives);
    await this.run(cmd);
    return cmd;
  }

  /** `typed`: from the Where box, where a short name or address is a place to go, never conversation. */
  async run(cmd: Command, typed = false): Promise<void> {
    if (this.assist) {
      let r: AssistResult | null;
      try {
        r = await this.assist(cmd, this.s.car);
      } catch {
        r = cmd.kind === "navigate" || cmd.kind === "unknown" ? null : { say: "Sorry, that didn't work. Try again in a minute." };
      }
      if (r) return this.deliver(r);
    }
    if (typed && typedPlace(cmd)) return this.navigateTo(cmd.kind === "navigate" ? cmd.place : cmd.heard);
    if (this.chat) {
      if (cmd.kind === "unknown" && cmd.heard.trim()) return this.talk(cmd.heard);
      if (cmd.kind === "navigate" && cmd.guessed && this.chat.active) return this.talk(cmd.heard ?? cmd.place);
    }
    switch (cmd.kind) {
      case "navigate":
        return this.navigateTo(cmd.place, cmd.guessed === true);
      case "report": {
        if (!this.s.car) return this.say("I don't have your location yet.");
        this.reports.report(this.s.car);
        return this.say("Got it, the hoe cakes are marked here for 30 minutes.");
      }
      case "clear": {
        if (!this.s.car) return this.say("I don't have your location yet.");
        const n = this.reports.clearNear(this.s.car);
        return this.say(n ? "Thanks, I removed the hoe cakes report." : "There's no hoe cakes report near you.");
      }
      case "nearby":
        return this.sayNearby();
      case "pullOver":
        this.s.mode = "pulledOver";
        this.s.detour = null;
        return this.say(PULL_OVER_SAY);
      case "resume":
        if (this.s.mode !== "pulledOver") return this.say("Rerouting is already on.");
        this.s.mode = this.s.route ? "navigating" : "idle";
        this.warned.clear();
        return this.say("Rerouting is back on.");
      case "stop":
        this.s.mode = "idle";
        this.s.route = null;
        this.s.destination = null;
        this.s.detour = null;
        return this.say("Directions stopped. I'll still watch for the hoe cakes while you drive.");
      case "howFar":
        return this.sayHowFar();
      case "selfTest":
        if (!this.selfTest) return this.say("The self test isn't ready yet.");
        return this.say(await this.selfTest());
      case "unknown":
      case "addAppointment":
      case "agenda":
      case "removeAppointment":
      case "events":
      case "readTexts":
      case "lookup":
      case "call":
      case "callPick":
      case "saveContact":
      case "goThere":
      case "confirm":
        if (cmd.kind !== "unknown") return this.say("That isn't ready in this build yet.");
        return this.say(
          cmd.heard.trim()
            ? `Sorry, I heard "${cmd.heard.trim()}" but didn't understand it. Say where to go, like take me to Hornbacher's.`
            : "Sorry, I didn't catch that. Say where to go, like take me to Hornbacher's.",
        );
    }
  }

  async navigateTo(place: string, guessed = false): Promise<void> {
    const car = this.s.car;
    if (!car) return this.say("I don't have your location yet. Try again once the map shows your car.");
    if (isSavedPlaceWord(place)) {
      return this.say(`I don't have ${place.replace(/^my /, "")} saved. Say the address, like take me to 1104 2nd Ave S, Moorhead.`);
    }
    const q = resolvePlace(place);
    let kind: Awaited<ReturnType<typeof findKind>> = null;
    try {
      kind = await findKind(this.router, q.query, car);
    } catch {
      kind = null; // TomTom's category search failed: the name search below still runs
    }
    if (kind) {
      const best = kind.places[0]!;
      const street = streetOf(best.address);
      await this.navigateToPlace(best, `The closest ${kind.kind.toLowerCase()} is ${best.name}${street ? ` at ${street}` : ""}.`);
      return this.offerOthers(best, kind.places, car);
    }
    let found: Place[];
    try {
      found = await this.router.search(q.query, car);
      if (!found.length && q.query.toLowerCase() !== place.toLowerCase()) found = await this.router.search(place, car);
    } catch {
      return this.say("I can't reach the map service right now. Try again in a minute.");
    }
    const isPoi = (p: Place) => p.poi !== false;
    const best = rankPlaces(found.filter((p) => plausible(p, q, isPoi)), q, car, isPoi)[0];
    if (!best) {
      // A short sentence that wasn't a place, like "tell me a joke": it's conversation after all.
      if (guessed && this.chat) return this.talk(place);
      return this.say(
        guessed
          ? `Sorry, I heard "${place}" but couldn't find a place by that name. Say where to go, like take me to Hornbacher's.`
          : `I couldn't find ${place} around Fargo-Moorhead. Try the name with the street, like Hornbacher's on 8th Street.`,
      );
    }
    await this.navigateToPlace(best);
    return this.offerOthers(best, [], car);
  }

  /** After directions start, reads out a few other places that do the same thing, for "the second one". */
  private async offerOthers(best: Place, pool: readonly Place[], car: LatLon): Promise<void> {
    if (this.s.destination !== best) return;
    let list: Place[] = [];
    if (best.poi !== false) {
      try {
        list = await placesLike(this.router, best, pool, car);
      } catch {
        // Directions already started; the earlier list is still replaced below so "save that number" means this place.
      }
    }
    if (this.s.destination !== best) return;
    this.suggest?.(best.poi === false ? [] : [best, ...list]);
    if (list.length) this.say(sayOthers(list, car));
  }

  /** Starts directions to a place already found (a business, an event's venue, an appointment). */
  async navigateToPlace(best: Place, lead = ""): Promise<void> {
    const car = this.s.car;
    if (!car) return this.say("I don't have your location yet. Try again once the map shows your car.");
    try {
      this.s.route = await this.router.route(car, best.at);
    } catch {
      return this.say(`I found ${best.name}, but I couldn't get a route there.`);
    }
    this.s.destination = best;
    this.s.mode = this.s.mode === "pulledOver" ? "pulledOver" : "navigating";
    this.s.detour = null;
    this.warned.clear();
    this.spokenTurns.clear();
    this.offRouteFixes = 0;
    this.lastCheck = -Infinity;
    const r = this.s.route;
    this.say(`${lead ? `${lead} ` : ""}Starting directions to ${best.name}, ${miles(r.lengthM)}, about ${Math.max(1, Math.round(r.timeS / 60))} minutes.`);
    await this.check(this.s.car ?? car);
  }

  /** Feed every GPS fix here. */
  update(fix: Fix): Promise<void> {
    const heading = fix.headingDeg ?? (this.prev && distanceM(this.prev.at, fix.at) > 8 ? bearingDeg(this.prev.at, fix.at) : this.s.headingDeg);
    const speed = fix.speedMps ?? (this.prev && fix.time > this.prev.time ? distanceM(this.prev.at, fix.at) / ((fix.time - this.prev.time) / 1000) : 0);
    this.prev = fix;
    this.s.car = fix.at;
    this.s.headingDeg = heading;
    this.trackDriving(speed, fix.time);
    this.busy = this.busy.then(() => this.step(fix)).catch(() => undefined);
    this.emit();
    return this.busy;
  }

  private trackDriving(speed: number, t: number): void {
    if (speed >= DRIVING_MPS) {
      this.slowSince = null;
      this.fastSince ??= t;
      if (!this.s.driving && t - this.fastSince >= DRIVING_HOLD_MS) this.s.driving = true;
    } else {
      this.fastSince = null;
      if (speed <= STOPPED_MPS) {
        this.slowSince ??= t;
        if (this.s.driving && t - this.slowSince >= STOPPED_HOLD_MS) {
          this.s.driving = false;
          this.s.detour = null;
        }
      }
    }
  }

  private async step(fix: Fix): Promise<void> {
    const r = this.s.route;
    const dest = this.s.destination;
    if (r && dest) {
      if (distanceM(fix.at, dest.at) <= ARRIVED_M) {
        this.say(`You have arrived at ${dest.name}.`);
        this.s.route = null;
        this.s.destination = null;
        if (this.s.mode === "navigating") this.s.mode = "idle";
        return;
      }
      const hit = nearestOnPath(r.path, fix.at);
      this.offRouteFixes = hit.offsetM > OFF_ROUTE_M ? this.offRouteFixes + 1 : 0;
      if (this.offRouteFixes >= 2) {
        this.offRouteFixes = 0;
        try {
          this.s.route = await this.router.route(fix.at, dest.at);
          this.spokenTurns.clear();
          this.say("Finding a new route.");
        } catch {
          /* keep the old route until the service answers */
        }
      } else {
        this.announceTurn(r, hit.alongM);
      }
    }
    if (fix.time - this.lastCheck >= CHECK_EVERY_MS) await this.check(fix.at, fix.time);
  }

  private announceTurn(r: Route, along: number): void {
    for (const ins of r.instructions) {
      const to = ins.offsetM - along;
      if (to > 0 && to <= ANNOUNCE_TURN_M && !this.spokenTurns.has(ins.offsetM)) {
        this.spokenTurns.add(ins.offsetM);
        this.say(`In ${miles(to)}, ${lowerFirst(ins.text)}.`);
        return;
      }
    }
  }

  private async check(car: LatLon, t = this.prev?.time ?? 0): Promise<void> {
    this.lastCheck = t;
    if (this.s.mode === "pulledOver") return;
    const active = this.reports.within(car, 4 * METERS_PER_MILE);
    const fresh = active.filter((r) => !this.warned.has(r.id));
    if (!fresh.length) return;
    if (this.s.mode === "navigating" && this.s.route && this.s.destination) {
      const d = await planAround(this.router, car, this.s.destination.at, this.s.route, active);
      if (d.kind === "clear") return;
      active.forEach((r) => this.warned.add(r.id));
      if (d.kind === "rerouted") {
        this.s.route = d.route;
        this.spokenTurns.clear();
      }
      this.say(d.say);
      return;
    }
    if (!this.s.driving || this.s.headingDeg == null) return;
    const d = await freeDriveAround(this.router, car, this.s.headingDeg, active);
    if (d.kind === "clear") return;
    active.forEach((r) => this.warned.add(r.id));
    this.s.detour = d.kind === "wayAround" ? d.route : null;
    this.say(d.say);
  }

  private sayNearby(): void {
    const car = this.s.car;
    if (!car) return this.say("I don't have your location yet.");
    const near = this.reports.within(car, NEARBY_M).sort((a, b) => distanceM(car, a.at) - distanceM(car, b.at));
    const first = near[0];
    if (!first) return this.say("No hoe cakes reported within 2 miles.");
    const more = near.length > 1 ? ` ${near.length} reports within 2 miles.` : "";
    this.say(`The hoe cakes are reported ${miles(distanceM(car, first.at))} away.${more}`);
  }

  private sayHowFar(): void {
    const r = this.s.route;
    const car = this.s.car;
    if (!r || !car || !this.s.destination) return this.say("You don't have directions on.");
    const along = nearestOnPath(r.path, car).alongM;
    const min = Math.max(1, Math.round(remainingTimeS(r, car) / 60));
    this.say(`${miles(Math.max(0, r.lengthM - along))} to ${this.s.destination.name}, about ${min} minutes.`);
  }

  private async talk(heard: string): Promise<void> {
    const chat = this.chat!;
    if (/^(?:start over|new conversation|forget (?:that|it|this conversation|what i said)|change the subject)$/.test(request(heard))) {
      chat.forget();
      return this.say("Okay, starting fresh.");
    }
    const said = chat.command?.(request(heard));
    if (said) return this.say(said);
    const r = await chat.ask(heard);
    if (r.text) this.say(r.text);
    if (r.navigate) await this.navigateTo(r.navigate);
  }

  private say(text: string): void {
    this.s.lastSaid = text;
    this.speaker.say(text);
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.s);
  }
}

function lowerFirst(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}
