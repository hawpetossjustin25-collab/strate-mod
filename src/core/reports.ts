import { distanceM, type LatLon } from "./geo";

/** A spot where someone reported the hoe cakes. Reports fade out on their own. */
export interface HoeCakesReport {
  id: string;
  at: LatLon;
  reportedAt: number;
  expiresAt: number;
  /** Times someone said they are still there. */
  confirmations: number;
}

export const REPORT_LIFETIME_MS = 30 * 60 * 1000;
export const MAX_LIFETIME_MS = 2 * 60 * 60 * 1000;
/** A new report this close to an old one counts as the same spot. */
export const SAME_SPOT_M = 150;

export interface ReportStorage {
  load(): string | null;
  save(data: string): void;
}

export class MemoryStorage implements ReportStorage {
  private data: string | null = null;
  load(): string | null {
    return this.data;
  }
  save(data: string): void {
    this.data = data;
  }
}

export class ReportStore {
  private reports: HoeCakesReport[] = [];
  private seq = 0;

  constructor(
    private readonly storage: ReportStorage,
    private readonly now: () => number = Date.now,
  ) {
    const raw = storage.load();
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { reports?: HoeCakesReport[]; seq?: number };
        this.reports = (parsed.reports ?? []).filter(isReport);
        this.seq = Number.isInteger(parsed.seq) ? (parsed.seq as number) : this.reports.length;
      } catch {
        this.reports = [];
      }
    }
    this.prune();
  }

  /** "The hoe cakes are here": adds a report, or refreshes the one already at this spot. */
  report(at: LatLon): HoeCakesReport {
    const t = this.now();
    this.prune();
    const near = this.nearest(at);
    if (near && distanceM(near.at, at) <= SAME_SPOT_M) {
      near.confirmations += 1;
      near.expiresAt = Math.min(t + REPORT_LIFETIME_MS, near.reportedAt + MAX_LIFETIME_MS);
      this.persist();
      return near;
    }
    const r: HoeCakesReport = {
      id: `hc-${++this.seq}`,
      at: { lat: at.lat, lon: at.lon },
      reportedAt: t,
      expiresAt: t + REPORT_LIFETIME_MS,
      confirmations: 0,
    };
    this.reports.push(r);
    this.persist();
    return r;
  }

  /** "The hoe cakes are gone": removes reports within reach of this spot. */
  clearNear(at: LatLon, withinM = 400): number {
    const before = this.reports.length;
    this.reports = this.reports.filter((r) => distanceM(r.at, at) > withinM);
    const removed = before - this.reports.length;
    if (removed) this.persist();
    return removed;
  }

  active(): HoeCakesReport[] {
    this.prune();
    return [...this.reports];
  }

  within(at: LatLon, radiusM: number): HoeCakesReport[] {
    return this.active().filter((r) => distanceM(r.at, at) <= radiusM);
  }

  /** Writes every report to storage again (Dark RSI's repair when saving stopped working). */
  resave(): void {
    this.prune();
    this.persist();
  }

  private nearest(at: LatLon): HoeCakesReport | undefined {
    let best: HoeCakesReport | undefined;
    let bestD = Infinity;
    for (const r of this.reports) {
      const d = distanceM(r.at, at);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
    }
    return best;
  }

  private prune(): void {
    const t = this.now();
    const before = this.reports.length;
    this.reports = this.reports.filter((r) => r.expiresAt > t);
    if (this.reports.length !== before) this.persist();
  }

  private persist(): void {
    this.storage.save(JSON.stringify({ reports: this.reports, seq: this.seq }));
  }
}

function isReport(r: unknown): r is HoeCakesReport {
  const q = r as HoeCakesReport;
  return !!q && typeof q.id === "string" && Number.isFinite(q.expiresAt) && Number.isFinite(q.at?.lat) && Number.isFinite(q.at?.lon);
}
