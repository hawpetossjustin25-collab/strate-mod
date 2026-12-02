// Real TomTom searches for the places Talk must find around Fargo-Moorhead. Runs when TOMTOM_KEY is set
// (npm run test:live, and in CI with the repo's TomTom secret); skipped otherwise so the suite stays offline.
import { distanceM, FARGO_MOORHEAD } from "../src/core/geo";
import { plausible, rankPlaces, resolvePlace } from "../src/core/places";
import { TomTomRouter, type Place } from "../src/core/tomtom";
import { parseCommand } from "../src/core/voice";

const KEY = process.env.TOMTOM_KEY ?? "";
const MAX_KM = 30;

// [what the driver says, a word the right place's name must contain]
const DRIVES: [string, RegExp][] = [
  ["take me to Hornbacher's", /hornbacher/i],
  ["take me to horn bakers", /hornbacher/i],
  ["navigate to hornbackers", /hornbacher/i],
  ["take me to West Acres", /west acres/i],
  ["go to Scheels", /scheels/i],
  ["take me to NDSU", /ndsu|north dakota state/i],
  ["navigate to MSUM", /minnesota state|msum/i],
  ["take me to Concordia", /concordia/i],
  ["take me to the Fargodome", /fargodome/i],
  ["take me to the airport", /hector/i],
  ["take me to Sanford hospital", /sanford/i],
  ["navigate to Essentia", /essentia/i],
  ["take me to Walmart", /walmart/i],
  ["take me to Cash Wise", /cash wise/i],
  ["navigate to Menards", /menards/i],
  ["take me to the Red River Zoo", /red river zoo/i],
  ["take me to Costco", /costco/i],
  ["take me to Target", /target/i],
  ["take me to the Fargo Theatre", /fargo theatre/i],
  ["take me to Bonanzaville", /bonanzaville/i],
  ["take me to the nearest gas station", /./],
  ["take me to McDonald's", /mcdonald/i],
  ["take me to 1104 2nd Ave S Moorhead", /2nd ave/i],
];

describe.skipIf(!KEY)("live TomTom: Talk finds Fargo-Moorhead places", () => {
  const router = new TomTomRouter(KEY);
  // The free TomTom plan allows 5 searches a second.
  afterEach(() => new Promise((r) => setTimeout(r, 400)));
  it.each(DRIVES)("%s", async (heard, name) => {
    const cmd = parseCommand(heard);
    expect(cmd.kind).toBe("navigate");
    if (cmd.kind !== "navigate") return;
    const q = resolvePlace(cmd.place);
    const isPoi = (p: Place) => p.poi !== false;
    const best = rankPlaces((await router.search(q.query, FARGO_MOORHEAD)).filter((p) => plausible(p, q, isPoi)), q, FARGO_MOORHEAD, isPoi)[0];
    expect(best, `nothing found for ${q.query}`).toBeDefined();
    expect(`${best!.name} ${best!.address}`).toMatch(name);
    expect(distanceM(FARGO_MOORHEAD, best!.at) / 1000).toBeLessThan(MAX_KM);
  }, 20_000);
});
