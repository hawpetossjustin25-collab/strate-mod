# Strate Mod

An Android GPS app for Fargo, ND and Moorhead, MN with [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view)
built in. It's its own app, separate from Jarvis.

## Install on your phone

Open this link on the Android phone: **https://github.com/hawpetossjustin25-collab/strate-mod/releases/latest/download/strate-mod.apk**

Android asks once to allow installs from the app you opened the link in (Messenger or Chrome), then **Install**.
Install from the link once. After that Strate Mod updates itself: when it opens it checks the latest release's
`update.json`, downloads the new code in the background and runs it from the next start, and it goes back to the
last working version by itself if a new one can't start (Capgo's `@capacitor-updater`, self-hosted on these GitHub
releases; nothing is sent to Capgo). Android only lets a new Android part (for example a new permission) install
with the owner's tap, so for those the app shows an **Install** button that opens the new APK.

## What it does

- **Directions by voice.** Tap **Talk** and say "navigate to Hornbacher's on 8th Street". Places are found with
  TomTom Search near Fargo-Moorhead, and routes use TomTom Routing with live traffic.
- **The hoe cakes.** Police reports are always called "the hoe cakes". Say or tap "the hoe cakes are here" to
  mark a spot. A report lasts 30 minutes; each new report at the same spot (within 150 m) keeps it up to 2 hours.
  "The hoe cakes are gone" removes it.
- **With directions on:** a report within 120 m of the route and up to 3 miles ahead triggers a new route that
  avoids it, but only on normal roads and only when it costs at most 6 minutes or 35% of the time left. Otherwise
  it keeps the route and warns.
- **Without directions:** while the app is open and you're driving (above about 10 mph for 8 seconds), it watches
  a 30° cone up to 1.5 miles ahead. When a report is there it gives a short way around that rejoins your road past
  it (at most 4 minutes extra), or just warns.
- **Pulled over:** say "I'm being pulled over". It tells you to pull over safely and turns rerouting off until you
  say "resume". Strate Mod never helps anyone get away from a stop.
- **God's Eye View:** a tilted 3D map that follows the car with a 2-mile ring showing reports, public ALPR
  camera locations from OpenStreetMap (God's Eye View's own query and parser, in `vendor/gods-eye-view`),
  aircraft overhead (adsb.lol) and TomTom traffic incidents.
- **Atlanta radio:** V-103, Hot 107.9 and Majic 107.5/97.5 (the same stations as the Atlanta Radio app) play in
  the background. The music fades to 15% whenever Strate Mod speaks and comes back after, so you never miss a
  direction or a hoe cakes warning. Station and volume are remembered.

Not included on purpose: police radio (Minnesota statute 299C.37 bans scanners in cars) and tracking people.

## Layout

```
src/core/      plain TypeScript, no phone APIs, fully tested
  geo.ts         distances, bearings, path matching, boxes
  reports.ts     the hoe cakes reports: add, confirm, expire, clear, saved across restarts
  voice.ts       spoken commands
  tomtom.ts      TomTom Routing and Search client
  guidance.ts    rerouting with directions on, ways around in free drive
  navigator.ts   ties GPS fixes, driving detection, turns, arrival, reports and speech together
  surroundings.ts God's Eye View layers within 2 miles
  radio.ts       Atlanta radio stations, stream fallback, turning music down while speaking
src/platform.ts  GPS, speech recognition, text to speech, screen on (Capacitor plugins)
src/ui/map3d.ts  Cesium 3D map
vendor/gods-eye-view/  unmodified God's Eye View files, MIT
android/       Capacitor Android project
tests/         Vitest suite
```

## Build and test

Needs Node 24, JDK 21 and the Android SDK (platform 36).

```bash
npm ci
npm test                    # the whole suite
npm run typecheck
VITE_TOMTOM_KEY=... npm run android:apk   # android/app/build/outputs/apk/debug/app-debug.apk
```

The TomTom key is never committed. It's read from `VITE_TOMTOM_KEY` at build time (the `TOMTOM_API_KEY` GitHub
secret in CI) and ends up only inside the built app.

## Credits

God's Eye View © 2026 Bilawal Sidhu, MIT. Map data © TomTom and © OpenStreetMap contributors (ODbL).
Aircraft positions from adsb.lol.

## Finding a kind of place

"Take me to a tire shop", "I need a pharmacy" or "where can I get gas" match TomTom's POI categories
(`matchCategory` in `src/core/places.ts`, everyday words in `KIND_WORDS`), so directions go to the closest place of
that kind (TomTom `nearbySearch`). After directions start to any business, up to 3 other places that do the same
thing are read out; "take me to the second one", "call the second one" and "save that number" use that list.
Tests: `tests/finder.test.ts` (offline) and `tests/finder.live.test.ts` (real TomTom).

## Speed limits

While driving, `src/core/speedlimit.ts` sends the last few GPS points to TomTom Snap to Roads (`roadAt` in
`src/core/tomtom.ts`), which matches them to the road the car is on and gives its speed limit. It looks again every
300 m, and 40 m after a turn. A new limit is said ("Speed limit 45 on 25th St S.") only after two readings 100 m
apart agree, so a cross street at an intersection isn't announced. A road with no limit, or no signal, keeps the last
one. Tests: `tests/speedlimit.test.ts` (offline) and `tests/speedlimit.live.test.ts` (real TomTom).

