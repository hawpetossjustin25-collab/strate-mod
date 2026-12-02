import { FARGO_MOORHEAD } from "../src/core/geo";
import { avoidBoxes, MAX_AVOID_AREAS, RouterError, TomTomRouter } from "../src/core/tomtom";

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { fn, calls };
}

const ROUTE = {
  routes: [
    {
      summary: { lengthInMeters: 4200, travelTimeInSeconds: 480 },
      legs: [{ points: [{ latitude: 46.87, longitude: -96.79 }, { latitude: 46.88, longitude: -96.76 }] }],
      guidance: { instructions: [{ message: "Turn right onto Main Ave", routeOffsetInMeters: 300, point: { latitude: 46.87, longitude: -96.78 } }, {}] },
    },
  ],
};

describe("TomTom router", () => {
  it("asks for a car route with live traffic and sends avoid areas in the body", async () => {
    const f = fakeFetch(200, ROUTE);
    const r = await new TomTomRouter("k", f.fn).route(FARGO_MOORHEAD, { lat: 46.88, lon: -96.76 }, avoidBoxes([FARGO_MOORHEAD]));
    expect(r).toMatchObject({ lengthM: 4200, timeS: 480, path: [{ lat: 46.87, lon: -96.79 }, { lat: 46.88, lon: -96.76 }] });
    expect(r.instructions).toEqual([{ text: "Turn right onto Main Ave", offsetM: 300, at: { lat: 46.87, lon: -96.78 } }]);
    const { url, init } = f.calls[0]!;
    expect(url).toContain("/routing/1/calculateRoute/46.877200,-96.789800:46.880000,-96.760000/json?");
    expect(url).toContain("traffic=true");
    expect(url).toContain("travelMode=car");
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    expect(body.avoidAreas.rectangles).toHaveLength(1);
    expect(body.avoidAreas.rectangles[0].southWestCorner.latitude).toBeLessThan(FARGO_MOORHEAD.lat);
  });

  it("asks for a plain route with a GET, since TomTom rejects an empty POST", async () => {
    const f = fakeFetch(200, ROUTE);
    await new TomTomRouter("k", f.fn).route(FARGO_MOORHEAD, { lat: 46.88, lon: -96.76 });
    expect(f.calls[0]!.init).toBeUndefined();
  });

  it("caps avoid areas at TomTom's limit", () => {
    expect(avoidBoxes(Array.from({ length: 14 }, () => FARGO_MOORHEAD))).toHaveLength(MAX_AVOID_AREAS);
  });

  it("searches near Fargo-Moorhead by default", async () => {
    const f = fakeFetch(200, {
      results: [{ poi: { name: "Hornbacher's" }, address: { freeformAddress: "2510 S University Dr, Fargo, ND 58103" }, position: { lat: 46.85, lon: -96.81 } }, { address: {} }],
    });
    const places = await new TomTomRouter("k", f.fn).search("hornbacher's");
    expect(places).toEqual([{ name: "Hornbacher's", address: "2510 S University Dr, Fargo, ND 58103", at: { lat: 46.85, lon: -96.81 }, poi: true }]);
    expect(f.calls[0]!.url).toContain("/search/2/search/hornbacher's.json?");
    expect(f.calls[0]!.url).toContain("lat=46.877200");
    expect(await new TomTomRouter("k", f.fn).search("  ")).toEqual([]);
  });

  it("explains TomTom errors and needs a key", async () => {
    const f = fakeFetch(403, { detailedError: { message: "You are missing valid authentication credentials" } });
    await expect(new TomTomRouter("bad", f.fn).route(FARGO_MOORHEAD, FARGO_MOORHEAD)).rejects.toThrow(
      "TomTom answered 403: You are missing valid authentication credentials",
    );
    await expect(new TomTomRouter("k", fakeFetch(200, { routes: [] }).fn).route(FARGO_MOORHEAD, FARGO_MOORHEAD)).rejects.toBeInstanceOf(RouterError);
    expect(() => new TomTomRouter("")).toThrow(RouterError);
  });
});
