// Says the speed limit out loud when the car turns onto a road with a different one.
import { bearingDeg, distanceM, type LatLon } from "./geo";
import type { Fix, Speaker } from "./navigator";

/** The road under the car, as the map knows it. */
export interface Road {
  street: string;
  /** Miles per hour, null when the map has no limit for this road. */
  limitMph: number | null;
}

export interface RoadLookup {
  /** The road at the end of a short GPS trail (oldest first), which tells the map which road the car is on. */
  roadAt(trail: readonly LatLon[]): Promise<Road | null>;
}

/** Below this the car is parked or in a lot, and the road under it says nothing useful. */
export const MOVING_MPS = 4.5;
/** Limits change along a road too, so it looks again this often while driving straight. */
export const RECHECK_M = 300;
/** After a turn it looks again as soon as the car is on the new road. */
export const TURN_DEG = 35;
export const AFTER_TURN_M = 40;
/** A new limit is said only after two readings agree, so a cross street at an intersection isn't announced. */
export const CONFIRM_M = 100;
/** The trail sent with each lookup: the last few fixes, at least this far apart. */
export const TRAIL_POINTS = 6;
export const TRAIL_STEP_M = 10;

export class SpeedLimits {
  private limit: number | null = null;
  private pending: number | null = null;
  private agrees = false;
  private lastAt: LatLon | null = null;
  private lastHeading: number | null = null;
  private heading: number | null = null;
  /** Where the car turned since the last lookup. */
  private turnAt: LatLon | null = null;
  private prev: Fix | null = null;
  private trail: LatLon[] = [];
  private asking = false;
  private enabled = true;

  constructor(
    private readonly roads: RoadLookup,
    private readonly speaker: Speaker,
  ) {}

  /** The limit last said, in mph, or null before the first one. */
  get current(): number | null {
    return this.limit;
  }

  /** The limit of the road the car is on now: null when the latest reading was another limit or none. */
  get here(): number | null {
    return this.agrees ? this.limit : null;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  /** Feed every GPS fix; at most one lookup runs at a time. */
  async update(fix: Fix): Promise<void> {
    const prev = this.prev;
    // Some phones leave speed out; then it's worked out from the last fix, like the navigator does.
    const speed = fix.speedMps ?? (prev && fix.time > prev.time ? distanceM(prev.at, fix.at) / ((fix.time - prev.time) / 1000) : 0);
    this.prev = fix;
    const last = this.trail[this.trail.length - 1];
    if (!last || distanceM(last, fix.at) >= TRAIL_STEP_M) this.trail = [...this.trail, fix.at].slice(-TRAIL_POINTS);
    if (speed < MOVING_MPS) this.trail = [fix.at];
    // Trail points are at least TRAIL_STEP_M apart, so this works even when the fixes come close together.
    const n = this.trail.length;
    const heading = fix.headingDeg ?? (n >= 2 ? bearingDeg(this.trail[n - 2]!, this.trail[n - 1]!) : this.heading);
    this.heading = heading;
    if (heading !== null && this.lastHeading !== null && !this.turnAt && turned(this.lastHeading, heading) >= TURN_DEG) {
      this.turnAt = fix.at;
    }
    if (!this.enabled || this.asking || speed < MOVING_MPS || n < 2 || !this.due(fix.at)) return;
    this.asking = true;
    this.lastAt = fix.at;
    this.lastHeading = heading;
    this.turnAt = null;
    try {
      const road = await this.roads.roadAt(this.trail);
      this.heard(road?.limitMph ?? null, road?.street ?? "");
    } catch {
      // No signal or TomTom is down: keep the last limit and try again further on.
    } finally {
      this.asking = false;
    }
  }

  private due(at: LatLon): boolean {
    if (!this.lastAt) return true;
    const moved = distanceM(this.lastAt, at);
    if (this.pending !== null) return moved >= CONFIRM_M;
    if (moved >= RECHECK_M) return true;
    // Looks once the car is AFTER_TURN_M onto the new road, so the trail ends on it.
    return this.turnAt !== null && distanceM(this.turnAt, at) >= AFTER_TURN_M;
  }

  private heard(mph: number | null, street: string): void {
    this.agrees = mph !== null && mph === this.limit;
    if (mph === null || mph === this.limit) {
      this.pending = null;
      return;
    }
    if (this.pending !== mph) {
      this.pending = mph;
      return;
    }
    this.pending = null;
    this.limit = mph;
    this.agrees = true;
    this.speaker.say(street ? `Speed limit ${mph} on ${street}.` : `Speed limit ${mph}.`);
  }
}

/** TomTom writes limits like "25.00MPH" or "40.00KPH"; this is the posted mph (km/h signs rounded to 5 mph). */
export function parseLimit(text: string | undefined | null): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(MPH|KPH|KMH|KM\/H)\s*$/i.exec(text ?? "");
  if (!m) return null;
  const n = Number(m[1]);
  if (!(n > 0)) return null;
  return m[2]!.toUpperCase() === "MPH" ? Math.round(n) : Math.round((n * 0.621371) / 5) * 5;
}

function turned(a: number, b: number): number {
  const d = Math.abs(((b - a) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}
