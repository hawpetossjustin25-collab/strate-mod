// The Voice Super Test Suite: every kind of thing a driver says, and where it must go. GPS, planner, phone and
// events commands keep their own handlers; questions and conversation go to the brain, follow-ups included.
// This list only grows: a phrase that was ever routed wrong gets added here.
import { describe, expect, it } from "vitest";
import { destination, FARGO_MOORHEAD } from "../src/core/geo";
import { Navigator, type Chat } from "../src/core/navigator";
import { MemoryStorage, ReportStore } from "../src/core/reports";
import { parseCommand, typedForMap, typedPlace } from "../src/core/voice";
import type { BrainReply } from "../src/core/conversation";
import { FakeRouter } from "./fakes";

const hornbachers = { name: "Hornbacher's", address: "Fargo, ND", at: destination(FARGO_MOORHEAD, 90, 3000) };

class FakeChat implements Chat {
  asked: string[] = [];
  forgot = 0;
  active = false;
  constructor(private readonly fn: (t: string) => BrainReply = (t) => ({ text: `answer to ${t}` })) {}
  async ask(text: string): Promise<BrainReply> {
    this.asked.push(text);
    this.active = true;
    return this.fn(text);
  }
  forget(): void {
    this.forgot++;
    this.active = false;
  }
}

function setup(places = [hornbachers], fn?: (t: string) => BrainReply) {
  const said: string[] = [];
  const router = new FakeRouter(null, places);
  const nav = new Navigator(router, new ReportStore(new MemoryStorage(), () => 0), { say: (s) => said.push(s) });
  const chat = new FakeChat(fn);
  nav.setChat(chat);
  void nav.update({ at: FARGO_MOORHEAD, speedMps: 0, headingDeg: 0, time: 0 });
  return { said, nav, chat, router };
}

/** Commands that must never reach the brain. */
const COMMANDS = [
  "take me to Hornbacher's",
  "navigate to West Acres",
  "find a tire shop",
  "take me to a pharmacy",
  "where can I get gas",
  "stop navigation",
  "how far",
  "report the hoe cakes",
  "pull over",
  "resume",
  "run a self test",
  "help",
  "call mom",
  "what's on my schedule today",
  "remind me to get milk at 5 pm",
  "what's going on in town tonight",
];

/** Ordinary questions and conversation: these used to get "didn't understand". */
const CONVERSATION = [
  "tell me a joke",
  "what is the capital of France",
  "who was the first president of the United States",
  "how do I change a flat tire",
  "why is the sky blue",
  "I'm bored talk to me",
  "can you explain how a car engine works",
  "what should I make for dinner tonight",
  "is it going to be cold this weekend",
  "how many ounces are in a cup",
  "do you like music",
  "hello how are you doing today",
  "what's the difference between a crocodile and an alligator",
  "thank you",
  "tell me about the history of Fargo",
];

