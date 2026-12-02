// Simulated drives around Fargo-Moorhead with the self-test running, the way it runs in the car.
import { buildChecks, buildRepairs } from "../src/core/checks";
import { DarkRsi } from "../src/core/darkrsi";
import { destination, distanceM, FARGO_MOORHEAD, type LatLon } from "../src/core/geo";
import { MAX_EXTRA_S, PULL_OVER_SAY } from "../src/core/guidance";
import { Navigator } from "../src/core/navigator";
import { fakePhone } from "./checks.test";
import { routeOf, straight } from "./fakes";

const kv = () => {
  const m = new Map<string, string>();
  return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v) };
};

function car() {
  const f = fakePhone({ now: 0 });
  const hornbachers = { name: "Hornbacher's", address: "Fargo, ND", at: destination(FARGO_MOORHEAD, 90, 6000) };
  f.router.places = [hornbachers];
  f.router.detour = (from: LatLon, to: LatLon) => {
    const up = destination(from, 0, 600);
    return routeOf([from, ...straight(up, 90, distanceM(from, to) - 200, 200), to]);
  };
  const said: string[] = [];
  const nav = new Navigator(f.router, f.p.reports, { say: (s) => said.push(s) });
  let gpsOn = true;
  f.p.car = () => nav.state.car;
  f.p.destination = () => nav.state.destination;
  f.p.route = () => nav.state.route;
  f.p.refreshRoute = () => nav.refreshRoute();
  f.p.restartGps = async () => {
    gpsOn = true;
    f.phone.fixAt = f.t.now; // the phone's first fix after the restart
  };
  const rsi = new DarkRsi(buildChecks(f.p), buildRepairs(f.p), kv(), { now: () => f.t.now });
  nav.setSelfTest(() => rsi.selfTest());
  let at = FARGO_MOORHEAD;
  const drive = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      f.t.now += 1000;
      at = destination(at, 90, 15);
      f.phone.frameAt = f.t.now;
      f.phone.aroundAt = f.t.now;
      if (gpsOn) {
        f.phone.fixAt = f.t.now;
        await nav.update({ at, speedMps: 15, headingDeg: 90, time: f.t.now });
      }
      if (i % 5 === 4) await rsi.round();
    }
  };
  return { f, nav, rsi, said, drive, hornbachers, gpsOff: () => (gpsOn = false) };
}

describe("simulated drives with Dark RSI", () => {
  it("drives to Hornbacher's, reroutes around the hoe cakes within the safety limits, and every check stays green", async () => {
    const c = car();
    await c.drive(10);
    await c.nav.hear("navigate to Hornbacher's");
    const direct = c.nav.state.route!;
    c.f.p.reports.report(destination(FARGO_MOORHEAD, 90, 3000));
    await c.drive(20);
    const r = c.nav.state.route!;
    expect(r).not.toBe(direct);
    expect(r.timeS - direct.timeS).toBeLessThanOrEqual(Math.max(MAX_EXTRA_S, direct.timeS * 0.35));
    expect(c.said.some((s) => s.startsWith("The hoe cakes are reported"))).toBe(true);
    await c.nav.hear("run a self test");
    expect(c.said.at(-1)).toMatch(/^Self test passed: \d+ of \d+ checks\.$/);
    expect(c.rsi.light()).toBe("green");
  });

  it("gets GPS back by itself when it drops out mid-drive", async () => {
    const c = car();
    await c.drive(10);
    c.gpsOff();
    await c.drive(25);
    expect(c.rsi.journal.some((j) => j.check === "gps.fix" && j.event === "kept" && j.repair === "gps.restart")).toBe(true);
    expect(c.rsi.library["gps.fix"]?.caught).toBeGreaterThanOrEqual(1);
    await c.drive(10);
    expect(c.rsi.states().find((s) => s.id === "gps.fix")?.status).toBe("pass");
  });

  it("fetches a new route when the one it has gets damaged", async () => {
    const c = car();
    await c.drive(5);
    await c.nav.hear("navigate to Hornbacher's");
    (c.nav.state.route as { path: LatLon[] }).path = [FARGO_MOORHEAD];
    await c.rsi.round(true);
    expect(c.rsi.journal.some((j) => j.check === "directions.route" && j.event === "kept")).toBe(true);
    expect(c.nav.state.route!.path.length).toBeGreaterThan(2);
  });

  it("still tells the driver to pull over, and Dark RSI never touches that rule", async () => {
    const c = car();
    await c.drive(10);
    await c.nav.hear("I'm getting pulled over");
    expect(c.said.at(-1)).toBe(PULL_OVER_SAY);
    await c.drive(10);
    expect(c.rsi.states().find((s) => s.id === "safety.rules")?.status).toBe("pass");
    expect(c.rsi.repairsFor("safety.rules")).toEqual([]);
  });
});
