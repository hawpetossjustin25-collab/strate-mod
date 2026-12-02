/** What the driver said, turned into one command. Wording for police is always "the hoe cakes". */
import { parseMemoryRequest } from "./memory";

// "I need a tire shop": a place, unless it answers "did you book anything?" ("I need a follow-up Friday at 3").
const NEED = /^(?:i need|i'm looking for|im looking for|i am looking for|looking for|we need|i want|i'm hungry for|im hungry for)(?: to find)? ((?:a|an|some|the nearest|the closest|a good|the best|a cheap) .+)$/;

export type EventsWhen = "today" | "tonight" | "tomorrow" | "weekend" | "week";

export type Command =
  | { kind: "navigate"; place: string; guessed?: true; need?: true; heard?: string }
  | { kind: "report" }
  | { kind: "clear" }
  | { kind: "pullOver" }
  | { kind: "stop" }
  | { kind: "resume" }
  | { kind: "howFar" }
  | { kind: "nearby" }
  | { kind: "selfTest" }
  | { kind: "addAppointment"; text: string }
  | { kind: "agenda"; day: number }
  | { kind: "removeAppointment"; what: string }
  | { kind: "events"; when: EventsWhen }
  | { kind: "readTexts" }
  | { kind: "help" }
  | { kind: "lookup"; query: string }
  | { kind: "call"; who: string }
  | { kind: "callPick"; index: number }
  | { kind: "saveContact"; index: number | null }
  | { kind: "goThere"; index: number | null }
  | { kind: "confirm"; yes: boolean; extra: string }
  | { kind: "unknown"; heard: string };

// Words people put in front of a request: "hey", "ok Strate Mod", "can you please", "I want to"...
const FILLER =
  /^(?:(?:hey|hi|hello|ok|okay|yo|um|uh|so|alright|all right|now|and|please|lil puppa|little puppa|lil pupa|lil puppy|little puppy|lil poppa|lil papa|lil pupper|lil pupa|strate mod|straight mod|state mod|strait mod|great mod|jarvis|can you|could you|would you|will you|i want you to|i need you to|i'd like you to)[, ]+)+/;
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
  NEED,
  /^where (?:can|could|do|should|would) (?:i|we) (?:get|find|buy|grab|go for) (.+)$/,
  /^(?:is there|are there|is there a|any)(?: a| an| any| some)? (.+?) (?:near me|nearby|around here|close by|close|in town)$/,
  /^(?:navigate|navigation|directions|take me|bring me)(?: me)? (.+)$/,
  /^((?:the |a )?(?:nearest|closest) .+)$/,
];
// Things a short utterance can be that are not a place, so they stay "didn't catch that".
const NOT_A_PLACE =
  /^(?:play|pause|turn|volume|louder|quieter|radio|music|song|what|why|who|when|how|is|are|am|do|does|did|can|could|should|will|thanks|thank|hello|hi|hey|yes|yeah|no|nope|ok|okay|help|repeat|say|tell|call|text|open|close|start|cancel|stop|never|nothing|i|it|that|this)\b/;
const MAX_GUESS_WORDS = 6;
/** Words that make a short sentence a question or conversation, not a place ("can you explain how engines work"). */
const CONVERSATIONAL =
  /\b(?:explain|describe|teach|joke|jokes|story|stories|riddle|fact|facts|think|thinks|mean|means|meaning|opinion|believe|feel|feeling|talk|chat|recommend|suggest|history|weather|difference|bored|lonely|remember|forget|favorite|favourite)\b|\bi (?:like|love|hate|prefer)\b|\bmy [\w']+(?: [\w']+)? (?:is|are|was|were|has|have|plays|likes|loves|hates|works|lives|goes)\b|\bmy (?:son|daughter|wife|husband|kids?|mom|mother|dad|father|brother|sister|boyfriend|girlfriend|grandma|grandpa|boss|dog|cat)\b/;
const HOE_CAKES = /\b(?:the )?ho(?:e|w|ll)?[ -]?cakes?\b/;

export function normalize(heard: string): string {
  return heard
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9#&' ,.:/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,]+$/, "");
}

/** Ending the conversation: "start over", "new conversation", "forget that". */
export const START_OVER = /^(?:start over|new conversation|forget (?:that|it|this conversation|what i said)|change the subject)$/;

