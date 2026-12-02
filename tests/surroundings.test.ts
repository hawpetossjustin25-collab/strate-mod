import { destination, FARGO_MOORHEAD } from "../src/core/geo";
import { DEFAULT_SOURCES, loadSurroundings } from "../src/core/surroundings";

const car = FARGO_MOORHEAD;
const near = destination(car, 45, 1000);
const far = destination(car, 45, 6000);
const sources = { ...DEFAULT_SOURCES, tomtomKey: "k" };

function router(overrides: Partial<Record<"overpass" | "adsb" | "tomtom", { status: number; body: unknown }>> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const answers = {
    overpass: {
      status: 200,
      body: {
        elements: [
          { type: "node", id: 11, lat: near.lat, lon: near.lon, tags: { man_made: "surveillance", "surveillance:type": "camera;ALPR", operator: "Flock Safety", "camera:direction": "90" } },
          { type: "node", id: 12, lat: far.lat, lon: far.lon, tags: { "surveillance:type": "ALPR" } },
          { type: "node", id: 13, lat: near.lat, lon: near.lon, tags: { "surveillance:type": "camera" } },
        ],
      },
    },
    adsb: { status: 200, body: { ac: [{ hex: "a1b2c3", flight: "SKW123 ", lat: near.lat, lon: near.lon, alt_baro: 3400 }, { hex: "x", lat: far.lat, lon: far.lon }, { hex: "y" }] } },
    tomtom: {
      status: 200,
      body: {
        incidents: [
          { geometry: { type: "LineString", coordinates: [[near.lon, near.lat], [far.lon, far.lat]] }, properties: { id: "i1", iconCategory: 9, from: "Main Ave", events: [] } },
          { geometry: { type: "Point", coordinates: [near.lon, near.lat] }, properties: { id: "i2", iconCategory: 1, events: [{ description: "Stationary traffic" }] } },
          { geometry: { type: "Point", coordinates: [far.lon, far.lat] }, properties: { id: "i3" } },
        ],
      },
    },
    ...overrides,
  };
  const fn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const a = url.includes("overpass") || url.includes("mail.ru") ? answers.overpass : url.includes("adsb") ? answers.adsb : answers.tomtom;
    return new Response(JSON.stringify(a.body), { status: a.status });
  };
  return { fn, calls };
}

describe("God's Eye View surroundings", () => {
  it("shows public ALPR cameras, aircraft and traffic incidents within 2 miles only", async () => {
    const r = router();
    const s = await loadSurroundings(car, sources, r.fn);
    expect(s.failed).toEqual([]);
    expect(s.cameras).toEqual([{ id: "alpr:11", at: { lat: near.lat, lon: near.lon }, operator: "Flock Safety", directionDeg: 90 }]);
    expect(s.aircraft).toEqual([{ id: "ac:a1b2c3", at: { lat: near.lat, lon: near.lon }, callsign: "SKW123", altitudeFt: 3400 }]);
    expect(s.incidents).toEqual([
      { id: "inc:i1", at: { lat: near.lat, lon: near.lon }, what: "Road works", road: "Main Ave" },
      { id: "inc:i2", at: { lat: near.lat, lon: near.lon }, what: "Stationary traffic", road: null },
    ]);
    const overpass = r.calls.find((c) => c.url.includes("overpass"))!;
    expect(decodeURIComponent(String(overpass.init?.body))).toContain('node["man_made"="surveillance"]');
    expect(r.calls.find((c) => c.url.includes("adsb"))!.url).toMatch(/\/v2\/point\/46\.8772\/-96\.7898\/3$/);
    expect(r.calls.find((c) => c.url.includes("tomtom"))!.url).toContain("timeValidityFilter=present");
  });

  it("tries the next Overpass server when the first one is down", async () => {
    const r = router();
    const fn = async (url: string, init?: RequestInit) => {
      if (url === DEFAULT_SOURCES.overpassUrls[0]) throw new TypeError("connection refused");
      if (url === DEFAULT_SOURCES.overpassUrls[1]) return new Response("busy", { status: 429 });
      return r.fn(url, init);
    };
    const s = await loadSurroundings(car, sources, fn);
    expect(s.failed).toEqual([]);
    expect(s.cameras.map((c) => c.id)).toEqual(["alpr:11"]);
    const failing = await loadSurroundings(car, sources, async (url, init) => (url.includes("overpass") || url.includes("mail.ru") ? new Response("", { status: 504 }) : r.fn(url, init)));
    expect(failing.failed).toEqual(["cameras"]);
  });

  it("keeps the other layers when one source fails", async () => {
    const s = await loadSurroundings(car, sources, router({ adsb: { status: 503, body: {} } }).fn);
    expect(s.failed).toEqual(["aircraft"]);
    expect(s.cameras).toHaveLength(1);
    expect(s.incidents).toHaveLength(2);
  });
});
