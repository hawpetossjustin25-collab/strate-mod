import { boxAround, FARGO_MOORHEAD, type Box, type LatLon } from "./geo";
import { parseLimit, type Road, type RoadLookup } from "./speedlimit";

export interface Instruction {
  text: string;
  /** Meters from the route start. */
  offsetM: number;
  at: LatLon;
}

export interface Route {
  path: LatLon[];
  lengthM: number;
  timeS: number;
  instructions: Instruction[];
}

export interface Place {
  name: string;
  address: string;
  at: LatLon;
  /** False for a bare street address or area; a named business or landmark otherwise. */
  poi?: boolean;
  /** The business's phone number, as TomTom lists it. */
  phone?: string;
  /** TomTom's POI category ids (grocery store, tire service...), for "places like it". */
  categoryIds?: number[];
}

/** One of TomTom's POI categories, with the other names people use for it. */
export interface Category {
  id: number;
  name: string;
  synonyms: string[];
}

export interface Router {
  route(from: LatLon, to: LatLon, avoid?: readonly Box[]): Promise<Route>;
  search(query: string, near: LatLon): Promise<Place[]>;
  /** The places of these categories nearest to `near`, closest first. */
  nearby?(categoryIds: readonly number[], near: LatLon): Promise<Place[]>;
  /** Every POI category TomTom knows. */
  categories?(): Promise<Category[]>;
}

export class RouterError extends Error {}

/** TomTom allows at most 10 avoid rectangles in one request. */
export const MAX_AVOID_AREAS = 10;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class TomTomRouter implements Router, RoadLookup {
  constructor(
    private readonly key: string,
    private readonly fetchFn: Fetch = (u, i) => fetch(u, i),
    private readonly base = "https://api.tomtom.com",
  ) {
    if (!key) throw new RouterError("no TomTom key in this build");
  }

  async route(from: LatLon, to: LatLon, avoid: readonly Box[] = []): Promise<Route> {
    const locs = `${fix(from.lat)},${fix(from.lon)}:${fix(to.lat)},${fix(to.lon)}`;
    const q = new URLSearchParams({
      key: this.key,
      travelMode: "car",
      traffic: "true",
      routeType: "fastest",
      instructionsType: "text",
      language: "en-US",
    });
    const url = `${this.base}/routing/1/calculateRoute/${locs}/json?${q}`;
    const areas = avoid.slice(0, MAX_AVOID_AREAS).map((b) => ({
      southWestCorner: { latitude: b.south, longitude: b.west },
      northEastCorner: { latitude: b.north, longitude: b.east },
    }));
    // TomTom rejects a POST without avoid areas, so plain routes are a GET.
    const res = areas.length
      ? await this.fetchFn(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avoidAreas: { rectangles: areas } }),
        })
      : await this.fetchFn(url);
    const body = (await readJson(res)) as TomTomRouteResponse;
    const r = body.routes?.[0];
    if (!r) throw new RouterError("TomTom found no route");
    const path = (r.legs ?? []).flatMap((l) => (l.points ?? []).map((p) => ({ lat: p.latitude, lon: p.longitude })));
    return {
      path,
      lengthM: r.summary.lengthInMeters,
      timeS: r.summary.travelTimeInSeconds,
      instructions: (r.guidance?.instructions ?? [])
        .filter((i) => i.message)
        .map((i) => ({
          text: i.message as string,
          offsetM: i.routeOffsetInMeters ?? 0,
        at: { lat: i.point?.latitude ?? 0, lon: i.point?.longitude ?? 0 },
        })),
    };
  }

  async search(query: string, near: LatLon = FARGO_MOORHEAD): Promise<Place[]> {
    const text = query.trim();
    if (!text) return [];
    const q = new URLSearchParams({
      key: this.key,
      lat: fix(near.lat),
      lon: fix(near.lon),
      radius: "80000",
      limit: "5",
      countrySet: "US",
      typeahead: "false",
    });
    const res = await this.fetchFn(`${this.base}/search/2/search/${encodeURIComponent(text)}.json?${q}`);
    return toPlaces((await readJson(res)) as TomTomSearchResponse, text);
  }

  async nearby(categoryIds: readonly number[], near: LatLon): Promise<Place[]> {
    if (!categoryIds.length) return [];
    const q = new URLSearchParams({
      key: this.key,
      lat: fix(near.lat),
      lon: fix(near.lon),
      radius: String(NEARBY_RADIUS_M),
      limit: "10",
      countrySet: "US",
      categorySet: categoryIds.slice(0, 10).join(","),
    });
    const res = await this.fetchFn(`${this.base}/search/2/nearbySearch/.json?${q}`);
    return toPlaces((await readJson(res)) as TomTomSearchResponse, "");
  }

  /** The road the car is on and its speed limit, from TomTom's Snap to Roads matching the GPS trail to the map. */
  async roadAt(trail: readonly LatLon[]): Promise<Road | null> {
    if (trail.length < 2) return null;
    const q = new URLSearchParams({
      key: this.key,
      points: trail.map((p) => `${fix(p.lon)},${fix(p.lat)}`).join(";"),
      fields: "{route{properties{speedLimits{value,unit,type},address{roadName}}}}",
      vehicleType: "PassengerCar",
      measurementSystem: "imperial",
    });
    const res = await this.fetchFn(`${this.base}/snapToRoads/1?${q}`);
    const body = (await readJson(res)) as TomTomSnapResponse;
    const here = body.route?.[body.route.length - 1]?.properties;
    if (!here) return null;
    const limits = here.speedLimits ? (Array.isArray(here.speedLimits) ? here.speedLimits : [here.speedLimits]) : [];
    const max = limits.find((l) => (l.type ?? "Maximum") === "Maximum");
    return { street: here.address?.roadName ?? "", limitMph: max ? parseLimit(`${max.value}${max.unit === "mph" ? "MPH" : "KPH"}`) : null };
  }

  async categories(): Promise<Category[]> {
    const res = await this.fetchFn(`${this.base}/search/2/poiCategories.json?${new URLSearchParams({ key: this.key })}`);
    const body = (await readJson(res)) as { poiCategories?: { id: number; name: string; synonyms?: string[] }[] };
    return (body.poiCategories ?? []).map((c) => ({ id: c.id, name: c.name, synonyms: c.synonyms ?? [] }));
  }
}

