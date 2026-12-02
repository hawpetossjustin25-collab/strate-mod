// Pressing Talk and saying where to go, the way people really say it around Fargo-Moorhead,
// including what the phone's speech recognition tends to hear instead of local names.
import { destination, distanceM, FARGO_MOORHEAD, type LatLon } from "../src/core/geo";
import { Navigator } from "../src/core/navigator";
import { plausible, rankPlaces, resolvePlace } from "../src/core/places";
import { MemoryStorage, ReportStore } from "../src/core/reports";
import type { Place, Route, Router } from "../src/core/tomtom";
import { bestCommand, parseCommand } from "../src/core/voice";
import { routeOf, straight } from "./fakes";

const at = (bearing: number, km: number) => destination(FARGO_MOORHEAD, bearing, km * 1000);

/** Fargo-Moorhead places: what TomTom calls them, and how a driver might say them (or how the phone may hear them). */
const PLACES: { name: string; query: string; at: LatLon; spoken: string[] }[] = [
  { name: "Hornbacher's", query: "hornbacher's", at: at(0, 0.3), spoken: ["Hornbacher's", "hornbachers", "horn bakers", "hornbackers", "horn backers", "horn bachers", "hornbecker's", "horn bakery"] },
  { name: "West Acres Mall", query: "West Acres Mall", at: at(250, 6.2), spoken: ["West Acres", "west acres mall", "westacres", "west acre", "the west acres shopping center"] },
  { name: "Cash Wise", query: "Cash Wise", at: at(160, 1.4), spoken: ["Cash Wise", "cashwise", "cash-wise"] },
  { name: "Scheels", query: "Scheels", at: at(200, 7.6), spoken: ["Scheels", "sheels", "schells"] },
  { name: "NDSU", query: "NDSU", at: at(300, 3.2), spoken: ["NDSU", "n d s u", "north dakota state", "North Dakota State University"] },
  {
    name: "Minnesota State University Moorhead",
    query: "Minnesota State University Moorhead",
    at: at(150, 0.9),
    spoken: ["MSUM", "m s u m", "MSU Moorhead", "Minnesota State Moorhead", "Moorhead State"],
  },
  { name: "Concordia College", query: "Concordia College", at: at(170, 1.2), spoken: ["Concordia", "Concordia College"] },
  { name: "Fargodome", query: "Fargodome", at: at(290, 4.1), spoken: ["Fargodome", "fargo dome", "the dome"] },
  { name: "Hector International Airport", query: "Hector International Airport", at: at(320, 6.7), spoken: ["Hector", "Hector airport", "the airport", "Fargo airport", "Hector International Airport"] },
  { name: "Sanford Medical Center Fargo", query: "Sanford Medical Center Fargo", at: at(270, 1.8), spoken: ["Sanford", "Sanford hospital", "Sanford ER", "sanford emergency room"] },
  { name: "Essentia Health Fargo", query: "Essentia Health Fargo", at: at(240, 2.5), spoken: ["Essentia", "Essentia hospital"] },
  { name: "Walmart Supercenter", query: "Walmart", at: at(90, 3.6), spoken: ["Walmart", "Wal-Mart", "wal mart", "wallmart"] },
  { name: "Hy-Vee", query: "Hy-Vee", at: at(200, 5.0), spoken: ["Hy-Vee", "hyvee", "hy vee", "high vee"] },
  { name: "SunMart", query: "SunMart", at: at(120, 2.0), spoken: ["SunMart", "sun mart"] },
  { name: "Menards", query: "Menards", at: at(210, 6.0), spoken: ["Menards", "menard's", "minards"] },
  { name: "McDonald's", query: "McDonald's", at: at(100, 1.0), spoken: ["McDonald's", "mcdonalds", "mc donald's"] },
  { name: "Red River Zoo", query: "Red River Zoo", at: at(230, 9.0), spoken: ["Red River Zoo"] },
  { name: "Costco", query: "costco", at: at(250, 9.5), spoken: ["Costco"] },
  { name: "Target", query: "target", at: at(250, 6.5), spoken: ["Target"] },
  { name: "Fargo Theatre", query: "fargo theatre", at: at(280, 2.1), spoken: ["Fargo Theatre"] },
  { name: "Plains Art Museum", query: "plains art museum", at: at(285, 2.0), spoken: ["Plains Art Museum"] },
  { name: "Bonanzaville", query: "bonanzaville", at: at(265, 11), spoken: ["Bonanzaville"] },
  { name: "Island Park", query: "island park", at: at(260, 2.3), spoken: ["Island Park"] },
  { name: "Gooseberry Mound Park", query: "gooseberry mound park", at: at(180, 3.0), spoken: ["Gooseberry Mound Park"] },
  { name: "Drekker Brewing Company", query: "drekker brewing", at: at(280, 2.2), spoken: ["Drekker Brewing"] },
  { name: "Moorhead Public Library", query: "moorhead public library", at: at(30, 0.5), spoken: ["Moorhead Public Library"] },
  { name: "Fargo Public Library", query: "fargo public library", at: at(285, 2.1), spoken: ["Fargo Public Library"] },
  { name: "West Fargo", query: "west fargo", at: at(265, 12), spoken: ["West Fargo"] },
  { name: "Dilworth", query: "dilworth", at: at(90, 6), spoken: ["Dilworth"] },
  { name: "1104 2nd Ave S, Moorhead, MN", query: "1104 2nd ave s moorhead", at: at(140, 0.7), spoken: ["1104 2nd Ave S Moorhead"] },
  { name: "4302 13th Ave S, Fargo, ND", query: "4302 13th ave s fargo", at: at(250, 5.5), spoken: ["4302 13th Ave S Fargo"] },
];

