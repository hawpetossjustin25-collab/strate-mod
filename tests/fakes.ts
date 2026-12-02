import { destination, nearestOnPath, pathLengthM, type Box, type LatLon } from "../src/core/geo";
import type { Place, Route, Router } from "../src/core/tomtom";

export function straight(from: LatLon, bearing: number, meters: number, stepM = 100): LatLon[] {
  const pts: LatLon[] = [];
  for (let d = 0; d <= meters; d += stepM) pts.push(destination(from, bearing, d));
  return pts;
}

export function routeOf(path: LatLon[], speedMps = 15, instructions: string[] = []): Route {
  const lengthM = pathLengthM(path);
  return {
    path,
    lengthM,
    timeS: lengthM / speedMps,
    instructions: instructions.map((text, i) => ({ text, offsetM: i * 100, at: path[Math.min(i, path.length - 1)]! })),
  };
}

function inBox(b: Box, p: LatLon): boolean {
  return p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east;
}

/** Straight-line roads; with avoid boxes it returns the detour it was given, unless the detour enters a box. */
export class FakeRouter implements Router {
  calls: { from: LatLon; to: LatLon; avoid: readonly Box[] }[] = [];
  constructor(
    public detour: ((from: LatLon, to: LatLon) => Route) | null,
    public places: Place[] = [],
  ) {}
  async route(from: LatLon, to: LatLon, avoid: readonly Box[] = []): Promise<Route> {
    this.calls.push({ from, to, avoid });
    const direct = routeOf([from, to].flatMap((p, i, a) => (i === 0 ? [] : interpolate(a[0]!, p))));
    if (!avoid.length) return direct;
    if (!this.detour) throw new Error("no route");
    const r = this.detour(from, to);
    if (r.path.some((p) => avoid.some((b) => inBox(b, p)))) throw new Error("detour enters an avoided area");
    return r;
  }
  async search(): Promise<Place[]> {
    return this.places;
  }
}

function interpolate(a: LatLon, b: LatLon): LatLon[] {
  const n = 40;
  return Array.from({ length: n + 1 }, (_, i) => ({ lat: a.lat + ((b.lat - a.lat) * i) / n, lon: a.lon + ((b.lon - a.lon) * i) / n }));
}

export { nearestOnPath };
