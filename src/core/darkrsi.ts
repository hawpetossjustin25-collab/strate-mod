// Dark RSI for Strate Mod: the app tests itself while it's open and repairs what breaks.
// A failed check gets a checkpoint, then repairs are tried one at a time. A repair is kept only when the failed check
// passes and every check that passed before still passes; otherwise it is undone. Any check that ever caught a problem
// joins the permanent test library and runs every round from then on. The repair that has worked best on this phone is
// tried first next time. Checks in a protected area (the driving-safety rules) can never get a repair.
import type { KeyValue } from "./radio";

export type Area = "gps" | "directions" | "search" | "traffic" | "reports" | "map" | "voice" | "radio" | "brain" | "safety";

/** Areas Dark RSI may test but never change. */
export const PROTECTED_AREAS: readonly Area[] = ["safety"];

export interface CheckResult {
  ok: boolean;
  detail: string;
}

export interface Check {
  id: string;
  title: string;
  area: Area;
  /** How often it runs on its own. */
  everyMs: number;
  /** A failure the driver should hear about if it can't be repaired. */
  critical?: boolean;
  /** False when the check doesn't make sense right now (e.g. the route check without directions). */
  applies?(): boolean;
  run(): Promise<CheckResult>;
}

export interface Repair {
  id: string;
  /** The check this repair is for. */
  fixes: string;
  title: string;
  apply(): Promise<void>;
  /** Puts things back when the repair didn't help. */
  undo?(): Promise<void>;
}

export type Status = "pass" | "fail" | "repaired" | "blocked" | "skipped";

export interface CheckState {
  id: string;
  title: string;
  area: Area;
  status: Status;
  detail: string;
  at: number;
}

export interface LibraryEntry {
  caught: number;
  firstAt: number;
  lastAt: number;
  lastDetail: string;
}

export interface JournalEntry {
  at: number;
  check: string;
  event: "failed" | "checkpoint" | "tried" | "kept" | "undone" | "blocked" | "recovered";
  repair?: string;
  detail: string;
}

export interface RoundReport {
  ran: string[];
  failed: string[];
  repaired: string[];
  blocked: string[];
}

export interface DarkRsiOptions {
  now?: () => number;
  /** A check that takes longer than this fails. */
  timeoutMs?: number;
  /** After every repair failed, wait this long before trying repairs for that check again. */
  retryMs?: number;
  /** Told once when a critical check can't be repaired, and once when it works again. */
  onProblem?: (check: Check, text: string) => void;
  onRecovered?: (check: Check, text: string) => void;
}

export const TIMEOUT_MS = 12_000;
export const RETRY_MS = 60_000;
export const JOURNAL_SIZE = 200;
const SAVE_KEY = "strate-mod.darkrsi";

interface Saved {
  library: Record<string, LibraryEntry>;
  stats: Record<string, { tries: number; kept: number }>;
  journal: JournalEntry[];
}

export class DarkRsi {
  private readonly checks = new Map<string, Check>();
  private readonly repairs: Repair[] = [];
  private readonly results = new Map<string, CheckState>();
  private readonly lastRun = new Map<string, number>();
  private readonly gaveUpAt = new Map<string, number>();
  private readonly reported = new Set<string>();
  private saved: Saved = { library: {}, stats: {}, journal: [] };
  private running: Promise<RoundReport> | null = null;
  private listeners: (() => void)[] = [];
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly retryMs: number;