/** Every way of asking to go somewhere that Talk must understand. {p} is the place. */
const PHRASES = [
  "navigate to {p}",
  "Navigate to {p}.",
  "take me to {p}",
  "Take me to {p}, please",
  "take me over to {p}",
  "hey Strate Mod take me to {p}",
  "hey straight mod, navigate to {p}",
  "ok take me to {p}",
  "okay so um take me to {p} right now",
  "can you take me to {p} please",
  "could you please navigate to {p}",
  "I want to go to {p}",
  "I wanna go to {p}",
  "I need to go to {p}",
  "I gotta get to {p}",
  "I'd like to go to {p}",
  "let's go to {p}",
  "we're heading to {p}",
  "I'm going to {p}",
  "go to {p}",
  "head to {p}",
  "drive to {p}",
  "drive me to {p}",
  "get me to {p}",
  "bring me to {p}",
  "route me to {p}",
  "navigate me to {p}",
  "directions to {p}",
  "give me directions to {p}",
  "get me directions to {p}",
  "find directions to {p}",
  "start navigation to {p}",
  "show me the way to {p}",
  "set destination to {p}",
  "change the destination to {p}",
  "how do I get to {p}",
  "how can I get to {p}",
  "what's the best way to {p}",
  "where is {p}",
  "find {p}",
  "swing by {p}",
  "stop by {p}",
  "navigate {p}",
  "take me {p}",
  "Jarvis take me to {p}",
  "{p}",
  "{p} please",
];

const say = (phrase: string, place: string) => phrase.replace("{p}", place);

