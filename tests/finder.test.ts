// Finding a place when the driver doesn't know its name or address: "take me to a tire shop" goes to the closest
// one and reads out others like it; "take me to Hornbacher's" also offers other grocery stores. "Take me to the
// second one" and "call the second one" then use that list.
import { Assistant } from "../src/core/assistant";
import { destination, type LatLon } from "../src/core/geo";
import { TownEvents } from "../src/core/events";
import { Navigator } from "../src/core/navigator";
import { PhoneHelper } from "../src/core/phone";
import { businessKey, kindKey, matchCategory, others, sayOthers } from "../src/core/places";
import { Planner } from "../src/core/planner";
import { ReportStore } from "../src/core/reports";
import { TomTomRouter, type Category, type Place, type Route, type Router } from "../src/core/tomtom";
import { parseCommand } from "../src/core/voice";
import { CAR, FakeCalendar, FakePhone, memoryKv } from "./assist-fakes";

// A slice of TomTom's real category list (GET /search/2/poiCategories.json).
const CATS: Category[] = [
  { id: 7310007, name: "Tire Service", synonyms: ["Tire Shop", "Tire Retail", "Tire Center"] },
  { id: 7315033, name: "Mexican Restaurant", synonyms: ["Mexican Cuisine", "Mexican Food"] },
  { id: 7326, name: "Pharmacy", synonyms: [] },
  { id: 9361023, name: "Grocery Store", synonyms: ["Grocery", "Groceries"] },
  { id: 7311, name: "Gas Station", synonyms: ["Gasoline Station"] },
  { id: 9374, name: "Dentist", synonyms: ["Dentist's Office"] },
  { id: 7315036, name: "Pizzeria", synonyms: ["Pizza Parlor", "Pizza", "Pizza Shop"] },
  { id: 9361027, name: "Hairdresser", synonyms: ["Hair Stylist", "Hair Salon", "Hair Saloon"] },
  { id: 7315, name: "Restaurant", synonyms: ["Eatery", "Dining", "Eating House", "Eating Place"] },
  { id: 9376002, name: "Café", synonyms: ["Cafe"] },
  { id: 7310, name: "Repair Shop", synonyms: ["Workshop", "Vehicle Repair", "Car Servicing", "Mechanic Shop"] },
  { id: 7314003, name: "Hotel", synonyms: [] },
  { id: 9379004, name: "Bar", synonyms: [] },
  { id: 9155, name: "Car Wash", synonyms: ["Auto Wash", "Carwash"] },
  { id: 9375, name: "Veterinarian", synonyms: ["Veterinary Clinic", "Vet", "Animal Doctor"] },
  { id: 7321, name: "Hospital", synonyms: ["Clinic", "Polyclinic"] },
  { id: 9361025, name: "Wine & Spirits", synonyms: ["Liquor Store", "Off License"] },
];
const byName = (n: string) => CATS.find((c) => c.name === n)!.id;

/** Three businesses of every category, 1, 2 and 3 km east of the car, plus a second listing of the closest one. */
function placesOf(id: number): Place[] {
  const name = CATS.find((c) => c.id === id)!.name;
  const at = (km: number) => destination(CAR, 90, km * 1000);
  return [
    { name: `Far ${name}`, address: `300 Main Ave, Fargo, ND`, at: at(3), poi: true, phone: "701-555-0003", categoryIds: [id] },
    { name: `Near ${name}`, address: `100 Main Ave, Fargo, ND`, at: at(1), poi: true, phone: "701-555-0001", categoryIds: [id] },
    { name: `Near ${name} - Retail`, address: `100 Main Ave, Fargo, ND`, at: at(1.01), poi: true, categoryIds: [id] },
    { name: `Middle ${name}`, address: `200 Main Ave, Fargo, ND`, at: at(2), poi: true, phone: "701-555-0002", categoryIds: [id] },
  ];
}
const HORNBACHERS: Place = { name: "Hornbacher's", address: "2510 S University Dr, Fargo, ND 58103", at: destination(CAR, 180, 2500), poi: true, phone: "(701) 293-5444", categoryIds: [9361023] };

