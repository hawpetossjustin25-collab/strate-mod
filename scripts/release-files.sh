#!/usr/bin/env bash
# Makes the files a release uploads next to strate-mod.apk: web.zip (the built app code) and update.json, which
# every installed copy reads to update itself (src/core/updater.ts). Run after `npm run build`.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").version')
min_native=$(node -p 'require("./package.json").strateMod.minNative')
native=$(sed -n 's/^ *versionName "\(.*\)"/\1/p' android/app/build.gradle)
repo=https://github.com/hawpetossjustin25-collab/strate-mod
[ -f dist/index.html ] || { echo "dist/ is missing: run npm run build first" >&2; exit 1; }
# A bundle without the key would turn directions off on every phone it reaches.
[ -n "${VITE_TOMTOM_KEY:-}" ] && grep -rqF -- "$VITE_TOMTOM_KEY" dist/assets || {
  echo "dist/ wasn't built with the TomTom key: run VITE_TOMTOM_KEY=... npm run build, then this with the same VITE_TOMTOM_KEY" >&2
  exit 1
}
# Without the Gemini key, Talk can't answer questions; say so instead of shipping it quietly.
[ -n "${VITE_GEMINI_KEY:-}" ] && grep -rqF -- "$VITE_GEMINI_KEY" dist/assets || {
  echo "dist/ wasn't built with the Gemini key: run VITE_GEMINI_KEY=... npm run build, then this with the same VITE_GEMINI_KEY" >&2
  exit 1
}
if [ "$(node -p "require('./package.json').version === '$native'")" != true ] && [ "${ALLOW_WEB_ONLY:-}" != 1 ]; then
  echo "package.json is $version but the Android versionName is $native; set ALLOW_WEB_ONLY=1 for a code-only update" >&2
  exit 1
fi
mkdir -p release
rm -f release/web.zip
(cd dist && zip -qrX ../release/web.zip .)
sha=$(sha256sum release/web.zip | cut -d' ' -f1)
cat > release/update.json <<JSON
{
  "version": "$version",
  "web": { "url": "$repo/releases/download/v$version/web.zip", "sha256": "$sha", "minNative": "$min_native" },
  "native": { "version": "$native", "url": "$repo/releases/latest/download/strate-mod.apk" }
}
JSON
cat release/update.json
