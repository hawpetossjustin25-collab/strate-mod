import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.hawpetoss.stratemod",
  appName: "Strate Mod",
  webDir: "dist",
  android: { allowMixedContent: false },
  plugins: {
    // Updates come from this app's own GitHub releases (src/core/updater.ts), never from Capgo's cloud.
    CapacitorUpdater: { autoUpdate: false, appReadyTimeout: 15_000, statsUrl: "", channelUrl: "", updateUrl: "", httpsOnly: true },
  },
};

export default config;