class KindRouter implements Router {
  categoryCalls = 0;
  nearbyCalls: number[][] = [];
  searches: string[] = [];
  routes: LatLon[] = [];
  catsDown = false;
  nearbyDown = false;
  async route(from: LatLon, to: LatLon): Promise<Route> {
    this.routes.push(to);
    return { path: [from, to], lengthM: 3000, timeS: 420, instructions: [] };
  }
  async search(q: string): Promise<Place[]> {
    this.searches.push(q);
    if (/hornbacher/i.test(q)) return [HORNBACHERS, { ...HORNBACHERS, address: "1 Other St, Fargo, ND", at: destination(CAR, 0, 4000) }];
    if (/^123 main ave$/i.test(q)) return [{ name: "123 Main Ave", address: "123 Main Ave, Fargo, ND", at: destination(CAR, 0, 1500), poi: false }];
    if (/tire/i.test(q)) return [{ name: "Name-search Tire", address: "9 Far Rd, Fargo, ND", at: destination(CAR, 0, 9000), poi: true }];
    return [];
  }
  async nearby(ids: readonly number[]): Promise<Place[]> {
    this.nearbyCalls.push([...ids]);
    if (this.nearbyDown) throw new Error("down");
    return ids.flatMap(placesOf);
  }
  async categories(): Promise<Category[]> {
    this.categoryCalls++;
    if (this.catsDown) throw new Error("down");
    return CATS;
  }
}

function setup(router = new KindRouter()) {
  const phone = new FakePhone();
  const helper = new PhoneHelper(router, phone);
  const a = new Assistant(new Planner(router, memoryKv(), new FakeCalendar()), helper, new TownEvents([]));
  const said: string[] = [];
  const nav = new Navigator(router, new ReportStore({ load: () => null, save: () => undefined }), { say: (t) => said.push(t) });
  nav.setAssistant((cmd, car) => a.handle(cmd, car), () => undefined);
  nav.setSuggestions((list) => a.offer(list));
  void nav.update({ at: CAR, headingDeg: 0, speedMps: 0, time: 0 });
  const hear = async (text: string) => {
    said.length = 0;
    await nav.hear(text);
    await nav.settle();
    return said.join(" | ");
  };
  return { router, nav, said, hear, phone, helper };
}

describe("kinds of places", () => {
  it.each([
    ["tire shop", "Tire Service"], ["tire shops", "Tire Service"], ["Tire Center", "Tire Service"], ["tire service", "Tire Service"],
    ["mexican restaurant", "Mexican Restaurant"], ["Mexican food", "Mexican Restaurant"], ["a good mexican restaurant", "Mexican Restaurant"],
    ["pharmacy", "Pharmacy"], ["pharmacies", "Pharmacy"], ["grocery store", "Grocery Store"], ["groceries", "Grocery Store"],
    ["gas station", "Gas Station"], ["gas", "Gas Station"], ["somewhere to get gas", "Gas Station"], ["dentist", "Dentist"],
    ["dentists", "Dentist"], ["pizza", "Pizzeria"], ["pizza shop", "Pizzeria"], ["hair salon", "Hairdresser"],
    ["somewhere to eat", "Restaurant"], ["restaurants", "Restaurant"], ["coffee", "Café"], ["coffee shop", "Café"], ["cafe", "Café"],
    ["café", "Café"], ["mechanic", "Repair Shop"], ["auto repair", "Repair Shop"], ["oil change", "Repair Shop"],
    ["somewhere to fix my car", "Repair Shop"], ["hotel", "Hotel"], ["somewhere to stay", "Hotel"], ["motel", "Hotel"],
    ["somewhere to buy groceries", "Grocery Store"], ["someplace to get groceries", "Grocery Store"], ["bar", "Bar"], ["somewhere to get a drink", "Bar"], ["car wash", "Car Wash"], ["carwash", "Car Wash"], ["vet", "Veterinarian"],
    ["hospital", "Hospital"], ["clinic", "Hospital"], ["liquor store", "Wine & Spirits"], ["cheap hotel", "Hotel"],
  ])("'%s' is TomTom's %s", (said, cat) => {
    expect(matchCategory(said, CATS).map((c) => c.name)).toEqual([cat]);
  });

  it.each(["Hornbacher's", "Walmart", "NDSU", "West Acres Mall", "Scheels", "1104 2nd Ave S", "Sanford Medical Center Fargo", "tire", "barn", ""])(
    "'%s' is a name, not a kind of place",
    (said) => expect(matchCategory(said, CATS)).toEqual([]),
  );

  it("keys names the same way however they're written", () => {
    expect(kindKey("Café")).toBe(kindKey("cafes"));
    expect(businessKey("OK Tire Store")).toBe(businessKey("Ok Tire Store - Retail"));
    expect(businessKey("Discount Tire (NDF 01)")).toBe(businessKey("Discount Tire"));
  });

  it("lists other businesses once each, closest first, never the one you're going to", () => {
    const pool = placesOf(7310007);
    const best = pool[1]!;
    expect(others(best, pool, CAR).map((p) => p.name)).toEqual(["Middle Tire Service", "Far Tire Service"]);
    expect(sayOthers(others(best, pool, CAR), CAR)).toMatch(/^Other places like it: 2, Middle Tire Service, 1\.2 miles\. 3, Far Tire Service, 1\.9 miles\. Say take me to the second one/);
  });
});

