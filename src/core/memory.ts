// Lil Puppa's long-term memory, kept inside the app on the phone: what it has learned about the driver (people,
// places, likes, plans, facts) and short summaries of earlier conversations. Gemini and Jarvis both get the
// memories that fit the question, so either one knows "my wife's name is Sarah" next week. Memories come from the
// driver ("remember that ..."), from the brain noticing something worth keeping during a conversation, and from a
// look back over each conversation after it ends. Every save keeps the previous good copy, so a damaged store
// rolls back instead of losing everything.
import type { Check, Repair } from "./darkrsi";

export const MEMORY_KINDS = ["about_you", "person", "place", "preference", "plan", "fact"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemorySource = "you" | "learned";

export interface Memory {
  id: number;
  text: string;
  kind: MemoryKind;
  /** 1 (small detail) to 5 (always matters, like a name). */
  importance: number;
  source: MemorySource;
  created: number;
  /** Last time it was given to a brain or changed. */
  used: number;
}

export interface Summary {
  at: number;
  text: string;
}

export interface Line {
  role: "user" | "model";
  text: string;
  at: number;
}

/** What a look back over a finished conversation found. `replaces` is the id of an older memory it updates, or 0. */
export interface Learned {
  summary: string;
  memories: { replaces: number; text: string; kind: string; importance: number }[];
  /** Ids of known memories the conversation shows are no longer true ("my doctor is now Dr. Park" outdates Dr. Lee). */
  outdated?: number[];
}

/** `forgotten`: what the driver told it to forget during this conversation, to leave out of what it learns. */
export type Learner = (conversation: readonly Line[], known: readonly Memory[], forgotten: readonly string[]) => Promise<Learned>;

export interface Store {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const MEMORY_KEY = "lilpuppa.memory";
export const BACKUP_KEY = "lilpuppa.memory.bak";
export const ERASED_KEY = "lilpuppa.memory.erased";
export const MAX_MEMORIES = 300;
export const MAX_SUMMARIES = 40;
/** Finished conversations waiting for a look back (Gemini out of uses or offline). */
export const MAX_PENDING = 10;
export const MAX_SHOWN = 12;
export const SUMMARIES_SHOWN = 3;
export const MAX_TEXT = 300;
/** "Forget everything" only erases when said again within this long. */
export const ERASE_CONFIRM_MS = 30_000;
const MAX_FORGOTTEN = 50;

interface Saved {
  v: 1;
  nextId: number;
  memories: Memory[];
  summaries: Summary[];
  pending: Line[][];
  /** What the driver told it to forget, so a look back over an older conversation doesn't learn it again. */
  forgotten?: Summary[];
}

const STOP = new Set(
  "a an the and or but to of in on at for with is are was were be been am i me my mine you your we our it its this that these those what whats what's who whos who's when where how do does did can could would will should please tell about remember know".split(
    " ",
  ),
);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/'s\b/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.min(a.size, b.size);
}

/** Most of `of`'s words are in `by`. */
function covers(by: Set<string>, of: Set<string>): boolean {
  return of.size > 0 && [...of].filter((w) => by.has(w)).length / of.size >= 0.6;
}

/**
 * The summary says the forgotten fact: all of the fact's names ("Biscuit", "Monday") and most of its words, or every
 * word when it names nothing. A summary about a different detail (Wednesday, or the vet, not baths) is kept.
 */
function restates(summary: Set<string>, fact: string): boolean {
  const all = words(fact);
  const names = words(fact.split(/\s+/).slice(1).filter((w) => /^[A-Z]/.test(w)).join(" "));
  if (!names.size) return [...all].every((w) => summary.has(w));
  return [...names].every((w) => summary.has(w)) && covers(summary, all);
}

/** Everything but the one detail that changed ("your dentist is Lee" and "my dentist is now Park"). */
function sameSubject(by: Set<string>, of: Set<string>): boolean {
  const hits = [...of].filter((w) => by.has(w)).length;
  return hits > 0 && hits >= Math.min(Math.ceil(of.size * 0.6), of.size - 1);
}

function sameWords(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((w) => b.has(w));
}

/** The same memory said again: the same words, or one word more or less ("tacos" / "tacos, really"). "Alex plays hockey" and "Ben plays hockey" differ by two words, so both are kept. */
function repeats(a: Set<string>, b: Set<string>): boolean {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (!small.size || big.size - small.size > 1) return false;
  for (const w of small) if (!big.has(w)) return false;
  return true;
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

function isKind(k: unknown): k is MemoryKind {
  return typeof k === "string" && (MEMORY_KINDS as readonly string[]).includes(k);
}

function clampImportance(n: unknown): number {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(5, Math.max(1, v)) : 3;
}

function validMemory(m: unknown): m is Memory {
  const x = m as Memory;
  return (
    !!x &&
    Number.isInteger(x.id) &&
    typeof x.text === "string" &&
    x.text.length > 0 &&
    isKind(x.kind) &&
    typeof x.importance === "number" &&
    (x.source === "you" || x.source === "learned") &&
    typeof x.created === "number" &&
    typeof x.used === "number"
  );
}

function validLine(l: unknown): l is Line {
  const x = l as Line;
  return !!x && (x.role === "user" || x.role === "model") && typeof x.text === "string" && typeof x.at === "number";
}

function parse(raw: string | null): Saved | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<Saved>;
    if (d.v !== 1 || !Array.isArray(d.memories) || !Array.isArray(d.summaries) || !Array.isArray(d.pending)) return null;
    if (!d.memories.every(validMemory)) return null;
    const summaries = d.summaries.filter((s): s is Summary => !!s && typeof s.text === "string" && typeof s.at === "number");
    const pending = d.pending.filter((c): c is Line[] => Array.isArray(c) && c.every(validLine));
    const nextId = Math.max(Number(d.nextId) || 1, ...d.memories.map((m) => m.id + 1));
    const forgotten = (Array.isArray(d.forgotten) ? d.forgotten : []).filter((s): s is Summary => !!s && typeof s.text === "string" && typeof s.at === "number");
    return { v: 1, nextId, memories: d.memories, summaries, pending, forgotten };
  } catch {
    return null;
  }
}

