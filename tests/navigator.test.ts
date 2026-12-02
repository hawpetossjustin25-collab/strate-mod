import { destination, FARGO_MOORHEAD } from "../src/core/geo";
import { Navigator, STOPPED_HOLD_MS, type Fix } from "../src/core/navigator";
import { MemoryStorage, ReportStore } from "../src/core/reports";
import type { LatLon } from "../src/core/geo";
import { FakeRouter, routeOf, straight } from "./fakes";

const start = FARGO_MOORHEAD;
const hornbachers = { name: "Hornbacher's", address: "Fargo, ND", at: destination(start, 90, 6000) };

function jogNorth(from: LatLon, to: LatLon) {
  const up = destination(from, 0, 600);
  return routeOf([from, ...straight(up, 90, 5800, 200), to], 15, ["Turn left onto 13th Ave S", "Turn right onto 25th St S"]);
}

function setup(detour: ((f: LatLon, t: LatLon) => ReturnType<typeof routeOf>) | null = jogNorth) {
  const clock = { t: 0 };
  const said: string[] = [];
  const store = new ReportStore(new MemoryStorage(), () => clock.t);
  const router = new FakeRouter(detour, [hornbachers]);
  const nav = new Navigator(router, store, { say: (s) => said.push(s) });
  const fix = (at: LatLon, speedMps: number | null = 15, headingDeg: number | null = 90): Promise<void> => {
    const f: Fix = { at, speedMps, headingDeg, time: clock.t };
    return nav.update(f);
  };
  return { clock, said, store, router, nav, fix };
}

/** Drives east for the given seconds at 15 m/s, one fix a second. */
async function driveEast(t: ReturnType<typeof setup>, seconds: number, from: LatLon = start): Promise<LatLon> {
  let at = from;
  for (let i = 0; i < seconds; i++) {
    t.clock.t += 1000;
    at = destination(at, 90, 15);
    await t.fix(at);
  }
  return at;
}

