import { buildChecks, buildRepairs, type Probes } from "./core/checks";
import { DarkRsi } from "./core/darkrsi";
import { distanceM } from "./core/geo";
import { Navigator, NEARBY_M } from "./core/navigator";
import { ReportStore } from "./core/reports";
import { Radio } from "./core/radio";
import { DEFAULT_SOURCES, loadSurroundings, type Surroundings } from "./core/surroundings";
import { SpeedLimits } from "./core/speedlimit";
import { TomTomRouter } from "./core/tomtom";
import { Updater, updateText } from "./core/updater";
import { Assistant } from "./core/assistant";
import { DowntownFargoSource, SeatGeekSource, TicketmasterSource, TownEvents, type EventSource } from "./core/events";
import { greetOnOpen } from "./core/greeting";
import { PhoneHelper } from "./core/phone";
import { Planner } from "./core/planner";
import { parseCommand, typedPlace } from "./core/voice";
import { brainCheck, Conversation, GeminiBrain, JarvisBrain, parseJarvisLink } from "./core/conversation";
import { LongMemory, memoryCheck } from "./core/memory";
import { sayTime, startOfDay } from "./core/when";
import {
  confirmStarted,
  feedFetch,
  keepScreenOn,
  listenOnce,
  localReportStorage,
  openTextAccess,
  phoneCalendar,
  phonePort,
  PhoneSpeaker,
  phoneUpdates,
  watchGps,
  watchTexts,
} from "./platform";
import { GodsEyeMap } from "./ui/map3d";

const KEY = (import.meta.env.VITE_TOMTOM_KEY as string | undefined) ?? "";
const TICKETMASTER_KEY = (import.meta.env.VITE_TICKETMASTER_KEY as string | undefined) ?? "";
const GEMINI_KEY = (import.meta.env.VITE_GEMINI_KEY as string | undefined) ?? "";
const SEATGEEK_CLIENT_ID = (import.meta.env.VITE_SEATGEEK_CLIENT_ID as string | undefined) ?? "";
const TICK_EVERY_MS = 60_000;
/** Typed text is a place to go unless it reads like a question, which Talk's conversation answers instead. */
const TYPED_QUESTION = /\?\s*$|^(?:what|what's|why|who|who's|when|how|is|are|can|could|would|will|tell|do|does|did|explain|hi|hello|hey)\b/i;
const ROUND_EVERY_MS = 5_000;
const kv = { get: (k: string) => localStorage.getItem(k), set: (k: string, v: string) => localStorage.setItem(k, v) };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const status = $("status");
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
const hello = greetOnOpen(kv);
if (hello) speaker.say(hello);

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
      await rsi.selfTest();
    } finally {
      run.disabled = false;
    }
  });
}

function start(router: TomTomRouter): void {
  const nav = new Navigator(router, store, {
    say: (text) => speaker.say(text),
  });
  const limits = new SpeedLimits(router, { say: (text) => speaker.say(text) });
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
        void limits.update(fix);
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
  const jarvis = new JarvisBrain(kv, feedFetch);
  const gemini = new GeminiBrain(GEMINI_KEY, feedFetch, kv);
  const memory = new LongMemory(kv, gemini.ready() ? (c, known) => gemini.learn(c, known) : null);
  const chat = new Conversation([gemini, jarvis], kv, () => {
    const s = nav.state;
    const where = s.car ? `The car is at latitude ${s.car.lat.toFixed(3)}, longitude ${s.car.lon.toFixed(3)}.` : "The car's location isn't known yet.";
    const going = s.destination ? ` Directions are on to ${s.destination.name}.` : "";
    const limit = limits.here ? ` The speed limit here is ${limits.here} mph.` : "";
    return `It is ${new Date().toLocaleString([], { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}. ${where}${going}${limit}`;
  }, Date.now, memory);
  nav.setChat(chat);
  const brain = brainCheck(chat);
  const remembering = memoryCheck(memory);
  // A conversation left over from before a restart is learned from now, not only at the next question.
  chat.history();
  void memory.learnPending();
  const rsi = new DarkRsi([...buildChecks(probes), brain.check, remembering.check], [...buildRepairs(probes), brain.repair, remembering.repair], kv, {
    onProblem: (_c, text) => speaker.say(text),
    onRecovered: (_c, text) => speaker.say(text),
  });
  store.resave();
  nav.setSelfTest(() => rsi.selfTest());
  setUpHealth(rsi);
  setInterval(() => void rsi.round(), ROUND_EVERY_MS);

  const planner = new Planner(router, kv, phoneCalendar());
  const phone = new PhoneHelper(router, phonePort());
  const sources: EventSource[] = [new DowntownFargoSource(feedFetch)];
  if (SEATGEEK_CLIENT_ID) sources.unshift(new SeatGeekSource(SEATGEEK_CLIENT_ID, feedFetch));
  if (TICKETMASTER_KEY) sources.unshift(new TicketmasterSource(TICKETMASTER_KEY, feedFetch));
  const events = new TownEvents(sources);
  const assistant = new Assistant(planner, phone, events);
  nav.setAssistant((cmd, car) => assistant.handle(cmd, car), () => void listen());
  nav.setSuggestions((list) => assistant.offer(list));
  setUpPlanner(planner, events, nav, assistant);

  let wasDriving = false;
  nav.onChange((s) => {
    if (s.driving && !wasDriving) {
      void assistant
        .driveStarted(s.car)
        .then((say) => (say ? nav.deliver({ say }) : undefined))
        .catch(() => undefined);
    }
    wasDriving = s.driving;
  });
  setInterval(() => {
    void assistant
      .tick(nav.state.car)
      .then((said) => said.forEach((say) => void nav.deliver({ say })))
      .catch(() => undefined);
  }, TICK_EVERY_MS);
  void planner.refreshPhone();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    const back = assistant.cameBack();
    if (back) void nav.deliver(back);
    void planner.refreshPhone();
  });
  const textBar = $("texts");
  void watchTexts((t) => void nav.deliver(assistant.hearText(t)))
    .then((on) => (textBar.hidden = on))
    .catch(() => (textBar.hidden = true));
  $("texts-on").addEventListener("click", () => {
    textBar.hidden = true;
    void openTextAccess();
  });
  $("texts-no").addEventListener("click", () => (textBar.hidden = true));

  const talk = $<HTMLButtonElement>("btn-talk");
  let listening = false;
  const listen = async () => {
    if (listening) return;
    listening = true;
    await speaker.idle();
    talk.classList.add("listening");
    talk.textContent = "Listening…";
    try {
      const heard = await listenOnce();
      if (heard.length) await nav.hearAny(heard);
      else speaker.say("I didn't hear anything. Press Talk and try again.");
    } finally {
      talk.classList.remove("listening");
      talk.textContent = "Talk";
      listening = false;
    }
  };
  talk.addEventListener("click", () => void listen());
  $("btn-report").addEventListener("click", () => void nav.run({ kind: "report" }));
  $("btn-stop").addEventListener("click", () => void nav.run({ kind: "stop" }));
  $<HTMLFormElement>("where").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>("dest");
    const place = input.value.trim();
    // Typing works like Talk ("call mom", "find a plumber", questions); anything else is a place to go.
    if (!place) return;
    if (parseJarvisLink(place)) {
      input.value = "";
      void jarvis.connect(place).then((said) => speaker.say(said), () => speaker.say("I couldn't reach Jarvis with that link."));
    } else if (typedPlace(parseCommand(place)) && !(chat.available() && TYPED_QUESTION.test(place))) {
      void nav.run(parseCommand(place), true);
    } else {
      input.value = "";
      void nav.hearAny([place]);
    }
    input.blur();
  });
  // Re-read report counts as they fade out.
  setInterval(() => {
    const car = nav.state.car;
    if (car) $("cnt-hc").textContent = `the hoe cakes ${store.within(car, NEARBY_M).length}`;
  }, 30_000);
}

