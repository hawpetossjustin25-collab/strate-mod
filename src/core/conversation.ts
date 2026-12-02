// Ordinary questions and conversation: anything that isn't a directions, planner, phone or events command goes to
// an AI brain with the last few turns, so follow-ups like "what about tomorrow?" make sense. Gemini answers first;
// when its free quota runs out or it can't be reached, Jarvis on the laptop answers through his phone link.
import type { Check, Repair } from "./darkrsi";
import { MEMORY_KINDS, parseMemoryRequest, secondPerson, type Learned, type LongMemory, type Memory, type MemoryKind } from "./memory";

export interface Turn {
  role: "user" | "model";
  text: string;
  at: number;
}

export interface BrainReply {
  text: string;
  /** The driver asked to go somewhere: start directions to this. */
  navigate?: string;
  /** Things worth keeping about the driver that the brain noticed ("my wife's name is Sarah"). */
  remember?: { text: string; kind: string; importance: number }[];
}

export type BrainFailure = "quota" | "down" | "denied" | "off";

export class BrainError extends Error {
  constructor(
    message: string,
    readonly kind: BrainFailure,
  ) {
    super(message);
  }
}

export interface Brain {
  readonly name: string;
  /** False when it can't be used at all (no key, Jarvis not linked). */
  ready(): boolean;
  reply(turns: readonly Turn[], context: string): Promise<BrainReply>;
  /** A cheap request that proves the brain can be reached, without using up its quota. */
  ping(): Promise<void>;
  /** Forget what it learned about the service (e.g. which model works), for a repair. */
  reset?(): void;
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface Store {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** Turns older than this start a new conversation. */
export const FORGET_AFTER_MS = 20 * 60_000;
/** Within this long of the last answer, a short reply like "and tomorrow?" is a follow-up, not a place. */
export const FOLLOW_UP_MS = 2 * 60_000;
export const MAX_TURNS = 16;
/** Turns of one conversation kept for the look back after it ends (the brain only sees the last MAX_TURNS). */
export const MAX_LOG = 80;
/** Longest message Jarvis's phone API takes. */
export const JARVIS_MAX_CHARS = 3900;
export const BRAIN_TIMEOUT_MS = 15_000;

export const PERSONA =
  "You are Lil Puppa, a friendly voice assistant in a car app for a driver in Fargo-Moorhead (North Dakota and " +
  "Minnesota). Everything you write is read aloud while the person drives, so answer in one to three short, plain " +
  "spoken sentences: no lists, markdown, emoji, links or spelled-out URLs. Keep the conversation going naturally, " +
  "use what was said earlier for follow-up questions, and follow the driver when they change the subject. If you " +
  "don't know something current (news, scores, prices, opening hours), say so instead of guessing. Never encourage " +
  "texting, watching video or anything unsafe while driving. If the driver wants to go somewhere, call navigate " +
  "with the place or kind of place instead of describing the way. When the driver tells you something lasting about " +
  "themselves, the people and places in their life, what they like, or their plans, call remember with it written " +
  "to them (\"Your wife is Sarah\", \"You love tacos\"), and still answer.";

const NAVIGATE_TOOL = {
  functionDeclarations: [
    {
      name: "navigate",
      description: "Start turn-by-turn driving directions to a named place, an address or a kind of place (like 'pharmacy').",
      parameters: { type: "OBJECT", properties: { place: { type: "STRING", description: "What to search for on the map" } }, required: ["place"] },
    },
    {
      name: "remember",
      description: "Keep something lasting about the driver in long-term memory for later conversations.",
      parameters: {
        type: "OBJECT",
        properties: {
          text: { type: "STRING", description: "One short sentence about the driver" },
          kind: { type: "STRING", enum: [...MEMORY_KINDS] },
          importance: { type: "INTEGER", description: "1 small detail to 5 always matters" },
        },
        required: ["text", "kind", "importance"],
      },
    },
  ],
};

const LEARN_PROMPT =
  "You keep the long-term memory of Lil Puppa, a car voice assistant, about one driver. Read the finished " +
  "conversation. Write a one-sentence summary of what it was about. Then list only lasting things worth " +
  "remembering about the driver: who they are, the people and places in their life, what they like or dislike, " +
  "plans and decisions. Write each one to the driver, starting with You or Your (\"Your dentist is Dr. Lee at Sanford\", \"You love tacos\"), never \"the driver\". If it updates a " +
  "known memory, set replaces to that #id, otherwise 0. Skip small talk, trivia questions and anything already " +
  "known unchanged. Importance 1 to 5. In outdated, list the #ids of known memories this conversation shows are " +
  "no longer true, like an old doctor when the driver names a new one. Do not invent anything the driver didn't say.";

const LEARN_SCHEMA = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    memories: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { replaces: { type: "INTEGER" }, text: { type: "STRING" }, kind: { type: "STRING", enum: [...MEMORY_KINDS] }, importance: { type: "INTEGER" } },
        required: ["replaces", "text", "kind", "importance"],
      },
    },
    outdated: { type: "ARRAY", items: { type: "INTEGER" } },
  },
  required: ["summary", "memories", "outdated"],
};