  constructor(
    checks: readonly Check[],
    repairs: readonly Repair[],
    private readonly store: KeyValue,
    private readonly opts: DarkRsiOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
    this.retryMs = opts.retryMs ?? RETRY_MS;
    for (const c of checks) {
      if (this.checks.has(c.id)) throw new Error(`two checks are named ${c.id}`);
      this.checks.set(c.id, c);
    }
    for (const r of repairs) {
      const c = this.checks.get(r.fixes);
      if (!c) throw new Error(`repair ${r.id} is for an unknown check ${r.fixes}`);
      if (PROTECTED_AREAS.includes(c.area)) throw new Error(`repair ${r.id} would change ${c.area}, which is protected`);
      this.repairs.push(r);
    }
    try {
      const raw = JSON.parse(store.get(SAVE_KEY) ?? "{}") as Partial<Saved>;
      this.saved = {
        library: raw.library && typeof raw.library === "object" ? raw.library : {},
        stats: raw.stats && typeof raw.stats === "object" ? raw.stats : {},
        journal: Array.isArray(raw.journal) ? raw.journal.slice(-JOURNAL_SIZE) : [],
      };
    } catch {
      /* start fresh */
    }
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  get library(): Readonly<Record<string, LibraryEntry>> {
    return this.saved.library;
  }

  get journal(): readonly JournalEntry[] {
    return this.saved.journal;
  }

  states(): CheckState[] {
    return [...this.checks.values()].map(
      (c) => this.results.get(c.id) ?? { id: c.id, title: c.title, area: c.area, status: "skipped", detail: "Not run yet.", at: 0 },
    );
  }

  /** green: everything that ran passes; yellow: something was repaired this round; red: something is still broken. */
  light(): "green" | "yellow" | "red" {
    const s = this.states().map((x) => x.status);
    if (s.some((x) => x === "fail" || x === "blocked")) return "red";
    return s.includes("repaired") ? "yellow" : "green";
  }

  /** Repairs, best first: what has worked on this phone, then the order they were written in. */
  repairsFor(checkId: string): Repair[] {
    const score = (r: Repair) => {
      const s = this.saved.stats[r.id] ?? { tries: 0, kept: 0 };
      return (s.kept + 1) / (s.tries + 2);
    };
    return this.repairs
      .map((r, i) => ({ r, i }))
      .filter((x) => x.r.fixes === checkId)
      .sort((a, b) => score(b.r) - score(a.r) || a.i - b.i)
      .map((x) => x.r);
  }

  /** One round: runs what is due (everything when `all`), repairs failures. Rounds never overlap. */
  round(all = false): Promise<RoundReport> {
    this.running ??= this.doRound(all).finally(() => (this.running = null));
    return this.running;
  }

  /** "Run a self test": a full round, as one sentence for the driver. */
  async selfTest(): Promise<string> {
    if (this.running) await this.running;
    const r = await this.round(true);
    const total = r.ran.length;
    const broken = r.blocked.map((id) => this.checks.get(id)!.title.toLowerCase());
    if (!total) return "Nothing to test yet.";
    const fixed = r.repaired.length ? ` I fixed ${r.repaired.length}.` : "";
    if (!broken.length) return `Self test passed: ${total} of ${total} checks.${fixed}`;
    return `Self test: ${total - broken.length} of ${total} checks pass.${fixed} Still not working: ${broken.join(", ")}.`;
  }

  private async doRound(all: boolean): Promise<RoundReport> {
    const t = this.now();
    const due = [...this.checks.values()].filter((c) => {
      if (c.applies && !c.applies()) {
        this.set(c, "skipped", "Not needed right now.");
        return false;
      }
      const last = this.lastRun.get(c.id);
      return all || last === undefined || t - last >= c.everyMs || (this.saved.library[c.id] && this.results.get(c.id)?.status !== "pass");
    });
    const report: RoundReport = { ran: [], failed: [], repaired: [], blocked: [] };
    const results = new Map<string, CheckResult>();
    for (const c of due) {
      results.set(c.id, await this.exec(c));
      this.lastRun.set(c.id, t);
      report.ran.push(c.id);
    }
    const passing = () =>
      [...this.checks.values()].filter((c) => (results.get(c.id)?.ok ?? this.results.get(c.id)?.status === "pass") && (!c.applies || c.applies()));
    for (const c of due) {
      const res = results.get(c.id)!;
      if (res.ok) {
        this.set(c, "pass", res.detail);
        this.recovered(c);
        continue;
      }
      report.failed.push(c.id);
      this.remember(c, res.detail);
      this.log({ check: c.id, event: "failed", detail: res.detail });
      const fixed = await this.repair(c, res, passing().filter((p) => p.id !== c.id));
      if (fixed) {
        results.set(c.id, { ok: true, detail: fixed });
        report.repaired.push(c.id);
        this.recovered(c);
      } else {
        report.blocked.push(c.id);
        this.problem(c);
      }
    }
    this.persist();
    this.emit();
    return report;
  }

  /** Tries each repair against a checkpoint. Returns what fixed it, or null. */
  private async repair(c: Check, failed: CheckResult, baseline: Check[]): Promise<string | null> {
    const candidates = this.repairsFor(c.id);
    const gaveUp = this.gaveUpAt.get(c.id);
    if (!candidates.length || PROTECTED_AREAS.includes(c.area) || (gaveUp !== undefined && this.now() - gaveUp < this.retryMs)) {
      const why = PROTECTED_AREAS.includes(c.area)
        ? "Protected: Dark RSI never changes the safety rules."
        : candidates.length
          ? "Every repair failed recently; trying again soon."
          : "No repair for this one.";
      this.set(c, "blocked", `${failed.detail} ${why}`);
      this.log({ check: c.id, event: "blocked", detail: why });
      return null;
    }
    this.log({ check: c.id, event: "checkpoint", detail: `${baseline.length} other checks pass before the repair.` });
    for (const r of candidates) {
      this.log({ check: c.id, event: "tried", repair: r.id, detail: r.title });
      const stats = (this.saved.stats[r.id] ??= { tries: 0, kept: 0 });
      stats.tries++;
      let applied = true;
      try {
        await this.bounded(r.apply(), "The repair");
      } catch (e) {
        applied = false;
        this.log({ check: c.id, event: "undone", repair: r.id, detail: `The repair itself failed: ${message(e)}` });
      }
      if (applied) {
        const again = await this.exec(c);
        const broke: string[] = [];
        if (again.ok) for (const b of baseline) if (!(await this.exec(b)).ok) broke.push(b.id);
        if (again.ok && !broke.length) {
          stats.kept++;
          const detail = `Repaired: ${r.title}.`;
          this.set(c, "repaired", detail);
          this.log({ check: c.id, event: "kept", repair: r.id, detail: `${c.title} passes and ${baseline.length} other checks still pass.` });
          this.gaveUpAt.delete(c.id);
          return detail;
        }
        const why = again.ok ? `It broke ${broke.join(", ")}.` : `Still failing: ${again.detail}`;
        try {
          if (r.undo) await this.bounded(r.undo(), "Undo");
        } catch (e) {
          this.log({ check: c.id, event: "undone", repair: r.id, detail: `Undo failed: ${message(e)}` });
        }
        this.log({ check: c.id, event: "undone", repair: r.id, detail: `Back to the checkpoint. ${why}` });
      }
    }
    this.gaveUpAt.set(c.id, this.now());
    this.set(c, "blocked", `${failed.detail} No repair worked.`);
    this.log({ check: c.id, event: "blocked", detail: `All ${candidates.length} repairs were tried and undone.` });
    return null;
  }

  /** A repair or undo that never finishes would hold up every later round, so it counts as failed after the timeout. */
  private async bounded(work: Promise<void>, what: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${what} didn't finish in ${Math.round(this.timeoutMs / 1000)} s.`)), this.timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async exec(c: Check): Promise<CheckResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        c.run(),
        new Promise<CheckResult>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, detail: `No answer in ${Math.round(this.timeoutMs / 1000)} s.` }), this.timeoutMs);
        }),
      ]);
    } catch (e) {
      return { ok: false, detail: message(e) };
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(c: Check, detail: string): void {
    const t = this.now();
    const e = (this.saved.library[c.id] ??= { caught: 0, firstAt: t, lastAt: t, lastDetail: detail });
    e.caught++;
    e.lastAt = t;
    e.lastDetail = detail;
  }

  private problem(c: Check): void {
    if (!c.critical || this.reported.has(c.id)) return;
    this.reported.add(c.id);
    this.opts.onProblem?.(c, `${c.title} isn't working, and I couldn't fix it yet. I'll keep trying.`);
  }

  private recovered(c: Check): void {
    if (!this.reported.delete(c.id)) return;
    this.log({ check: c.id, event: "recovered", detail: `${c.title} works again.` });
    this.opts.onRecovered?.(c, `${c.title} is working again.`);
  }

  private set(c: Check, status: Status, detail: string): void {
    this.results.set(c.id, { id: c.id, title: c.title, area: c.area, status, detail, at: this.now() });
  }

  private log(e: Omit<JournalEntry, "at">): void {
    this.saved.journal.push({ at: this.now(), ...e });
    if (this.saved.journal.length > JOURNAL_SIZE) this.saved.journal.splice(0, this.saved.journal.length - JOURNAL_SIZE);
  }

  private persist(): void {
    try {
      this.store.set(SAVE_KEY, JSON.stringify(this.saved));
    } catch {
      /* storage full: results still work for this session */
    }
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
