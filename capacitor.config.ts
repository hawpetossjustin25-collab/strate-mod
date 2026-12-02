import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.hawpetoss.stratemod",
  appName: "Strate Mod",
  webDir: "dist",
  android: { allowMixedContent: false },
  // Native HTTP for fetch, so public feeds without CORS headers (adsb.lol, Overpass) still load in the app.
  plugins: { CapacitorHttp: { enabled: true } },
};

export default config;
