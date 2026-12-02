import { distanceM } from "./core/geo";
import { Navigator, NEARBY_M } from "./core/navigator";
import { ReportStore } from "./core/reports";
import { Radio } from "./core/radio";
import { DEFAULT_SOURCES, loadSurroundings, type Surroundings } from "./core/surroundings";
import { TomTomRouter } from "./core/tomtom";
import { feedFetch, keepScreenOn, listenOnce, localReportStorage, PhoneSpeaker, watchGps } from "./platform";
import { GodsEyeMap } from "./ui/map3d";

const KEY = (import.meta.env.VITE_TOMTOM_KEY as string | undefined) ?? "";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const status = $("status");
const sayBox = $("say");
const radio = new Radio($<HTMLAudioElement>("radio-audio"), {
  get: (k) => localStorage.getItem(k),
  set: (k, v) => localStorage.setItem(k, v),
});
const speaker = new PhoneSpeaker((talk) => radio.whileSpeaking(talk));
setUpRadio();
const store = new ReportStore(localReportStorage("strate-mod.reports"));
const map = new GodsEyeMap($("map"), KEY);

if (!KEY) {
  status.textContent = "This build has no TomTom key, so directions are off.";
} else {
  start(new TomTomRouter(KEY));
}

function start(router: TomTomRouter): void {
  const nav = new Navigator(router, store, {
    say: (text) => {
      sayBox.textContent = text;
      speaker.say(text);
    },
  });
  let around: Surroundings | null = null;
  let aroundAt: { lat: number; lon: number } | null = null;
  let aroundTime = 0;

  nav.onChange((s) => {
    if (s.car) map.follow(s.car, s.headingDeg);
    map.showRoute(s.route ?? s.detour);
    const near = s.car ? store.within(s.car, NEARBY_M) : [];
    map.showAround(near, around);
    $("cnt-hc").textContent = `the hoe cakes ${near.length}`;
    status.textContent =
      s.mode === "pulledOver"
        ? "Pulled over: rerouting is off. Say resume when done."
        : s.destination && s.route
          ? `To ${s.destination.name}`
          : s.driving
            ? "Driving: watching for the hoe cakes"
            : "Ready. Say where you want to go.";
  });

  void watchGps(
    (fix) => {
      void nav.update(fix);
      const stale = !aroundAt || distanceM(aroundAt, fix.at) > 800 || Date.now() - aroundTime > 60_000;
      if (stale) {
        aroundAt = fix.at;
        aroundTime = Date.now();
        void loadSurroundings(fix.at, { ...DEFAULT_SOURCES, tomtomKey: KEY }, feedFetch).then((s) => {
          around = s;
          $("cnt-cam").textContent = `cameras ${s.cameras.length}`;
          $("cnt-ac").textContent = `aircraft ${s.aircraft.length}`;
          $("cnt-inc").textContent = `traffic ${s.incidents.length}`;
        });
      }
    },
    (msg) => (status.textContent = msg),
  );
  void keepScreenOn();

  const talk = $<HTMLButtonElement>("btn-talk");
  talk.addEventListener("click", async () => {
    talk.classList.add("listening");
    talk.textContent = "Listening…";
    try {
      const heard = await listenOnce();
      if (heard) {
        sayBox.textContent = `“${heard}”`;
        await nav.hear(heard);
      } else {
        sayBox.textContent = "I didn't hear anything.";
      }
    } finally {
      talk.classList.remove("listening");
      talk.textContent = "Talk";
    }
  });
  $("btn-report").addEventListener("click", () => void nav.run({ kind: "report" }));
  $("btn-stop").addEventListener("click", () => void nav.run({ kind: "stop" }));
  $<HTMLFormElement>("where").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>("dest");
    const place = input.value.trim();
    if (place) void nav.navigateTo(place);
    input.blur();
  });
  // Re-read report counts as they fade out.
  setInterval(() => {
    const car = nav.state.car;
    if (car) $("cnt-hc").textContent = `the hoe cakes ${store.within(car, NEARBY_M).length}`;
  }, 30_000);
}

function setUpRadio(): void {
  const play = $<HTMLButtonElement>("radio-play");
  const name = $("radio-name");
  const vol = $<HTMLInputElement>("radio-vol");
  const show = () => {
    play.textContent = radio.playing ? "Stop" : "Play";
    name.textContent = `${radio.station.name} · ${radio.station.dial}`;
    vol.value = String(radio.volume);
  };
  radio.onChange(show);
  show();
  play.addEventListener("click", () => void radio.toggle());
  $("radio-prev").addEventListener("click", () => void radio.previous());
  $("radio-next").addEventListener("click", () => void radio.next());
  vol.addEventListener("input", () => radio.setVolume(Number(vol.value)));
}
