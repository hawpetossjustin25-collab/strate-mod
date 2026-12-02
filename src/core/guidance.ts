import { bearingDeg, destination, distanceM, headingDiff, miles, nearestOnPath, type LatLon } from "./geo";
import type { HoeCakesReport } from "./reports";
import { avoidBoxes, type Route, type Router } from "./tomtom";

/** A report this close to the route counts as on it. */
export const ON_ROUTE_M = 120;
/** Only reports this far ahead or closer change anything. */
export const LOOK_AHEAD_M = 3 * 1609.344;
/** Free drive: how far ahead and how wide a cone around the heading to watch. */
export const FREE_DRIVE_AHEAD_M = 1.5 * 1609.344;
export const FREE_DRIVE_CONE_DEG = 30;
/** A way around is only taken when it costs at most this much extra time. */
export const MAX_EXTRA_S = 6 * 60;
export const MAX_EXTRA_SHARE = 0.35;

export interface Ahead {
  report: HoeCakesReport;
  aheadM: number;
}

/** Reports on the route that are still ahead of the car. */
export function reportsOnRoute(route: Route, car: LatLon, reports: readonly HoeCakesReport[]): Ahead[] {
  const carAlong = nearestOnPath(route.path, car).alongM;
  return reports
    .map((report) => ({ report, hit: nearestOnPath(route.path, report.at) }))
    .filter(({ hit }) => hit.offsetM <= ON_ROUTE_M && hit.alongM > carAlong && hit.alongM - carAlong <= LOOK_AHEAD_M)
    .map(({ report, hit }) => ({ report, aheadM: hit.alongM - carAlong }))
    .sort((a, b) => a.aheadM - b.aheadM);
}

/** Free drive (no destination): reports in a cone in front of the car. */
export function reportsInFront(car: LatLon, headingDeg: number, reports: readonly HoeCakesReport[]): Ahead[] {
  return reports
    .map((report) => ({ report, aheadM: distanceM(car, report.at) }))
    .filter(
      ({ report, aheadM }) =>
        aheadM > 30 && aheadM <= FREE_DRIVE_AHEAD_M && headingDiff(bearingDeg(car, report.at), headingDeg) <= FREE_DRIVE_CONE_DEG,
    )
    .sort((a, b) => a.aheadM - b.aheadM);
}

export function acceptableExtra(baseS: number, newS: number): boolean {
  const extra = newS - baseS;
  return extra <= Math.max(MAX_EXTRA_S, baseS * MAX_EXTRA_SHARE);
}

export function stillPasses(route: Route, spots: readonly HoeCakesReport[]): boolean {
  return spots.some((s) => nearestOnPath(route.path, s.at).offsetM <= ON_ROUTE_M);
}

export type Decision =
  | { kind: "clear" }
  | { kind: "rerouted"; route: Route; ahead: Ahead; extraS: number; say: string }
  | { kind: "warnOnly"; ahead: Ahead; say: string };

/** With directions on: plan a way around the hoe cakes on the route, if a reasonable one exists. */
export async function planAround(
  router: Router,
  car: LatLon,
  dest: LatLon,
  current: Route,
  reports: readonly HoeCakesReport[],
): Promise<Decision> {
  const ahead = reportsOnRoute(current, car, reports);
  const first = ahead[0];
  if (!first) return { kind: "clear" };
  const spots = ahead.map((a) => a.report);
  const base = remainingTimeS(current, car);
  let alt: Route | null = null;
  try {
    alt = await router.route(car, dest, avoidBoxes(spots.map((s) => s.at)));
  } catch {
    alt = null;
  }
  if (alt && !stillPasses(alt, spots) && acceptableExtra(base, alt.timeS)) {
    const extraS = Math.max(0, alt.timeS - base);
    const turn = alt.instructions[0]?.text;
    return {
      kind: "rerouted",
      route: alt,
      ahead: first,
      extraS,
      say:
        `The hoe cakes are reported ${miles(first.aheadM)} ahead. Taking another way` +
        (extraS >= 60 ? `, about ${Math.round(extraS / 60)} minutes longer.` : ".") +
        (turn ? ` ${turn}.` : ""),
    };
  }
  return {
    kind: "warnOnly",
    ahead: first,
    say: `The hoe cakes are reported ${miles(first.aheadM)} ahead on your route. There's no reasonable way around, so stay on this route and drive normally.`,
  };
}

export type FreeDecision =
  | { kind: "clear" }
  | { kind: "wayAround"; route: Route; ahead: Ahead; say: string }
  | { kind: "warnOnly"; ahead: Ahead; say: string };

/** Without directions: a short way around reports ahead, rejoining the road past them. */
export async function freeDriveAround(
  router: Router,
  car: LatLon,
  headingDeg: number,
  reports: readonly HoeCakesReport[],
): Promise<FreeDecision> {
  const ahead = reportsInFront(car, headingDeg, reports);
  const first = ahead[0];
  if (!first) return { kind: "clear" };
  const rejoin = destination(car, headingDeg, first.aheadM + 800);
  const spots = ahead.map((a) => a.report);
  try {
    const [direct, around] = await Promise.all([
      router.route(car, rejoin),
      router.route(car, rejoin, avoidBoxes(spots.map((s) => s.at))),
    ]);
    if (!stillPasses(around, spots) && around.timeS - direct.timeS <= 4 * 60) {
      const steps = around.instructions
        .slice(0, 3)
        .map((i) => i.text)
        .join(". ");
      return {
        kind: "wayAround",
        route: around,
        ahead: first,
        say: `The hoe cakes are reported ${miles(first.aheadM)} ahead. ${steps}.`,
      };
    }
  } catch {
    /* no route service: warn only */
  }
  return { kind: "warnOnly", ahead: first, say: `The hoe cakes are reported ${miles(first.aheadM)} ahead. Drive normally.` };
}

export function remainingTimeS(route: Route, car: LatLon): number {
  if (route.lengthM <= 0) return 0;
  const done = Math.min(route.lengthM, nearestOnPath(route.path, car).alongM);
  return route.timeS * (1 - done / route.lengthM);
}

export const PULL_OVER_SAY =
  "If an officer is signaling you, pull over safely to the right, stop, and keep your hands where they can be seen. Rerouting is off until you say resume.";
