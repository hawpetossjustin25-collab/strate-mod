// "Hello, I'm Lil Puppa" on the first open, then on every 4th open after that (1, 5, 9, ...).
import type { KeyValue } from "./radio";

export const APP_NAME = "Lil Puppa";
export const GREETING = `Hello, I'm ${APP_NAME}.`;
/** Opens between greetings, not counting the one that greets. */
export const QUIET_OPENS = 3;
const KEY = "lil-puppa.opens";

/** Counts this open and returns the greeting when it's time for one, otherwise null. */
export function greetOnOpen(kv: KeyValue): string | null {
  const before = Number(kv.get(KEY));
  const opens = Number.isFinite(before) && before >= 0 ? Math.floor(before) : 0;
  kv.set(KEY, String(opens + 1));
  return opens % (QUIET_OPENS + 1) === 0 ? GREETING : null;
}