// Every way of asking x every kind: each one must start directions to the closest place and offer the others.
const ASKS = [
  "take me to a {k}", "take me to the nearest {k}", "i need a {k}", "where can i find a {k}", "find a {k}", "navigate to a {k}",
  "i'm looking for a {k}", "go to the closest {k}", "is there a {k} near me", "hey lil puppa take me to a {k} please",
  "where's the closest {k}", "i wanna go to a {k}", "directions to the nearest {k}", "where can i get a {k}", "we need a {k}",
];
const KINDS: [string, string][] = [
  ["tire shop", "Tire Service"], ["pharmacy", "Pharmacy"], ["dentist", "Dentist"], ["grocery store", "Grocery Store"],
  ["gas station", "Gas Station"], ["pizza place", ""], ["hair salon", "Hairdresser"], ["mexican restaurant", "Mexican Restaurant"],
  ["coffee shop", "Café"], ["mechanic", "Repair Shop"], ["hotel", "Hotel"], ["car wash", "Car Wash"], ["vet", "Veterinarian"],
  ["hospital", "Hospital"], ["liquor store", "Wine & Spirits"], ["restaurant", "Restaurant"],
];

describe("Talk: take me to a kind of place", () => {
  const cases = KINDS.filter(([, c]) => c).flatMap(([k, c]) => ASKS.map((a) => [a.replace("{k}", k), c] as const));

  it.each(cases)("'%s' goes to the closest %s and offers others", async (phrase, cat) => {
    const t = setup();
    expect(parseCommand(phrase).kind).toBe("navigate");
    const out = await t.hear(phrase);
    const id = byName(cat);
    expect(out).toContain(`The closest ${cat.toLowerCase()} is Near ${cat} at 100 Main Ave. Starting directions to Near ${cat}`);
    expect(out).toContain(`Other places like it: 2, Middle ${cat}, 1.2 miles. 3, Far ${cat}, 1.9 miles.`);
    expect(t.router.nearbyCalls[0]).toContain(id);
    expect(t.router.searches).toEqual([]);
  });

  it("a kind TomTom has no category for still uses the normal search", async () => {
    const t = setup();
    expect(await t.hear("take me to a tire place")).toContain("Starting directions to Name-search Tire");
    expect(t.router.searches).toEqual(["tire place"]);
  });

  it("then 'take me to the second one', 'the third one' and 'call the second one' use that list", async () => {
    const t = setup();
    await t.hear("take me to a tire shop");
    await t.hear("take me to the second one");
    expect(t.nav.state.destination?.name).toBe("Middle Tire Service");
    await t.hear("go to the third one");
    expect(t.nav.state.destination?.name).toBe("Far Tire Service");
    expect(await t.hear("call the second one")).toBe("Calling Middle Tire Service, 200 Main Ave.");
    expect(t.phone.calls).toEqual(["701-555-0002"]);
    expect(await t.hear("save that number")).toBe("Saved Middle Tire Service to your Google contacts.");
  });

  it("a named business also offers other places that do the same thing", async () => {
    const t = setup();
    const out = await t.hear("take me to Hornbacher's");
    expect(out).toContain("Starting directions to Hornbacher's");
    expect(out).toContain("Other places like it: 2, Near Grocery Store, 0.6 miles. 3, Middle Grocery Store, 1.2 miles. 4, Far Grocery Store, 1.9 miles.");
    expect(out).not.toMatch(/\d, Hornbacher's/);
    expect(t.router.nearbyCalls).toEqual([[9361023]]);
    await t.hear("take me to the fourth one");
    expect(t.nav.state.destination?.name).toBe("Far Grocery Store");
  });

  it("a place that isn't a business replaces the list, so 'save that number' doesn't save the last business", async () => {
    const t = setup();
    await t.hear("take me to a tire shop");
    expect(await t.hear("take me to 123 main ave")).toContain("Starting directions to 123 Main Ave");
    expect(t.helper.found).toEqual([]);
    await t.hear("save that number");
    expect(t.phone.saved).toEqual([]);
  });

  it("fetches TomTom's category list once", async () => {
    const t = setup();
    await t.hear("take me to a pharmacy");
    await t.hear("take me to a dentist");
    expect(t.router.categoryCalls).toBe(1);
  });

  it("still finds places when TomTom's category search is down", async () => {
    const r = new KindRouter();
    r.catsDown = true;
    const t = setup(r);
    const out = await t.hear("take me to a tire shop");
    expect(out).toContain("Starting directions to Name-search Tire");
    expect(out).not.toContain("Other places");
    r.catsDown = false;
    r.nearbyDown = true;
    expect(await t.hear("take me to a tire shop")).toContain("Starting directions to Name-search Tire");
    expect(await t.hear("take me to Hornbacher's")).toBe("Starting directions to Hornbacher's, 1.9 miles, about 7 minutes.");
    expect(await t.hear("save that number")).toBe("Saved Hornbacher's to your Google contacts.");
  });

  it("'find a tire shop near me' reads the closest ones with their numbers", async () => {
    const t = setup();
    const out = await t.hear("find a tire shop near me");
    expect(out).toMatch(/^I found 3 places\. 1, Near Tire Service, 0\.6 miles, .*2, Middle Tire Service, 1\.2 miles, .*3, Far Tire Service/);
    expect(t.router.routes).toEqual([]);
  });
});

describe("TomTomRouter category search", () => {
  it("asks nearbySearch for the categories around the car and keeps each place's categories", async () => {
    const urls: string[] = [];
    const fetchFn = async (u: string) => {
      urls.push(u);
      if (u.includes("poiCategories")) return new Response(JSON.stringify({ poiCategories: [{ id: 7326, name: "Pharmacy" }] }));
      return new Response(JSON.stringify({ results: [{ poi: { name: "Thrifty White", phone: "701-1", categorySet: [{ id: 7326 }] }, address: { freeformAddress: "1 A St, Fargo, ND" }, position: { lat: 46.88, lon: -96.79 } }] }));
    };
    const r = new TomTomRouter("k", fetchFn as typeof fetch);
    expect(await r.categories()).toEqual([{ id: 7326, name: "Pharmacy", synonyms: [] }]);
    const found = await r.nearby([7326, 9374], CAR);
    expect(found).toEqual([{ name: "Thrifty White", address: "1 A St, Fargo, ND", at: { lat: 46.88, lon: -96.79 }, poi: true, phone: "701-1", categoryIds: [7326] }]);
    const q = new URL(urls[1]!);
    expect(q.pathname).toBe("/search/2/nearbySearch/.json");
    expect(q.searchParams.get("categorySet")).toBe("7326,9374");
    expect(q.searchParams.get("radius")).toBe("40000");
    expect(await r.nearby([], CAR)).toEqual([]);
  });
});
