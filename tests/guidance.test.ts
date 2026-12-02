import { destination, FARGO_MOORHEAD, METERS_PER_MILE } from "../src/core/geo";
import {
  freeDriveAround,
  planAround,
  remainingTimeS,
  reportsInFront,
  reportsOnRoute,
} from "../src/core/guidance";
import { MemoryStorage, ReportStore } from "../src/core/reports";
import { FakeRouter, routeOf, straight } from "./fakes";

const car = FARGO_MOORHEAD;
const east = straight(car, 90, 6000);
const dest = east[east.length - 1]!;

function reportsAt(...spots: { lat: number; lon: number }[]) {
  const store = new ReportStore(new MemoryStorage(), () => 0);
  spots.forEach((s) => store.report(s));
  return store.active();
}

/** A way that jogs 600 m north around the middle of the eastbound road. */
function jogNorth(from: { lat: number; lon: number }, to: { lat: number; lon: number }) {
  const up = destination(from, 0, 600);
  return routeOf([from, ...straight(up, 90, 5800, 200), to], 15, ["Turn left onto 13th Ave S", "Turn right onto 25th St S"]);
}

describe("reports on the route", () => {
  it("only counts reports ahead of the car, near the route, within 3 miles", () => {
    const route = routeOf(east);
    const ahead = destination(car, 90, 2000);
    const behind = destination(car, 270, 500);
    const offRoad = destination(destination(car, 90, 2500), 0, 400);
    const tooFar = destination(car, 90, 3.5 * METERS_PER_MILE);
    const hits = reportsOnRoute(route, car, reportsAt(ahead, behind, offRoad, tooFar));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.aheadM).toBeCloseTo(2000, -2);
  });

  it("knows how much time is left", () => {
    const route = routeOf(east);
    expect(remainingTimeS(route, destination(car, 90, 3000))).toBeCloseTo(route.timeS / 2, -1);
  });
});

describe("with directions on", () => {
  it("takes a reasonable way around the hoe cakes and says so", async () => {
    const router = new FakeRouter(jogNorth);
    const d = await planAround(router, car, dest, routeOf(east), reportsAt(destination(car, 90, 3000)));
    expect(d.kind).toBe("rerouted");
    if (d.kind !== "rerouted") return;
    expect(d.say).toMatch(/^The hoe cakes are reported 1\.9 miles ahead\. Taking another way/);
    expect(d.say).toContain("Turn left onto 13th Ave S");
    expect(router.calls[0]!.avoid).toHaveLength(1);
  });

  it("stays on the route and warns when the only way around is far too long", async () => {
    const huge = (f: { lat: number; lon: number }, t: { lat: number; lon: number }) => {
      const r = jogNorth(f, t);
      return { ...r, timeS: r.timeS + 30 * 60 };
    };
    const d = await planAround(new FakeRouter(huge), car, dest, routeOf(east), reportsAt(destination(car, 90, 3000)));
    expect(d.kind).toBe("warnOnly");
    expect(d.kind === "warnOnly" && d.say).toMatch(/no reasonable way around, so stay on this route and drive normally/);
  });

  it("warns when the route service fails or there is nothing ahead", async () => {
    const failing = new FakeRouter(null);
    expect((await planAround(failing, car, dest, routeOf(east), reportsAt(destination(car, 90, 3000)))).kind).toBe("warnOnly");
    expect((await planAround(failing, car, dest, routeOf(east), [])).kind).toBe("clear");
  });

  it("rejects a way around that still passes the hoe cakes", async () => {
    const sameRoad = (f: { lat: number; lon: number }, t: { lat: number; lon: number }) => routeOf(straight(f, 90, 6000, 100).concat([t]));
    const router = new FakeRouter(sameRoad);
    router.route = async (_f, _t, avoid = []) => (avoid.length ? sameRoad(car, dest) : routeOf(east));
    const d = await planAround(router, car, dest, routeOf(east), reportsAt(destination(car, 90, 3000)));
    expect(d.kind).toBe("warnOnly");
  });
});

describe("free drive, no directions", () => {
  it("watches a cone in front of the car only", () => {
    const front = destination(car, 95, 1000);
    const side = destination(car, 180, 1000);
    const far = destination(car, 90, 2 * METERS_PER_MILE);
    expect(reportsInFront(car, 90, reportsAt(front, side, far)).map((a) => Math.round(a.aheadM / 100))).toEqual([10]);
  });

  it("gives a short way around the hoe cakes ahead", async () => {
    const router = new FakeRouter((f, t) => {
      const r = jogNorth(f, t);
      return { ...r, timeS: routeOf([f, t]).timeS + 90 };
    });
    const d = await freeDriveAround(router, car, 90, reportsAt(destination(car, 90, 1200)));
    expect(d.kind).toBe("wayAround");
    expect(d.kind === "wayAround" && d.say).toBe(
      "The hoe cakes are reported 0.7 miles ahead. Turn left onto 13th Ave S. Turn right onto 25th St S.",
    );
  });

  it("only warns when there is no short way around", async () => {
    const d = await freeDriveAround(new FakeRouter(null), car, 90, reportsAt(destination(car, 90, 1200)));
    expect(d).toMatchObject({ kind: "warnOnly", say: "The hoe cakes are reported 0.7 miles ahead. Drive normally." });
    expect((await freeDriveAround(new FakeRouter(null), car, 270, reportsAt(destination(car, 90, 1200)))).kind).toBe("clear");
  });
});
