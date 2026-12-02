// God's Eye View around the car: public things within about 2 miles.
import { buildOverpassQuery, normalizeAlprNode } from "../../vendor/gods-eye-view/src/layers/alpr/records.js";
import { boxAround, distanceM, METERS_PER_MILE, type LatLon } from "./geo";

export const VIEW_RADIUS_M = 2 * METERS_PER_MILE;

export interface Camera {
  id: string;
  at: LatLon;
  operator: string | null;
  directionDeg: number | null;
}

export interface Aircraft {
  id: string;
  at: LatLon;
  callsign: string | null;
  altitudeFt: number | null;
}

export interface Incident {
  id: string;
  at: LatLon;
  what: string;
  road: string | null;
}

export interface Surroundings {
  cameras: Camera[];
  aircraft: Aircraft[];
  incidents: Incident[];
  /** Which sources failed this time; the rest still show. */
  failed: string[];
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface SurroundingsSources {
  /** Public Overpass servers, tried in order until one answers. */
  overpassUrls: readonly string[];
  adsbUrl: string;
  tomtomBase: string;
  tomtomKey: string;
}

export const DEFAULT_SOURCES: Omit<SurroundingsSources, "tomtomKey"> = {
  overpassUrls: [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  ],
  adsbUrl: "https://api.adsb.lol",
  tomtomBase: "https://api.tomtom.com",
};

/** TomTom incident categories (Traffic Incident Details v5, iconCategory). */
const INCIDENT_KIND: Record<number, string> = {
  1: "Accident",
  2: "Fog",
  3: "Dangerous conditions",
  4: "Rain",
  5: "Ice",
  6: "Traffic jam",
  7: "Lane closed",
  8: "Road closed",
  9: "Road works",
  10: "Wind",
  11: "Flooding",
  14: "Broken-down vehicle",
};

export async function loadSurroundings(
  car: LatLon,
  sources: SurroundingsSources,
  fetchFn: Fetch = (u, i) => fetch(u, i),
): Promise<Surroundings> {
  const box = boxAround(car, VIEW_RADIUS_M);
  const out: Surroundings = { cameras: [], aircraft: [], incidents: [], failed: [] };
  const near = <T extends { at: LatLon }>(xs: T[]) => xs.filter((x) => distanceM(car, x.at) <= VIEW_RADIUS_M);

  const cameras = async () => {
    const q = buildOverpassQuery(box.south, box.west, box.north, box.east);
    let body: { elements?: unknown[] } | null = null;
    for (const url of sources.overpassUrls) {
      try {
        const res = await fetchFn(url, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `data=${encodeURIComponent(q)}`,
        });
        if (res.ok) {
          body = (await res.json()) as { elements?: unknown[] };
          break;
        }
      } catch {
        /* next server */
      }
    }
    if (!body) throw new Error("no Overpass server answered");
    out.cameras = near(
      (body.elements ?? [])
        .map((e) => normalizeAlprNode(e))
        .filter((r): r is NonNullable<typeof r> => r !== null)
        .map((r) => ({ id: r.id, at: { lat: r.latitude, lon: r.longitude }, operator: r.operator ?? null, directionDeg: r.directionDeg })),
    );
  };

  const aircraft = async () => {
    const nm = Math.ceil(VIEW_RADIUS_M / 1852) + 1;
    const res = await fetchFn(`${sources.adsbUrl}/v2/point/${car.lat.toFixed(4)}/${car.lon.toFixed(4)}/${nm}`);
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as { ac?: { hex?: string; flight?: string; lat?: number; lon?: number; alt_baro?: number | string }[] };
    out.aircraft = near(
      (body.ac ?? [])
        .filter((a) => a.hex && Number.isFinite(a.lat) && Number.isFinite(a.lon))
        .map((a) => ({
          id: `ac:${a.hex}`,
          at: { lat: a.lat as number, lon: a.lon as number },
          callsign: a.flight?.trim() || null,
          altitudeFt: typeof a.alt_baro === "number" ? a.alt_baro : null,
        })),
    );
  };

  const incidents = async () => {
    const q = new URLSearchParams({
      key: sources.tomtomKey,
      bbox: [box.west, box.south, box.east, box.north].map((n) => n.toFixed(5)).join(","),
      fields: "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,from,events{description}}}}",
      language: "en-US",
      timeValidityFilter: "present",
    });
    const res = await fetchFn(`${sources.tomtomBase}/traffic/services/5/incidentDetails?${q}`);
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as {
      incidents?: {
        geometry?: { type?: string; coordinates?: unknown };
        properties?: { id?: string; iconCategory?: number; from?: string; events?: { description?: string }[] };
      }[];
    };
    out.incidents = near(
      (body.incidents ?? []).flatMap((i) => {
        const at = firstPoint(i.geometry?.coordinates);
        if (!at || !i.properties?.id) return [];
        const what = i.properties.events?.[0]?.description ?? INCIDENT_KIND[i.properties.iconCategory ?? -1] ?? "Traffic incident";
        return [{ id: `inc:${i.properties.id}`, at, what, road: i.properties.from ?? null }];
      }),
    );
  };

  const jobs: [string, () => Promise<void>][] = [
    ["cameras", cameras],
    ["aircraft", aircraft],
    ["traffic", incidents],
  ];
  const results = await Promise.allSettled(jobs.map(([, run]) => run()));
  results.forEach((r, i) => r.status === "rejected" && out.failed.push(jobs[i]![0]));
  return out;
}

/** GeoJSON Point or LineString coordinates ([lon, lat]) to the first point. */
function firstPoint(c: unknown): LatLon | null {
  const p = Array.isArray(c) && Array.isArray(c[0]) ? c[0] : c;
  if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) return { lat: p[1] as number, lon: p[0] as number };
  return null;
}