describe("Navigator", () => {
  it("starts directions from a spoken destination", async () => {
    const t = setup();
    await t.fix(start, 0);
    await t.nav.hear("navigate to Hornbacher's");
    expect(t.nav.state.mode).toBe("navigating");
    expect(t.nav.state.destination?.name).toBe("Hornbacher's");
    expect(t.said.at(-1)).toMatch(/^Starting directions to Hornbacher's, 3\.7 miles, about 7 minutes\.$/);
  });

  it("says it has no location before the first fix, and when a place isn't found", async () => {
    const t = setup();
    await t.nav.hear("navigate to Hornbacher's");
    expect(t.said.at(-1)).toBe("I don't have your location yet. Try again once the map shows your car.");
    await t.fix(start, 0);
    t.router.places = [];
    await t.nav.hear("take me to nowhere town");
    expect(t.said.at(-1)).toBe("I couldn't find nowhere town around Fargo-Moorhead. Try the name with the street, like Hornbacher's on 8th Street.");
  });

  it("reroutes around the hoe cakes reported on the route, once", async () => {
    const t = setup();
    await t.fix(start, 0);
    await t.nav.hear("navigate to Hornbacher's");
    t.store.report(destination(start, 90, 3000));
    t.clock.t += 20_000;
    await driveEast(t, 2);
    const reroute = t.said.filter((s) => s.startsWith("The hoe cakes are reported"));
    expect(reroute).toHaveLength(1);
    expect(reroute[0]).toContain("Taking another way");
    expect(t.nav.state.route?.instructions[0]?.text).toBe("Turn left onto 13th Ave S");
    t.clock.t += 20_000;
    await driveEast(t, 1);
    expect(t.said.filter((s) => s.startsWith("The hoe cakes are reported"))).toHaveLength(1);
  });

  it("watches for the hoe cakes while driving without directions and gives a way around", async () => {
    const t = setup((f, to) => ({ ...jogNorth(f, to), timeS: routeOf([f, to]).timeS + 60 }));
    t.store.report(destination(start, 90, 1500));
    const at = await driveEast(t, 10);
    expect(t.nav.state.driving).toBe(true);
    expect(t.nav.state.mode).toBe("idle");
    t.clock.t += 20_000;
    await t.fix(at);
    expect(t.said.at(-1)).toMatch(/^The hoe cakes are reported 0\.\d miles ahead\. Turn left onto 13th Ave S\. Turn right onto 25th St S\.$/);
    expect(t.nav.state.detour).not.toBeNull();
  });

  it("does not warn when the phone is just sitting still", async () => {
    const t = setup();
    t.store.report(destination(start, 90, 1000));
    for (let i = 0; i < 30; i++) {
      t.clock.t += 1000;
      await t.fix(start, 0);
    }
    expect(t.nav.state.driving).toBe(false);
    expect(t.said).toEqual([]);
  });

  it("stops counting as driving after 3 minutes stopped", async () => {
    const t = setup();
    const at = await driveEast(t, 10);
    expect(t.nav.state.driving).toBe(true);
    t.clock.t += 1000;
    await t.fix(at, 0);
    t.clock.t += STOPPED_HOLD_MS;
    await t.fix(at, 0);
    expect(t.nav.state.driving).toBe(false);
  });

  it("works out speed and heading from fixes when the phone gives none", async () => {
    const t = setup();
    let at = start;
    for (let i = 0; i < 10; i++) {
      t.clock.t += 1000;
      at = destination(at, 90, 15);
      await t.fix(at, null, null);
    }
    expect(t.nav.state.driving).toBe(true);
    expect(t.nav.state.headingDeg).toBeCloseTo(90, 0);
  });

  it("turns rerouting off when being pulled over, until resume", async () => {
    const t = setup();
    await t.fix(start, 0);
    await t.nav.hear("navigate to Hornbacher's");
    await t.nav.hear("I'm being pulled over");
    expect(t.said.at(-1)).toMatch(/^If an officer is signaling you, pull over safely/);
    t.store.report(destination(start, 90, 3000));
    t.clock.t += 20_000;
    await driveEast(t, 1);
    expect(t.said.some((s) => s.startsWith("The hoe cakes"))).toBe(false);
    await t.nav.hear("resume");
    expect(t.nav.state.mode).toBe("navigating");
    t.clock.t += 20_000;
    await driveEast(t, 1);
    expect(t.said.some((s) => s.startsWith("The hoe cakes are reported"))).toBe(true);
  });

  it("reports, clears and lists the hoe cakes by voice", async () => {
    const t = setup();
    await t.fix(start, 0);
    await t.nav.hear("the hoe cakes are here");
    expect(t.said.at(-1)).toBe("Got it, the hoe cakes are marked here for 30 minutes.");
    expect(t.store.active()).toHaveLength(1);
    await t.nav.hear("any hoe cakes near me?");
    expect(t.said.at(-1)).toBe("The hoe cakes are reported 0 feet away.");
    await t.nav.hear("the hoe cakes are gone");
    expect(t.store.active()).toHaveLength(0);
    await t.nav.hear("any hoe cakes near me?");
    expect(t.said.at(-1)).toBe("No hoe cakes reported within 2 miles.");
  });

  it("announces the next turn, says how far, finds a new route when off it, and arrives", async () => {
    const t = setup();
    await t.fix(start, 0);
    t.router.route = async (f) => routeOf(straight(f, 90, 6000));
    await t.nav.hear("navigate to Hornbacher's");
    t.nav.state.route!.instructions.push({ text: "Turn right onto 8th St", offsetM: 400, at: destination(start, 90, 400) });
    await driveEast(t, 12);
    expect(t.said).toContain("In 0.1 miles, turn right onto 8th St.");
    await t.nav.hear("how far");
    expect(t.said.at(-1)).toMatch(/^3\.6 miles to Hornbacher's, about \d+ minutes\.$/);
    const off = destination(destination(start, 90, 300), 0, 500);
    t.clock.t += 1000;
    await t.fix(off);
    t.clock.t += 1000;
    await t.fix(off);
    expect(t.said.at(-1)).toBe("Finding a new route.");
    t.clock.t += 1000;
    await t.fix(hornbachers.at);
    expect(t.said.at(-1)).toBe("You have arrived at Hornbacher's.");
    expect(t.nav.state.mode).toBe("idle");
  });

  it("stops directions but keeps watching", async () => {
    const t = setup();
    await t.fix(start, 0);
    await t.nav.hear("navigate to Hornbacher's");
    await t.nav.hear("stop navigation");
    expect(t.nav.state).toMatchObject({ mode: "idle", route: null });
    expect(t.said.at(-1)).toBe("Directions stopped. I'll still watch for the hoe cakes while you drive.");
  });
});
