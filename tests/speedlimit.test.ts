import { bearingDeg, destination, FARGO_MOORHEAD, type LatLon } from "../src/core/geo";
import type { Fix } from "../src/core/navigator";
import { AFTER_TURN_M, parseLimit, RECHECK_M, SpeedLimits, type Road } from "../src/core/speedlimit";
import { TomTomRouter } from "../src/core/tomtom";

/** A map where the limit depends on which way the car is going: east on Main Ave is 35, north on 25th St is 45. */
function setup(roadFor: (at: LatLon, heading: number) => Road | null | Error) {
  const said: string[] = [];
  const asked: LatLon[] = [];
  const limits = new SpeedLimits(
    {
      roadAt: async (trail) => {
        const at = trail[trail.length - 1]!;
        asked.push(at);
        const r = roadFor(at, bearingDeg(trail[trail.length - 2]!, at));
        if (r instanceof Error) throw r;
        return r;
      },
    },
    { say: (s) => said.push(s) },
  );
  let at = FARGO_MOORHEAD;
  let t = 0;
  const drive = async (heading: number, meters: number, speedMps: number | null = 15) => {
    for (let gone = 0; gone < meters; gone += 15) {
      at = destination(at, heading, 15);
      t += 1000;
      const f: Fix = { at, speedMps, headingDeg: heading, time: t };
      await limits.update(f);
    }
  };
  return { said, asked, limits, drive };
}

const byHeading = (_at: LatLon, heading: number): Road =>
  Math.abs(heading) < 10 || heading > 350 ? { street: "25th Street South", limitMph: 45 } : { street: "Main Avenue", limitMph: 35 };

