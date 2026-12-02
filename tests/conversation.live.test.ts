// Real Gemini: a short conversation with a follow-up and a change of subject. Runs when GEMINI_KEY is set.
import { describe, expect, it } from "vitest";
import { Conversation, GeminiBrain } from "../src/core/conversation";

const KEY = process.env.GEMINI_KEY ?? "";

class Kv {
  m = new Map<string, string>();
  get = (k: string) => this.m.get(k) ?? null;
  set = (k: string, v: string) => void this.m.set(k, v);
}

describe.skipIf(!KEY)("live: Gemini conversation", () => {
  it("answers, follows up on what was said, changes subject and asks for directions", { timeout: 90_000 }, async () => {
    const kv = new Kv();
    const c = new Conversation([new GeminiBrain(KEY, (u, i) => fetch(u, i), kv)], kv, () => "It is a weekday afternoon. The car is in Fargo, North Dakota.");
    const first = await c.ask("Who wrote the book The Hobbit?");
    expect(first.text).toMatch(/Tolkien/i);
    const follow = await c.ask("What other famous books did he write?");
    expect(follow.text).toMatch(/Lord of the Rings|Silmarillion/i);
    const other = await c.ask("Different question: how many ounces are in one cup?");
    expect(other.text).toMatch(/\b8\b|eight/i);
    const go = await c.ask("I'm out of gas, can you get me to a gas station?");
    expect(go.navigate ?? "").toMatch(/gas/i);
    for (const r of [first, follow, other]) {
      expect(r.text).not.toMatch(/[*#`]|https?:/);
      expect(r.text.length).toBeLessThan(600);
    }
    expect(c.lastOutcome).toMatchObject({ ok: true, brain: "Gemini" });
  });
});