## Conversation

Talk also answers ordinary questions and holds a conversation (`src/core/conversation.ts`). Speech goes through the
command parser first (`src/core/voice.ts`), so directions, the planner, calls, texts, events and the self-test work
exactly as before. Only what isn't a command reaches the brain: a sentence the parser can't place, a short sentence
with conversation words ("can you explain...", "tell me a joke"), a short follow-up within 2 minutes of an answer
("and the year after?"), or a short guessed place TomTom can't find. "Start over" clears the conversation.

- **Gemini** answers first (`GeminiBrain`, key from `VITE_GEMINI_KEY` at build time). It gets the last 16 turns plus
  the time, the car's position, the destination and the speed limit. When the driver wants to go somewhere it calls
  `navigate`, which starts normal directions. Retired models answer 404 and the next one in `GEMINI_MODELS` is used.
- **Jarvis** answers when Gemini is out of free uses (HTTP 429) or can't be reached (`JarvisBrain`). Paste Jarvis's
  phone link (`https://....trycloudflare.com/#c=12345678`) into the "Where to?" box once to pair; after a laptop
  reboot paste the new link (the code isn't needed again). His yes/no gate still applies.
- **Circuit breaker** (`Breaker`): a brain that failed twice is skipped for a minute, one out of free uses for 30
  minutes, so the driver isn't kept waiting. With no brain it says so and the commands keep working.
- **Conversation memory**: the conversation is saved in the phone's storage and kept across restarts and updates.
  The brain sees the last 16 turns; up to 80 are kept for the look back. It ends after 20 quiet minutes or "start over".
- **Long-term memory** (`src/core/memory.ts`, `LongMemory`, stored only inside the app under `lilpuppa.memory`):
  people, places, likes, plans and facts about the driver, plus a one-sentence summary of each earlier conversation.
  The memories that fit each question go to whichever brain answers, Gemini or Jarvis. Memories come from three
  places: the driver ("remember that my wife's name is Sarah"), Gemini's `remember` tool during a conversation, and
  a look back (`GeminiBrain.learn`, JSON answer) after each conversation ends. A conversation whose look back fails
  (no quota, offline) waits, up to 10 of them, and is learned from later. A guess never overwrites the driver's own
  words. "What do you remember about me", "forget that ...", "forget everything" (said twice within 30 s) and "bring
  back my memories" work by voice. Every save keeps the last good copy (`lilpuppa.memory.bak`): a damaged store
  rolls back to it at start-up. At most 300 memories are kept, and the least important learned ones go first.
- **Self-test**: Dark RSI's "Conversation brain" check pings the brains every 10 minutes without using the Gemini
  quota; its repair resets the breakers and the model choice, and is undone like any other repair if it doesn't help.
  The "Long-term memory" check (every 30 minutes) learns from waiting conversations and checks the saved store reads
  back; its repair writes it again, or goes back to the last good copy.

Tests: `tests/conversation.test.ts` (brains, breaker, memory, self-test), `tests/voice-super.test.ts` (the Voice
Super Test Suite: which phrases are commands and which are conversation; add every phrase that was ever routed
wrong), `tests/memory.test.ts` (long-term memory, rollback, voice requests), `tests/conversation.live.test.ts` (real Gemini,
runs with `GEMINI_KEY`).

Known limits: the Gemini key ships inside the app's code like the TomTom key, so anyone with the APK could read it;
answers about current events, scores or opening hours come only from what the model knows; the Jarvis fallback needs
the laptop on and its phone link working.

## Release builds

The release APK is signed with a keystore that stays out of git. Point the build at it with `STRATE_KEYSTORE`
(path), `STRATE_KEYSTORE_PASSWORD` and optionally `STRATE_KEY_ALIAS` (default `stratemod`), then run
`./gradlew assembleRelease` in `android/`. Every release must use the same keystore, or Android refuses to update
the installed app.

Every release uploads three files: `strate-mod.apk`, plus `web.zip` and `update.json` from
`npm run build && npm run release:files`. Build with `VITE_TOMTOM_KEY` (required), `VITE_GEMINI_KEY` (conversation) and `VITE_SEATGEEK_CLIENT_ID`
(concerts and games) set. A code-only update raises `version` in package.json but not the Android `versionName`;
run `ALLOW_WEB_ONLY=1 npm run release:files` for it, so phones update by themselves with no Install tap. Raise `strateMod.minNative` in package.json when the code needs a newer
Android part, so older phones get the Install button instead of code they can't run.

## Self-test and Dark RSI

While the app is open, `src/core/checks.ts` checks GPS, directions, TomTom search, traffic, the reports of the hoe
cakes, the map, voice and the radio every few seconds (tap the light at the top, or say "run a self test").
`src/core/darkrsi.ts` repairs a failed check: it records a checkpoint, tries the repairs in the order that has
worked best on this phone, and keeps one only if that check passes and every check that passed before still passes;
otherwise it undoes it and tries the next. A check that ever caught a problem stays in the permanent test library
and runs every round until it passes. The safety rules (normal roads, the reroute limits, pull over when signaled)
are checked but can never be repaired or changed by Dark RSI. Simulated Fargo-Moorhead drives are in
`tests/drive.test.ts`.