describe("Talk: hearing where to go", () => {
  const cases = PLACES.flatMap((p) => p.spoken.flatMap((spoken) => PHRASES.map((phrase) => [say(phrase, spoken), p.query] as const)));

  it(`covers ${cases.length} ways of asking for ${PLACES.length} Fargo-Moorhead places`, () => {
    expect(cases.length).toBeGreaterThan(3000);
  });

  it.each(cases)("%s -> searches %s", (heard, query) => {
    const cmd = parseCommand(heard);
    expect(cmd.kind).toBe("navigate");
    if (cmd.kind !== "navigate") return;
    expect(resolvePlace(cmd.place).query.toLowerCase()).toBe(query.toLowerCase());
  });

  it.each([
    ["take me to the nearest gas station", "gas station"],
    ["where is the closest gas station", "gas station"],
    ["nearest gas station", "gas station"],
    ["I need gas", null],
    ["take me to the nearest Walmart", "Walmart"],
    ["closest Hornbacher's", "Hornbacher's"],
    ["navigate to a McDonald's nearby", "McDonald's"],
  ])("%s -> nearest %s", (heard, query) => {
    const cmd = parseCommand(heard);
    if (query === null) return expect(cmd.kind).toBe("unknown");
    expect(cmd.kind).toBe("navigate");
    if (cmd.kind === "navigate") expect(resolvePlace(cmd.place)).toEqual({ query, nearest: true });
  });

  it.each([
    "play some music",
    "turn the radio up",
    "what time is it",
    "thank you",
    "is it going to rain today",
    "I love this song",
    "tell me a joke",
    "how are you doing today",
    "what's the weather like in Fargo right now",
  ])("leaves %s as not understood instead of searching for it", (heard) => {
    expect(parseCommand(heard).kind).toBe("unknown");
  });

  it.each([
    ["yes", "confirm"],
    ["no", "confirm"],
    ["call mom", "call"],
    ["find a gas station near me", "lookup"],
  ])("hears %s as a %s command, not a place", (heard, kind) => {
    expect(parseCommand(heard).kind).toBe(kind);
  });

  it.each([
    ["hey Strate Mod, stop navigation", "stop"],
    ["okay cancel", "stop"],
    ["please stop the route", "stop"],
    ["how far is it", "howFar"],
    ["how long until I get there", "howFar"],
    ["take me to Hornbacher's, the hoe cakes are here", "report"],
    ["the hoe cakes are on 8th Street", "report"],
    ["I'm being pulled over", "pullOver"],
    ["run a self test", "selfTest"],
    ["resume", "resume"],
  ])("still knows %s is %s, not a place", (heard, kind) => {
    expect(parseCommand(heard).kind).toBe(kind);
  });

  it("marks a bare place name as a guess, and a clear request as not", () => {
    expect(parseCommand("Hornbacher's")).toMatchObject({ kind: "navigate", place: "hornbacher's", guessed: true });
    expect(parseCommand("take me to Hornbacher's")).toEqual({ kind: "navigate", place: "hornbacher's" });
  });

  it("picks the phone's alternative that is a clear request", () => {
    expect(bestCommand(["horn bakers", "take me to hornbachers", "taking me to horn bakers"])).toEqual({ kind: "navigate", place: "hornbachers" });
    expect(bestCommand(["play the honey cakes", "the hoe cakes are here"])).toEqual({ kind: "report" });
    expect(bestCommand(["what is that", "west acres"])).toMatchObject({ kind: "navigate", place: "west acres", guessed: true });
    expect(bestCommand(["what is that"])).toEqual({ kind: "unknown", heard: "what is that" });
    expect(bestCommand([])).toEqual({ kind: "unknown", heard: "" });
  });
});

