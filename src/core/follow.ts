// Keeps the map centered on the car, looking the way it's driving.
import { destination, type LatLon } from "./geo";

/** The map centers this far ahead of the car, so more of the road ahead is on screen than behind. */
export const LOOK_AHEAD_M = 200;
/** After the driver drags or zooms the map, it re-centers on its own after this long. */
export const RECENTER_AFTER_MS = 8_000;

export interface FollowView {
  target: LatLon;
  headingDeg: number;
}

export class Follow {
  private heading = 0;
  private touchedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly recenterAfterMs = RECENTER_AFTER_MS) {}

  /** The driver moved the map by hand. */
  touched(now: number): void {
    this.touchedAt = now;
  }

  /** Where the camera should look, or null while the driver is looking around on their own. */
  view(car: LatLon, headingDeg: number | null, now: number): FollowView | null {
    // Stopped or GPS without a heading: keep facing the last direction instead of spinning to north.
    if (headingDeg !== null && Number.isFinite(headingDeg)) this.heading = ((headingDeg % 360) + 360) % 360;
    if (now - this.touchedAt < this.recenterAfterMs) return null;
    return { target: destination(car, this.heading, LOOK_AHEAD_M), headingDeg: this.heading };
  }
}
