// Phone services: GPS, speech in and out, keeping the screen on. Falls back to the browser's own APIs.
import { KeepAwake } from "@capacitor-community/keep-awake";
import { SpeechRecognition } from "@capacitor-community/speech-recognition";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { CalendarPermissionScope, CapacitorCalendar } from "@ebarooni/capacitor-calendar";
import { Capacitor, CapacitorHttp, registerPlugin } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import { CapacitorUpdater } from "@capgo/capacitor-updater";
import type { Fix, Speaker } from "./core/navigator";
import type { Contact, IncomingText, PhonePort } from "./core/phone";
import type { CalendarPort } from "./core/planner";
import type { ReportStorage } from "./core/reports";
import { MANIFEST_URL, type UpdatePort } from "./core/updater";

const native = Capacitor.isNativePlatform();

/** Starts GPS; resolves to a function that stops it. */
export async function watchGps(onFix: (f: Fix) => void, onError: (msg: string) => void): Promise<() => Promise<void>> {
  const handle = (lat: number, lon: number, speed: number | null, heading: number | null, time: number) =>
    onFix({ at: { lat, lon }, speedMps: speed ?? null, headingDeg: Number.isFinite(heading) ? heading : null, time });
  if (native) {
    const perm = await Geolocation.requestPermissions({ permissions: ["location"] });
    if (perm.location !== "granted") {
      onError("Strate Mod needs location permission.");
      return async () => undefined;
    }
    const id = await Geolocation.watchPosition({ enableHighAccuracy: true, maximumAge: 1000 }, (pos, err) => {
      if (err || !pos) return onError("Waiting for GPS…");
      handle(pos.coords.latitude, pos.coords.longitude, pos.coords.speed, pos.coords.heading, pos.timestamp);
    });
    return () => Geolocation.clearWatch({ id });
  }
  if (!navigator.geolocation) {
    onError("This device has no GPS.");
    return async () => undefined;
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => handle(pos.coords.latitude, pos.coords.longitude, pos.coords.speed, pos.coords.heading, pos.timestamp),
    () => onError("Waiting for GPS…"),
    { enableHighAccuracy: true, maximumAge: 1000 },
  );
  return async () => navigator.geolocation.clearWatch(id);
}

/**
 * fetch for public feeds without CORS headers (adsb.lol, Overpass). On the phone it goes through native HTTP;
 * only these calls do, so the map's tile loading keeps using the WebView.
 */
export const feedFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  if (!native) return fetch(url, init);
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const res = await CapacitorHttp.request({
    url,
    method: init?.method ?? "GET",
    headers,
    data: typeof init?.body === "string" ? init.body : undefined,
    responseType: "text",
  });
  const text = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
  return new Response(text, { status: res.status });
};

/** Speaks one line at a time; `duck` wraps each line so music can turn down while it plays. */
/** Tells the updater this version started, so it doesn't roll back to the last one. Call once the app is running. */
export function confirmStarted(): void {
  if (native) void CapacitorUpdater.notifyAppReady();
}

