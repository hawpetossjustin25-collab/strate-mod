import { CHECK_EVERY_MS, compareVersions, decide, parseManifest, Updater, updateText, type UpdatePort } from "../src/core/updater";

const SHA = "a".repeat(64);
const manifest = (version = "0.2.0", native = "0.2.0", minNative = "0.2.0") => ({
  version,
  web: { url: `https://github.com/x/releases/download/v${version}/web.zip`, sha256: SHA, minNative },
  native: { version: native, url: "https://github.com/x/releases/latest/download/strate-mod.apk" },
});

function phone(m: unknown = manifest(), native = "0.2.0") {
  const calls: string[] = [];
  const store = new Map<string, string>();
  const port: UpdatePort & { m: unknown; native: string; fail?: Error } = {
    m,
    native,
    fetchManifest: async () => {
      calls.push("fetch");
      if (port.fail) throw port.fail;
      return port.m;
    },
    nativeVersion: async () => port.native,
    download: async (url, version, sha) => {
      calls.push(`download ${version} ${url.endsWith("web.zip")} ${sha === SHA}`);
      return `bundle-${version}`;
    },
    next: async (id) => void calls.push(`next ${id}`),
  };
  const kv = { get: (k: string) => store.get(k) ?? null, set: (k: string, v: string) => void store.set(k, v) };
  return { port, calls, kv };
}

describe("updater", () => {
  it("compares versions by number", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("0.2", "0.2.0")).toBe(0);
    expect(compareVersions("0.1.2", "1.0.0")).toBe(-1);
  });

  it("rejects a damaged or unsafe update.json", () => {
    expect(() => parseManifest("{")).toThrow();
    expect(() => parseManifest({ ...manifest(), version: "latest" })).toThrow(/version/);
    expect(() => parseManifest({ ...manifest(), web: { ...manifest().web, url: "http://evil/web.zip" } })).toThrow(/web.url/);
    expect(() => parseManifest({ ...manifest(), web: { ...manifest().web, sha256: "abc" } })).toThrow(/sha256/);
    expect(parseManifest(JSON.stringify(manifest()))).toEqual(manifest());
  });

  it("gets new code by itself when the phone's Android part is new enough, otherwise asks for one tap", () => {
    expect(decide(manifest("0.2.1", "0.2.0"), "0.2.0", "0.2.0")).toMatchObject({ kind: "web", version: "0.2.1" });
    expect(decide(manifest("0.3.0", "0.3.0", "0.3.0"), "0.2.0", "0.2.0")).toMatchObject({ kind: "native", version: "0.3.0" });
    expect(decide(manifest("0.2.0", "0.2.0"), "0.2.0", "0.2.0")).toEqual({ kind: "none" });
    expect(decide(manifest("0.2.0", "0.2.0"), "0.2.1", "0.2.0")).toEqual({ kind: "none" }); // never goes backwards
  });

  it("downloads a newer version, checks its sha256, and sets it to start next time, only once", async () => {
    const { port, calls, kv } = phone(manifest("0.2.1"));
    let t = 0;
    const u = new Updater(port, "0.2.0", kv, () => t);
    const seen: string[] = [];
    u.onChange((s) => seen.push(s.kind));
    expect(await u.check()).toEqual({ kind: "ready", version: "0.2.1" });
    expect(calls).toEqual(["fetch", "download 0.2.1 true true", "next bundle-0.2.1"]);
    expect(seen).toEqual(["checking", "ready"]);
    t += CHECK_EVERY_MS - 1;
    await u.check();
    expect(calls).toHaveLength(3); // not due yet
    t += 1;
    await u.check();
    expect(calls).toEqual(["fetch", "download 0.2.1 true true", "next bundle-0.2.1", "fetch"]); // already downloaded
    expect(updateText(u.state)).toBe("Update 0.2.1 is downloaded. It starts the next time you open Strate Mod.");
  });

  it("shows the Install button for a new Android part, and keeps it when a later check fails", async () => {
    const { port, kv } = phone(manifest("0.3.0", "0.3.0", "0.3.0"));
    const u = new Updater(port, "0.2.0", kv);
    expect(await u.check()).toMatchObject({ kind: "install", url: expect.stringContaining("strate-mod.apk") });
    port.fail = new Error("offline");
    expect(await u.check(true)).toMatchObject({ kind: "install" });
    expect(updateText(u.state)).toBe("Update 0.3.0 needs one tap to install.");
  });

  it("reports a failed check, never runs two at once, and is up to date when nothing is newer", async () => {
    const { port, calls, kv } = phone(manifest("0.2.0"));
    const u = new Updater(port, "0.2.0", kv);
    port.fail = new Error("HTTP 404");
    expect(await u.check()).toEqual({ kind: "error", detail: "HTTP 404" });
    port.fail = undefined;
    const [a, b] = await Promise.all([u.check(true), u.check(true)]);
    expect(a).toBe(b);
    expect(calls.filter((c) => c === "fetch")).toHaveLength(2);
    expect(a).toEqual({ kind: "current" });
  });
});