describe("Talk: ranking what TomTom finds", () => {
  const isPoi = (p: Place) => p.poi !== false;
  it("goes to a city asked for by name", () => {
    const city: Place = { name: "Fargo", address: "Fargo, ND", at: FARGO_MOORHEAD, poi: false };
    expect(plausible(city, resolvePlace("fargo"), isPoi)).toBe(true);
    const moorhead: Place = { name: "Moorhead", address: "Moorhead, MN", at: FARGO_MOORHEAD, poi: false };
    expect(plausible(moorhead, resolvePlace("moorhead minnesota"), isPoi)).toBe(true);
  });
  it("keeps TomTom's exact street ahead of businesses on that street", () => {
    const street: Place = { name: "Main Ave", address: "Main Ave, Fargo, ND", at: FARGO_MOORHEAD, poi: false };
    const shop: Place = { name: "Main Ave Liquors", address: "1 Main Ave, Fargo, ND", at: FARGO_MOORHEAD, poi: true };
    const other: Place = { name: "Horn Ave", address: "Horn Ave, Moorhead, MN", at: FARGO_MOORHEAD, poi: false };
    expect(rankPlaces([street, shop], resolvePlace("main avenue"), FARGO_MOORHEAD, isPoi)[0]).toBe(street);
    expect(rankPlaces([other, shop], resolvePlace("main avenue"), FARGO_MOORHEAD, isPoi)[0]).toBe(shop);
  });
  it("drops a sound-alike street for a name search but keeps a real street match", () => {
    const horn: Place = { name: "Horn Ave", address: "Horn Ave, Moorhead, MN", at: FARGO_MOORHEAD, poi: false };
    const main: Place = { name: "Main Ave", address: "Main Ave, Moorhead, MN", at: FARGO_MOORHEAD, poi: false };
    const isPoi = (p: Place) => p.poi !== false;
    expect(plausible(horn, resolvePlace("purple elephant"), isPoi)).toBe(false);
    expect(plausible(horn, resolvePlace("hornbacher's"), isPoi)).toBe(false);
    expect(plausible(main, resolvePlace("main avenue moorhead"), isPoi)).toBe(true);
    expect(plausible(horn, resolvePlace("1104 2nd ave s"), isPoi)).toBe(true);
  });

  const car = FARGO_MOORHEAD;
  const poi = (name: string, km: number): Place => ({ name, address: "", at: at(90, km), poi: true });

  it("prefers a named place over a street that happens to match the words", () => {
    const street: Place = { name: "Horn Ave", address: "Horn Ave, Moorhead", at: at(0, 0.1), poi: false };
    expect(rankPlaces([street, poi("Hornbacher's", 4)], resolvePlace("hornbacher's"), car, (p) => p.poi !== false)[0]?.name).toBe("Hornbacher's");
  });

  it("keeps TomTom's order for an address, and goes by distance for 'nearest'", () => {
    const a: Place = { name: "1104 2nd Ave S", address: "", at: at(0, 5), poi: false };
    const b = poi("Something on 2nd Ave", 1);
    expect(rankPlaces([a, b], resolvePlace("1104 2nd ave s"), car, (p) => p.poi !== false)[0]).toBe(a);
    const far = poi("Shell", 2.6);
    const near = poi("Petro Serve USA", 1.1);
    expect(rankPlaces([far, near], resolvePlace("nearest gas station"), car, () => true)[0]).toBe(near);
    expect(rankPlaces([far, near], resolvePlace("gas station"), car, () => true)[0]).toBe(far);
  });
});

/** A small TomTom stand-in that only knows the places above, the way a real search matches names. */
class FargoMoorheadRouter implements Router {
  searches: string[] = [];
  constructor(private readonly places: Place[]) {}
  async search(query: string): Promise<Place[]> {
    this.searches.push(query);
    const q = query.toLowerCase().replace(/[^a-z0-9 ]/g, "");
    const hits = this.places.filter((p) => {
      const n = p.name.toLowerCase().replace(/[^a-z0-9 ]/g, "");
      return n.includes(q) || q.includes(n);
    });
    // Like TomTom's fuzzy search: a street that sounds alike shows up first when nothing is named that.
    if (/\d/.test(q)) return hits; // an address search finds the address
    return [{ name: "Horn Ave", address: "Horn Ave, Moorhead, MN", at: at(0, 0.1), poi: false }, ...hits];
  }
  async route(from: LatLon, to: LatLon): Promise<Route> {
    return routeOf([from, ...straight(from, 90, 100), to]);
  }
}

