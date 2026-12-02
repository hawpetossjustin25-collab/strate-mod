/** What the driver said, turned into one command. Wording for police is always "the hoe cakes". */
export type Command =
  | { kind: "navigate"; place: string; guessed?: true }
  | { kind: "report" }
  | { kind: "clear" }
  | { kind: "pullOver" }
  | { kind: "stop" }
  | { kind: "resume" }
  | { kind: "howFar" }
  | { kind: "nearby" }
  | { kind: "selfTest" }
  | { kind: "unknown"; heard: string };

// Words people put in front of a request: "hey", "ok Strate Mod", "can you please", "I want to"...
const FILLER =
  /^(?:(?:hey|hi|hello|ok|okay|yo|um|uh|so|alright|all right|now|and|please|strate mod|straight mod|state mod|strait mod|great mod|jarvis|can you|could you|would you|will you|i want you to|i need you to|i'd like you to)[, ]+)+/;
const TRAILING = /(?:[, ]+(?:please|now|right now|for me|thanks|thank you|asap|real quick|quick))+$/;
const TO = "(?:to|towards|toward|into|over to|out to|on over to)";
const NAVIGATE: readonly RegExp[] = [
  new RegExp(
    `^(?:i want to|i wanna|i need to|i gotta|i got to|i have to|i'd like to|i would like to|let's|lets|let us|we need to|we want to|we're|were|i'm|im|i am)? ?(?:go|head|drive|get|going|heading|driving|ride|run|swing by|stop by)(?: over| out| back| on)? ${TO} (.+)$`,
  ),
  new RegExp(
    `^(?:start |begin |give me |get me |find |show me |pull up |set )?(?:navigate|navigating|navigation|directions|direction|a route|route|routing|the route|the way|take|bring|drive|get|guide|lead|show|steer|carry)(?: me| us)?(?: the| some)?(?: way| directions| a route| the route| route| navigation)?(?: over)? ${TO} (.+)$`,
  ),
  /^(?:set|change|make)(?: the| my| a)? (?:destination|route|address|stop) (?:to|for|as) (.+)$/,
  /^(?:i want to |i need to |i gotta |let's |lets )?(?:swing|stop|run|pop) (?:by|over to|over by) (.+)$/,
  /^how (?:do|can|would|should) (?:i|we) (?:get|go|drive) to (.+)$/,
  /^(?:what's|what is|whats) the (?:way|route|best way|fastest way) to (.+)$/,
  /^(?:where is|where's|wheres|find me|find|search for|look up|locate)(?: the| a| an)? (.+)$/,
  /^(?:navigate|navigation|directions|take me|bring me)(?: me)? (.+)$/,
  /^((?:the |a )?(?:nearest|closest) .+)$/,
];
// Things a short utterance can be that are not a place, so they stay "didn't catch that".
const NOT_A_PLACE =
  /^(?:play|pause|turn|volume|louder|quieter|radio|music|song|what|why|who|when|how|is|are|am|do|does|did|can|could|should|will|thanks|thank|hello|hi|hey|yes|yeah|no|nope|ok|okay|help|repeat|say|tell|call|text|open|close|start|cancel|stop|never|nothing|i|it|that|this)\b/;
const MAX_GUESS_WORDS = 6;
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
  const req = s.replace(FILLER, "").replace(TRAILING, "").trim();
  if (/^(?:stop|cancel|end|quit|exit)(?: the| my)? (?:navigation|directions|route|navigating|trip)$|^(?:stop|cancel)$/.test(req)) {
    return { kind: "stop" };
  }
  if (/^(?:resume|start rerouting|reroute again|keep going|resume rerouting)$/.test(req)) return { kind: "resume" };
  if (/\b(?:how far|how long|when do i get there|eta|time left|when will i arrive|when do we arrive)\b/.test(req)) return { kind: "howFar" };
  for (const re of NAVIGATE) {
    const place = cleanPlace(re.exec(req)?.[1]);
    if (place) return { kind: "navigate", place };
  }
  const words = req.split(" ").length;
  if (req && words <= MAX_GUESS_WORDS && !NOT_A_PLACE.test(req)) {
    const place = cleanPlace(req);
    if (place) return { kind: "navigate", place, guessed: true };
  }
  return { kind: "unknown", heard };
}

function cleanPlace(raw: string | undefined): string {
  return (raw ?? "")
    .replace(TRAILING, "")
    .replace(/^(?:the|a|an) /, "")
    .replace(/[,.]+$/, "")
    .trim();
}

/** Picks the alternative the phone heard that makes a command: a clear destination first, then any command. */
export function bestCommand(alternatives: readonly string[]): Command {
  const all = alternatives.filter((a) => a.trim()).map(parseCommand);
  return (
    all.find((c) => c.kind !== "unknown" && !(c.kind === "navigate" && c.guessed)) ??
    all.find((c) => c.kind !== "unknown") ??
    all[0] ?? { kind: "unknown", heard: "" }
  );
}
