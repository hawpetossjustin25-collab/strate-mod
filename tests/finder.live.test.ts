// Real TomTom: kinds of places around Fargo-Moorhead and places like a named business. Runs when TOMTOM_KEY is set.
import { distanceM, FARGO_MOORHEAD } from "../src/core/geo";
import { findKind, placesLike, resolvePlace } from "../src/core/places";
import { TomTomRouter } from "../src/core/tomtom";
import { parseCommand } from "../src/core/voice";

const KEY = process.env.TOMTOM_KEY ?? "";
const router = KEY ? new TomTomRouter(KEY) : null;

describe.skipIf(!KEY)("live: kinds of places in Fargo-Moorhead", () => {
  // TomTom's free plan allows a few requests a second.
  beforeEach(() => new Promise((r) => setTimeout(r, 1200)));

  it.each(["take me to a tire shop", "i need a pharmacy", "where can i get gas", "take me to the nearest grocery store", "i'm looking for a dentist", "take me to a mexican restaurant", "find a coffee shop", "take me to a hotel"])(
    "'%s' finds the closest places of that kind",
    async (phrase) => {
      const cmd = parseCommand(phrase);
      expect(cmd.kind).toBe("navigate");
      const q = resolvePlace(cmd.kind === "navigate" ? cmd.place : "");
      const kind = await findKind(router!, q.query, FARGO_MOORHEAD);
      expect(kind, phrase).not.toBeNull();
      expect(kind!.places.length).toBeGreaterThanOrEqual(3);
      const d = kind!.places.map((p) => distanceM(FARGO_MOORHEAD, p.at));
      expect(d[0]!).toBeLessThan(15_000);
      expect([...d].sort((a, b) => a - b)).toEqual(d);
    },
    20_000,
  );

  it("offers other grocery stores for Hornbacher's", async () => {
    const best = (await router!.search("Hornbacher's", FARGO_MOORHEAD))[0]!;
    expect(best.categoryIds?.length).toBeGreaterThan(0);
    const like = await placesLike(router!, best, [], FARGO_MOORHEAD);
    expect(like.length).toBeGreaterThanOrEqual(2);
    expect(like.every((p) => !/hornbacher/i.test(p.name))).toBe(true);
  }, 20_000);
});