/** Newest first; a model Google retires answers 404 and the next one is used. */
export const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.5-flash", "gemini-flash-latest"];

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean; functionCall?: { name?: string; args?: Record<string, unknown> } }[] } }[];
  error?: { code?: number; message?: string; status?: string };
}

export class GeminiBrain implements Brain {
  readonly name = "Gemini";
  private model: number;
  private readonly base = "https://generativelanguage.googleapis.com/v1beta/models";

  constructor(
    private readonly key: string,
    private readonly fetchFn: FetchFn = (u, i) => fetch(u, i),
    private readonly store?: Store,
  ) {
    const saved = Number(store?.get("lilpuppa.gemini.model") ?? 0);
    this.model = Number.isInteger(saved) && saved >= 0 && saved < GEMINI_MODELS.length ? saved : 0;
  }

  get modelName(): string {
    return GEMINI_MODELS[this.model]!;
  }

  ready(): boolean {
    return this.key.length > 0;
  }

  reset(): void {
    this.setModel(0);
  }

  async ping(): Promise<void> {
    if (!this.ready()) throw new BrainError("no Gemini key in this build", "off");
    const res = await withTimeout(this.fetchFn(`${this.base}/${this.modelName}?key=${encodeURIComponent(this.key)}`), BRAIN_TIMEOUT_MS);
    if (res.status === 404) {
      this.nextModel();
      throw new BrainError(`model retired, switched to ${this.modelName}`, "down");
    }
    if (!res.ok) throw failure(res.status, "Gemini");
  }

  async reply(turns: readonly Turn[], context: string): Promise<BrainReply> {
    const data = await this.generate({
      systemInstruction: { parts: [{ text: `${PERSONA}\n\n${context}` }] },
      contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
      tools: [NAVIGATE_TOOL],
      generationConfig: { maxOutputTokens: 400, temperature: 0.7 },
    });
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    let text = spoken(parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join(" "));
    const calls = parts.map((p) => p.functionCall).filter((c) => !!c);
    const remember = calls
      .filter((c) => c.name === "remember" && typeof c.args?.text === "string" && c.args.text.trim())
      .map((c) => ({ text: String(c.args!.text).trim(), kind: String(c.args!.kind ?? "fact"), importance: Number(c.args!.importance ?? 3) }));
    const nav = calls.find((c) => c.name === "navigate");
    const place = typeof nav?.args?.place === "string" ? nav.args.place.trim() : "";
    if (!text && remember.length && !place) text = "Got it, I'll remember that.";
    const extra = remember.length ? { remember } : {};
    if (place) return { text, navigate: place, ...extra };
    if (!text) throw new BrainError("Gemini sent an empty answer", "down");
    return { text, ...extra };
  }

