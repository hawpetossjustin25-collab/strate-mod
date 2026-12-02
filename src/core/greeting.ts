// The first open explains what Lil Puppa does; after that "Hello, I'm Lil Puppa" on every 4th open (5, 9, 13, ...).
import type { KeyValue } from "./radio";

export const APP_NAME = "Lil Puppa";
export const GREETING = `Hello, I'm ${APP_NAME}.`;
/** Said on the very first open, and when asked "what can you do". */
export const INTRO =
  `Hello, I'm ${APP_NAME}, your driving helper for Fargo-Moorhead. ` +
  "Press Talk and tell me where to go, like take me to Hornbacher's. " +
  "I watch for the hoe cakes on the road ahead and steer you around them on normal roads. " +
  "I play Atlanta radio and turn it down when I talk. " +
  "I keep your appointments, like remind me dentist tomorrow at 3 at Sanford, and tell you when to leave. " +
  "I can find a business's number, call your contacts, save numbers to your Gmail contacts, and read your texts out loud. " +
  "Ask what's going on in town for concerts and events. " +
  "Say what can you do any time to hear this again.";

/** Opens between greetings, not counting the one that greets. */
export const QUIET_OPENS = 3;
const KEY = "lil-puppa.opens";

/** Counts this open and returns the greeting when it's time for one, otherwise null. */
export function greetOnOpen(kv: KeyValue): string | null {
  const before = Number(kv.get(KEY));
  const opens = Number.isFinite(before) && before >= 0 ? Math.floor(before) : 0;
  kv.set(KEY, String(opens + 1));
  if (opens === 0) return INTRO;
  return opens % (QUIET_OPENS + 1) === 0 ? GREETING : null;
}
