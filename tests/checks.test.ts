import { buildChecks, buildRepairs, GPS_STALE_MS, SAFETY_RULES, type Probes } from "../src/core/checks";
import { DarkRsi } from "../src/core/darkrsi";
import { destination, FARGO_MOORHEAD } from "../src/core/geo";
import { MAX_EXTRA_S, MAX_EXTRA_SHARE, ON_ROUTE_M } from "../src/core/guidance";
import { MemoryStorage, ReportStore } from "../src/core/reports";
import { FakeRouter, routeOf, straight } from "./fakes";

const kv = () => {
  const m = new Map<string, string>();
  return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v) };
};

export function fakePhone(t = { now: 1_000_000 }) {
  const calls: string[] = [];
  const dest = { name: "Hornbacher's", address: "Fargo, ND", at: destination(FARGO_MOORHEAD, 90, 3000) };
  const router = new FakeRouter(null, [{ name: "Moorhead, MN", address: "", at: FARGO_MOORHEAD }]);
  const phone = {
    fixAt: t.now as number | null,
    route: null as ReturnType<typeof routeOf> | null,
    destination: null as typeof dest | null,
    storageOk: true,
    aroundAt: t.now as number | null,
    frameAt: t.now,
    mapError: null as string | null,
    detail: "normal" as "normal" | "low",
    radioOn: false,
    radioAt: t.now,
    voiceError: null as string | null,
  };
  const reports = new ReportStore(new MemoryStorage(), () => t.now);
  const p: Probes = {
    now: () => t.now,
    lastFixAt: () => phone.fixAt,
    gpsAllowed: () => true,
    restartGps: async () => {
      calls.push("restartGps");
      phone.fixAt = t.now;
    },
    car: () => FARGO_MOORHEAD,
    driving: () => true,
    router,
    destination: () => phone.destination,
    route: () => phone.route,
    refreshRoute: async () => {
      calls.push("refreshRoute");
      phone.route = routeOf(straight(FARGO_MOORHEAD, 90, 3000));
    },
    reports,
    reportStorageRoundTrip: () => phone.storageOk,
    rebuildReportStorage: () => {
      calls.push("rebuild");
      phone.storageOk = true;
    },
    surroundingsAt: () => phone.aroundAt,
    reloadSurroundings: async () => {
      calls.push("reloadSurroundings");
      phone.aroundAt = t.now;
    },
    mapFrameAt: () => phone.frameAt,
    mapError: () => phone.mapError,
    restartMap: async () => {
      calls.push("restartMap");
    },
    setMapDetail: (l) => {
      calls.push(`detail:${l}`);
      phone.detail = l;
      if (l === "low") {
        phone.mapError = null;
        phone.frameAt = t.now;
      }
    },
    mapDetail: () => phone.detail,
    radioPlaying: () => phone.radioOn,
    radioProgressAt: () => phone.radioAt,
    retryRadio: async () => {
      calls.push("retryRadio");
      phone.radioAt = t.now;
    },
    voiceError: () => phone.voiceError,
    resetVoice: async () => {
      calls.push("resetVoice");
      phone.voiceError = null;
    },
  };
  return { t, p, phone, calls, dest, router };
}

describe("on-the-fly checks", () => {
  it("all pass on a healthy phone, and each repair is wired to a real check", async () => {
    const { p } = fakePhone();
    const rsi = new DarkRsi(buildChecks(p), buildRepairs(p), kv());
    const r = await rsi.round(true);
    expect(r.failed).toEqual([]);
    expect(r.ran).toEqual(["gps.fix", "directions.service", "search.service", "traffic.fresh", "reports.store", "map.render", "voice.speak", "safety.rules"]);
    expect(rsi.light()).toBe("green");
    expect(await rsi.selfTest()).toBe("Self test passed: 8 of 8 checks.");
  });

  it("the safety check matches the rules the router uses", () => {
    expect(SAFETY_RULES).toEqual({ maxExtraS: MAX_EXTRA_S, maxExtraShare: MAX_EXTRA_SHARE, onRouteM: ON_ROUTE_M, pullOver: expect.any(String) });
    expect(Object.isFrozen(SAFETY_RULES)).toBe(true);
    expect(buildRepairs(fakePhone().p).some((r) => r.fixes === "safety.rules")).toBe(false);
  });

  it("restarts GPS when fixes stop coming", async () => {
    const { t, p, phone, calls } = fakePhone();
    t.now += GPS_STALE_MS + 1000;
    phone.aroundAt = t.now;
    phone.frameAt = t.now;
    const rsi = new DarkRsi(buildChecks(p), buildRepairs(p), kv());
    const r = await rsi.round(true);
    expect(r.repaired).toEqual(["gps.fix"]);
    expect(calls).toEqual(["restartGps"]);
  });

  it("gets a new route when directions are on but the route is broken", async () => {
    const { p, phone, calls, dest } = fakePhone();
    phone.destination = dest;
    phone.route = routeOf([FARGO_MOORHEAD]);
    const rsi = new DarkRsi(buildChecks(p), buildRepairs(p), kv());
    const r = await rsi.round(true);
    expect(r.ran).toContain("directions.route");
    expect(r.repaired).toEqual(["directions.route"]);
    expect(calls).toEqual(["refreshRoute"]);
  });

  it("drops the map to low detail when restarting alone doesn't bring it back, and undoes low detail if that fails too", async () => {
    const { p, phone, calls } = fakePhone();
    phone.mapError = "WebGL context lost";
    const rsi = new DarkRsi(buildChecks(p), buildRepairs(p), kv());
    expect((await rsi.round(true)).repaired).toEqual(["map.render"]);
    // Low detail is set before the restart, so the restarted map draws at low detail.
    expect(calls).toEqual(["restartMap", "detail:low", "restartMap"]);
    expect(phone.detail).toBe("low");

    const again = fakePhone();
    again.phone.mapError = "out of memory";
    again.p.setMapDetail = (l) => void (again.phone.detail = l);
    const rsi2 = new DarkRsi(buildChecks(again.p), buildRepairs(again.p), kv());
    expect((await rsi2.round(true)).blocked).toEqual(["map.render"]);
    expect(again.phone.detail).toBe("normal");
  });

  it("repairs reports storage, traffic, radio and voice", async () => {
    const { t, p, phone, calls } = fakePhone();
    t.now += 4 * 60_000;
    phone.fixAt = t.now;
    phone.frameAt = t.now;
    phone.storageOk = false;
    phone.radioOn = true;
    phone.voiceError = "engine busy";
    const rsi = new DarkRsi(buildChecks(p), buildRepairs(p), kv());
    const r = await rsi.round(true);
    expect(r.repaired.sort()).toEqual(["radio.stream", "reports.store", "traffic.fresh", "voice.speak"]);
    expect(calls.sort()).toEqual(["rebuild", "reloadSurroundings", "resetVoice", "retryRadio"]);
  });

  it("reports a TomTom outage without spending repairs on anything else", async () => {
    const { p, router } = fakePhone();
    router.search = async () => {
      throw new Error("HTTP 503");
    };
    const rsi = new DarkRsi(buildChecks(p), buildRepairs(p), kv());
    const r = await rsi.round(true);
    expect(r.blocked).toEqual(["search.service"]);
    expect(rsi.states().find((s) => s.id === "search.service")?.detail).toContain("HTTP 503");
  });
});
