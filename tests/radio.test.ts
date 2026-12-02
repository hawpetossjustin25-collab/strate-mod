import { DEFAULT_VOLUME, DUCK_SHARE, Radio, STATIONS, type AudioOut, type KeyValue } from "../src/core/radio";

class FakeAudio implements AudioOut {
  src = "";
  volume = 1;
  onerror: OnErrorEventHandler = null;
  played: string[] = [];
  failing = new Set<string>();
  paused = 0;
  async play(): Promise<void> {
    if (this.failing.has(this.src)) throw new Error("stream down");
    this.played.push(this.src);
  }
  pause(): void {
    this.paused++;
  }
}

function kv(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
}

describe("Atlanta radio", () => {
  it("has the same three stations as the Atlanta Radio app", () => {
    expect(STATIONS.map((s) => s.name)).toEqual(["V-103", "Hot 107.9", "Majic 107.5/97.5"]);
  });

  it("plays the station at its volume and stops", async () => {
    const out = new FakeAudio();
    const r = new Radio(out, kv(), STATIONS, 0);
    await r.play();
    expect(out.played).toEqual([STATIONS[0]!.urls[0]]);
    expect(out.volume).toBeCloseTo(DEFAULT_VOLUME / 100);
    r.stop();
    expect(r.playing).toBe(false);
    expect(out.src).toBe("");
  });

  it("falls back to the next stream when one is down, and gives up after the last", async () => {
    const out = new FakeAudio();
    const r = new Radio(out, kv(), STATIONS, 0);
    await r.select(1);
    out.failing.add(STATIONS[1]!.urls[0]!);
    await r.play();
    expect(out.played).toEqual([STATIONS[1]!.urls[1]]);
    out.failing.add(STATIONS[1]!.urls[1]!);
    await r.play();
    expect(r.playing).toBe(false);
  });

  it("turns the music down while speaking and back up after, even if speaking fails", async () => {
    const out = new FakeAudio();
    const r = new Radio(out, kv(), STATIONS, 0);
    await r.play();
    let during = -1;
    await r.whileSpeaking(async () => {
      during = out.volume;
    });
    expect(during).toBeCloseTo((DEFAULT_VOLUME / 100) * DUCK_SHARE);
    expect(out.volume).toBeCloseTo(DEFAULT_VOLUME / 100);
    await expect(r.whileSpeaking(async () => Promise.reject(new Error("tts")))).rejects.toThrow("tts");
    expect(out.volume).toBeCloseTo(DEFAULT_VOLUME / 100);
  });

  it("keeps the music down until overlapping announcements all finish", async () => {
    const out = new FakeAudio();
    const r = new Radio(out, kv(), STATIONS, 0);
    let endFirst!: () => void;
    const first = r.whileSpeaking(() => new Promise<void>((res) => (endFirst = res)));
    await r.whileSpeaking(async () => undefined);
    expect(r.ducked).toBe(true);
    endFirst();
    await first;
    expect(r.ducked).toBe(false);
  });

  it("fades smoothly instead of jumping", async () => {
    vi.useFakeTimers();
    const out = new FakeAudio();
    const r = new Radio(out, kv(), STATIONS, 250);
    r.setVolume(100);
    let resolve!: () => void;
    const talk = r.whileSpeaking(() => new Promise<void>((res) => (resolve = res)));
    vi.advanceTimersByTime(100);
    expect(out.volume).toBeLessThan(1);
    expect(out.volume).toBeGreaterThan(DUCK_SHARE);
    vi.advanceTimersByTime(200);
    expect(out.volume).toBeCloseTo(DUCK_SHARE);
    resolve();
    await talk;
    vi.advanceTimersByTime(300);
    expect(out.volume).toBeCloseTo(1);
    vi.useRealTimers();
  });

  it("remembers station and volume, and wraps around the list", async () => {
    const store = kv();
    const r = new Radio(new FakeAudio(), store, STATIONS, 0);
    await r.previous();
    expect(r.station.name).toBe("Majic 107.5/97.5");
    r.setVolume(140);
    expect(r.volume).toBe(100);
    const again = new Radio(new FakeAudio(), store, STATIONS, 0);
    expect([again.station.name, again.volume]).toEqual(["Majic 107.5/97.5", 100]);
    store.set("strate-mod.radio", "{broken");
    expect(new Radio(new FakeAudio(), store, STATIONS, 0).station.name).toBe("V-103");
  });
});