  /** The look back over a finished conversation: a one-sentence summary and what's worth keeping long term. */
  async learn(conversation: readonly Turn[], known: readonly Memory[], forgotten: readonly string[] = []): Promise<Learned> {
    const knownLines = known.slice(-150).map((m) => `#${m.id} [${m.kind}] ${m.text}`).join("\n") || "(none yet)";
    const transcript = conversation.map((t) => `${t.role === "user" ? "Driver" : "Lil Puppa"}: ${t.text}`).join("\n");
    const data = await this.generate({
      systemInstruction: { parts: [{ text: LEARN_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: `Known memories:\n${knownLines}\n\nConversation:\n${transcript}${forgetLines(forgotten)}` }] }],
      generationConfig: { maxOutputTokens: 800, temperature: 0.2, responseMimeType: "application/json", responseSchema: LEARN_SCHEMA },
    });
    const raw = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("");
    try {
      const got = JSON.parse(raw) as Learned;
      if (typeof got.summary !== "string" || !Array.isArray(got.memories)) throw new Error("bad shape");
      return got;
    } catch {
      throw new BrainError("Gemini's look back wasn't readable", "down");
    }
  }

  private async generate(request: object): Promise<GeminiResponse> {
    if (!this.ready()) throw new BrainError("no Gemini key in this build", "off");
    const body = JSON.stringify(request);
    for (let tries = 0; tries < GEMINI_MODELS.length; tries++) {
      let res: Response;
      try {
        res = await withTimeout(
          this.fetchFn(`${this.base}/${this.modelName}:generateContent?key=${encodeURIComponent(this.key)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          }),
          BRAIN_TIMEOUT_MS,
        );
      } catch (e) {
        throw e instanceof BrainError ? e : new BrainError("can't reach Gemini", "down");
      }
      if (res.status === 404) {
        this.nextModel();
        continue;
      }
      if (!res.ok) throw failure(res.status, "Gemini");
      return (await res.json().catch(() => ({}))) as GeminiResponse;
    }
    throw new BrainError("every Gemini model this build knows is retired", "down");
  }

  private nextModel(): void {
    this.setModel((this.model + 1) % GEMINI_MODELS.length);
  }

  private setModel(i: number): void {
    this.model = i;
    this.store?.set("lilpuppa.gemini.model", String(i));
  }
}

/** Jarvis's phone link: https://<host>.trycloudflare.com/#c=<8-digit code>. */
export function parseJarvisLink(text: string): { origin: string; code: string | null } | null {
  const m = /^\s*(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+)\/?(?:#c=(\d{8}))?\s*$/i.exec(text);
  if (!m || !/\.trycloudflare\.com$/i.test(m[1]!)) return null;
  return { origin: m[1]!.toLowerCase(), code: m[2] ?? null };
}

/** Jarvis on the laptop, through the same phone link his phone app uses (same memory, tools and yes/no gate). */
export class JarvisBrain implements Brain {
  readonly name = "Jarvis";
  static readonly KEY = "lilpuppa.jarvis";

  constructor(
    private readonly store: Store,
    private readonly fetchFn: FetchFn,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly maxWaitMs = 60_000,
  ) {}

  private get link(): { origin: string; token: string } | null {
    try {
      const v = JSON.parse(this.store.get(JarvisBrain.KEY) ?? "null") as { origin?: unknown; token?: unknown } | null;
      return v && typeof v.origin === "string" && typeof v.token === "string" ? { origin: v.origin, token: v.token } : null;
    } catch {
      return null;
    }
  }

  ready(): boolean {
    return this.link !== null;
  }

  /** Pairs with a new link, or moves to a new address when the laptop's link changed (no code needed then). */
  async connect(text: string): Promise<string> {
    const parsed = parseJarvisLink(text);
    if (!parsed) return "That isn't a Jarvis phone link.";
    const old = this.link;
    if (!parsed.code) {
      if (!old) return "That link has no pairing code. Ask Jarvis for the phone link and paste all of it.";
      this.save(parsed.origin, old.token);
      return "Got Jarvis's new address.";
    }
    const res = await this.fetchFn(`${parsed.origin}/api/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: parsed.code, name: "Lil Puppa", kind: "app" }),
    });
    const data = (await res.json().catch(() => ({}))) as { token?: string };
    if (!res.ok || !data.token) return "Jarvis turned down that code. Ask him for a new phone link.";
    this.save(parsed.origin, data.token);
    return "Connected to Jarvis. When Gemini can't answer, Jarvis will.";
  }

  async ping(): Promise<void> {
    const link = this.link;
    if (!link) throw new BrainError("Jarvis isn't linked", "off");
    const res = await withTimeout(this.fetchFn(`${link.origin}/api/hello`, { headers: this.auth(link) }), BRAIN_TIMEOUT_MS);
    const data = (await res.json().catch(() => ({}))) as { paired?: boolean };
    if (!res.ok) throw new BrainError("can't reach Jarvis", "down");
    if (!data.paired) throw new BrainError("Jarvis doesn't know this phone anymore", "denied");
  }

  async reply(turns: readonly Turn[], context: string): Promise<BrainReply> {
    const link = this.link;
    if (!link) throw new BrainError("Jarvis isn't linked", "off");
    const last = (turns[turns.length - 1]?.text ?? "").slice(0, JARVIS_MAX_CHARS - 200);
    const earlier = turns.slice(-7, -1).map((t) => `${t.role === "user" ? "Driver" : "Lil Puppa"}: ${t.text}`).join("\n");
    // The question always goes whole; the background is shortened to fit what's left of Jarvis's limit.
    const room = JARVIS_MAX_CHARS - last.length - 1;
    const intro = `[Asked through Lil Puppa while driving. Answer in one to three short spoken sentences. `;
    const ctx = `${intro}${context}`.slice(0, Math.max(intro.length, room - 1)) + "]";
    const past = earlier ? `\n[Earlier in this conversation:\n${earlier}`.slice(0, Math.max(0, room - ctx.length - 1)) : "";
    const text = `${ctx}${past ? `${past}]` : ""}\n${last}`;
    let res: Response;
    try {
      res = await withTimeout(
        this.fetchFn(`${link.origin}/api/send`, { method: "POST", headers: { ...this.auth(link), "Content-Type": "application/json" }, body: JSON.stringify({ text }) }),
        BRAIN_TIMEOUT_MS,
      );
    } catch {
      throw new BrainError("can't reach Jarvis", "down");
    }
    if (res.status === 401 || res.status === 403) throw new BrainError("Jarvis doesn't know this phone anymore", "denied");
    if (!res.ok) throw new BrainError(`Jarvis answered ${res.status}`, "down");
    const turn = ((await res.json().catch(() => ({}))) as { turn?: string }).turn;
    if (!turn) throw new BrainError("Jarvis didn't start a turn", "down");
    const started = Date.now();
    let after = -1;
    while (Date.now() - started < this.maxWaitMs) {
      const left = this.maxWaitMs - (Date.now() - started);
      let r: Response;
      try {
        // Jarvis holds each poll up to 20 s; a poll that hangs past the overall wait gives up instead of blocking Talk.
        r = await withTimeout(
          this.fetchFn(`${link.origin}/api/turn?id=${encodeURIComponent(turn)}&after=${after}&wait=${Math.max(1, Math.min(20, Math.floor(left / 1000) - 2))}`, { headers: this.auth(link) }),
          Math.max(1, left),
        );
      } catch {
        throw new BrainError("Jarvis took too long", "down");
      }
      if (!r.ok) throw new BrainError(`Jarvis answered ${r.status}`, "down");
      const view = (await r.json().catch(() => ({}))) as { text?: string; done?: boolean; version?: number; ask?: unknown };
      if (view.done) {
        const said = spoken(view.text ?? "");
        if (!said) throw new BrainError("Jarvis sent an empty answer", "down");
        return { text: said };
      }
      if (view.ask) return { text: "Jarvis needs a yes or no on the laptop or his phone app for that." };
      after = typeof view.version === "number" ? view.version : after;
      await this.sleep(250);
    }
    throw new BrainError("Jarvis took too long", "down");
  }

  private auth(link: { token: string }): Record<string, string> {
    return { Authorization: `Bearer ${link.token}` };
  }

  private save(origin: string, token: string): void {
    this.store.set(JarvisBrain.KEY, JSON.stringify({ origin, token }));
  }
}