/** A memory request the driver said out loud, or null when it's ordinary conversation. */
export type MemoryRequest =
  | { kind: "remember"; text: string }
  | { kind: "recall" }
  | { kind: "forget"; text: string }
  | { kind: "forgetAll" }
  | { kind: "bringBack" };

export function parseMemoryRequest(said: string): MemoryRequest | null {
  const t = said.trim().replace(/[.!?]+$/, "");
  const low = t.toLowerCase();
  if (/^(?:forget|erase|delete|clear|wipe)(?: out)? (?:everything|all)(?: (?:you know|you remember|you've learned|about me|of my memories|my memories|memories))*$/.test(low))
    return { kind: "forgetAll" };
  if (/^(?:erase|delete|clear|wipe) (?:all )?(?:of )?(?:my|your) memor(?:y|ies)$/.test(low)) return { kind: "forgetAll" };
  if (/^(?:bring back|restore|undo erasing|get back) (?:my|your|the) memor(?:y|ies)$/.test(low)) return { kind: "bringBack" };
  if (/^what (?:do|else do) you (?:remember|know) about me$|^what have you (?:learned|remembered) about me$|^what do you remember$|^(?:list|read|tell me) (?:my|your) memories$/.test(low))
    return { kind: "recall" };
  // "remember to buy milk at 5" is a to-do, not something about the driver: the conversation handles it.
  const r = /^(?:please )?(?:remember|don't forget|do not forget|keep in mind|note|make a note)(?: that| this)?[,:]? (.+)$/i.exec(t);
  if (r && !/^to\b/i.test(r[1]!)) return { kind: "remember", text: r[1]! };
  const f = /^(?:forget|stop remembering|don't remember|delete the memory|erase the memory)(?: that| about| the memory that| the memory about)? (.+)$/i.exec(t);
  if (f && !/^(?:that|it|this conversation|what i said|everything)$/i.test(f[1]!)) return { kind: "forget", text: f[1]! };
  return null;
}

/** "my wife's name is Sarah" said as "remember my wife's name is Sarah" is kept as "Your wife's name is Sarah". */
export function secondPerson(text: string): string {
  const swaps: Record<string, string> = { i: "you", "i'm": "you're", im: "you're", me: "you", my: "your", mine: "yours", myself: "yourself", am: "are", "i've": "you've", "i'll": "you'll", "i'd": "you'd" };
  const out = clean(text)
    .split(" ")
    .map((w) => {
      const m = /^([A-Za-z']+)(.*)$/.exec(w);
      if (!m) return w;
      const rep = swaps[m[1]!.toLowerCase()];
      return rep ? rep + m[2] : w;
    })
    .join(" ");
  return out.charAt(0).toUpperCase() + out.slice(1);
}

export class LongMemory {
  private memories: Memory[] = [];
  private summaries: Summary[] = [];
  private pending: Line[][] = [];
  private forgotten: Summary[] = [];
  private nextId = 1;
  private eraseAskedAt = -Infinity;
  private learning: Promise<number> | null = null;
  /** How the store was found at start-up, for the self-test. */
  loadedFrom: "main" | "backup" | "empty" = "empty";
  lastLearnError: string | null = null;

  constructor(
    private readonly store: Store,
    private learner: Learner | null = null,
    private readonly now: () => number = Date.now,
  ) {
    this.load();
  }

  /** Bumped by every erase, so a look back already running can't bring erased memories back. */
  private epoch = 0;

  setLearner(learner: Learner): void {
    this.learner = learner;
  }

  all(): readonly Memory[] {
    return this.memories;
  }

  recentSummaries(): readonly Summary[] {
    return this.summaries;
  }

  waiting(): number {
    return this.pending.length;
  }

  /** Adds a memory, or updates the one it repeats ("your wife is Sarah" twice is one memory). */
  remember(text: string, kind: MemoryKind = "fact", source: MemorySource = "you", importance = 3, replaces = 0): Memory | null {
    const t = clean(text);
    if (!t) return null;
    const w = words(t);
    const old = (replaces && this.memories.find((m) => m.id === replaces)) || this.memories.find((m) => repeats(words(m.text), w));
    const at = this.now();
    if (old) {
      // A learned guess that repeats the driver's own words never rewrites them.
      if (old.source === "you" && source === "learned") {
        old.used = at;
        this.save();
        return old;
      }
      old.text = t;
      // An update that now says exactly what another memory says merges the two.
      const copies = this.memories.filter((m) => m !== old && sameWords(words(m.text), w));
      if (copies.some((m) => m.source === "you")) old.source = "you";
      this.memories = this.memories.filter((m) => !copies.includes(m));
      old.kind = kind;
      old.importance = Math.max(old.importance, clampImportance(importance));
      if (source === "you") old.source = "you";
      old.used = at;
      this.save();
      return old;
    }
    const m: Memory = { id: this.nextId++, text: t, kind, importance: clampImportance(source === "you" ? Math.max(importance, 4) : importance), source, created: at, used: at };
    this.memories.push(m);
    this.trim();
    this.save();
    return m;
  }

  /** Removes the memory that best matches what was said; null when nothing matches well enough. */
  forget(what: string): Memory | null {
    // Scored by how much of what was said is in the memory, so one shared place name isn't enough.
    const w = words(what);
    let best: Memory | null = null;
    let score = 0;
    for (const m of this.memories) {
      const mw = words(m.text);
      const hits = [...w].filter((x) => mw.has(x)).length;
      if (!w.size || !mw.size || hits / w.size < 0.6) continue;
      // Ties go to the memory that is most about what was said ("my dog's real name" over "my dog's name tag").
      const s = hits / w.size + (hits / mw.size) * 0.01;
      if (s > score) [best, score] = [m, s];
    }
    if (!best) return null;
    this.memories = this.memories.filter((m) => m !== best);
    this.forgotten = [...this.forgotten, { at: this.now(), text: best.text }].slice(-MAX_FORGOTTEN);
    this.save();
    return best;
  }

  /** The first time asks to hear it again; the second time (within 30 s) erases, keeping one copy to bring back. */
  eraseAll(): "ask" | "erased" | "empty" {
    if (!this.memories.length && !this.summaries.length) return "empty";
    if (this.now() - this.eraseAskedAt > ERASE_CONFIRM_MS) {
      this.eraseAskedAt = this.now();
      return "ask";
    }
    this.eraseAskedAt = -Infinity;
    this.epoch++;
    this.write(ERASED_KEY, this.snapshot());
    this.memories = [];
    this.summaries = [];
    this.pending = [];
    this.forgotten = [];
    this.save();
    return "erased";
  }

  bringBack(): number {
    const saved = parse(this.store.get(ERASED_KEY));
    if (!saved) return 0;
    for (const m of saved.memories) this.remember(m.text, m.kind, m.source, m.importance);
    this.summaries = [...saved.summaries, ...this.summaries].sort((a, b) => a.at - b.at).slice(-MAX_SUMMARIES);
    this.save();
    return saved.memories.length;
  }

  /** The memories that matter for this question: the ones it's about, then the most important and recent. */
  recall(query: string, k = MAX_SHOWN): Memory[] {
    const q = words(query);
    const at = this.now();
    const scored = this.memories.map((m) => {
      const days = (at - m.used) / 86_400_000;
      return { m, s: overlap(words(m.text), q) * 3 + m.importance * 0.4 + (m.source === "you" ? 0.3 : 0) + Math.exp(-days / 30) * 0.5 };
    });
    return scored
      .sort((a, b) => b.s - a.s || b.m.used - a.m.used)
      .slice(0, k)
      .map((x) => x.m);
  }

  /** The memory part of a brain's instructions, empty when there's nothing to remember. */
  prompt(query: string): string {
    const mems = this.recall(query);
    const sums = this.summaries.slice(-SUMMARIES_SHOWN).reverse();
    if (!mems.length && !sums.length) return "";
    const at = this.now();
    for (const m of mems) m.used = at;
    if (mems.length) this.save();
    const lines = ["What you remember about the driver from earlier conversations (use it when it helps; don't recite it):"];
    for (const m of mems) lines.push(`- ${m.text}`);
    if (sums.length) {
      lines.push("Earlier conversations, newest first:");
      for (const s of sums) lines.push(`- ${new Date(s.at).toLocaleDateString([], { month: "short", day: "numeric" })}: ${s.text}`);
    }
    return lines.join("\n");
  }

  /** A finished conversation waits here until the brain looks back over it. */
  queue(conversation: readonly Line[]): void {
    const lines = conversation.filter(validLine).map((l) => ({ role: l.role, text: clean(l.text), at: l.at }));
    if (!lines.some((l) => l.role === "user")) return;
    this.pending = [...this.pending, lines].slice(-MAX_PENDING);
    this.save();
  }

  /** Looks back over every waiting conversation. Ones that fail stay waiting for the next try. Returns how many were learned from. */
  learnPending(): Promise<number> {
    if (!this.learning) {
      this.learning = this.learnAll().finally(() => {
        this.learning = null;
      });
    }
    return this.learning;
  }

  private async learnAll(): Promise<number> {
    if (!this.learner) return 0;
    let done = 0;
    while (this.pending.length) {
      const conv = this.pending[0]!;
      const epoch = this.epoch;
      let got: Learned;
      try {
        const started = conv[0]?.at ?? -Infinity;
        // Only what this conversation itself said: a deleted fact is never sent to Gemini on its own.
        const heard = words(conv.map((l) => l.text).join(" "));
        const forgotten = this.forgotten.filter((f) => f.at >= started && covers(heard, words(f.text))).map((f) => f.text);
        got = await this.learner(conv, this.memories, forgotten);
        this.lastLearnError = null;
      } catch (e) {
        this.lastLearnError = e instanceof Error ? e.message : String(e);
        return done;
      }
      // Everything was erased while this look back ran: what it learned is erased too.
      if (epoch !== this.epoch) return done;
      this.pending = this.pending.slice(1);
      this.apply(got, conv[conv.length - 1]?.at ?? this.now(), conv);
      done++;
    }
    return done;
  }

  /** `conv`: the conversation it was learned from; the driver's own words there may correct what they said before. */
  apply(got: Learned, at = this.now(), conv: readonly Line[] = []): void {
    const said = words(conv.filter((l) => l.role === "user").map((l) => l.text).join(" "));
    const told = conv.filter((l) => l.role === "user" && parseMemoryRequest(l.text)?.kind === "remember").map((l) => words(l.text));
    // Forgotten while (or after) this conversation happened: it isn't learned back from it, not even in the summary.
    const started = conv[0]?.at ?? -Infinity;
    const forgotten = this.forgotten.filter((f) => f.at >= started).map((f) => f.text);
    const gone = forgotten.map((f) => words(f));
    const summary = clean(typeof got.summary === "string" ? got.summary : "");
    const sw = words(summary);
    if (summary && !forgotten.some((f) => restates(sw, f))) this.summaries = [...this.summaries, { at, text: summary }].slice(-MAX_SUMMARIES);
    const kept = new Set<number>();
    for (const m of Array.isArray(got.memories) ? got.memories.slice(0, 12) : []) {
      if (!m || typeof m.text !== "string") continue;
      const mw = words(m.text);
      if (gone.some((g) => covers(mw, g) || covers(g, mw))) continue;
      const kind = isKind(m.kind) ? m.kind : "fact";
      const replaces = Number.isInteger(m.replaces) ? m.replaces : 0;
      // The driver's own words win over a guess: a learned memory never overwrites one the driver gave.
      const target = this.memories.find((x) => x.id === replaces);
      const saved = this.remember(m.text, kind, "learned", m.importance, target && target.source === "you" ? 0 : replaces);
      if (saved) kept.add(saved.id);
    }
    // Only a memory the driver talked about in this conversation can be outdated by it, and one the driver gave
    // only by another "remember that ..." about the same thing ("remember my doctor is now Dr. Park").
    const outdated = new Set(Array.isArray(got.outdated) ? got.outdated.filter((id) => Number.isInteger(id)) : []);
    this.memories = this.memories.filter((x) => {
      if (!outdated.has(x.id) || kept.has(x.id)) return true;
      const xw = words(x.text);
      return !(x.source === "you" ? told.some((l) => sameSubject(l, xw)) : sameSubject(said, xw));
    });
    this.save();
  }

  /** For the self-test: the store reads back what was saved. */
  verify(): { ok: boolean; detail: string } {
    const back = parse(this.store.get(MEMORY_KEY));
    if (!back && (this.memories.length || this.summaries.length)) return { ok: false, detail: "the saved memories can't be read back" };
    if (back && back.memories.length !== this.memories.length) return { ok: false, detail: "the saved memories don't match the ones in use" };
    const restored = this.loadedFrom === "backup" ? " (restored from the backup copy at start-up)" : "";
    const waiting = this.pending.length ? `, ${this.pending.length} conversation${this.pending.length === 1 ? "" : "s"} waiting to be learned from` : "";
    return { ok: true, detail: `${this.memories.length} memories${waiting}${restored}.` };
  }

  /** Repair: write the memories in use again; if that can't be read back, go back to the last good copy. */
  repair(): void {
    this.save();
    if (parse(this.store.get(MEMORY_KEY))) return;
    const bak = parse(this.store.get(BACKUP_KEY));
    if (bak) this.use(bak);
  }

  private load(): void {
    const main = parse(this.store.get(MEMORY_KEY));
    if (main) {
      this.use(main);
      this.loadedFrom = "main";
      return;
    }
    const bak = parse(this.store.get(BACKUP_KEY));
    if (bak) {
      this.use(bak);
      this.loadedFrom = "backup";
      this.write(MEMORY_KEY, this.snapshot());
    }
  }

  private use(d: Saved): void {
    this.memories = d.memories.map((m) => ({ ...m }));
    this.summaries = d.summaries;
    this.pending = d.pending;
    this.forgotten = d.forgotten ?? [];
    this.nextId = d.nextId;
  }

  private snapshot(): string {
    const d: Saved = { v: 1, nextId: this.nextId, memories: this.memories, summaries: this.summaries, pending: this.pending, forgotten: this.forgotten };
    return JSON.stringify(d);
  }

  /** The least important, longest unused learned memories go first; the driver's own ones last. */
  private trim(): void {
    if (this.memories.length <= MAX_MEMORIES) return;
    const keep = [...this.memories]
      .sort((a, b) => (b.source === "you" ? 1 : 0) - (a.source === "you" ? 1 : 0) || b.importance - a.importance || b.used - a.used)
      .slice(0, MAX_MEMORIES);
    const ids = new Set(keep.map((m) => m.id));
    this.memories = this.memories.filter((m) => ids.has(m.id));
  }

  private save(): void {
    const prev = this.store.get(MEMORY_KEY);
    if (prev && parse(prev)) this.write(BACKUP_KEY, prev);
    if (this.write(MEMORY_KEY, this.snapshot())) return;
    // Phone storage is full: drop the oldest summaries and waiting conversations, then try again.
    this.pending = this.pending.slice(-2);
    this.summaries = this.summaries.slice(-10);
    this.write(MEMORY_KEY, this.snapshot());
  }

  private write(key: string, value: string): boolean {
    try {
      this.store.set(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

/** The self-test check for the memory store, and its repair (rewrite, else roll back to the last good copy). */
export function memoryCheck(memory: LongMemory): { check: Check; repair: Repair } {
  return {
    check: {
      id: "memory.store",
      title: "Long-term memory",
      area: "brain",
      everyMs: 30 * 60_000,
      run: async () => {
        await memory.learnPending();
        return memory.verify();
      },
    },
    repair: { id: "memory.rewrite", fixes: "memory.store", title: "saved the memories again", apply: async () => memory.repair() },
  };
}