/** The planner panel: today's and tomorrow's appointments, adding by typing, and what's going on in town. */
function setUpPlanner(planner: Planner, events: TownEvents, nav: Navigator, assistant: Assistant): void {
  const panel = $("planner-panel");
  const list = $("planner-list");
  const town = $("planner-town");
  const note = $("planner-note");
  const render = () => {
    const now = Date.now();
    const end = startOfDay(new Date(now)).getTime() + 7 * 86_400_000;
    const items = planner.list(now - 30 * 60_000, end);
    list.replaceChildren(
      ...(items.length
        ? items.map((a) => {
            const li = document.createElement("li");
            const text = document.createElement("span");
            text.textContent = `${sayTime(a.start, now)}: ${a.title}${a.spot ? ` at ${a.spot.name}` : a.place ? ` at ${a.place}` : ""}`;
            li.append(text);
            if (a.spot) li.append(button("Go", () => void nav.navigateToPlace(a.spot!)));
            if (a.source === "planner") li.append(button("Remove", () => void nav.deliver({ say: planner.removeId(a.id) })));
            else li.append(Object.assign(document.createElement("small"), { textContent: "phone calendar" }));
            return li;
          })
        : [Object.assign(document.createElement("li"), { textContent: "Nothing in the next 7 days." })]),
    );
    note.textContent = planner.phoneError ? `Phone calendar: ${planner.phoneError}` : "";
  };
  planner.onChange(render);
  $("btn-planner").addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (panel.hidden) return;
    render();
    town.replaceChildren(Object.assign(document.createElement("li"), { textContent: "Looking…" }));
    void events.list("week").then((found) => {
      town.replaceChildren(
        ...(found.length
          ? found.slice(0, 20).map((e) => {
              const li = document.createElement("li");
              li.append(Object.assign(document.createElement("span"), { textContent: `${sayTime(e.start, Date.now())}: ${e.name}${e.venue ? ` at ${e.venue}` : ""}` }));
              if (e.start <= Date.now()) li.append(Object.assign(document.createElement("small"), { textContent: "on now" }));
              else li.append(button("Add", () => void planner.addParsed({ title: e.name, start: e.start, place: e.venue }, nav.state.car).then((r) => nav.deliver({ say: r.say }))));
              return li;
            })
          : [Object.assign(document.createElement("li"), { textContent: events.errors.length ? "Couldn't reach the event listings." : "Nothing listed this week." })]),
      );
    });
  });
  $("planner-close").addEventListener("click", () => (panel.hidden = true));
  $<HTMLFormElement>("planner-add").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>("planner-text");
    const text = input.value.trim();
    if (!text) return;
    void planner.add(text, nav.state.car).then((r) => {
      void nav.deliver({ say: r.say });
      if (r.ok) input.value = "";
    });
  });
  void assistant;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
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
