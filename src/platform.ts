// Phone services: GPS, speech in and out, keeping the screen on. Falls back to the browser's own APIs.
import { KeepAwake } from "@capacitor-community/keep-awake";
import { SpeechRecognition } from "@capacitor-community/speech-recognition";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import type { Fix, Speaker } from "./core/navigator";
import type { ReportStorage } from "./core/reports";

const native = Capacitor.isNativePlatform();

export async function watchGps(onFix: (f: Fix) => void, onError: (msg: string) => void): Promise<void> {
  const handle = (lat: number, lon: number, speed: number | null, heading: number | null, time: number) =>
    onFix({ at: { lat, lon }, speedMps: speed ?? null, headingDeg: Number.isFinite(heading) ? heading : null, time });
  if (native) {
    const perm = await Geolocation.requestPermissions({ permissions: ["location"] });
    if (perm.location !== "granted") return onError("Strate Mod needs location permission.");
    await Geolocation.watchPosition({ enableHighAccuracy: true, maximumAge: 1000 }, (pos, err) => {
      if (err || !pos) return onError("Waiting for GPS…");
      handle(pos.coords.latitude, pos.coords.longitude, pos.coords.speed, pos.coords.heading, pos.timestamp);
    });
    return;
  }
  if (!navigator.geolocation) return onError("This device has no GPS.");
  navigator.geolocation.watchPosition(
    (pos) => handle(pos.coords.latitude, pos.coords.longitude, pos.coords.speed, pos.coords.heading, pos.timestamp),
    () => onError("Waiting for GPS…"),
    { enableHighAccuracy: true, maximumAge: 1000 },
  );
}

export class PhoneSpeaker implements Speaker {
  say(text: string): void {
    if (native) {
      void TextToSpeech.stop()
        .then(() => TextToSpeech.speak({ text, lang: "en-US", rate: 1.0, category: "playback" }))
        .catch(() => undefined);
    } else if ("speechSynthesis" in window) {
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
  }
}

/** Listens once and returns what was said, or null. */
export async function listenOnce(): Promise<string | null> {
  if (native) {
    const { available } = await SpeechRecognition.available();
    if (!available) return null;
    const perm = await SpeechRecognition.requestPermissions();
    if (perm.speechRecognition !== "granted") return null;
    const res = await SpeechRecognition.start({ language: "en-US", maxResults: 1, partialResults: false, popup: false });
    return res.matches?.[0] ?? null;
  }
  const Ctor = (window as unknown as { SpeechRecognition?: new () => BrowserRecognition; webkitSpeechRecognition?: new () => BrowserRecognition })
    .SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => BrowserRecognition }).webkitSpeechRecognition;
  if (!Ctor) return null;
  return new Promise((resolve) => {
    const r = new Ctor();
    r.lang = "en-US";
    r.onresult = (e) => resolve(e.results[0]?.[0]?.transcript ?? null);
    r.onerror = () => resolve(null);
    r.onend = () => resolve(null);
    r.start();
  });
}

interface BrowserRecognition {
  lang: string;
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