/** How far "places like it" are looked for: 40 km covers Fargo, Moorhead, West Fargo and Dilworth. */
export const NEARBY_RADIUS_M = 40_000;

/** Avoid boxes around report spots, nearest first, capped at TomTom's limit. */
export function avoidBoxes(spots: readonly LatLon[], halfM = 250): Box[] {
  return spots.slice(0, MAX_AVOID_AREAS).map((s) => boxAround(s, halfM));
}

async function readJson(res: Response): Promise<unknown> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = (body as { detailedError?: { message?: string }; error?: { description?: string } } | null);
    throw new RouterError(
      `TomTom answered ${res.status}: ${msg?.detailedError?.message ?? msg?.error?.description ?? "no details"}`,
    );
  }
  return body;
}

const fix = (n: number) => n.toFixed(6);

interface TomTomRouteResponse {
  routes?: {
    summary: { lengthInMeters: number; travelTimeInSeconds: number };
    legs?: { points?: { latitude: number; longitude: number }[] }[];
    guidance?: {
      instructions?: { message?: string; routeOffsetInMeters?: number; point?: { latitude: number; longitude: number } }[];
    };
  }[];
}

interface SnapLimit {
  value: number;
  unit?: string;
  type?: string;
}

interface TomTomSnapResponse {
  route?: {
    properties?: {
      /** One limit, or a list of them (TomTom has sent both). */
      speedLimits?: SnapLimit | SnapLimit[] | null;
      address?: { roadName?: string | null } | null;
    };
  }[];
}

interface TomTomSearchResponse {
  results?: {
    poi?: { name?: string; phone?: string; categorySet?: { id: number }[] };
    address?: { freeformAddress?: string };
    position?: { lat: number; lon: number };
  }[];
}

function toPlaces(body: TomTomSearchResponse, text: string): Place[] {
  return (body.results ?? [])
    .filter((r) => r.position)
    .map((r) => ({
      name: r.poi?.name ?? r.address?.freeformAddress ?? text,
      address: r.address?.freeformAddress ?? "",
      at: { lat: r.position!.lat, lon: r.position!.lon },
      poi: !!r.poi?.name,
      ...(r.poi?.phone ? { phone: r.poi.phone } : {}),
      ...(r.poi?.categorySet?.length ? { categoryIds: r.poi.categorySet.map((c) => c.id) } : {}),
    }));
}
