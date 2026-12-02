// Automatic updates. Every release publishes update.json next to the APK:
//   { version, web: { url, sha256, minNative }, native: { version, url } }
// The web part (all of the app's code) downloads in the background and runs from the next start; the
// updater plugin rolls back by itself if a new version can't start. A new Android part can't be installed
// without the driver's tap, so the app downloads it and shows an Install button.
import type { KeyValue } from "./radio";

export const MANIFEST_URL = "https://github.com/hawpetossjustin25-collab/strate-mod/releases/latest/download/update.json";
export const CHECK_EVERY_MS = 30 * 60_000;
const SAVE_KEY = "strate-mod.update";

export interface Manifest {
  version: string;
  web: { url: string; sha256: string; minNative: string };
  native: { version: string; url: string };
}

/** What the phone can do; the real one wraps the updater plugin, tests use a fake. */
export interface UpdatePort {
  fetchManifest(): Promise<unknown>;
  nativeVersion(): Promise<string>;
  download(url: string, version: string, sha256: string): Promise<string>;
  /** Makes a downloaded bundle the one that runs from the next start. */
  next(bundleId: string): Promise<void>;
}

export type Decision =
  | { kind: "none" }
  | { kind: "web"; version: string; url: string; sha256: string }
  | { kind: "native"; version: string; url: string };

export type UpdateState =
  | { kind: "idle" | "current" }
  | { kind: "checking" }
  | { kind: "ready"; version: string }
  | { kind: "install"; version: string; url: string }
  | { kind: "error"; detail: string };

/** Compares dotted versions like 0.1.10 and 0.1.9 numerically. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

const VERSION = /^\d+(?:\.\d+){0,3}$/;
const HTTPS = /^https:\/\/\S+$/;

export function parseManifest(raw: unknown): Manifest {
  const m = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<Manifest> | null;
  const bad = (why: string): never => {
    throw new Error(`update.json is not valid: ${why}`);
  };
  if (!m || typeof m !== "object") return bad("not an object");
  if (typeof m.version !== "string" || !VERSION.test(m.version)) bad("version");
  const w = m.web;
  if (!w || typeof w.url !== "string" || !HTTPS.test(w.url)) bad("web.url");
  if (typeof w!.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(w!.sha256)) bad("web.sha256");
  if (typeof w!.minNative !== "string" || !VERSION.test(w!.minNative)) bad("web.minNative");
  const n = m.native;
  if (!n || typeof n.version !== "string" || !VERSION.test(n.version)) bad("native.version");
  if (typeof n!.url !== "string" || !HTTPS.test(n!.url)) bad("native.url");
  return m as Manifest;
}

/** Picks the update this phone should get. */
export function decide(m: Manifest, runningWeb: string, native: string): Decision {
  const newerWeb = compareVersions(m.version, runningWeb) > 0;
  const newerNative = compareVersions(m.native.version, native) > 0;
  if (newerWeb && compareVersions(m.web.minNative, native) <= 0) return { kind: "web", version: m.version, url: m.web.url, sha256: m.web.sha256 };
  if (newerNative) return { kind: "native", version: m.native.version, url: m.native.url };
  return { kind: "none" };
}

export class Updater {
  private st: UpdateState = { kind: "idle" };
  private lastAt = -Infinity;
  private busy: Promise<UpdateState> | null = null;
  private listeners: ((s: UpdateState) => void)[] = [];

  constructor(
    private readonly port: UpdatePort,
    /** The version of the code that is running now. */
    private readonly runningWeb: string,
    private readonly store: KeyValue,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): UpdateState {
    return this.st;
  }

  onChange(fn: (s: UpdateState) => void): void {
    this.listeners.push(fn);
  }

  /** Checks at most every CHECK_EVERY_MS unless forced; never runs two checks at once. */
  check(force = false): Promise<UpdateState> {
    if (this.busy) return this.busy;
    if (!force && this.now() - this.lastAt < CHECK_EVERY_MS) return Promise.resolve(this.st);
    this.busy = this.run().finally(() => (this.busy = null));
    return this.busy;
  }

  private async run(): Promise<UpdateState> {
    this.lastAt = this.now();
    const before = this.st;
    this.set({ kind: "checking" });
    try {
      const d = decide(parseManifest(await this.port.fetchManifest()), this.runningWeb, await this.port.nativeVersion());
      if (d.kind === "none") return this.set({ kind: "current" });
      if (d.kind === "native") return this.set({ kind: "install", version: d.version, url: d.url });
      if (this.store.get(SAVE_KEY) === d.version) return this.set({ kind: "ready", version: d.version });
      const id = await this.port.download(d.url, d.version, d.sha256);
      await this.port.next(id);
      this.store.set(SAVE_KEY, d.version);
      return this.set({ kind: "ready", version: d.version });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      // A failed check doesn't hide an update that's already waiting.
      return this.set(before.kind === "ready" || before.kind === "install" ? before : { kind: "error", detail });
    }
  }

  private set(s: UpdateState): UpdateState {
    this.st = s;
    for (const fn of this.listeners) fn(s);
    return s;
  }
}

/** What the screen shows for an update state. */
export function updateText(s: UpdateState): string {
  switch (s.kind) {
    case "ready":
      return `Update ${s.version} is downloaded. It starts the next time you open Strate Mod.`;
    case "install":
      return `Update ${s.version} needs one tap to install.`;
    case "error":
      return `Couldn't check for updates: ${s.detail}`;
    case "checking":
      return "Checking for updates…";
    case "current":
      return "Strate Mod is up to date.";
    default:
      return "";
  }
}
