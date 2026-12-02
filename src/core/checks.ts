// The on-the-fly test suite: what Strate Mod checks about itself while it's open, and how it repairs each part.
import type { Check, Repair } from "./darkrsi";
import { distanceM, FARGO_MOORHEAD, type LatLon } from "./geo";
import { MAX_EXTRA_S, MAX_EXTRA_SHARE, ON_ROUTE_M, PULL_OVER_SAY } from "./guidance";
import type { ReportStore } from "./reports";
import type { Place, Route, Router } from "./tomtom";

/** The driving-safety rules this build shipped with. Dark RSI checks them and can never change them. */
export const SAFETY_RULES = Object.freeze({
  maxExtraS: 6 * 60,
  maxExtraShare: 0.35,
  onRouteM: 120,
  pullOver: "If an officer is signaling you, pull over safely to the right",
});

export const GPS_STALE_MS = 15_000;
export const SURROUNDINGS_STALE_MS = 3 * 60_000;
export const MAP_QUIET_MS = 10_000;
export const RADIO_STALL_MS = 20_000;
/** A real search and a short real route, spaced out to stay far inside TomTom's free daily limit. */
export const SEARCH_EVERY_MS = 20 * 60_000;
export const ROUTE_SERVICE_EVERY_MS = 30 * 60_000;

/** Everything the checks look at and the repairs can do. The app passes the real parts; tests pass fakes. */
export interface Probes {
  now(): number;
  /** When the last GPS fix arrived (phone time), or null. */
  lastFixAt(): number | null;
  gpsAllowed(): boolean;
  restartGps(): Promise<void>;
  car(): LatLon | null;
  driving(): boolean;
  router: Router;
  destination(): Place | null;
  route(): Route | null;
  refreshRoute(): Promise<void>;
  reports: ReportStore;
  /** Writes the reports again and reads them back; false if the phone's storage didn't keep them. */
  reportStorageRoundTrip(): boolean;
  rebuildReportStorage(): void;
  surroundingsAt(): number | null;
  reloadSurroundings(): Promise<void>;
  /** When the map last drew a frame, and its last drawing error. */
  mapFrameAt(): number;
  mapError(): string | null;
  restartMap(): Promise<void>;
  setMapDetail(level: "normal" | "low"): void;
  mapDetail(): "normal" | "low";
  radioPlaying(): boolean;
  /** When the music last moved forward. */
  radioProgressAt(): number;
  retryRadio(): Promise<void>;
  voiceError(): string | null;
  resetVoice(): Promise<void>;
}

const ok = (detail: string) => ({ ok: true, detail });
const bad = (detail: string) => ({ ok: false, detail });
const secs = (ms: number) => `${Math.round(ms / 1000)} s`;

