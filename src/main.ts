import { buildChecks, buildRepairs, type Probes } from "./core/checks";
import { DarkRsi } from "./core/darkrsi";
import { distanceM } from "./core/geo";
import { Navigator, NEARBY_M } from "./core/navigator";
import { ReportStore } from "./core/reports";
import { Radio } from "./core/radio";
import { DEFAULT_SOURCES, loadSurroundings, type Surroundings } from "./core/surroundings";
import { TomTomRouter } from "./core/tomtom";
import { Updater, updateText } from "./core/updater";
import { confirmStarted, feedFetch, keepScreenOn, listenOnce, localReportStorage, PhoneSpeaker, phoneUpdates, watchGps } from "./platform";
import { GodsEyeMap } from "./ui/map3d";

const KEY = (import.meta.env.VITE_TOMTOM_KEY as string | undefined) ?? "";
const ROUND_EVERY_MS = 5_000;
const kv = { get: (k: string) => localStorage.getItem(k), set: (k: string, v: string) => localStorage.setItem(k, v) };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const status = $("status");
const sayBox = $("say");
const radioAudio = $<HTMLAudioElement>("radio-audio");
const radio = new Radio(radioAudio, kv);
let radioProgressAt = Date.now();
radioAudio.addEventListener("timeupdate", () => (radioProgressAt = Date.now()));
radioAudio.addEventListener("play", () => (radioProgressAt = Date.now()));
const speaker = new PhoneSpeaker((talk) => radio.whileSpeaking(talk));
setUpRadio();
const store = new ReportStore(localReportStorage("strate-mod.reports"));
const map = new GodsEyeMap($("map"), KEY);

setUpUpdates();

if (!KEY) {
  // Not confirming lets the updater put back the last version that had directions.
  status.textContent = "This build has no TomTom key, so directions are off.";
} else {
  start(new TomTomRouter(KEY));
  // Only a version that got this far is kept; if anything above throws, the updater rolls back on the next start.
  confirmStarted();
}

function setUpUpdates(): void {
  const port = phoneUpdates();
  $("version").textContent = `Version ${__APP_VERSION__}`;
  if (!port) return;
  const updater = new Updater(port, __APP_VERSION__, kv);
  const bar = $("update");
  const text = $("update-text");
  const install = $<HTMLAnchorElement>("update-install");
  updater.onChange((s) => {
    bar.hidden = s.kind !== "ready" && s.kind !== "install";
    text.textContent = updateText(s);
    install.hidden = s.kind !== "install";
    if (s.kind === "install") install.href = s.url;
  });
  void updater.check();
  setInterval(() => void updater.check(), 60_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void updater.check();
  });
}

