// Turns a spoken destination into a search that finds the right place around Fargo-Moorhead. Phone speech
// recognition often splits or misspells local names ("horn bakers" for Hornbacher's), and TomTom's fuzzy search
// then lands on a street address instead of the store, so local names are mapped to what TomTom knows.
import { distanceM, miles, type LatLon } from "./geo";
import type { Category, Place, Router } from "./tomtom";

/** [what the phone may hear, what to search for]. Checked in order, whole words only. */
export const LOCAL_NAMES: readonly (readonly [RegExp, string])[] = [
  [/\bhorn ?(?:bach|back|bak|bock|beck|bach)(?:ers'|er's|ers|er)(?![a-z'])|\bhorn ?bakery\b/, "Hornbacher's"],
  [/\bwest ?acres?(?: (?:mall|shopping center|shopping centre))?\b/, "West Acres Mall"],
  [/\bcash ?-?wise\b/, "Cash Wise"],
  [/\b(?:sheels|schells|scheel's|scheels)\b/, "Scheels"],
  [/\b(?:n ?d ?s ?u|north dakota state(?: university)?)\b/, "NDSU"],
  [/\b(?:m ?s ?u ?m|m ?s ?u moorhead|minnesota state(?: university)? moorhead|moorhead state(?: university)?)\b/, "Minnesota State University Moorhead"],
  [/\bconcordia(?! college)\b/, "Concordia College"],
  [/\bfargo ?dome\b|^dome$/, "Fargodome"],
  [/^(?:hector(?: international)?(?: airport)?|fargo airport|airport)$/, "Hector International Airport"],
  [/^sanford(?: (?:hospital|medical center|er|emergency room|emergency|in fargo))?$/, "Sanford Medical Center Fargo"],
  [/^essentia(?: (?:hospital|health|in fargo))?$/, "Essentia Health Fargo"],
  [/\b(?:wal ?-?mart|wall ?mart)\b/, "Walmart"],
  [/\b(?:hy ?-?vee|high ?vee|hi ?vee|high v)\b/, "Hy-Vee"],
  [/\b(?:sun ?mart)\b/, "SunMart"],
  [/\b(?:menards|menard's|minards|menard)\b/, "Menards"],
  [/\b(?:mc ?donald'?s|mickey d'?s)\b/, "McDonald's"],
  [/\bred river zoo\b/, "Red River Zoo"],
  [/^(?:a |the )?(?:gas|gas station|fuel|gas stop)$/, "gas station"],
];

const NEAREST = /\b(?:nearest|closest|nearby|near me|close by|close to me|around here|near here)\b/;

export interface PlaceQuery {
  /** What goes to TomTom search. */
  query: string;
  /** "the nearest gas station": pick the closest match instead of TomTom's best match. */
  nearest: boolean;
}

export function resolvePlace(spoken: string): PlaceQuery {
  let s = spoken.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
  const nearest = NEAREST.test(s);
  s = s.replace(NEAREST, " ").replace(/^(?:the|a|an) /, "").replace(/\s+/g, " ").trim();
  for (const [heard, name] of LOCAL_NAMES) {
    if (heard.test(s)) {
      s = s.replace(heard, name);
      break;
    }
  }
  return { query: s.replace(/^(?:the|a|an) /, "").trim() || spoken.trim(), nearest };
}

/**
 * Orders search results: for a name search, a named place or a street or city that matches every word asked for
 * beats a bare address that doesn't, and "nearest" goes by distance.
 */
export function rankPlaces(found: readonly Place[], q: PlaceQuery, car: LatLon, isPoi: (p: Place) => boolean): Place[] {
  const byName = !/\d/.test(q.query);
  const asked = words(q.query);
  return found
    .map((p, i) => ({ p, i, d: distanceM(car, p.at), poi: isPoi(p) || (asked.length > 0 && hasAll(p, asked)) }))
    .sort((a, b) => (byName ? Number(b.poi) - Number(a.poi) : 0) || (q.nearest ? a.d - b.d : a.i - b.i))
    .map((x) => x.p);
}

const IGNORED_WORDS = new Set(["the", "and", "ave", "avenue", "st", "street", "dr", "drive", "rd", "road", "blvd", "n", "s", "e", "w", "fargo", "moorhead", "nd", "mn", "north", "dakota", "minnesota"]);
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w.length > 1 && !IGNORED_WORDS.has(w));

/**
 * Whether a result can be what was asked for. TomTom's fuzzy search always returns something, so a bare street
 * address for a name search must share a real word with it ("Main Ave" for "main avenue"), or it is a sound-alike.
 */
export function plausible(p: Place, q: PlaceQuery, isPoi: (p: Place) => boolean): boolean {
  const asked = words(q.query);
  // A city alone ("Fargo") has nothing left to compare once city names are ignored.
  if (/\d/.test(q.query) || isPoi(p) || !asked.length) return true;
  const have = placeWords(p);
  return asked.some((w) => have.has(w));
}

const placeWords = (p: Place) => new Set([...words(p.name), ...words(p.address)]);
const hasAll = (p: Place, asked: readonly string[]) => {
  const have = placeWords(p);
  return asked.every((w) => have.has(w));
};

const HOME = /^(?:my )?(?:home|house|place|work|job)$/;
export const isSavedPlaceWord = (place: string) => HOME.test(place.trim().toLowerCase());

// ---- kinds of places: "take me to a tire shop", "where can I get gas", "find a dentist near me" ----------------------

/** Everyday ways of asking for a kind of place, mapped to one of TomTom's category names or synonyms. */
export const KIND_WORDS: readonly (readonly [RegExp, string])[] = [
  [/^(?:somewhere|some place|someplace|place) to eat$|^(?:food|something to eat|bite to eat)$/, "restaurant"],
  [/^(?:somewhere|some place|someplace|place) to (?:get|buy) (?:gas|fuel)$|^(?:gas|fuel|gas station)$/, "gas station"],
  [/^(?:somewhere|some place|someplace|place) to (?:get|grab) (?:a )?coffee$|^coffee(?: shop| place| house)?$/, "cafe"],
  [/^(?:auto|car) (?:repair|mechanic|repair shop)$|^mechanic$|^(?:somewhere|some place|someplace|place) to (?:fix|repair) (?:my|the) car$|^(?:my )?oil changed?$|^oil change(?: place)?$/, "repair shop"],
  [/^(?:somewhere|some place|someplace|place) to (?:stay|sleep)$|^motel$/, "hotel"],
  [/^(?:somewhere|some place|someplace|place) to (?:get|grab) a drink$/, "bar"],
  [/^(?:somewhere|some place|someplace|place) to (?:get|buy) grocer(?:y|ies)$|^grocer(?:y|ies)$/, "grocery store"],
];
/** How many other places like it are read out after directions start. */
export const MAX_OTHERS = 3;

const ADJECTIVES = /^(?:good|nice|cheap|best|decent|local|close|open) /;

function singular(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/** A name or what was said, lower case, without accents or punctuation, each word singular. */
export function kindKey(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9& ]/g, " ")
    .split(" ")
    .filter(Boolean)
    .map(singular)
    .join(" ");
}

/** TomTom categories that are exactly what was asked for ("tire shops" is Tire Service); none for a name. */
export function matchCategory(query: string, cats: readonly Category[]): Category[] {
  let k = kindKey(query).replace(/^(?:the|a|an|some|any) /, "");
  while (ADJECTIVES.test(k)) k = k.replace(ADJECTIVES, "");
  for (const [heard, kind] of KIND_WORDS) {
    if (heard.test(k)) {
      k = kindKey(kind);
      break;
    }
  }
  if (!k) return [];
  return cats.filter((c) => kindKey(c.name) === k || c.synonyms.some((syn) => kindKey(syn) === k));
}

const categoryCache = new WeakMap<Router, Promise<Category[]>>();

/** TomTom's category list, fetched once per router; empty when the router has none or the fetch fails. */
export async function categoriesOf(router: Router): Promise<Category[]> {
  if (!router.categories) return [];
  let list = categoryCache.get(router);
  if (!list) {
    list = router.categories();
    categoryCache.set(router, list);
    list.catch(() => categoryCache.delete(router));
  }
  try {
    return await list;
  } catch {
    return [];
  }
}

const byDistance = (places: readonly Place[], car: LatLon) =>
  places.map((p) => ({ p, d: distanceM(car, p.at) })).sort((a, b) => a.d - b.d).map((x) => x.p);

/** One key per business, so two listings of the same store ("OK Tire Store", "Ok Tire Store - Retail") count once. */
export const businessKey = (name: string) =>
  name.toLowerCase().replace(/\([^)]*\)|#\s*\d+|\s-\s.*$|\b(?:store|retail|inc|llc|co)\b/g, "").replace(/[^a-z0-9]/g, "");

/**
 * When what was said is a kind of place, the places of that kind nearest the car, closest first. Null when it's a
 * name (or the router can't search by category), so the normal name search runs. Throws if TomTom can't be reached.
 */
export async function findKind(router: Router, query: string, car: LatLon): Promise<{ kind: string; places: Place[] } | null> {
  if (!router.nearby) return null;
  const cats = matchCategory(query, await categoriesOf(router));
  if (!cats.length) return null;
  const places = byDistance((await router.nearby(cats.map((c) => c.id), car)).filter((p) => p.poi !== false), car);
  return places.length ? { kind: cats[0]!.name, places } : null;
}

/** Other businesses from the pool (different names), closest first. */
export function others(best: Place, pool: readonly Place[], car: LatLon, max = MAX_OTHERS): Place[] {
  const seen = new Set([businessKey(best.name)]);
  const out: Place[] = [];
  for (const p of byDistance(pool, car)) {
    const k = businessKey(p.name);
    if (p.poi === false || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

/** Places that do the same thing as `best`: from the pool, or else TomTom's places in the same categories. */
export async function placesLike(router: Router, best: Place, pool: readonly Place[], car: LatLon): Promise<Place[]> {
  let found = others(best, pool, car);
  if (!found.length && best.categoryIds?.length && router.nearby) found = others(best, await router.nearby(best.categoryIds, car), car);
  return found;
}

/** "Other places like it: 2, Tires Plus, 1.2 miles. 3, ..." numbered after the one directions go to. */
export function sayOthers(list: readonly Place[], car: LatLon): string {
  const lines = list.map((p, i) => `${i + 2}, ${p.name}, ${miles(distanceM(car, p.at))}.`);
  return `Other places like it: ${lines.join(" ")} Say take me to the second one to go there instead, or call the first one.`;
}

/** The street part of an address ("2510 S University Dr"), or "" when it doesn't start with a number. */
export const streetOf = (address: string) => {
  const first = address.split(",")[0]!.trim();
  return /^\d/.test(first) ? first : "";
};