describe("Talk: pressing Talk and driving off, end to end", () => {
  const gazetteer: Place[] = [
    ...PLACES.map((p) => ({ name: p.name, address: "", at: p.at, poi: !/^\d/.test(p.name) })),
    { name: "Circle K gas station", address: "", at: at(160, 1.9), poi: true },
    { name: "Petro Serve USA gas station", address: "", at: at(250, 1.1), poi: true },
  ];

  function phone() {
    const said: string[] = [];
    const router = new FargoMoorheadRouter(gazetteer);
    const nav = new Navigator(router, new ReportStore(new MemoryStorage()), { say: (s) => said.push(s) });
    return { said, router, nav, located: () => nav.update({ at: FARGO_MOORHEAD, speedMps: 0, headingDeg: null, time: 0 }) };
  }

  it.each(PLACES.flatMap((p) => p.spoken.map((s) => [s, p.name] as const)))("'take me to %s' starts directions to %s", async (spoken, name) => {
    const t = phone();
    await t.located();
    await t.nav.hearAny([`take me to ${spoken}`]);
    expect(t.nav.state.destination?.name).toBe(name);
    expect(t.nav.state.mode).toBe("navigating");
    expect(t.said.at(-1)).toMatch(new RegExp(`^Starting directions to ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `));
  });

  it("goes to the closest gas station when asked for the nearest one", async () => {
    const t = phone();
    await t.located();
    await t.nav.hear("take me to the nearest gas station");
    expect(t.nav.state.destination?.name).toBe("Petro Serve USA gas station");
    expect(distanceM(FARGO_MOORHEAD, t.nav.state.destination!.at)).toBeLessThan(1200);
  });

  it("says what it heard when it can't use it, instead of only asking for Hornbacher's", async () => {
    const t = phone();
    await t.located();
    await t.nav.hear("what time is it");
    expect(t.said.at(-1)).toBe(`Sorry, I heard "what time is it" but didn't understand it. Say where to go, like take me to Hornbacher's.`);
    await t.nav.hear("purple elephant");
    expect(t.said.at(-1)).toBe(`Sorry, I heard "purple elephant" but couldn't find a place by that name. Say where to go, like take me to Hornbacher's.`);
    await t.nav.hear("take me to purple elephant");
    expect(t.said.at(-1)).toBe("I couldn't find purple elephant around Fargo-Moorhead. Try the name with the street, like Hornbacher's on 8th Street.");
    expect(t.nav.state.destination).toBeNull();
  });

  it("asks for the address for home and work, which aren't saved", async () => {
    const t = phone();
    await t.located();
    await t.nav.hear("take me home");
    expect(t.said.at(-1)).toBe("I don't have home saved. Say the address, like take me to 1104 2nd Ave S, Moorhead.");
    expect(t.router.searches).toEqual([]);
  });

  it("waits for GPS before searching, and says so", async () => {
    const t = phone();
    await t.nav.hear("take me to Hornbacher's");
    expect(t.said.at(-1)).toBe("I don't have your location yet. Try again once the map shows your car.");
  });

  it("searches what was said if the local name finds nothing", async () => {
    const t = phone();
    await t.located();
    const calls: string[] = [];
    (t.router as unknown as { search: (q: string) => Promise<Place[]> }).search = async (q: string) => {
      calls.push(q);
      return q === "the west acres thing" ? [{ name: "West Acres Mall", address: "", at: at(250, 6), poi: true }] : [];
    };
    await t.nav.navigateTo("the west acres thing");
    expect(calls).toEqual(["West Acres Mall thing", "the west acres thing"]);
    expect(t.nav.state.destination?.name).toBe("West Acres Mall");
  });

  it("tells the driver when TomTom can't be reached", async () => {
    const t = phone();
    await t.located();
    (t.router as unknown as { search: () => Promise<Place[]> }).search = async () => {
      throw new Error("offline");
    };
    await t.nav.hear("take me to Hornbacher's");
    expect(t.said.at(-1)).toBe("I can't reach the map service right now. Try again in a minute.");
  });
});
