// Real TomTom: speed limits on Fargo roads, from a GPS trail along a real route. Runs when TOMTOM_KEY is set.
import { TomTomRouter } from "../src/core/tomtom";

const KEY = process.env.TOMTOM_KEY ?? "";
const router = KEY ? new TomTomRouter(KEY) : null;

describe.skipIf(!KEY)("live: speed limits in Fargo", () => {
  beforeEach(() => new Promise((r) => setTimeout(r, 1200)));

  it("knows the road and its limit along a drive across south Fargo", async () => {
    const route = await router!.route({ lat: 46.8603, lon: -96.832 }, { lat: 46.8772, lon: -96.7898 });
    const seen: { street: string; limitMph: number | null }[] = [];
    for (const at of [0.1, 0.5, 0.9]) {
      const i = Math.floor(route.path.length * at);
      await new Promise((r) => setTimeout(r, 400));
      const road = await router!.roadAt(route.path.slice(i, i + 6));
      expect(road).not.toBeNull();
      seen.push(road!);
    }
    expect(seen.every((r) => r.street.length > 0)).toBe(true);
    expect(seen.every((r) => r.limitMph !== null && r.limitMph >= 15 && r.limitMph <= 75)).toBe(true);
  });
});
