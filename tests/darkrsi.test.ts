import { DarkRsi, PROTECTED_AREAS, type Check, type Repair } from "../src/core/darkrsi";
import type { KeyValue } from "../src/core/radio";

class MemKV implements KeyValue {
  data = new Map<string, string>();
  get(k: string) {
    return this.data.get(k) ?? null;
  }
  set(k: string, v: string) {
    this.data.set(k, v);
  }
}

function flag(id: string, state: { ok: boolean }, extra: Partial<Check> = {}): Check {
  return { id, title: id.toUpperCase(), area: "gps", everyMs: 1000, run: async () => ({ ok: state.ok, detail: state.ok ? "fine" : "broken" }), ...extra };
}

describe("DarkRsi", () => {
  it("keeps a repair that fixes the failed check without breaking the others", async () => {
    const gps = { ok: false };
    const map = { ok: true };
    const rsi = new DarkRsi(
      [flag("gps", gps), flag("map", map, { area: "map" })],
      [{ id: "restart", fixes: "gps", title: "restarted GPS", apply: async () => void (gps.ok = true) }],
      new MemKV(),
    );
    const r = await rsi.round();
    expect(r).toEqual({ ran: ["gps", "map"], failed: ["gps"], repaired: ["gps"], blocked: [] });
    expect(rsi.states().find((s) => s.id === "gps")?.status).toBe("repaired");
    expect(rsi.light()).toBe("yellow");
    expect(rsi.journal.map((j) => j.event)).toEqual(["failed", "checkpoint", "tried", "kept"]);
  });

  it("undoes a repair that doesn't help and tries the next one", async () => {
    const gps = { ok: false };
    let undone = 0;
    const rsi = new DarkRsi(
      [flag("gps", gps)],
      [
        { id: "a", fixes: "gps", title: "a", apply: async () => undefined, undo: async () => void undone++ },
        { id: "b", fixes: "gps", title: "b", apply: async () => void (gps.ok = true) },
      ],
      new MemKV(),
    );
    const r = await rsi.round();
    expect(r.repaired).toEqual(["gps"]);
    expect(undone).toBe(1);
    expect(rsi.journal.filter((j) => j.event === "undone").map((j) => j.repair)).toEqual(["a"]);
  });

  it("rolls back a repair that fixes one check but breaks one that passed", async () => {
    const gps = { ok: false };
    const map = { ok: true };
    const rsi = new DarkRsi(
      [flag("gps", gps), flag("map", map, { area: "map" })],
      [
        {
          id: "rough",
          fixes: "gps",
          title: "rough",
          apply: async () => {
            gps.ok = true;
            map.ok = false;
          },
          undo: async () => {
            gps.ok = false;
            map.ok = true;
          },
        },
      ],
      new MemKV(),
    );
    const r = await rsi.round();
    expect(r.blocked).toEqual(["gps"]);
    expect(map.ok).toBe(true);
    expect(rsi.journal.some((j) => j.event === "undone" && j.detail.includes("It broke map"))).toBe(true);
    expect(rsi.light()).toBe("red");
  });

  it("puts every check that caught a problem in the permanent library and reruns it every round until it passes", async () => {
    const kv = new MemKV();
    const gps = { ok: false };
    let t = 0;
    let runs = 0;
    const c = flag("gps", gps, { everyMs: 60_000, run: async () => (runs++, { ok: gps.ok, detail: gps.ok ? "ok" : "no fix" }) });
    const rsi = new DarkRsi([c], [], kv, { now: () => t });
    await rsi.round();
    t += 1000;
    await rsi.round();
    expect(runs).toBe(2); // not due yet, but it's in the library and still failing
    expect(rsi.library.gps?.caught).toBe(2);
    gps.ok = true;
    t += 1000;
    await rsi.round();
    t += 1000;
    await rsi.round();
    expect(runs).toBe(3); // passing again: back to its own schedule
    const reloaded = new DarkRsi([c], [], kv, { now: () => t });
    expect(reloaded.library.gps?.caught).toBe(2);
    expect(reloaded.journal.length).toBeGreaterThan(0);
  });

  it("never accepts a repair for the protected safety rules", () => {
    expect(PROTECTED_AREAS).toContain("safety");
    const safety = flag("safety", { ok: true }, { area: "safety" });
    const loosen: Repair = { id: "loosen", fixes: "safety", title: "loosen", apply: async () => undefined };
    expect(() => new DarkRsi([safety], [loosen], new MemKV())).toThrow(/protected/);
    expect(() => new DarkRsi([safety], [{ ...loosen, fixes: "nope" }], new MemKV())).toThrow(/unknown check/);
  });

  it("learns which repair works on this phone and tries it first next time", async () => {
    const kv = new MemKV();
    const gps = { ok: false };
    let t = 0;
    const repairs: Repair[] = [
      { id: "slow", fixes: "gps", title: "slow", apply: async () => undefined },
      { id: "works", fixes: "gps", title: "works", apply: async () => void (gps.ok = true) },
    ];
    const rsi = new DarkRsi([flag("gps", gps)], repairs, kv, { now: () => t, retryMs: 0 });
    expect(rsi.repairsFor("gps").map((r) => r.id)).toEqual(["slow", "works"]);
    for (let i = 0; i < 3; i++) {
      gps.ok = false;
      t += 2000;
      await rsi.round();
    }
    expect(new DarkRsi([flag("gps", gps)], repairs, kv).repairsFor("gps").map((r) => r.id)).toEqual(["works", "slow"]);
  });

  it("tells the driver once about a critical problem it can't fix, and once when it works again", async () => {
    const gps = { ok: false };
    let t = 0;
    const said: string[] = [];
    const rsi = new DarkRsi([flag("gps", gps, { critical: true })], [{ id: "x", fixes: "gps", title: "x", apply: async () => undefined }], new MemKV(), {
      now: () => t,
      onProblem: (_c, s) => said.push(s),
      onRecovered: (_c, s) => said.push(s),
    });
    await rsi.round();
    t += 2000;
    await rsi.round();
    expect(said).toEqual(["GPS isn't working, and I couldn't fix it yet. I'll keep trying."]);
    expect(rsi.states()[0]?.detail).toContain("Every repair failed recently");
    gps.ok = true;
    t += 2000;
    await rsi.round();
    expect(said.at(-1)).toBe("GPS is working again.");
  });

  it("fails a check that hangs, skips checks that don't apply, and never runs two rounds at once", async () => {
    let calls = 0;
    const hang: Check = { id: "hang", title: "Hang", area: "directions", everyMs: 1, run: () => (calls++, new Promise(() => undefined)) };
    const off: Check = { id: "off", title: "Off", area: "radio", everyMs: 1, applies: () => false, run: async () => ({ ok: false, detail: "x" }) };
    const rsi = new DarkRsi([hang, off], [], new MemKV(), { timeoutMs: 20 });
    const [a, b] = await Promise.all([rsi.round(), rsi.round()]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
    expect(a.blocked).toEqual(["hang"]);
    expect(rsi.states().find((s) => s.id === "hang")?.detail).toContain("No answer in 0 s");
    expect(rsi.states().find((s) => s.id === "off")?.status).toBe("skipped");
  });

  it("gives up on a repair that never finishes, so later rounds still run", async () => {
    const gps = { ok: false };
    const rsi = new DarkRsi(
      [flag("gps", gps)],
      [
        { id: "stuck", fixes: "gps", title: "stuck", apply: () => new Promise(() => undefined) },
        { id: "works", fixes: "gps", title: "works", apply: async () => void (gps.ok = true) },
      ],
      new MemKV(),
      { timeoutMs: 20 },
    );
    expect((await rsi.round()).repaired).toEqual(["gps"]);
    expect(rsi.journal.find((j) => j.repair === "stuck" && j.event === "undone")?.detail).toContain("didn't finish");
    gps.ok = false;
    const stuckOnly = new DarkRsi([flag("gps", gps)], [{ id: "stuck", fixes: "gps", title: "stuck", apply: () => new Promise(() => undefined) }], new MemKV(), { timeoutMs: 20 });
    expect((await stuckOnly.round()).blocked).toEqual(["gps"]);
    expect((await stuckOnly.round(true)).ran).toEqual(["gps"]);
  });

  it("answers a spoken self test in one sentence", async () => {
    const map = { ok: false };
    const rsi = new DarkRsi([flag("gps", { ok: true }), flag("map", map, { area: "map", title: "Map" })], [], new MemKV());
    expect(await rsi.selfTest()).toBe("Self test: 1 of 2 checks pass. Still not working: map.");
    map.ok = true;
    expect(await rsi.selfTest()).toBe("Self test passed: 2 of 2 checks.");
  });

  it("starts fresh when its saved data is damaged", () => {
    const kv = new MemKV();
    kv.set("strate-mod.darkrsi", "{not json");
    const rsi = new DarkRsi([flag("gps", { ok: true })], [], kv);
    expect(rsi.library).toEqual({});
    expect(rsi.journal).toEqual([]);
  });
});