describe("Voice Super Test Suite: routing", () => {
  it.each(COMMANDS)("command stays a command: %s", (said) => {
    expect(parseCommand(said).kind).not.toBe("unknown");
  });

  it.each(CONVERSATION)("conversation goes to the brain and is answered: %s", async (said) => {
    const t = setup();
    await t.nav.hearAny([said]);
    expect(t.chat.asked).toHaveLength(1);
    expect(t.said.at(-1)).toMatch(/^answer to /);
    expect(t.said.join(" ")).not.toMatch(/didn't understand|couldn't find/);
  });

  it("directions still work with the brain connected", async () => {
    const t = setup();
    await t.nav.hearAny(["take me to Hornbacher's"]);
    expect(t.chat.asked).toEqual([]);
    expect(t.said.at(-1)).toMatch(/^Starting directions to Hornbacher's/);
  });

  it("a short sentence that isn't a place is answered instead of 'couldn't find'", async () => {
    const t = setup([]);
    await t.nav.hearAny(["good morning sunshine"]);
    expect(t.chat.asked).toEqual(["good morning sunshine"]);
  });

  it("a short follow-up right after an answer goes to the conversation, not the map", async () => {
    const t = setup();
    await t.nav.hearAny(["who won the world series in 2019"]);
    await t.nav.hearAny(["and the year after"]);
    expect(t.chat.asked).toEqual(["who won the world series in 2019", "and the year after"]);
    expect(t.router.calls).toEqual([]);
  });

  it("switches from conversation to directions and back without mixing them up", async () => {
    const t = setup();
    await t.nav.hearAny(["tell me a joke"]);
    await t.nav.hearAny(["take me to Hornbacher's"]);
    expect(t.said.at(-1)).toMatch(/^Starting directions to Hornbacher's/);
    await t.nav.hearAny(["why do cats purr"]);
    expect(t.chat.asked).toEqual(["tell me a joke", "why do cats purr"]);
  });

  it("starts directions when the brain says the driver wants to go somewhere", async () => {
    const t = setup([hornbachers], () => ({ text: "Hornbacher's has good bread.", navigate: "Hornbacher's" }));
    await t.nav.hearAny(["my tummy is rumbling what do you suggest"]);
    expect(t.said).toEqual(expect.arrayContaining(["Hornbacher's has good bread."]));
    expect(t.said.at(-1)).toMatch(/^Starting directions to Hornbacher's/);
  });

  it.each(["start over", "Hey Lil Puppa, start over please", "okay new conversation", "Forget that."])("'%s' clears the conversation", async (said) => {
    const t = setup();
    await t.nav.hearAny(["tell me a joke"]);
    await t.nav.hearAny([said]);
    expect(t.chat.forgot).toBe(1);
    expect(t.chat.asked).toEqual(["tell me a joke"]);
    expect(t.said.at(-1)).toBe("Okay, starting fresh.");
  });

  it("without a brain it still explains what it can do", async () => {
    const said: string[] = [];
    const nav = new Navigator(new FakeRouter(null, []), new ReportStore(new MemoryStorage(), () => 0), { say: (s) => said.push(s) });
    await nav.hearAny(["tell me a joke please right now"]);
    expect(said.at(-1)).toMatch(/didn't understand/);
  });
});

describe("Voice Super Test Suite: typing", () => {
  it.each(["Hornbacher's", "1104 2nd Ave S Moorhead", "West Acres", "tell me a joke please right now"])("typed %s is a place for the map", (typed) => {
    expect(typedPlace(parseCommand(typed))).toBe(true);
  });
  it("a typed place goes to the map even right after an answer", async () => {
    const t = setup();
    await t.nav.hearAny(["tell me a joke"]);
    await t.nav.run(parseCommand("Hornbacher's"), true);
    expect(t.chat.asked).toEqual(["tell me a joke"]);
    expect(t.said.at(-1)).toMatch(/Hornbacher's/);
  });

  it("a typed reply still reaches the planner first, like the booking after a call", async () => {
    const t = setup();
    const seen: string[] = [];
    t.nav.setAssistant(async (cmd) => {
      seen.push(cmd.kind === "navigate" ? cmd.place : cmd.kind);
      return { say: "Added dentist Friday at 3." };
    }, () => undefined);
    await t.nav.run(parseCommand("dentist Friday at 3 at Sanford"), true);
    expect(seen).toHaveLength(1);
    expect(t.said.at(-1)).toBe("Added dentist Friday at 3.");
  });

  it("a typed polite request searches what was asked for, without the please", async () => {
    const t = setup();
    const asked: string[] = [];
    const search = t.router.search.bind(t.router);
    t.router.search = async (...args: unknown[]) => {
      asked.push(String(args[0]));
      return search();
    };
    await t.nav.run(parseCommand("oil change please"), true);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => !/please/i.test(q))).toBe(true);
  });

  it.each(["remember that my wife's name is Sarah", "what do you remember about me", "forget that my dog is Max", "bring back my memories"])(
    "typed %s goes to memory, even with no brain to talk to",
    (typed) => {
      expect(typedForMap(typed, false)).toBe(false);
    },
  );

  it.each(["start over", "Start over please", "new conversation"])("typed %s starts over instead of searching the map", (typed) => {
    expect(typedForMap(typed, true)).toBe(false);
    expect(typedForMap(typed, false)).toBe(false);
  });

  it.each(["my dog is called Max and I love tacos", "my wife's name is Sarah", "I like spicy food", "my son Leo plays hockey", "my mom works at Sanford"])("typed %s is talk when a brain can answer", (typed) => {
    expect(typedForMap(typed, true)).toBe(false);
  });

  it("keeps the driver's capitals in what's remembered, without the wake words", async () => {
    const t = setup();
    let got = "";
    (t.chat as unknown as { command: (s: string) => string | null }).command = (s) => ((got = s), "ok");
    await t.nav.hearAny(["Hey Lil Puppa, remember that my wife's name is Sarah please"]);
    expect(got).toBe("remember that my wife's name is Sarah");
  });

  it("a typed question goes to the map only when no brain can answer", () => {
    expect(typedForMap("who wrote the hobbit", true)).toBe(false);
    expect(typedForMap("who wrote the hobbit", false)).toBe(true);
    expect(typedForMap("Hornbacher's", true)).toBe(true);
  });

  it.each(["call mom", "find a tire shop", "take me to Hornbacher's"])("typed %s is a command", (typed) => {
    expect(typedPlace(parseCommand(typed))).toBe(false);
  });
});