describe("Speed limits", () => {
  it("says the limit once two readings agree, then stays quiet on the same road", async () => {
    const t = setup(byHeading);
    await t.drive(90, 1500);
    expect(t.said).toEqual(["Speed limit 35 on Main Avenue."]);
    expect(t.limits.current).toBe(35);
  });

  it("says the new limit soon after turning onto a road with a different one", async () => {
    const t = setup(byHeading);
    await t.drive(90, 600);
    await t.drive(0, AFTER_TURN_M + 150);
    expect(t.said).toEqual(["Speed limit 35 on Main Avenue.", "Speed limit 45 on 25th Street South."]);
  });

  it("doesn't announce a cross street seen once at an intersection", async () => {
    let n = 0;
    const t = setup(() => (++n === 3 ? { street: "University Drive", limitMph: 30 } : { street: "Main Avenue", limitMph: 35 }));
    await t.drive(90, 2500);
    expect(t.said).toEqual(["Speed limit 35 on Main Avenue."]);
  });

  it("keeps the last limit when a road has none or the lookup fails", async () => {
    let n = 0;
    const t = setup(() => (++n <= 2 ? { street: "Main Avenue", limitMph: 35 } : n % 2 ? new Error("offline") : { street: "Lot", limitMph: null }));
    await t.drive(90, 3000);
    expect(t.said).toEqual(["Speed limit 35 on Main Avenue."]);
    expect(t.limits.current).toBe(35);
  });

  it("doesn't look up roads while parked or crawling, and spaces lookups out while driving", async () => {
    const parked = setup(byHeading);
    await parked.drive(90, 300, 1);
    expect(parked.asked).toHaveLength(0);
    const t = setup(byHeading);
    await t.drive(90, 3000);
    expect(t.asked.length).toBeLessThanOrEqual(Math.ceil(3000 / RECHECK_M) + 2);
  });

  it("works out the speed from the fixes when the phone leaves it out", async () => {
    const t = setup(byHeading);
    await t.drive(90, 1500, null);
    expect(t.said).toEqual(["Speed limit 35 on Main Avenue."]);
  });

  it("looks right after a turn that comes just after a lookup, once the car is on the new road", async () => {
    const t = setup((at) => (at.lat > FARGO_MOORHEAD.lat + 0.0002 ? { street: "25th Street South", limitMph: 45 } : { street: "Main Avenue", limitMph: 35 }));
    await t.drive(90, 330);
    const before = t.asked.length;
    await t.drive(0, AFTER_TURN_M + 130);
    expect(t.asked.length).toBeGreaterThan(before);
    expect(t.said).toEqual(["Speed limit 35 on Main Avenue.", "Speed limit 45 on 25th Street South."]);
  });

  it("sees a turn without a GPS heading when the fixes come close together", async () => {
    const said: string[] = [];
    const limits = new SpeedLimits(
      { roadAt: async (trail) => (bearingDeg(trail[trail.length - 2]!, trail[trail.length - 1]!) < 10 ? { street: "25th Street South", limitMph: 45 } : { street: "Main Avenue", limitMph: 35 }) },
      { say: (x) => said.push(x) },
    );
    let at = FARGO_MOORHEAD;
    let time = 0;
    const go = async (heading: number, meters: number) => {
      for (let gone = 0; gone < meters; gone += 5) {
        at = destination(at, heading, 5);
        time += 500;
        await limits.update({ at, speedMps: 10, headingDeg: null, time });
      }
    };
    await go(90, 600);
    await go(0, 250);
    expect(said).toEqual(["Speed limit 35 on Main Avenue.", "Speed limit 45 on 25th Street South."]);
  });

  it("doesn't report the old road's limit as here after turning onto a road with another or no limit", async () => {
    let road: Road | null = { street: "Main Avenue", limitMph: 35 };
    const t = setup(() => road);
    await t.drive(90, 400);
    expect(t.limits.here).toBe(35);
    road = { street: "25th Street South", limitMph: null };
    await t.drive(0, 400);
    expect(t.limits.here).toBeNull();
    expect(t.limits.current).toBe(35);
    road = { street: "13th Avenue South", limitMph: 45 };
    await t.drive(90, 120);
    expect(t.limits.here).toBeNull();
    await t.drive(90, 400);
    expect(t.limits.here).toBe(45);
  });

  it("stays quiet when turned off", async () => {
    const t = setup(byHeading);
    t.limits.setEnabled(false);
    await t.drive(90, 1500);
    expect(t.said).toEqual([]);
  });

  it("reads TomTom's limits in mph and km/h", () => {
    expect(parseLimit("25.00MPH")).toBe(25);
    expect(parseLimit("45MPH")).toBe(45);
    expect(parseLimit("50.00KPH")).toBe(30);
    expect(parseLimit("")).toBeNull();
    expect(parseLimit(undefined)).toBeNull();
    expect(parseLimit("fast")).toBeNull();
  });

  it("asks TomTom's Snap to Roads with the GPS trail and reads the limit where the trail ends", async () => {
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      const seg = (road: string, mph: number) => ({ properties: { address: { roadName: road }, speedLimits: [{ value: mph, unit: "mph", type: "Maximum" }] } });
      return new Response(JSON.stringify({ route: [seg("13th Ave S", 35), seg("25th St S", 40)] }), { status: 200 });
    };
    const trail = [FARGO_MOORHEAD, destination(FARGO_MOORHEAD, 90, 20)];
    expect(await new TomTomRouter("k", fetchFn).roadAt(trail)).toEqual({ street: "25th St S", limitMph: 40 });
    const url = new URL(calls[0]!);
    expect(url.pathname).toBe("/snapToRoads/1");
    expect(url.searchParams.get("points")).toBe(trail.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";"));
    expect(url.searchParams.get("fields")).toContain("speedLimits");
    const kmh = async () => new Response(JSON.stringify({ route: [{ properties: { address: null, speedLimits: { value: 50, unit: "kmph", type: "Maximum" } } }] }), { status: 200 });
    expect(await new TomTomRouter("k", kmh).roadAt(trail)).toEqual({ street: "", limitMph: 30 });
    const none = async () => new Response(JSON.stringify({ route: [] }), { status: 200 });
    expect(await new TomTomRouter("k", none).roadAt(trail)).toBeNull();
    expect(await new TomTomRouter("k", none).roadAt([FARGO_MOORHEAD])).toBeNull();
  });
});
