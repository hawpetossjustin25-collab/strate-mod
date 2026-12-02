import { boxAround, FARGO_MOORHEAD, type Box, type LatLon } from "./geo";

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
}

export interface Router {
  route(from: LatLon, to: LatLon, avoid?: readonly Box[]): Promise<Route>;
  search(query: string, near: LatLon): Promise<Place[]>;
}

export class RouterError extends Error {}

/** TomTom allows at most 10 avoid rectangles in one request. */
export const MAX_AVOID_AREAS = 10;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class TomTomRouter implements Router {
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
    const body = (await readJson(res)) as TomTomSearchResponse;
    return (body.results ?? [])
      .filter((r) => r.position)
      .map((r) => ({
        name: r.poi?.name ?? r.address?.freeformAddress ?? text,
        address: r.address?.freeformAddress ?? "",
        at: { lat: r.position!.lat, lon: r.position!.lon },
        poi: !!r.poi?.name,
        ...(r.poi?.phone ? { phone: r.poi.phone } : {}),
      }));
  }
}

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

interface TomTomSearchResponse {
  results?: {
    poi?: { name?: string; phone?: string };
    address?: { freeformAddress?: string };
    position?: { lat: number; lon: number };
  }[];
}
