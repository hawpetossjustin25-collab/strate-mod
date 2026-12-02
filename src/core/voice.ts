/** What the driver said, turned into one command. Wording for police is always "the hoe cakes". */
export type Command =
  | { kind: "navigate"; place: string }
  | { kind: "report" }
  | { kind: "clear" }
  | { kind: "pullOver" }
  | { kind: "stop" }
  | { kind: "resume" }
  | { kind: "howFar" }
  | { kind: "nearby" }
  | { kind: "selfTest" }
  | { kind: "unknown"; heard: string };

const NAVIGATE = /^(?:hey strate mod[, ]*)?(?:please )?(?:navigate|take me|directions|drive|go|get me|route me|bring me|show me the way)(?: me)?(?: over)? (?:to|towards|toward) (?:the )?(.+)$/;
const HOE_CAKES = /\b(?:the )?ho(?:e|w|ll)?[ -]?cakes?\b/;

export function normalize(heard: string): string {
  return heard
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9#&' ,.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,]+$/, "");
}

export function parseCommand(heard: string): Command {
  const s = normalize(heard);
  if (!s) return { kind: "unknown", heard };
  if (/\b(?:pull(?:ing)? (?:me )?over|being pulled over|lights behind me|getting pulled over)\b/.test(s)) {
    return { kind: "pullOver" };
  }
  if (HOE_CAKES.test(s)) {
    if (/\b(?:gone|left|clear(?:ed)?|not there|no longer|aren't there|moved)\b/.test(s)) return { kind: "clear" };
    if (/\b(?:any|anything|around|near(?:by)?|close)\b.*\?|^(?:are|any|where)\b/.test(s)) return { kind: "nearby" };
    return { kind: "report" };
  }
  if (/\b(?:self[ -]?test|system check|health check|test yourself|dark rsi|diagnostics?)\b/.test(s)) return { kind: "selfTest" };
  const nav = NAVIGATE.exec(s);
  if (nav?.[1]) return { kind: "navigate", place: nav[1].trim() };
  if (/^(?:stop|cancel|end|quit)(?: the)? (?:navigation|directions|route|navigating)$|^(?:stop|cancel)$/.test(s)) {
    return { kind: "stop" };
  }
  if (/^(?:resume|start rerouting|reroute again|keep going)$/.test(s)) return { kind: "resume" };
  if (/\b(?:how far|how long|when do i get there|eta|time left|arrive)\b/.test(s)) return { kind: "howFar" };
  return { kind: "unknown", heard };
}