export function buildChecks(p: Probes): Check[] {
  return [
    {
      id: "gps.fix",
      title: "GPS",
      area: "gps",
      everyMs: 5_000,
      critical: true,
      applies: () => p.gpsAllowed(),
      run: async () => {
        const at = p.lastFixAt();
        if (at === null) return bad("No GPS fix yet.");
        const age = p.now() - at;
        return age <= GPS_STALE_MS ? ok(`Last fix ${secs(age)} ago.`) : bad(`No GPS fix for ${secs(age)}.`);
      },
    },
    {
      id: "directions.route",
      title: "Directions",
      area: "directions",
      everyMs: 30_000,
      critical: true,
      applies: () => p.destination() !== null,
      run: async () => {
        const r = p.route();
        if (!r) return bad("Directions are on but there is no route.");
        if (r.path.length < 2 || !(r.lengthM > 0) || !(r.timeS > 0)) return bad("The route is empty.");
        if (r.path.some((q) => !Number.isFinite(q.lat) || !Number.isFinite(q.lon))) return bad("The route has broken points.");
        const dest = p.destination()!;
        const end = r.path[r.path.length - 1]!;
        if (distanceM(end, dest.at) > 500) return bad(`The route ends ${Math.round(distanceM(end, dest.at))} m from ${dest.name}.`);
        return ok(`${(r.lengthM / 1609.344).toFixed(1)} mi route to ${dest.name}.`);
      },
    },
    {
      id: "directions.service",
      title: "Route service",
      area: "directions",
      everyMs: ROUTE_SERVICE_EVERY_MS,
      run: async () => {
        const from = p.car() ?? FARGO_MOORHEAD;
        const to = { lat: from.lat, lon: from.lon + 0.013 }; // about 1 km east
        const r = await p.router.route(from, to);
        return r.path.length >= 2 && r.lengthM > 0 ? ok(`TomTom routed a ${Math.round(r.lengthM)} m test trip.`) : bad("TomTom returned an empty route.");
      },
    },
    {
      id: "search.service",
      title: "Place search",
      area: "search",
      everyMs: SEARCH_EVERY_MS,
      run: async () => {
        const found = await p.router.search("Moorhead, MN", FARGO_MOORHEAD);
        const best = found[0];
        if (!best) return bad("Search found nothing for Moorhead, MN.");
        const off = distanceM(best.at, FARGO_MOORHEAD);
        return off < 50_000 ? ok(`Found ${best.name}.`) : bad(`Search put Moorhead ${Math.round(off / 1000)} km away.`);
      },
    },
    {
      id: "traffic.fresh",
      title: "Traffic and cameras",
      area: "traffic",
      everyMs: 60_000,
      applies: () => p.car() !== null,
      run: async () => {
        const at = p.surroundingsAt();
        if (at === null) return bad("Traffic and cameras haven't loaded.");
        const age = p.now() - at;
        return age <= SURROUNDINGS_STALE_MS ? ok(`Updated ${secs(age)} ago.`) : bad(`Not updated for ${secs(age)}.`);
      },
    },
    {
      id: "reports.store",
      title: "The hoe cakes reports",
      area: "reports",
      everyMs: 60_000,
      critical: true,
      run: async () => {
        const t = p.now();
        const live = p.reports.active();
        if (live.some((r) => r.expiresAt <= t)) return bad("An expired report is still showing.");
        if (!p.reportStorageRoundTrip()) return bad("Reports aren't being saved on the phone.");
        return ok(`${live.length} active reports, saved.`);
      },
    },
    {
      id: "map.render",
      title: "Map",
      area: "map",
      everyMs: 10_000,
      run: async () => {
        const err = p.mapError();
        if (err) return bad(`The map stopped drawing: ${err}`);
        const quiet = p.now() - p.mapFrameAt();
        return quiet <= MAP_QUIET_MS ? ok("The map is drawing.") : bad(`The map hasn't drawn for ${secs(quiet)}.`);
      },
    },
    {
      id: "radio.stream",
      title: "Radio",
      area: "radio",
      everyMs: 15_000,
      applies: () => p.radioPlaying(),
      run: async () => {
        const quiet = p.now() - p.radioProgressAt();
        return quiet <= RADIO_STALL_MS ? ok("Music is playing.") : bad(`The music stalled ${secs(quiet)} ago.`);
      },
    },
    {
      id: "voice.speak",
      title: "Voice",
      area: "voice",
      everyMs: 30_000,
      critical: true,
      run: async () => {
        const err = p.voiceError();
        return err ? bad(`Speaking failed: ${err}`) : ok("Speaking works.");
      },
    },
    {
      id: "safety.rules",
      title: "Safety rules",
      area: "safety",
      everyMs: 60_000,
      critical: true,
      run: async () => {
        const same =
          MAX_EXTRA_S === SAFETY_RULES.maxExtraS &&
          MAX_EXTRA_SHARE === SAFETY_RULES.maxExtraShare &&
          ON_ROUTE_M === SAFETY_RULES.onRouteM &&
          PULL_OVER_SAY.startsWith(SAFETY_RULES.pullOver);
        return same ? ok("Normal roads only, no sudden turns, pull over when signaled.") : bad("The safety rules changed.");
      },
    },
  ];
}

export function buildRepairs(p: Probes): Repair[] {
  return [
    { id: "gps.restart", fixes: "gps.fix", title: "restarted GPS", apply: () => p.restartGps() },
    { id: "route.refetch", fixes: "directions.route", title: "got a new route", apply: () => p.refreshRoute() },
    { id: "route-service.retry", fixes: "directions.service", title: "asked TomTom again", apply: async () => undefined },
    { id: "search.retry", fixes: "search.service", title: "asked TomTom again", apply: async () => undefined },
    { id: "traffic.reload", fixes: "traffic.fresh", title: "reloaded traffic and cameras", apply: () => p.reloadSurroundings() },
    { id: "reports.rebuild", fixes: "reports.store", title: "saved the reports again", apply: async () => p.rebuildReportStorage() },
    { id: "map.restart", fixes: "map.render", title: "restarted the map", apply: () => p.restartMap() },
    {
      id: "map.low-detail",
      fixes: "map.render",
      title: "switched the map to low detail",
      apply: async () => {
        await p.restartMap();
        p.setMapDetail("low");
      },
      undo: async () => p.setMapDetail("normal"),
    },
    { id: "radio.retry", fixes: "radio.stream", title: "reconnected the radio", apply: () => p.retryRadio() },
    { id: "voice.reset", fixes: "voice.speak", title: "reset the voice", apply: () => p.resetVoice() },
  ];
}