/** request() keeping the driver's capitals, for words that are kept ("remember my wife is Sarah"). */
export function asked(heard: string): string {
  return heard
    .trim()
    .replace(/[’']/g, "'")
    .replace(/[.!?]+$/, "")
    .replace(new RegExp(FILLER.source, "i"), "")
    .replace(new RegExp(TRAILING.source, "i"), "")
    .trim();
}

/** What was asked without wake words, filler or "please": "Hey Lil Puppa, start over please" is "start over". */
export function request(heard: string): string {
  return normalize(heard).replace(FILLER, "").replace(TRAILING, "").trim();
}

/** Typed text that is a place to go: a short guessed name or address goes straight to the map, not the conversation. */
export function typedPlace(cmd: Command): cmd is Extract<Command, { kind: "unknown" | "navigate" }> {
  return cmd.kind === "unknown" || (cmd.kind === "navigate" && cmd.guessed === true);
}

/** Typed text that is a question rather than a place, which the conversation answers when a brain is reachable. */
const TYPED_QUESTION = /\?\s*$|^(?:what|what's|why|who|who's|when|how|is|are|can|could|would|will|tell|do|does|did|explain|hi|hello|hey)\b/i;

/** Where-box text that goes straight to the map; memory requests and (with a brain) questions go to Talk instead. */
export function typedForMap(text: string, canTalk: boolean): boolean {
  if (!typedPlace(parseCommand(text)) || parseMemoryRequest(asked(text)) || START_OVER.test(request(text))) return false;
  return !(canTalk && (TYPED_QUESTION.test(text) || CONVERSATIONAL.test(request(text))));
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
  // "Bring back my memories", "erase my memories": for memory, which Talk handles, never a place.
  if (parseMemoryRequest(req)) return { kind: "unknown", heard };
  if (/^(?:stop|cancel|end|quit|exit)(?: the| my)? (?:navigation|directions|route|navigating|trip)$|^(?:stop|cancel)$/.test(req)) {
    return { kind: "stop" };
  }
  if (/^(?:resume|start rerouting|reroute again|keep going|resume rerouting)$/.test(req)) return { kind: "resume" };
  if (/\b(?:how far|how long|when do i get there|eta|time left|when will i arrive|when do we arrive)\b/.test(req)) return { kind: "howFar" };
  const assist = parseAssist(s, req);
  if (assist) return assist;
  for (const re of NAVIGATE) {
    const place = cleanPlace(re.exec(req)?.[1]);
    if (place) return re === NEED ? { kind: "navigate", place, need: true } : { kind: "navigate", place };
  }
  const words = req.split(" ").length;
  if (req && words <= MAX_GUESS_WORDS && !NOT_A_PLACE.test(req) && !CONVERSATIONAL.test(req)) {
    const place = cleanPlace(req);
    if (place) return { kind: "navigate", place, guessed: true, heard };
  }
  return { kind: "unknown", heard };
}

const ORDINALS: Record<string, number> = {
  first: 0, "1st": 0, one: 0, "1": 0, second: 1, "2nd": 1, two: 1, "2": 1, third: 2, "3rd": 2, three: 2, "3": 2,
  fourth: 3, "4th": 3, four: 3, "4": 3, fifth: 4, "5th": 4, five: 4, "5": 4, last: -1,
};
const ORD = `(${Object.keys(ORDINALS).join("|")})`;
const PICK = new RegExp(`^(?:the )?(?:${ORD} one|number ${ORD}|${ORD} (?:place|result|business|number|option))$`);
const IT = /^(?:it|them|that|this|that one|this one|that number|this number|that place|there|that business|him|her)$/;
const CONTACTS = "(?:my )?(?:contacts?|contact list|phone|phone book|address book)";
const YES = /^(?:yes|yeah|yea|yep|yup|sure|ok|okay|please do|do it|(?:add|save) it(?! (?:to|in|into|on) )|go ahead|sounds good|i did|correct|right)\b[ ,.]*(.*)$/;
const NO = /^(?:no|nope|nah|never ?mind|nothing|not really|no thanks|don't|i didn't|cancel that)\b/;

/** Which of a list was meant: "the first one", "number 2"; null for "it" or "that". */
export function pick(text: string): number | null | undefined {
  const t = text.replace(/^(?:the )/, "").trim();
  if (!t || IT.test(t)) return null;
  const m = PICK.exec(text.trim()) ?? PICK.exec(t);
  if (!m) return undefined;
  return ORDINALS[(m[1] ?? m[2] ?? m[3])!]!;
}

/** The planner, phone, texts and town events. Null when it's none of those. */
function parseAssist(s: string, req: string): Command | null {
  if (/^(?:ok|okay)$/.test(s)) return { kind: "confirm", yes: true, extra: "" };
  const yes = YES.exec(req);
  if (yes) return { kind: "confirm", yes: true, extra: yes[1]!.trim() };
  if (NO.test(req) && req.split(" ").length <= 4) return { kind: "confirm", yes: false, extra: "" };

  if (/^(?:remind me|set (?:a |an |me a )?(?:reminder|appointment)|add (?:an? |my )?(?:appointment|reminder)|make (?:an? |me an? )?(?:appointment|reminder)|new (?:appointment|reminder)|schedule|book (?:an? |my )?(?:appointment|reservation)|put .+ (?:on|in) my (?:calendar|planner|schedule)|add .+ to my (?:calendar|planner|schedule|appointments)|i (?:have|got|'ve got|ve got) (?:an? |my )?(?:.+ )?(?:appointment|appt|meeting|interview|reservation)\b)/.test(req)) {
    return { kind: "addAppointment", text: req };
  }
  const remove = /^(?:cancel|delete|remove|clear|take off|get rid of)(?: my| the)? (.+?) (?:appointment|reminder|meeting)s?(?: (?:from|off) my (?:calendar|planner))?$/.exec(req) ??
    /^(?:take|remove|delete) (?:my |the )?(.+?) (?:off|from) my (?:calendar|planner|schedule|appointments)$/.exec(req);
  if (remove) return { kind: "removeAppointment", what: remove[1]! };
  if (/\b(?:appointments?|my planner|my schedule|my calendar|my agenda|my day)\b/.test(req) &&
      /^(?:what|whats|what's|when|do i|read|any|tell|show|how|is there|are there|check|list|go over)\b/.test(req)) {
    return { kind: "agenda", day: /\btomorrow\b/.test(req) ? 1 : 0 };
  }
  if (/^what (?:do|have) i (?:got|have)(?: going on| planned| on| left)?(?: today| tomorrow)?$|^what's next$|^whats next$/.test(req)) {
    return { kind: "agenda", day: /\btomorrow\b/.test(req) ? 1 : 0 };
  }
  if (/\b(?:going on|happening|to do|events?|concerts?|shows|games? tonight|festivals?)\b/.test(req) &&
      /\b(?:town|fargo|moorhead|tonight|today|tomorrow|weekend|this week|around here|near me|nearby|in the area|concerts?|events?|happening|going on)\b/.test(req) &&
      /^(?:what|whats|what's|any|is there|are there|anything|something|tell|find|show|read|list)\b/.test(req)) {
    const when: EventsWhen = /\bweekend\b/.test(req) ? "weekend" : /\btomorrow\b/.test(req) ? "tomorrow" : /\btonight\b/.test(req) ? "tonight" : /\bweek\b/.test(req) ? "week" : "today";
    return { kind: "events", when };
  }
  if (/^(?:help|help me|what can you do|what do you do|what are you|who are you|how do(?:es)? (?:this|you|it) work|what can i (?:say|ask)|tell me what you can do)$/.test(req)) {
    return { kind: "help" };
  }
  if (/^(?:read|check|play|any|do i have any|did i get any|what are)(?: me)?(?: my| the)?(?: new| last| latest| unread)? (?:texts?|text messages?|messages?)\b|^read (?:it|that|that text|that message) again$|^what did (?:it|that text|the text) say$/.test(req)) {
    return { kind: "readTexts" };
  }

  const save = new RegExp(`^(?:save|add|put|store|keep)(?: (.+?))?(?: (?:to|in|into|on) ${CONTACTS})?$`).exec(req);
  if (save && (/\b(?:save|store)\b/.test(req.split(" ")[0]!) || new RegExp(`(?:to|in|into|on) ${CONTACTS}$`).test(req))) {
    const what = (save[1] ?? "").replace(/ (?:number|contact|phone number|business|place)$/, "").trim();
    const i = pick(what);
    if (i !== undefined) return { kind: "saveContact", index: i };
    if (/^(?:the )?(?:number|contact|phone number)$/.test(what)) return { kind: "saveContact", index: null };
  }
  const go = new RegExp(`^(?:take me|go|navigate|drive|get me|bring me|directions|head|let's go|lets go|start directions)(?: (?:there|to it|to that one|to that place|to (?:the )?${ORD} one))$`).exec(req);
  if (go) return { kind: "goThere", index: go[1] ? ORDINALS[go[1]]! : null };
  if (/^(?:let's go|lets go) there$|^take me$/.test(req)) return { kind: "goThere", index: null };

  const lookup =
    /^(?:what's|what is|whats|get me|give me|find me|find|look up|search for|i need|tell me)? ?(?:the |a )?(?:phone )?numbers? (?:for|of|to) (?:the |a |an )?(.+)$/.exec(req) ??
    /^(?:find|look up|search for|get|i need)(?: me)?(?: a| an| some| the)? (.+?)(?:'s)? (?:phone number|number|numbers|to call)$/.exec(req) ??
    /^(?:find|look up|search for)(?: me)? (?:a |an |some )(.+?) (?:near me|nearby|around here|close by|in town)$/.exec(req) ??
    /^(?:who can i call for|i need to call) (?:a |an )?(.+)$/.exec(req);
  if (lookup) return { kind: "lookup", query: lookup[1]!.replace(TRAILING, "").trim() };

  const call = /^(?:call|dial|phone|ring|facetime)(?: up)? (.+?)(?: a call| a ring| up| for me)?$/.exec(req) ?? /^give (.+?) a (?:call|ring)$/.exec(req) ?? /^(?:make a call to|place a call to|get) (.+?)(?: on the phone)$/.exec(req);
  if (call) {
    const who = call[1]!.trim();
    const i = pick(who);
    if (i !== undefined) return i === null ? { kind: "callPick", index: 0 } : { kind: "callPick", index: i };
    return { kind: "call", who };
  }
  return null;
}

function cleanPlace(raw: string | undefined): string {
  return (raw ?? "")
    .replace(TRAILING, "")
    .replace(/^(?:a good|a cheap|the best|the|a|an|some|any) /, "")
    .replace(/[,.?]+$/, "")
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
