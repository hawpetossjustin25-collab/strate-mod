export interface LatLon {
  lat: number;
  lon: number;
}

export const EARTH_RADIUS_M = 6371008.8;
export const METERS_PER_MILE = 1609.344;
const RAD = Math.PI / 180;

export const FARGO_MOORHEAD: LatLon = { lat: 46.8772, lon: -96.7898 };

export function isLatLon(p: unknown): p is LatLon {
  const q = p as LatLon;
  return (
    !!q && Number.isFinite(q.lat) && Number.isFinite(q.lon) && Math.abs(q.lat) <= 90 && Math.abs(q.lon) <= 180
  );
}

export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: LatLon, b: LatLon): number {
  const y = Math.sin((b.lon - a.lon) * RAD) * Math.cos(b.lat * RAD);
  const x =
    Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) -
    Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lon - a.lon) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

export function destination(from: LatLon, bearing: number, meters: number): LatLon {
  const d = meters / EARTH_RADIUS_M;
  const b = bearing * RAD;
  const lat1 = from.lat * RAD;
  const lon1 = from.lon * RAD;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: lat2 / RAD, lon: ((lon2 / RAD + 540) % 360) - 180 };
}

/** Smallest difference between two headings, 0..180 degrees. */
export function headingDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Local flat projection in meters around an origin; accurate to well under 1% across a city. */
function toXY(origin: LatLon, p: LatLon): [number, number] {
  return [(p.lon - origin.lon) * RAD * EARTH_RADIUS_M * Math.cos(origin.lat * RAD), (p.lat - origin.lat) * RAD * EARTH_RADIUS_M];
}

export interface PathHit {
  /** Shortest distance from the point to the path, meters. */
  offsetM: number;
  /** Distance along the path to the closest spot, meters. */
  alongM: number;
}

export function nearestOnPath(path: readonly LatLon[], p: LatLon): PathHit {
  if (path.length === 0) return { offsetM: Infinity, alongM: 0 };
  if (path.length === 1) return { offsetM: distanceM(path[0]!, p), alongM: 0 };
  let best: PathHit = { offsetM: Infinity, alongM: 0 };
  let walked = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const [bx, by] = toXY(a, b);
    const [px, py] = toXY(a, p);
    const len2 = bx * bx + by * by;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
    const off = Math.hypot(px - t * bx, py - t * by);
    const seg = Math.sqrt(len2);
    if (off < best.offsetM) best = { offsetM: off, alongM: walked + t * seg };
    walked += seg;
  }
  return best;
}

export function pathLengthM(path: readonly LatLon[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += distanceM(path[i - 1]!, path[i]!);
  return total;
}

export interface Box {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** A square box of the given half-size around a point. */
export function boxAround(c: LatLon, halfM: number): Box {
  const dLat = halfM / EARTH_RADIUS_M / RAD;
  const dLon = dLat / Math.cos(c.lat * RAD);
  return { south: c.lat - dLat, north: c.lat + dLat, west: c.lon - dLon, east: c.lon + dLon };
}

export function miles(m: number): string {
  const mi = m / METERS_PER_MILE;
  if (mi < 0.1) return `${Math.round(m / 0.3048 / 10) * 10} feet`;
  const v = mi < 10 ? mi.toFixed(1) : Math.round(mi).toString();
  return `${v} ${v === "1.0" ? "mile" : "miles"}`;
}