/** Updates only exist in the Android app; the browser preview always runs the newest code. */
export function phoneUpdates(): UpdatePort | null {
  if (!native) return null;
  return {
    fetchManifest: async () => {
      const res = await feedFetch(`${MANIFEST_URL}?t=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
    nativeVersion: async () => (await CapacitorUpdater.getBuiltinVersion()).version,
    download: async (url, version, sha256) => (await CapacitorUpdater.download({ url, version, checksum: sha256 })).id,
    next: async (id) => void (await CapacitorUpdater.next({ id })),
  };
}

export class PhoneSpeaker implements Speaker {
  private queue: Promise<void> = Promise.resolve();

  /** Resolves once everything queued has been spoken, so listening doesn't hear the app itself. */
  idle(): Promise<void> {
    return this.queue.catch(() => undefined);
  }
  /** The last speaking error, cleared by the next line that is spoken. */
  error: string | null = null;

  constructor(private readonly duck: (talk: () => Promise<void>) => Promise<void> = (t) => t()) {}

  say(text: string): void {
    this.queue = this.queue
      .then(() => this.duck(() => speakNow(text)))
      .then(() => void (this.error = null))
      .catch((e: unknown) => void (this.error = e instanceof Error ? e.message : String(e)));
  }

  /** Drops anything stuck in the queue, stops the phone's speech engine and checks it can speak English again. */
  async reset(): Promise<void> {
    this.queue = Promise.resolve();
    if (native) {
      await TextToSpeech.stop().catch(() => undefined);
      try {
        const { supported } = await TextToSpeech.isLanguageSupported({ lang: "en-US" });
        this.error = supported ? null : "the phone's speech engine has no English voice";
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e);
      }
      return;
    }
    if (!("speechSynthesis" in window)) {
      this.error = "this browser can't speak";
      return;
    }
    speechSynthesis.cancel();
    this.error = null;
  }
}

async function speakNow(text: string): Promise<void> {
  if (native) {
    await TextToSpeech.speak({ text, lang: "en-US", rate: 1.0, category: "playback" });
    return;
  }
  if (!("speechSynthesis" in window)) return;
  await new Promise<void>((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.onend = () => resolve();
    u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

/** Listens once and returns what was said, or null. */
/** Listens once; resolves to the phone's guesses at what was said, best first (empty when nothing was heard). */
export async function listenOnce(): Promise<string[]> {
  if (native) {
    const { available } = await SpeechRecognition.available();
    if (!available) return [];
    const perm = await SpeechRecognition.requestPermissions();
    if (perm.speechRecognition !== "granted") return [];
    const res = await SpeechRecognition.start({ language: "en-US", maxResults: 5, partialResults: false, popup: false });
    return (res.matches ?? []).filter((m) => m.trim());
  }
  const Ctor = (window as unknown as { SpeechRecognition?: new () => BrowserRecognition; webkitSpeechRecognition?: new () => BrowserRecognition })
    .SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => BrowserRecognition }).webkitSpeechRecognition;
  if (!Ctor) return [];
  return new Promise((resolve) => {
    const r = new Ctor();
    r.lang = "en-US";
    r.maxAlternatives = 5;
    r.onresult = (e) => {
      const first = e.results[0];
      const alts: string[] = [];
      for (let i = 0; first && i < first.length; i++) alts.push(first[i]!.transcript);
      resolve(alts.filter((a) => a.trim()));
    };
    r.onerror = () => resolve([]);
    r.onend = () => resolve([]);
    r.start();
  });
}

interface BrowserRecognition {
  lang: string;
  maxAlternatives: number;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
}

export async function keepScreenOn(): Promise<void> {
  if (native) await KeepAwake.keepAwake().catch(() => undefined);
}

export const localReportStorage = (key: string): ReportStorage => ({
  load: () => localStorage.getItem(key),
  save: (data) => localStorage.setItem(key, data),
});

interface PhoneNative {
  listContacts(): Promise<{ contacts: Contact[] }>;
  saveContact(o: { name: string; phone: string; address: string }): Promise<{ account: string | null }>;
  call(o: { number: string; ask?: boolean }): Promise<{ how: "direct" | "dialer" }>;
  textAccess(): Promise<{ enabled: boolean }>;
  openTextAccess(): Promise<void>;
  addListener(event: "text", fn: (t: IncomingText) => void): Promise<{ remove: () => Promise<void> }>;
}
const PhoneNativePlugin = registerPlugin<PhoneNative>("Phone");

/** Contacts and calls through the app's own Android plugin; null in a browser. */
export function phonePort(): PhonePort | null {
  if (!native) return null;
  return {
    contacts: async () => (await PhoneNativePlugin.listContacts()).contacts,
    save: (c) => PhoneNativePlugin.saveContact(c),
    call: async (number) => (await PhoneNativePlugin.call({ number })).how,
  };
}

/** Starts hearing new texts. Returns false when Notification access is off (the app then offers to open it). */
export async function watchTexts(onText: (t: IncomingText) => void): Promise<boolean> {
  if (!native) return false;
  await PhoneNativePlugin.addListener("text", onText);
  return (await PhoneNativePlugin.textAccess()).enabled;
}

export const openTextAccess = (): Promise<void> => PhoneNativePlugin.openTextAccess();

/** The phone's calendar: read today's events and save new appointments. */
export function phoneCalendar(): CalendarPort | null {
  if (!native) return null;
  const allow = async (scope: CalendarPermissionScope) => {
    const { result } = await CapacitorCalendar.requestPermission({ scope });
    if (result !== "granted") throw new Error("Calendar permission was denied");
  };
  return {
    async events(from, to) {
      await allow(CalendarPermissionScope.READ_CALENDAR);
      const { result } = await CapacitorCalendar.listEventsInRange({ from, to });
      return result.map((e) => ({ id: e.id, title: e.title ?? "", start: e.startDate, location: e.location, allDay: e.isAllDay }));
    },
    async create(e) {
      await allow(CalendarPermissionScope.WRITE_CALENDAR);
      const { id } = await CapacitorCalendar.createEvent({ title: e.title, startDate: e.start, endDate: e.end, location: e.location ?? undefined, alerts: [-30] });
      return id ?? "";
    },
  };
}
