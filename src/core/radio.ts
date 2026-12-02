// Atlanta radio in the background, turned down while Strate Mod talks.
// Stations are the same ones as the Atlanta Radio app in atlanta-tax-deed-test.

export interface Station {
  name: string;
  dial: string;
  genre: string;
  /** Tried in order; later ones are fallbacks. */
  urls: readonly string[];
}

export const STATIONS: readonly Station[] = [
  { name: "V-103", dial: "103.3 FM WVEE", genre: "R&B, hip-hop & throwbacks", urls: ["https://live.amperwave.net/direct/audacy-wveefmaac-imc"] },
  {
    name: "Hot 107.9",
    dial: "107.9 FM WHTA",
    genre: "Hip-hop & R&B",
    urls: [
      "https://playerservices.streamtheworld.com/api/livestream-redirect/WHTAFMAAC.aac",
      "https://playerservices.streamtheworld.com/api/livestream-redirect/WHTAFM.mp3",
    ],
  },
  {
    name: "Majic 107.5/97.5",
    dial: "107.5 / 97.5 FM WAMJ",
    genre: "R&B & throwbacks",
    urls: [
      "https://playerservices.streamtheworld.com/api/livestream-redirect/WAMJFMAAC.aac",
      "https://playerservices.streamtheworld.com/api/livestream-redirect/WAMJFM.mp3",
    ],
  },
];

export const DEFAULT_VOLUME = 60;
/** While Strate Mod speaks, music plays at this share of its volume. */
export const DUCK_SHARE = 0.15;
export const FADE_MS = 250;

/** The audio element, or a fake in tests. */
export interface AudioOut {
  src: string;
  volume: number;
  play(): Promise<void>;
  pause(): void;
  onerror: OnErrorEventHandler;
}

export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

const SAVE_KEY = "strate-mod.radio";

export class Radio {
  private index = 0;
  private volumePct = DEFAULT_VOLUME;
  private on = false;
  private urlIndex = 0;
  private speaking = 0;
  private fade: ReturnType<typeof setInterval> | null = null;
  private listeners: (() => void)[] = [];

  constructor(
    private readonly out: AudioOut,
    private readonly store: KeyValue,
    readonly stations: readonly Station[] = STATIONS,
    private readonly fadeMs = FADE_MS,
  ) {
    if (!stations.length) throw new Error("at least one station is required");
    try {
      const saved = JSON.parse(store.get(SAVE_KEY) ?? "{}") as { index?: number; volume?: number };
      if (Number.isInteger(saved.index) && saved.index! >= 0 && saved.index! < stations.length) this.index = saved.index!;
      if (Number.isFinite(saved.volume)) this.volumePct = clamp(saved.volume!);
    } catch {
      /* keep defaults */
    }
    out.onerror = () => void this.nextUrl();
  }

  get station(): Station {
    return this.stations[this.index]!;
  }
  get playing(): boolean {
    return this.on;
  }
  get volume(): number {
    return this.volumePct;
  }
  get ducked(): boolean {
    return this.speaking > 0;
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  async play(): Promise<void> {
    this.on = true;
    this.urlIndex = 0;
    await this.load();
  }

  /** Reconnects the current station from its first stream. */
  async retry(): Promise<void> {
    if (!this.on) return;
    this.urlIndex = 0;
    await this.load();
  }

  stop(): void {
    this.on = false;
    this.out.pause();
    this.out.src = "";
    this.emit();
  }

  async toggle(): Promise<void> {
    return this.on ? this.stop() : this.play();
  }

  async select(index: number): Promise<void> {
    this.index = ((index % this.stations.length) + this.stations.length) % this.stations.length;
    this.save();
    if (this.on) await this.play();
    else this.emit();
  }

  next(): Promise<void> {
    return this.select(this.index + 1);
  }

  previous(): Promise<void> {
    return this.select(this.index - 1);
  }

  setVolume(pct: number): void {
    this.volumePct = clamp(pct);
    this.save();
    this.applyVolume(false);
    this.emit();
  }

  /** Runs `talk` with the music turned down, then brings it back up. Overlapping talks share one dip. */
  async whileSpeaking<T>(talk: () => Promise<T>): Promise<T> {
    this.speaking++;
    this.applyVolume(true);
    try {
      return await talk();
    } finally {
      this.speaking = Math.max(0, this.speaking - 1);
      this.applyVolume(true);
    }
  }

  /** The volume the music should be at right now, 0..1. */
  target(): number {
    return (this.volumePct / 100) * (this.speaking > 0 ? DUCK_SHARE : 1);
  }

  private async load(): Promise<void> {
    const url = this.station.urls[this.urlIndex];
    if (!url) {
      this.on = false;
      this.emit();
      return;
    }
    this.out.src = url;
    this.applyVolume(false);
    this.emit();
    try {
      await this.out.play();
    } catch {
      await this.nextUrl();
    }
  }

  private async nextUrl(): Promise<void> {
    if (!this.on) return;
    this.urlIndex++;
    await this.load();
  }

  private applyVolume(smooth: boolean): void {
    if (this.fade) clearInterval(this.fade);
    this.fade = null;
    const goal = this.target();
    if (!smooth || this.fadeMs <= 0) {
      this.out.volume = goal;
      return;
    }
    const startV = this.out.volume;
    const steps = Math.max(1, Math.round(this.fadeMs / 25));
    let i = 0;
    this.fade = setInterval(() => {
      i++;
      this.out.volume = startV + ((goal - startV) * i) / steps;
      if (i >= steps && this.fade) {
        clearInterval(this.fade);
        this.fade = null;
        this.out.volume = goal;
      }
    }, 25);
  }

  private save(): void {
    this.store.set(SAVE_KEY, JSON.stringify({ index: this.index, volume: this.volumePct }));
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

function clamp(pct: number): number {
  return Math.max(0, Math.min(100, Math.round(pct)));
}
