// Real Gemini: a short conversation with a follow-up and a change of subject. Runs when GEMINI_KEY is set.
import { describe, expect, it } from "vitest";
import { Conversation, GeminiBrain } from "../src/core/conversation";
import { LongMemory } from "../src/core/memory";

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

  it("keeps what it learns about the driver and uses it in a new conversation", { timeout: 120_000 }, async () => {
    const kv = new Kv();
    const gemini = new GeminiBrain(KEY, (u, i) => fetch(u, i), kv);
    const memory = new LongMemory(kv, (c, known, forgotten) => gemini.learn(c, known, forgotten));
    const c = new Conversation([gemini], kv, () => "The car is in Fargo, North Dakota.", Date.now, memory);
    await c.ask("My wife's name is Sarah and my dentist is Dr. Lee at Sanford.");
    await c.ask("Anyway, how many feet are in a mile?");
    c.forget();
    expect(await memory.learnPending()).toBe(1);
    const texts = memory.all().map((m) => m.text).join(" | ");
    expect(texts).toMatch(/Sarah/);
    expect(texts).toMatch(/Lee/);
    expect(texts).not.toMatch(/the driver/i);
    expect(memory.recentSummaries()).toHaveLength(1);
    const later = new Conversation([gemini], kv, () => "", Date.now, new LongMemory(kv));
    const r = await later.ask("What's my wife's name?");
    expect(r.text).toMatch(/Sarah/);
  });

  it("replaces an old fact when the driver corrects it", { timeout: 120_000 }, async () => {
    const kv = new Kv();
    const gemini = new GeminiBrain(KEY, (u, i) => fetch(u, i), kv);
    const memory = new LongMemory(kv, (c, known, forgotten) => gemini.learn(c, known, forgotten));
    const c = new Conversation([gemini], kv, () => "", Date.now, memory);
    c.command("remember that my primary care doctor is Dr. Lee");
    c.forget();
    await memory.learnPending();
    c.command("remember that my primary care doctor is now Dr. Park");
    c.forget();
    await memory.learnPending();
    const texts = memory.all().map((m) => m.text).join(" | ");
    expect(texts).toMatch(/Park/);
    expect(texts).not.toMatch(/Lee/);
  });

  it("leaves a fact forgotten mid-conversation out of the summary", { timeout: 120_000 }, async () => {
    const kv = new Kv();
    const gemini = new GeminiBrain(KEY, (u, i) => fetch(u, i), kv);
    const memory = new LongMemory(kv, (c, known, forgotten) => gemini.learn(c, known, forgotten));
    const c = new Conversation([gemini], kv, () => "", Date.now, memory);
    await c.ask("My sister Ana lives in Moorhead.");
    c.command("remember that my dog is called Biscuit");
    c.command("forget that my dog is called Biscuit");
    c.forget();
    await memory.learnPending();
    expect(memory.prompt("dog sister")).toMatch(/Ana/);
    expect(memory.prompt("dog sister")).not.toMatch(/Biscuit/);
  });
});
