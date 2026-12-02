// Turns a spoken destination into a search that finds the right place around Fargo-Moorhead. Phone speech
// recognition often splits or misspells local names ("horn bakers" for Hornbacher's), and TomTom's fuzzy search
// then lands on a street address instead of the store, so local names are mapped to what TomTom knows.
import { distanceM, type LatLon } from "./geo";
import type { Place } from "./tomtom";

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