/** Circuit breaker: after repeated failures a brain is skipped for a while instead of making the driver wait. */
export class Breaker {
  private failures = 0;
  private openUntil = 0;

  constructor(
    private readonly now: () => number,
    private readonly threshold = 2,
    private readonly coolMs = 60_000,
    private readonly quotaMs = 30 * 60_000,
  ) {}

  canTry(): boolean {
    return this.now() >= this.openUntil;
  }

  success(): void {
    this.failures = 0;
    this.openUntil = 0;
  }

  failure(kind: BrainFailure): void {
    if (kind === "quota") {
      this.openUntil = this.now() + this.quotaMs;
      return;
    }
    if (++this.failures >= this.threshold) this.openUntil = this.now() + this.coolMs;
  }

  reset(): void {
    this.success();
  }
}

export const OFFLINE_SAY =
  "I can't reach my brain right now, so I can only do directions, the planner, calls and texts. Try again in a minute.";

export class Conversation {
  private turns: Turn[] = [];
  /** "Remember that ..." exchanges: kept for the look back, but not a chat, so a destination said next still goes to the map. */
  private notes: Turn[] = [];
  private readonly breakers: Breaker[];
  /** What happened on the last question, for the self-test. */
  lastOutcome: { ok: boolean; brain: string | null; detail: string; at: number } | null = null;