function setUpHealth(rsi: DarkRsi): void {
  const light = $<HTMLButtonElement>("health");
  const panel = $("health-panel");
  const list = $("health-list");
  const lib = $("health-library");
  const log = $("health-log");
  const mark = { pass: "✓", repaired: "✓", fail: "✗", blocked: "✗", skipped: "–" } as const;
  const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const row = (text: string, cls = "") => {
    const li = document.createElement("li");
    li.textContent = text;
    if (cls) li.className = cls;
    return li;
  };
  const show = () => {
    const states = rsi.states();
    const ran = states.filter((s) => s.status !== "skipped");
    const good = ran.filter((s) => s.status === "pass" || s.status === "repaired").length;
    light.className = `light ${rsi.light()}`;
    light.textContent = `Self-test ${good}/${ran.length}`;
    list.replaceChildren(...states.map((s) => row(`${mark[s.status]} ${s.title}: ${s.detail}`, s.status)));
    const kept = Object.entries(rsi.library);
    lib.replaceChildren(
      ...(kept.length
        ? kept.map(([id, e]) => row(`${id}: caught ${e.caught}×, last ${time(e.lastAt)}: ${e.lastDetail}`))
        : [row("No problems caught yet.")]),
    );
    log.replaceChildren(...rsi.journal.slice(-12).reverse().map((j) => row(`${time(j.at)} ${j.check} ${j.event}${j.repair ? ` (${j.repair})` : ""}: ${j.detail}`)));
  };
  rsi.onChange(show);
  show();
  light.addEventListener("click", () => (panel.hidden = !panel.hidden));
  $("health-close").addEventListener("click", () => (panel.hidden = true));
  const run = $<HTMLButtonElement>("health-run");
  run.addEventListener("click", async () => {
    run.disabled = true;
    try {
      sayBox.textContent = await rsi.selfTest();
    } finally {
      run.disabled = false;
    }
  });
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
  let lastFixAt: number | null = null;
  let gpsAllowed = true;
  let stopGps: () => Promise<void> = async () => undefined;
  const reloadAround = async (at: { lat: number; lon: number }) => {
    aroundAt = at;
    const s = await loadSurroundings(at, { ...DEFAULT_SOURCES, tomtomKey: KEY }, feedFetch);
    around = s;
    aroundTime = Date.now();
    $("cnt-cam").textContent = `cameras ${s.cameras.length}`;
    $("cnt-ac").textContent = `aircraft ${s.aircraft.length}`;
    $("cnt-inc").textContent = `traffic ${s.incidents.length}`;
  };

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

  let loadingAround = false;
  const startGps = async () => {
    stopGps = await watchGps(
      (fix) => {
        lastFixAt = Date.now();
        void nav.update(fix);
        const stale = !aroundAt || distanceM(aroundAt, fix.at) > 800 || Date.now() - aroundTime > 60_000;
        if (stale && !loadingAround) {
          loadingAround = true;
          aroundAt = fix.at;
          void reloadAround(fix.at)
            .catch(() => undefined)
            .finally(() => (loadingAround = false));
        }
      },
      (msg) => {
        if (msg.includes("permission")) gpsAllowed = false;
        status.textContent = msg;
      },
    );
  };
  void startGps();
  void keepScreenOn();

  const probeKey = "strate-mod.selftest.probe";
  const probes: Probes = {
    now: Date.now,
    lastFixAt: () => lastFixAt,
    gpsAllowed: () => gpsAllowed,
    restartGps: async () => {
      await stopGps().catch(() => undefined);
      await startGps();
      await new Promise((r) => setTimeout(r, 4_000)); // give the phone a moment to get a fix
    },
    car: () => nav.state.car,
    driving: () => nav.state.driving,
    router,
    destination: () => nav.state.destination,
    route: () => nav.state.route,
    refreshRoute: () => nav.refreshRoute(),
    reports: store,
    reportStorageRoundTrip: () => {
      const mark = String(Date.now());
      try {
        localStorage.setItem(probeKey, mark);
        return localStorage.getItem(probeKey) === mark && localStorage.getItem("strate-mod.reports") !== null;
      } catch {
        return false;
      }
    },
    rebuildReportStorage: () => store.resave(),
    surroundingsAt: () => (around ? aroundTime : null),
    reloadSurroundings: async () => {
      const car = nav.state.car;
      if (car) await reloadAround(car);
    },
    mapFrameAt: () => map.lastFrameAt,
    mapError: () => map.lastError,
    restartMap: async () => {
      map.restart();
      await new Promise((r) => setTimeout(r, 1_500));
    },
    setMapDetail: (level) => map.setDetail(level),
    mapDetail: () => map.detailLevel,
    radioPlaying: () => radio.playing,
    radioProgressAt: () => radioProgressAt,
    retryRadio: async () => {
      await radio.retry();
      await new Promise((r) => setTimeout(r, 5_000));
    },
    voiceError: () => speaker.error,
    resetVoice: () => speaker.reset(),
  };
  const rsi = new DarkRsi(buildChecks(probes), buildRepairs(probes), kv, {
    onProblem: (_c, text) => speaker.say(text),
    onRecovered: (_c, text) => speaker.say(text),
  });
  store.resave();
  nav.setSelfTest(() => rsi.selfTest());
  setUpHealth(rsi);
  setInterval(() => void rsi.round(), ROUND_EVERY_MS);

  const talk = $<HTMLButtonElement>("btn-talk");
  talk.addEventListener("click", async () => {
    talk.classList.add("listening");
    talk.textContent = "Listening…";
    try {
      const heard = await listenOnce();
      if (heard.length) {
        sayBox.textContent = `“${heard[0]}”`;
        await nav.hearAny(heard);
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
