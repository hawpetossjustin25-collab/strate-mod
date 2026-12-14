# Lil Puppa (repo strate-mod): brief for coding agents

Lil Puppa is Justin's (GitHub `hawpetossjustin25-collab`) Android GPS and voice assistant for Fargo, ND and
Moorhead, MN. It is its own app, separate from Jarvis Book Writer. TypeScript + Vite, packaged with Capacitor 8.

## Layout

```
src/core/      the app logic, no UI: talk.ts (what Talk understands), navigator, tomtom, finder, planner, phone,
               events, speedlimit, memory, conversation (Gemini), updater (self-updates from GitHub releases), darkrsi
src/ui/        screens and panels          src/main.ts   wiring
android/       the native app (versionName in android/app/build.gradle)   vendor/   God's Eye View (MIT)
tests/         vitest; fakes in tests/fakes.ts and tests/assist-fakes.ts; *.live.test.ts only run with real keys
scripts/release-files.sh   web.zip + update.json for a release
```

## Rules

- Production quality only, with tests for every change. Run the whole suite before saying anything works:
  `npm run check` (typecheck + vitest). If it fails, fix it and run it again.
- Never commit, print or log keys. They reach the app only at build time (VITE_TOMTOM_KEY, VITE_GEMINI_KEY,
  VITE_SEATGEEK_CLIENT_ID).
- Police reports are always "the hoe cakes". Lil Puppa never helps anyone get away from a stop, and has no police
  radio and no tracking of people.
- Only report what you saw in test output or logs.

## RSI and automatic updates

- **RSI** (`rsi/`, the same engine as Jarvis Book Writer and InsanePrime; settings `.rsi.json`; workflow
  `.github/workflows/lilpuppa-rsi.yml`, every 4 hours on Saturday and Sunday, America/Chicago, since InsanePrime has
  the Gemini keys on weekdays): picks one improvement (a failing suite, then the owner's issues labelled `rsi`, then
  goals, then projects found on GitHub, else Gemini's own idea), writes its deep doc in `docs/rsi/` (stages with to-do lists; the
  whole plan is reviewed and rewritten until it's ready, then the model explains how the stage is built in code),
  builds the next stage in a clean copy, runs `npm run rsi:check` and fixes until it passes, then gates and a second review. The
  `improve` job is read-only; `verify` runs the suite again with no secrets; `ship` pushes the one commit and starts
  the release. With the `AWS_BEARER_TOKEN_BEDROCK` secret it writes with Amazon Ergo 1.0
  (`rsi.llm.Ergo`, Bedrock in us-east-2, model `us.amazon.ergo-1.0`) and never falls back to Gemini; otherwise it
  needs the `GEMINI_API_KEY` secret (`GEMINI_API_KEY_2` optional). Engine tests: `rsi/tests`
  (`python -m pytest -q rsi/tests`).
- **Release** (`.github/workflows/lilpuppa-release.yml`): tests with no keys, builds with `TOMTOM_API_KEY`,
  `LILPUPPA_GEMINI_KEY` and `SEATGEEK_CLIENT_ID`, and publishes `vX.Y.Z` (one patch up) with web.zip, update.json and
  the last release's APK. Phones download and run the new code from the next start and go back by themselves if it
  can't start. A new Android part (permission, plugin) still needs a signed APK built by hand.