  constructor(
    readonly brains: readonly Brain[],
    private readonly store: Store,
    private readonly context: () => string,
    private readonly now: () => number = Date.now,
    readonly memory: LongMemory | null = null,
  ) {
    this.breakers = brains.map(() => new Breaker(now));
    this.turns = loadTurns(store, "lilpuppa.chat");
    this.notes = loadTurns(store, NOTES_KEY);
  }

  /** True right after an answer, when "and tomorrow?" means the conversation, not a place called Tomorrow. */
  get active(): boolean {
    const last = this.turns[this.turns.length - 1];
    return !!last && last.role === "model" && this.now() - last.at <= FOLLOW_UP_MS;
  }

  history(): readonly Turn[] {
    this.forgetOld();
    return this.turns;
  }

  available(): boolean {
    return this.brains.some((b) => b.ready());
  }

  async ask(text: string): Promise<BrainReply> {
    this.forgetOld();
    const question: Turn = { role: "user", text: text.trim(), at: this.now() };
    const log = [...this.turns, question].slice(-MAX_LOG);
    const turns = log.slice(-MAX_TURNS);
    const remembered = this.memory?.prompt(question.text) ?? "";
    const context = remembered ? `${this.context()}\n\n${remembered}` : this.context();
    const tried: string[] = [];
    for (const [i, brain] of this.brains.entries()) {
      if (!brain.ready() || !this.breakers[i]!.canTry()) continue;
      try {
        const r = await brain.reply(turns, context);
        this.breakers[i]!.success();
        const answer = r.text || (r.navigate ? `Okay, ${r.navigate}.` : "");
        this.turns = [...log, { role: "model" as const, text: answer, at: this.now() }].slice(-MAX_LOG);
        for (const m of r.remember ?? []) this.memory?.remember(m.text, (MEMORY_KINDS as readonly string[]).includes(m.kind) ? (m.kind as MemoryKind) : "fact", "learned", m.importance);
        this.save();
        this.lastOutcome = { ok: true, brain: brain.name, detail: `${brain.name} answered.`, at: this.now() };
        return r;
      } catch (e) {
        const kind = e instanceof BrainError ? e.kind : "down";
        this.breakers[i]!.failure(kind);
        tried.push(`${brain.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.lastOutcome = { ok: false, brain: null, detail: tried.join("; ") || "No brain is set up.", at: this.now() };
    return { text: this.available() ? OFFLINE_SAY : "This build has no brain for questions yet. Directions, the planner and calls still work." };
  }

  /** "Start over" or "new conversation": the finished one is still looked back over for long-term memory. */
  forget(): void {
    this.end();
  }

  /** A memory request ("remember that ...", "what do you remember about me"): the spoken answer, else null. */
  command(said: string): string | null {
    const m = this.memory;
    const req = parseMemoryRequest(said);
    if (!m || !req) return null;
    switch (req.kind) {
      case "remember": {
        const kept = m.remember(secondPerson(req.text), "fact", "you", 4);
        if (!kept) return "I didn't catch what to remember.";
        const answer = `Okay, I'll remember that ${lowerStart(kept.text)}.`;
        // Looked back over with the conversation, so a correction can retire the old fact.
        this.forgetOld();
        const at = this.now();
        this.notes = [...this.notes, { role: "user" as const, text: said, at }, { role: "model" as const, text: answer, at }].slice(-MAX_LOG);
        this.save();
        return answer;
      }
      case "recall": {
        const mems = m.recall("", 5);
        if (!mems.length) return "I don't remember anything about you yet. Say remember that, and then what to keep.";
        const more = m.all().length > mems.length ? ` And ${m.all().length - mems.length} more things.` : "";
        return `Here's what I remember: ${mems.map((x) => x.text.replace(/[.!?]+$/, "")).join(". ")}.${more}`;
      }
      case "forget": {
        const gone = m.forget(req.text);
        return gone ? `Okay, I forgot that ${lowerStart(gone.text).replace(/[.!?]+$/, "")}.` : "I don't have a memory like that.";
      }
      case "forgetAll": {
        const r = m.eraseAll();
        if (r === "empty") return "I don't remember anything about you yet.";
        if (r === "ask") return `That erases all ${m.all().length} things I remember about you. Say it again to erase them.`;
        // The conversation that told it is dropped unlearned, or the look back would bring it back.
        this.turns = [];
        this.notes = [];
        this.save();
        return "Okay, I erased everything I remembered about you. Say bring back my memories if that was a mistake.";
      }
      case "bringBack": {
        const n = m.bringBack();
        return n ? `Okay, I brought back ${n} memories.` : "There are no erased memories to bring back.";
      }
    }
  }

  resetBreakers(): void {
    for (const b of this.breakers) b.reset();
    for (const b of this.brains) b.reset?.();
  }

  private forgetOld(): void {
    const last = Math.max(this.turns[this.turns.length - 1]?.at ?? -Infinity, this.notes[this.notes.length - 1]?.at ?? -Infinity);
    if (last > -Infinity && this.now() - last > FORGET_AFTER_MS) this.end();
  }

  private end(): void {
    const log = [...this.turns, ...this.notes].sort((a, b) => a.at - b.at).slice(-MAX_LOG);
    if (this.memory && log.length) {
      this.memory.queue(log);
      void this.memory.learnPending();
    }
    this.turns = [];
    this.notes = [];
    this.save();
  }

  private save(): void {
    this.store.set("lilpuppa.chat", JSON.stringify(this.turns));
    this.store.set(NOTES_KEY, JSON.stringify(this.notes));
  }
}

const NOTES_KEY = "lilpuppa.chat.notes";

function loadTurns(store: Store, key: string): Turn[] {
  try {
    const saved = JSON.parse(store.get(key) ?? "[]") as Turn[];
    return Array.isArray(saved) ? saved.filter((t) => (t.role === "user" || t.role === "model") && typeof t.text === "string" && typeof t.at === "number") : [];
  } catch {
    return [];
  }
}

/** The self-test check for the conversation brain, and its repair. */
export function brainCheck(c: Conversation): { check: Check; repair: Repair } {
  return {
    check: {
      id: "brain.reach",
      title: "Conversation brain",
      area: "brain",
      everyMs: 10 * 60_000,
      applies: () => c.available(),
      run: async () => {
        const errors: string[] = [];
        for (const b of c.brains) {
          if (!b.ready()) continue;
          try {
            await b.ping();
            return { ok: true, detail: `${b.name} can be reached.` };
          } catch (e) {
            errors.push(`${b.name}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        return { ok: false, detail: errors.join("; ") };
      },
    },
    repair: { id: "brain.reset", fixes: "brain.reach", title: "reset the brains and looked for a working model", apply: async () => c.resetBreakers() },
  };
}

function lowerStart(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function failure(status: number, who: string): BrainError {
  if (status === 429) return new BrainError(`${who} is out of free uses for now`, "quota");
  if (status === 401 || status === 403) return new BrainError(`${who} turned down the key`, "denied");
  return new BrainError(`${who} answered ${status}`, "down");
}

/** Text that sounds right read aloud: no markdown, links or extra spaces. */
export function spoken(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#`>|]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new BrainError("timed out", "down")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** The driver told it to forget these, so neither the summary nor the memories may say them in any words. */
function forgetLines(forgotten: readonly string[]): string {
  if (!forgotten.length) return "";
  return `\n\nThe driver asked you to forget these. Leave them out of the summary and the memories entirely, in any wording:\n${forgotten.map((f) => `- ${f}`).join("\n")}`;
}
