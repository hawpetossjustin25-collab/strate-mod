// Long-term memory kept inside the app: remembering, recall for the brains, the look back after a conversation,
// forgetting, erase with confirmation and bring back, and rollback to the last good copy when the store is damaged.
import { describe, expect, it } from "vitest";
import { BrainError, Conversation, GeminiBrain, type Brain, type BrainReply, type FetchFn, type Turn } from "../src/core/conversation";
import { BACKUP_KEY, ERASE_CONFIRM_MS, LongMemory, MAX_MEMORIES, MAX_PENDING, MEMORY_KEY, memoryCheck, parseMemoryRequest, secondPerson, type Learned, type Line } from "../src/core/memory";
import { parseCommand } from "../src/core/voice";

class Kv {
  m = new Map<string, string>();
  get = (k: string) => this.m.get(k) ?? null;
  set = (k: string, v: string) => void this.m.set(k, v);
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conv = (...said: string[]): Line[] => said.map((text, i) => ({ role: i % 2 ? "model" : "user", text, at: 1000 + i }));

class EchoBrain implements Brain {
  readonly name = "Echo";
  contexts: string[] = [];
  constructor(private readonly fn: (turns: readonly Turn[]) => BrainReply = () => ({ text: "ok" })) {}
  ready = () => true;
  ping = async () => undefined;
  async reply(turns: readonly Turn[], context: string): Promise<BrainReply> {
    this.contexts.push(context);
    return this.fn(turns);
  }
}

describe("LongMemory", () => {
  it("keeps what the driver says across a restart", () => {
    const kv = new Kv();
    new LongMemory(kv).remember("Your wife's name is Sarah", "person", "you");
    const again = new LongMemory(kv);
    expect(again.all().map((m) => m.text)).toEqual(["Your wife's name is Sarah"]);
    expect(again.loadedFrom).toBe("main");
  });

  it("updates a repeated memory instead of keeping two", () => {
    const m = new LongMemory(new Kv());
    m.remember("Your favorite food is tacos");
    m.remember("your favorite food is tacos.");
    expect(m.all()).toHaveLength(1);
  });

  it("keeps similar memories about different people apart", () => {
    const m = new LongMemory(new Kv());
    m.remember("Your son Alex plays hockey on Fridays");
    m.remember("Your son Ben plays hockey on Fridays");
    expect(m.all()).toHaveLength(2);
  });

  it("a learned memory that repeats the driver's words leaves them as the driver said them", () => {
    const m = new LongMemory(new Kv());
    m.remember("Your wife's name is Sarah", "person", "you");
    m.apply({ summary: "", memories: [{ replaces: 0, text: "Your wife name is Sarah", kind: "person", importance: 3 }] });
    expect(m.all()).toEqual([expect.objectContaining({ text: "Your wife's name is Sarah", source: "you" })]);
  });

  it("puts the memories that fit the question first in the brain's instructions", () => {
    let t = 0;
    const m = new LongMemory(new Kv(), null, () => t);
    m.remember("Your dentist is Dr. Lee at Sanford", "person", "learned", 2);
    m.remember("Your favorite food is tacos", "preference", "learned", 2);
    m.remember("Your wife's name is Sarah", "person", "you", 5);
    t = 5000;
    expect(m.recall("where is my dentist", 1)[0]!.text).toMatch(/dentist/);
    const p = m.prompt("who is my dentist");
    expect(p).toMatch(/What you remember about the driver/);
    expect(p).toMatch(/Sarah/);
    expect(p).toMatch(/tacos/);
    expect(m.all().every((x) => x.used === 5000)).toBe(true);
  });

  it("is empty for the brain when nothing is remembered", () => {
    expect(new LongMemory(new Kv()).prompt("hi")).toBe("");
  });

  it("forgets the memory that matches and nothing else", () => {
    const m = new LongMemory(new Kv());
    m.remember("Your wife's name is Sarah");
    m.remember("Your dog is called Max");
    expect(m.forget("my dog is called max")?.text).toBe("Your dog is called Max");
    expect(m.forget("my boat")).toBeNull();
    expect(m.all().map((x) => x.text)).toEqual(["Your wife's name is Sarah"]);
  });

  it("doesn't forget a memory that only shares a place name with what was said", () => {
    const m = new LongMemory(new Kv());
    m.remember("You work at Sanford");
    expect(m.forget("my dentist visit at Sanford")).toBeNull();
    expect(m.forget("that I work at Sanford")?.text).toBe("You work at Sanford");
  });

  it("forgets the memory most about what was said when two match equally", () => {
    const m = new LongMemory(new Kv());
    m.remember("Your dog's name tag says Buddy from the shelter");
    m.remember("Your dog's real name is Max");
    expect(m.forget("my dog's actual name")?.text).toBe("Your dog's real name is Max");
    expect(m.all().map((x) => x.text)).toEqual(["Your dog's name tag says Buddy from the shelter"]);
  });

  it("erases everything only when asked twice, and can bring it back", () => {
    let t = 0;
    const m = new LongMemory(new Kv(), null, () => t);
    m.remember("Your wife's name is Sarah");
    m.remember("Your dog is called Max");
    expect(m.eraseAll()).toBe("ask");
    expect(m.all()).toHaveLength(2);
    t += ERASE_CONFIRM_MS + 1;
    expect(m.eraseAll()).toBe("ask");
    t += 1000;
    expect(m.eraseAll()).toBe("erased");
    expect(m.all()).toHaveLength(0);
    expect(m.bringBack()).toBe(2);
    expect(m.all().map((x) => x.text).sort()).toEqual(["Your dog is called Max", "Your wife's name is Sarah"]);
  });

  it("learns from a finished conversation: a summary plus the lasting facts", async () => {
    const seen: Line[][] = [];
    const m = new LongMemory(new Kv(), async (c) => {
      seen.push([...c]);
      return { summary: "Talked about a dentist visit.", memories: [{ replaces: 0, text: "Their dentist is Dr. Lee at Sanford", kind: "person", importance: 3 }] };
    });
    m.queue(conv("my dentist is Dr. Lee at Sanford", "Got it."));
    expect(await m.learnPending()).toBe(1);
    expect(seen[0]![0]!.text).toMatch(/Dr. Lee/);
    expect(m.all()[0]).toMatchObject({ text: "Their dentist is Dr. Lee at Sanford", source: "learned", kind: "person" });
    expect(m.recentSummaries().map((s) => s.text)).toEqual(["Talked about a dentist visit."]);
    expect(m.waiting()).toBe(0);
  });

  it("keeps a conversation waiting when the look back fails, and learns it on the next try (also after a restart)", async () => {
    const kv = new Kv();
    let fail = true;
    const learner = async (): Promise<Learned> => {
      if (fail) throw new BrainError("Gemini is out of free uses for now", "quota");
      return { summary: "Asked about tacos.", memories: [] };
    };
    const m = new LongMemory(kv, learner);
    m.queue(conv("I love tacos", "Nice."));
    expect(await m.learnPending()).toBe(0);
    expect(m.waiting()).toBe(1);
    expect(m.lastLearnError).toMatch(/free uses/);
    fail = false;
    const after = new LongMemory(kv, learner);
    expect(after.waiting()).toBe(1);
    expect(await after.learnPending()).toBe(1);
    expect(after.waiting()).toBe(0);
  });

  it("never lets a learned guess overwrite what the driver said", () => {
    const m = new LongMemory(new Kv());
    const mine = m.remember("Your wife's name is Sarah", "person", "you")!;
    m.apply({ summary: "", memories: [{ replaces: mine.id, text: "Their wife is called Sara", kind: "person", importance: 3 }] });
    expect(m.all().find((x) => x.id === mine.id)!.text).toBe("Your wife's name is Sarah");
  });

  it("the driver correcting a fact retires the old one after the look back", async () => {
    let seen: readonly Line[] = [];
    const m = new LongMemory(new Kv(), async (c, known) => {
      seen = c;
      return { summary: "Changed doctors.", memories: [], outdated: [known.find((k) => /Lee/.test(k.text))!.id] };
    });
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    c.command("remember that my primary care doctor is Dr. Lee");
    c.command("remember that my primary care doctor is now Dr. Park");
    expect(m.all()).toHaveLength(2);
    expect(c.active).toBe(false);
    c.forget();
    await m.learnPending();
    expect(seen.map((l) => l.text)).toContain("remember that my primary care doctor is now Dr. Park");
    expect(m.all()).toEqual([expect.objectContaining({ text: "Your primary care doctor is now Dr. Park", source: "you" })]);
  });

  it("a guess from a denial never replaces or retires what the driver gave", () => {
    const m = new LongMemory(new Kv());
    const lee = m.remember("Your primary care doctor is Dr. Lee", "person", "you")!;
    m.apply(
      { summary: "", memories: [{ replaces: lee.id, text: "Your primary care doctor is Dr. Park", kind: "person", importance: 4 }], outdated: [lee.id] },
      0,
      conv("my primary care doctor isn't Dr. Park, it's still Dr. Lee", "Got it."),
    );
    expect(m.all().map((x) => x.text)).toContain("Your primary care doctor is Dr. Lee");
    expect(m.all().find((x) => /Park/.test(x.text))?.source).toBe("learned");
  });

  it("a paraphrased correction updates a memory it learned before", () => {
    const m = new LongMemory(new Kv());
    const old = m.remember("Your dentist is Dr. Lee", "person", "learned")!;
    m.apply({ summary: "", memories: [{ replaces: old.id, text: "Your dentist is Dr. Park", kind: "person", importance: 3 }] }, 0, conv("I switched to seeing Park for my teeth", "Okay."));
    expect(m.all().map((x) => x.text)).toEqual(["Your dentist is Dr. Park"]);
  });

  it("a broader fact keeps separate memories that differ in one detail", () => {
    const m = new LongMemory(new Kv());
    m.remember("You volunteer at Sanford on Monday");
    m.remember("You volunteer at Sanford on Wednesday");
    m.remember("You volunteer at Sanford");
    expect(m.all().map((x) => x.text)).toContain("You volunteer at Sanford on Wednesday");
    expect(m.all()).toHaveLength(2);
  });

  it("forget never takes a memory below the 60% match, whatever the tie-break", () => {
    const m = new LongMemory(new Kv());
    const said = Array.from({ length: 22 }, (_, i) => `w${i}`);
    m.remember(said.slice(0, 13).join(" "));
    expect(m.forget(said.join(" "))).toBeNull();
    expect(m.all()).toHaveLength(1);
  });

  it("a fact forgotten mid-conversation is not learned back, and the rest of the chat stays", async () => {
    const m = new LongMemory(new Kv(), async () => ({
      summary: "",
      memories: [
        { replaces: 0, text: "Your dog is called Max", kind: "fact", importance: 3 },
        { replaces: 0, text: "Your wife is Sarah", kind: "person", importance: 3 },
      ],
    }));
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    c.command("remember that my dog is called Max");
    await c.ask("my dog is called Max and my wife is Sarah");
    expect(c.command("forget that my dog is called Max")).toMatch(/forgot/);
    expect(c.history().map((t) => t.text)).toContain("my dog is called Max and my wife is Sarah");
    c.forget();
    await m.learnPending();
    expect(m.all().map((x) => x.text)).toEqual(["Your wife is Sarah"]);
  });

  it("a summary that repeats a fact forgotten in that conversation isn't kept", async () => {
    const m = new LongMemory(new Kv(), async () => ({ summary: "The driver said their dog is called Max.", memories: [] }));
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    c.command("remember that my dog is called Max");
    await c.ask("my dog is called Max");
    c.command("forget that my dog is called Max");
    c.forget();
    await m.learnPending();
    expect(m.prompt("dog")).not.toMatch(/Max/);
  });

  it("a summary that names a forgotten fact in other words isn't kept", async () => {
    const m = new LongMemory(new Kv(), async () => ({ summary: "The driver talked about their sister Ana and their dog Biscuit.", memories: [] }));
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    c.command("remember that my dog is called Biscuit");
    c.command("forget that my dog is called Biscuit");
    c.forget();
    await m.learnPending();
    expect(m.prompt("dog sister")).not.toMatch(/Biscuit/);
  });

  it("forgetting one fact about a dog keeps a summary about another", async () => {
    const m = new LongMemory(new Kv(), async () => ({ summary: "You took your dog Biscuit to the vet.", memories: [] }));
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    c.command("remember that my dog Biscuit hates baths");
    c.command("forget that my dog Biscuit hates baths");
    c.forget();
    await m.learnPending();
    expect(m.prompt("dog vet")).toMatch(/vet/);
  });

  it("forgetting one fact keeps a summary about a different detail", async () => {
    const m = new LongMemory(new Kv(), async () => ({ summary: "You said you volunteer at Sanford on Wednesday.", memories: [] }));
    m.remember("You volunteer at Sanford on Monday");
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    await c.ask("I volunteer at Sanford on Wednesday too");
    c.command("forget that I volunteer at Sanford on Monday");
    c.forget();
    await m.learnPending();
    expect(m.prompt("volunteer Sanford")).toMatch(/Wednesday/);
  });

  it("a fact forgotten before a conversation can be learned again from it", async () => {
    let t = 500;
    const m = new LongMemory(new Kv(), async () => ({ summary: "", memories: [{ replaces: 0, text: "Your dog is called Max", kind: "fact", importance: 3 }] }), () => t);
    m.remember("Your dog is called Max");
    m.forget("my dog is called Max");
    t = 2000;
    m.queue(conv("my dog is called Max", "Nice."));
    await m.learnPending();
    expect(m.all().map((x) => x.text)).toEqual(["Your dog is called Max"]);
  });

  it("forgetting survives a restart", async () => {
    const kv = new Kv();
    const m = new LongMemory(kv);
    m.remember("Your dog is called Max");
    m.forget("my dog is called Max");
    const again = new LongMemory(kv);
    again.apply({ summary: "", memories: [{ replaces: 0, text: "Your dog is called Max", kind: "fact", importance: 3 }] }, 0, conv("my dog is called Max", "Ok."));
    expect(again.all()).toHaveLength(0);
  });

  it("a correction in the same look back is never retired with the old fact", () => {
    const m = new LongMemory(new Kv());
    const old = m.remember("Your dentist is Dr. Lee", "person", "learned")!;
    m.apply({ summary: "", memories: [{ replaces: old.id, text: "Your dentist is Dr. Park", kind: "person", importance: 3 }], outdated: [old.id] }, 0, conv("my dentist is Dr. Park now", "Ok."));
    expect(m.all().map((x) => x.text)).toEqual(["Your dentist is Dr. Park"]);
  });

  it("a short fact the driver corrects is retired", () => {
    const m = new LongMemory(new Kv());
    const lee = m.remember("Your dentist is Lee", "person", "you")!;
    m.remember("Your dentist is Park", "person", "you");
    m.apply({ summary: "", memories: [], outdated: [lee.id] }, 0, conv("remember that my dentist is Park", "Ok."));
    expect(m.all().map((x) => x.text)).toEqual(["Your dentist is Park"]);
  });

  it("an update that matches another memory merges them, so forget removes the fact", () => {
    const m = new LongMemory(new Kv());
    const old = m.remember("Your dog is Max", "fact", "learned")!;
    m.remember("Your dog is called Max the beagle", "fact", "learned");
    m.apply({ summary: "", memories: [{ replaces: old.id, text: "Your dog is called Max the beagle", kind: "fact", importance: 3 }] });
    expect(m.all()).toHaveLength(1);
    m.forget("my dog Max the beagle");
    expect(m.all()).toHaveLength(0);
  });

  it("drops a memory the look back calls outdated, only if the driver talked about it", () => {
    const m = new LongMemory(new Kv());
    const lee = m.remember("Your primary care doctor is Dr. Lee", "person", "you")!;
    const sarah = m.remember("Your wife's name is Sarah", "person", "you")!;
    m.apply({ summary: "", memories: [], outdated: [lee.id, sarah.id] }, 0, conv("remember that my primary care doctor is now Dr. Park", "Okay."));
    expect(m.all().map((x) => x.text)).toEqual(["Your wife's name is Sarah"]);
  });

  it("lets a learned memory update an older learned one", () => {
    const m = new LongMemory(new Kv());
    const old = m.remember("Their dentist is Dr. Lee", "person", "learned")!;
    m.apply({ summary: "", memories: [{ replaces: old.id, text: "Their dentist is now Dr. Park", kind: "person", importance: 3 }] });
    expect(m.all()).toHaveLength(1);
    expect(m.all()[0]!.text).toBe("Their dentist is now Dr. Park");
  });

  it("ignores junk from the look back", () => {
    const m = new LongMemory(new Kv());
    m.apply({ summary: 5, memories: [null, { text: 7 }, { replaces: 0, text: "Their son plays hockey", kind: "nonsense", importance: 99 }] } as unknown as Learned);
    expect(m.all()).toEqual([expect.objectContaining({ text: "Their son plays hockey", kind: "fact", importance: 5 })]);
    expect(m.recentSummaries()).toEqual([]);
  });

  it("only keeps the last few waiting conversations", () => {
    const m = new LongMemory(new Kv());
    for (let i = 0; i < MAX_PENDING + 3; i++) m.queue(conv(`question ${i}`, "answer"));
    expect(m.waiting()).toBe(MAX_PENDING);
    m.queue([{ role: "model", text: "Hello, I'm Lil Puppa", at: 1 }]);
    expect(m.waiting()).toBe(MAX_PENDING);
  });

  it("drops the least important learned memories first when full, never the driver's own", () => {
    const m = new LongMemory(new Kv());
    m.remember("Your wife's name is Sarah", "person", "you", 1);
    for (let i = 0; i < MAX_MEMORIES + 5; i++) m.remember(`Detail n${i} k${i * 7} q${i * 13}`, "fact", "learned", i < 5 ? 1 : 3);
    expect(m.all()).toHaveLength(MAX_MEMORIES);
    expect(m.all().some((x) => x.text === "Your wife's name is Sarah")).toBe(true);
    expect(m.all().some((x) => x.text.startsWith("Detail n0 "))).toBe(false);
  });

  it("rolls back to the last good copy when the saved memories are damaged", () => {
    const kv = new Kv();
    const m = new LongMemory(kv);
    m.remember("Your wife's name is Sarah");
    m.remember("Your dog is called Max");
    kv.set(MEMORY_KEY, "{not json");
    const after = new LongMemory(kv);
    expect(after.loadedFrom).toBe("backup");
    expect(after.all().map((x) => x.text)).toEqual(["Your wife's name is Sarah"]);
    expect(JSON.parse(kv.get(MEMORY_KEY)!).memories).toHaveLength(1);
  });

  it("starts empty, without crashing, when both copies are damaged", () => {
    const kv = new Kv();
    kv.set(MEMORY_KEY, "[]");
    kv.set(BACKUP_KEY, '{"v":1,"memories":[{"id":"x"}],"summaries":[],"pending":[]}');
    const m = new LongMemory(kv);
    expect(m.loadedFrom).toBe("empty");
    expect(m.all()).toEqual([]);
  });

  it("still saves when the phone's storage is full, by dropping old summaries and waiting conversations", () => {
    const kv = new Kv();
    const m = new LongMemory(kv);
    for (let i = 0; i < 8; i++) m.queue(conv(`question ${i}`, "answer"));
    let full = true;
    kv.set = (k: string, v: string) => {
      if (full && k === MEMORY_KEY && v.length > 300) {
        full = false;
        throw new Error("QuotaExceededError");
      }
      kv.m.set(k, v);
    };
    m.remember("Your wife's name is Sarah");
    const saved = JSON.parse(kv.get(MEMORY_KEY)!);
    expect(saved.memories).toHaveLength(1);
    expect(saved.pending.length).toBeLessThanOrEqual(2);
  });
});

describe("memory self-test", () => {
  it("passes with the count, learns waiting conversations, and repairs a store that doesn't read back", async () => {
    const kv = new Kv();
    const m = new LongMemory(kv, async () => ({ summary: "s", memories: [] }));
    m.remember("Your wife's name is Sarah");
    m.queue(conv("hi", "hello"));
    const { check, repair } = memoryCheck(m);
    expect(await check.run()).toEqual({ ok: true, detail: "1 memories." });
    expect(m.waiting()).toBe(0);
    kv.set(MEMORY_KEY, "garbage");
    expect((await check.run()).ok).toBe(false);
    await repair.apply();
    expect((await check.run()).ok).toBe(true);
  });
});

describe("memory requests", () => {
  it.each([
    ["remember that my wife's name is Sarah", { kind: "remember", text: "my wife's name is Sarah" }],
    ["Remember my favorite food is tacos.", { kind: "remember", text: "my favorite food is tacos" }],
    ["don't forget I'm allergic to peanuts", { kind: "remember", text: "I'm allergic to peanuts" }],
    ["what do you remember about me", { kind: "recall" }],
    ["what do you know about me?", { kind: "recall" }],
    ["forget that my dog is Max", { kind: "forget", text: "my dog is Max" }],
    ["forget everything you know about me", { kind: "forgetAll" }],
    ["erase my memories", { kind: "forgetAll" }],
    ["bring back my memories", { kind: "bringBack" }],
  ])("'%s'", (said, want) => {
    expect(parseMemoryRequest(said)).toEqual(want);
  });

  it.each(["remember to buy milk at 5 pm", "forget that", "forget it", "who wrote the hobbit", "start over"])("'%s' isn't a memory request", (said) => {
    expect(parseMemoryRequest(said)).toBeNull();
  });

  it.each(["remember my favorite food is tacos", "forget that my wife is Sarah", "forget everything you know about me", "my wife's name is Sarah", "I like tacos", "bring back my memories", "erase my memories", "Hey Lil Puppa, bring back my memories please"])(
    "'%s' is never searched on the map",
    (said) => {
      expect(parseCommand(said).kind).toBe("unknown");
    },
  );

  it("turns the driver's words around", () => {
    expect(secondPerson("my wife's name is Sarah")).toBe("Your wife's name is Sarah");
    expect(secondPerson("I'm allergic to peanuts and my son is Leo")).toBe("You're allergic to peanuts and your son is Leo");
  });
});

describe("Conversation with memory", () => {
  it("remembers, recalls and forgets by voice without asking a brain", () => {
    const brain = new EchoBrain();
    const m = new LongMemory(new Kv());
    const c = new Conversation([brain], new Kv(), () => "", Date.now, m);
    expect(c.command("remember that my wife's name is Sarah")).toBe("Okay, I'll remember that your wife's name is Sarah.");
    expect(c.command("what do you remember about me")).toBe("Here's what I remember: Your wife's name is Sarah.");
    expect(c.command("forget that my wife's name is Sarah")).toBe("Okay, I forgot that your wife's name is Sarah.");
    expect(c.command("what do you remember about me")).toMatch(/don't remember anything/);
    expect(c.command("who wrote the hobbit")).toBeNull();
    expect(brain.contexts).toEqual([]);
  });

  it("gives every brain the memories, so Jarvis knows them too when Gemini is out", async () => {
    const gemini: Brain = { name: "Gemini", ready: () => true, ping: async () => undefined, reply: async () => Promise.reject(new BrainError("quota", "quota")) };
    const jarvis = new EchoBrain();
    const m = new LongMemory(new Kv());
    m.remember("Your wife's name is Sarah", "person", "you");
    const c = new Conversation([gemini, jarvis], new Kv(), () => "It is noon.", Date.now, m);
    await c.ask("what's my wife's name");
    expect(jarvis.contexts[0]).toMatch(/^It is noon\.\n\nWhat you remember about the driver/);
    expect(jarvis.contexts[0]).toMatch(/Sarah/);
  });

  it("keeps what the brain noticed during the conversation", async () => {
    const m = new LongMemory(new Kv());
    const brain = new EchoBrain(() => ({ text: "Nice to meet Max!", remember: [{ text: "Their dog is called Max", kind: "person", importance: 3 }] }));
    const c = new Conversation([brain], new Kv(), () => "", Date.now, m);
    await c.ask("my dog is called Max");
    expect(m.all()).toEqual([expect.objectContaining({ text: "Their dog is called Max", source: "learned" })]);
  });

  it("'forget everything' drops the conversation too, and a look back already running can't bring memories back", async () => {
    let release: (l: Learned) => void = () => undefined;
    const m = new LongMemory(new Kv(), () => new Promise<Learned>((r) => (release = r)));
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    m.remember("Your wife's name is Sarah");
    m.queue(conv("my son is Leo", "Nice."));
    const running = m.learnPending();
    await c.ask("my dog is Max");
    expect(c.command("forget everything")).toMatch(/Say it again/);
    expect(c.command("forget everything")).toMatch(/erased everything/);
    release({ summary: "Son Leo.", memories: [{ replaces: 0, text: "Your son is Leo", kind: "person", importance: 3 }] });
    await running;
    c.forget();
    expect(m.all()).toEqual([]);
    expect(m.recentSummaries()).toEqual([]);
    expect(m.waiting()).toBe(0);
    expect(c.history()).toEqual([]);
  });

  it("hands a finished conversation to the look back, including turns the brain no longer sees", async () => {
    let t = 0;
    const learned: Line[][] = [];
    const m = new LongMemory(new Kv(), async (cv) => {
      learned.push([...cv]);
      return { summary: "A long chat.", memories: [] };
    }, () => t);
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", () => t, m);
    for (let i = 0; i < 20; i++) {
      t += 1000;
      await c.ask(`question ${i}`);
    }
    t += 21 * 60_000;
    expect(c.history()).toEqual([]);
    await m.learnPending();
    expect(learned).toHaveLength(1);
    expect(learned[0]!).toHaveLength(40);
    expect(learned[0]![0]!.text).toBe("question 0");
    expect(m.recentSummaries()[0]!.text).toBe("A long chat.");
  });

  it("'start over' still learns from the conversation it ends", async () => {
    const m = new LongMemory(new Kv());
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    await c.ask("my son is Leo");
    c.forget();
    expect(m.waiting()).toBe(1);
  });
});

describe("GeminiBrain memory", () => {
  it("returns what Gemini asked to remember, with a spoken answer even when it only called remember", async () => {
    const fetchFn: FetchFn = async () =>
      json(200, { candidates: [{ content: { parts: [{ functionCall: { name: "remember", args: { text: "Their wife is Sarah", kind: "person", importance: 5 } } }] } }] });
    const r = await new GeminiBrain("k", fetchFn).reply([{ role: "user", text: "my wife is Sarah", at: 0 }], "");
    expect(r).toEqual({ text: "Got it, I'll remember that.", remember: [{ text: "Their wife is Sarah", kind: "person", importance: 5 }] });
  });

  it("offers the remember tool and the memory instructions", async () => {
    let sent: { tools: { functionDeclarations: { name: string }[] }[]; systemInstruction: { parts: { text: string }[] } } | null = null;
    const fetchFn: FetchFn = async (_u, init) => {
      sent = JSON.parse(String(init?.body));
      return json(200, { candidates: [{ content: { parts: [{ text: "Hi." }] } }] });
    };
    await new GeminiBrain("k", fetchFn).reply([{ role: "user", text: "hi", at: 0 }], "MEMS");
    expect(sent!.tools[0]!.functionDeclarations.map((f) => f.name)).toEqual(["navigate", "remember"]);
    expect(sent!.systemInstruction.parts[0]!.text).toMatch(/call remember/);
  });

  it("looks back over a conversation with a JSON answer and known memory ids", async () => {
    let body: { generationConfig: { responseMimeType: string }; contents: { parts: { text: string }[] }[] } | null = null;
    const fetchFn: FetchFn = async (_u, init) => {
      body = JSON.parse(String(init?.body));
      return json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: "Dentist talk.", memories: [{ replaces: 3, text: "Their dentist is Dr. Park", kind: "person", importance: 3 }] }) }] } }] });
    };
    const known = [{ id: 3, text: "Their dentist is Dr. Lee", kind: "person" as const, importance: 3, source: "learned" as const, created: 0, used: 0 }];
    const got = await new GeminiBrain("k", fetchFn).learn([{ role: "user", text: "I switched to Dr. Park", at: 0 }], known);
    expect(got.memories[0]!.replaces).toBe(3);
    expect(body!.generationConfig.responseMimeType).toBe("application/json");
    expect(body!.contents[0]!.parts[0]!.text).toMatch(/#3 \[person\] Their dentist is Dr. Lee[\s\S]*Driver: I switched to Dr. Park/);
  });

  it("tells Gemini what was forgotten in the conversation it looks back over", async () => {
    const asked: string[][] = [];
    const m = new LongMemory(new Kv(), async (_c, _k, forgotten) => {
      asked.push([...forgotten]);
      return { summary: "", memories: [] };
    });
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    c.command("remember that my dog is called Max");
    c.command("forget that my dog is called Max");
    c.forget();
    await m.learnPending();
    expect(asked).toEqual([["Your dog is called Max"]]);
    let body: { contents: { parts: { text: string }[] }[] } | null = null;
    const fetchFn: FetchFn = async (_u, init) => {
      body = JSON.parse(String(init?.body));
      return json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: "", memories: [], outdated: [] }) }] } }] });
    };
    await new GeminiBrain("k", fetchFn).learn([{ role: "user", text: "hi", at: 0 }], [], ["Your dog is called Max"]);
    expect(body!.contents[0]!.parts[0]!.text).toMatch(/forget these[\s\S]*- Your dog is called Max/);
  });

  it("never sends Gemini a forgotten fact the conversation didn't mention", async () => {
    const asked: string[][] = [];
    const m = new LongMemory(new Kv(), async (_c, _k, forgotten) => {
      asked.push([...forgotten]);
      return { summary: "", memories: [] };
    });
    m.remember("Your old address is 12 Elm Street");
    const c = new Conversation([new EchoBrain()], new Kv(), () => "", Date.now, m);
    await c.ask("what's a good pizza place?");
    c.command("forget my old address on Elm Street");
    c.forget();
    await m.learnPending();
    expect(asked).toEqual([[]]);
  });

  it("throws on an unreadable look back so the conversation stays waiting", async () => {
    const fetchFn: FetchFn = async () => json(200, { candidates: [{ content: { parts: [{ text: "not json" }] } }] });
    await expect(new GeminiBrain("k", fetchFn).learn([{ role: "user", text: "hi", at: 0 }], [])).rejects.toMatchObject({ kind: "down" });
  });
});
