// The conversation brain: Gemini first, Jarvis when Gemini is out of free uses or down, with the last turns kept
// for follow-ups. Everything runs offline against fake services.
import { describe, expect, it } from "vitest";
import {
  Breaker,
  BrainError,
  brainCheck,
  Conversation,
  FOLLOW_UP_MS,
  FORGET_AFTER_MS,
  GEMINI_MODELS,
  GeminiBrain,
  JarvisBrain,
  JARVIS_MAX_CHARS,
  MAX_LOG,
  MAX_TURNS,
  OFFLINE_SAY,
  parseJarvisLink,
  spoken,
  type Brain,
  type BrainReply,
  type FetchFn,
  type Turn,
} from "../src/core/conversation";
import { DarkRsi } from "../src/core/darkrsi";

class Kv {
  m = new Map<string, string>();
  get = (k: string) => this.m.get(k) ?? null;
  set = (k: string, v: string) => void this.m.set(k, v);
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const answer = (...parts: object[]) => json(200, { candidates: [{ content: { role: "model", parts } }] });

/** A brain that answers from a function and records what it was asked. */
class ScriptBrain implements Brain {
  seen: Turn[][] = [];
  pings = 0;
  resets = 0;
  constructor(
    readonly name: string,
    private readonly fn: (turns: readonly Turn[]) => BrainReply | Promise<BrainReply>,
    private on = true,
  ) {}
  ready = () => this.on;
  setReady(on: boolean) {
    this.on = on;
  }
  async reply(turns: readonly Turn[]): Promise<BrainReply> {
    this.seen.push([...turns]);
    return this.fn(turns);
  }
  async ping(): Promise<void> {
    this.pings++;
    await this.fn([]);
  }
  reset() {
    this.resets++;
  }
}

describe("GeminiBrain", () => {
  const calls: { url: string; body: any }[] = [];
  const fake = (responses: (() => Response | Promise<Response>)[]): FetchFn => async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next();
  };

  it("sends the persona, the context and every turn, and reads the spoken answer", async () => {
    calls.length = 0;
    const g = new GeminiBrain("k3y", fake([() => answer({ text: "**Fargo** is in North Dakota." })]));
    const r = await g.reply(
      [
        { role: "user", text: "where is fargo", at: 1 },
        { role: "model", text: "North Dakota.", at: 2 },
        { role: "user", text: "and how big is it", at: 3 },
      ],
      "It is Monday.",
    );
    expect(r).toEqual({ text: "Fargo is in North Dakota." });
    expect(calls[0]!.url).toContain(`/models/${GEMINI_MODELS[0]}:generateContent?key=k3y`);
    expect(calls[0]!.body.systemInstruction.parts[0].text).toMatch(/Lil Puppa[\s\S]*It is Monday\.$/);
    expect(calls[0]!.body.contents.map((c: any) => c.role)).toEqual(["user", "model", "user"]);
    expect(calls[0]!.body.tools[0].functionDeclarations[0].name).toBe("navigate");
  });

  it("leaves out thinking text and turns a navigate call into directions", async () => {
    const g = new GeminiBrain("k", fake([() => answer({ text: "plan it", thought: true }, { text: "Heading to Sickies." }, { functionCall: { name: "navigate", args: { place: "Sickies Garage" } } })]));
    expect(await g.reply([{ role: "user", text: "burgers", at: 0 }], "")).toEqual({ text: "Heading to Sickies.", navigate: "Sickies Garage" });
  });

  it("moves to the next model when Google retires one, and remembers it", async () => {
    calls.length = 0;
    const kv = new Kv();
    const g = new GeminiBrain("k", fake([() => json(404, { error: { code: 404 } }), () => answer({ text: "Hi." })]), kv);
    expect((await g.reply([{ role: "user", text: "hi", at: 0 }], "")).text).toBe("Hi.");
    expect(calls[1]!.url).toContain(`/models/${GEMINI_MODELS[1]}:`);
    expect(new GeminiBrain("k", fake([]), kv).modelName).toBe(GEMINI_MODELS[1]);
    g.reset();
    expect(g.modelName).toBe(GEMINI_MODELS[0]);
  });

  it("says why it failed: out of free uses, key turned down, down, empty", async () => {
    const one = (r: () => Response) => new GeminiBrain("k", fake([r]));
    const turns = [{ role: "user" as const, text: "hi", at: 0 }];
    await expect(one(() => json(429, {})).reply(turns, "")).rejects.toMatchObject({ kind: "quota" });
    await expect(one(() => json(403, {})).reply(turns, "")).rejects.toMatchObject({ kind: "denied" });
    await expect(one(() => json(503, {})).reply(turns, "")).rejects.toMatchObject({ kind: "down" });
    await expect(one(() => answer()).reply(turns, "")).rejects.toMatchObject({ kind: "down" });
    await expect(new GeminiBrain("k", async () => Promise.reject(new TypeError("offline"))).reply(turns, "")).rejects.toMatchObject({ kind: "down" });
    await expect(new GeminiBrain("", fake([])).reply(turns, "")).rejects.toMatchObject({ kind: "off" });
  });

  it("pings the model page, which doesn't use the free quota", async () => {
    calls.length = 0;
    await new GeminiBrain("k", fake([() => json(200, { name: "x" })])).ping();
    expect(calls[0]!.url).not.toContain("generateContent");
  });
});

describe("Jarvis link", () => {
  it("reads only Jarvis's https trycloudflare phone links", () => {
    expect(parseJarvisLink("https://abc-def.trycloudflare.com/#c=12345678")).toEqual({ origin: "https://abc-def.trycloudflare.com", code: "12345678" });
    expect(parseJarvisLink(" https://abc.trycloudflare.com ")).toEqual({ origin: "https://abc.trycloudflare.com", code: null });
    expect(parseJarvisLink("http://abc.trycloudflare.com/#c=12345678")).toBeNull();
    expect(parseJarvisLink("https://evil.com/#c=12345678")).toBeNull();
    expect(parseJarvisLink("take me to hornbachers")).toBeNull();
  });

  function jarvisServer(opts: { askFirst?: boolean; status?: number } = {}) {
    const log: { url: string; auth: string | null; body: any }[] = [];
    let polls = 0;
    const fetchFn: FetchFn = async (url, init) => {
      const headers = new Headers(init?.headers);
      log.push({ url, auth: headers.get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
      const path = new URL(url).pathname;
      if (path === "/api/pair") return JSON.parse(String(init!.body)).code === "12345678" ? json(200, { token: "tok" }) : json(403, {});
      if (path === "/api/hello") return json(200, { paired: headers.get("Authorization") === "Bearer tok" });
      if (path === "/api/send") return opts.status ? json(opts.status, {}) : json(200, { turn: "t1" });
      if (path === "/api/turn") {
        polls++;
        if (opts.askFirst) return json(200, { id: "t1", text: "", done: false, version: 1, ask: { id: 3 } });
        return polls < 2 ? json(200, { id: "t1", text: "Thinking", done: false, version: polls }) : json(200, { id: "t1", text: "The Twins won 5 to 3.", done: true, version: 9 });
      }
      return json(404, {});
    };
    return { log, fetchFn };
  }

  it("pairs once with the code, then moves to a new address without one", async () => {
    const kv = new Kv();
    const s = jarvisServer();
    const j = new JarvisBrain(kv, s.fetchFn, async () => undefined);
    expect(j.ready()).toBe(false);
    expect(await j.connect("https://new.trycloudflare.com")).toMatch(/no pairing code/);
    expect(await j.connect("https://a.trycloudflare.com/#c=00000000")).toMatch(/turned down/);
    expect(await j.connect("https://a.trycloudflare.com/#c=12345678")).toMatch(/^Connected to Jarvis/);
    expect(s.log.at(-1)!.body).toEqual({ code: "12345678", name: "Lil Puppa", kind: "app" });
    expect(await j.connect("https://b.trycloudflare.com/")).toBe("Got Jarvis's new address.");
    await j.ping();
    expect(s.log.at(-1)!.url).toBe("https://b.trycloudflare.com/api/hello");
    expect(s.log.at(-1)!.auth).toBe("Bearer tok");
  });

  it("asks Jarvis with the earlier turns, waits for the finished answer and reads it", async () => {
    const kv = new Kv();
    const s = jarvisServer();
    const j = new JarvisBrain(kv, s.fetchFn, async () => undefined);
    await j.connect("https://a.trycloudflare.com/#c=12345678");
    const r = await j.reply(
      [
        { role: "user", text: "who do the twins play", at: 0 },
        { role: "model", text: "The Royals.", at: 1 },
        { role: "user", text: "who won", at: 2 },
      ],
      "It is Monday.",
    );
    expect(r).toEqual({ text: "The Twins won 5 to 3." });
    const sent = s.log.find((l) => l.url.endsWith("/api/send"))!;
    expect(sent.auth).toBe("Bearer tok");
    expect(sent.body.text).toMatch(/It is Monday\.[\s\S]*Driver: who do the twins play\nLil Puppa: The Royals\.[\s\S]*\nwho won$/);
    expect(s.log.filter((l) => l.url.includes("/api/turn")).map((l) => new URL(l.url).searchParams.get("after"))).toEqual(["-1", "1"]);
  });

  it("tells the driver when Jarvis needs a yes, and reports a phone Jarvis forgot", async () => {
    const kv = new Kv();
    const asks = jarvisServer({ askFirst: true });
    const j = new JarvisBrain(kv, asks.fetchFn, async () => undefined);
    await j.connect("https://a.trycloudflare.com/#c=12345678");
    expect((await j.reply([{ role: "user", text: "delete my book", at: 0 }], "")).text).toMatch(/yes or no/);
    const forgot = new JarvisBrain(kv, jarvisServer({ status: 401 }).fetchFn, async () => undefined);
    await expect(forgot.reply([{ role: "user", text: "hi", at: 0 }], "")).rejects.toMatchObject({ kind: "denied" });
  });
});

describe("Jarvis poll that hangs", () => {
  it("always sends the driver's question whole, shortening the background instead", async () => {
    const kv = new Kv();
    kv.set(JarvisBrain.KEY, JSON.stringify({ origin: "https://a.trycloudflare.com", token: "tok" }));
    let sent = "";
    const fetchFn: FetchFn = async (url, init) => {
      if (url.endsWith("/api/send")) {
        sent = JSON.parse(String(init?.body)).text;
        return json(200, { turn: "t1" });
      }
      return json(200, { done: true, events: [{ kind: "reply", text: "Leo plays hockey." }] });
    };
    const j = new JarvisBrain(kv, fetchFn, async () => undefined, 2000);
    const long = "x".repeat(600);
    const turns: Turn[] = [...Array.from({ length: 6 }, (_, i) => ({ role: (i % 2 ? "model" : "user") as Turn["role"], text: long, at: i })), { role: "user", text: "what sport does my son play?", at: 9 }];
    await j.reply(turns, "Memories: " + "y".repeat(5000)).catch(() => undefined);
    expect(sent.length).toBeLessThanOrEqual(JARVIS_MAX_CHARS);
    expect(sent.endsWith("\nwhat sport does my son play?")).toBe(true);
    expect(sent.startsWith("[Asked through Lil Puppa")).toBe(true);
  });

  it("gives up after the overall wait instead of blocking Talk", async () => {
    const kv = new Kv();
    kv.set(JarvisBrain.KEY, JSON.stringify({ origin: "https://a.trycloudflare.com", token: "tok" }));
    const fetchFn: FetchFn = async (url) => (url.endsWith("/api/send") ? json(200, { turn: "t1" }) : new Promise<Response>(() => undefined));
    const j = new JarvisBrain(kv, fetchFn, async () => undefined, 50);
    await expect(j.reply([{ role: "user", text: "hi", at: 0 }], "")).rejects.toMatchObject({ kind: "down", message: "Jarvis took too long" });
  });
});

describe("Breaker", () => {
  it("skips a brain after two failures for a minute, and for half an hour when out of free uses", () => {
    const clock = { t: 0 };
    const b = new Breaker(() => clock.t);
    b.failure("down");
    expect(b.canTry()).toBe(true);
    b.failure("down");
    expect(b.canTry()).toBe(false);
    clock.t = 60_000;
    expect(b.canTry()).toBe(true);
    b.success();
    b.failure("quota");
    clock.t += 29 * 60_000;
    expect(b.canTry()).toBe(false);
    clock.t += 60_000;
    expect(b.canTry()).toBe(true);
  });
});

describe("Conversation", () => {
  const setup = (brains: Brain[]) => {
    const clock = { t: 1_000_000 };
    const kv = new Kv();
    const c = new Conversation(brains, kv, () => "ctx", () => clock.t);
    return { clock, kv, c };
  };
  const echo = (name = "Gemini") => new ScriptBrain(name, (turns) => ({ text: `${name}: ${turns.at(-1)?.text}` }));

  it("keeps the earlier turns so a follow-up makes sense", async () => {
    const g = echo();
    const { c, clock } = setup([g]);
    await c.ask("who wrote the hobbit");
    clock.t += 10_000;
    await c.ask("what else did he write");
    expect(g.seen[1]!.map((t) => `${t.role}:${t.text}`)).toEqual(["user:who wrote the hobbit", "model:Gemini: who wrote the hobbit", "user:what else did he write"]);
  });

  it("is a follow-up only shortly after an answer", async () => {
    const { c, clock } = setup([echo()]);
    expect(c.active).toBe(false);
    await c.ask("hi");
    expect(c.active).toBe(true);
    clock.t += FOLLOW_UP_MS + 1;
    expect(c.active).toBe(false);
  });

  it("starts a new conversation after 20 quiet minutes, or when asked", async () => {
    const g = echo();
    const { c, clock } = setup([g]);
    await c.ask("one");
    clock.t += FORGET_AFTER_MS + 1;
    await c.ask("two");
    expect(g.seen[1]!.map((t) => t.text)).toEqual(["two"]);
    c.forget();
    expect(c.history()).toEqual([]);
  });

  it("sends the brain only the last turns, and keeps a longer log for the look back", async () => {
    const g = echo();
    const { c } = setup([g]);
    for (let i = 0; i < MAX_LOG; i++) await c.ask(`q${i}`);
    expect(c.history()).toHaveLength(MAX_LOG);
    expect(g.seen.at(-1)!.length).toBe(MAX_TURNS);
    expect(g.seen.at(-1)!.at(-1)!.text).toBe(`q${MAX_LOG - 1}`);
  });

  it("remembers the conversation after the app restarts", async () => {
    const { c, kv, clock } = setup([echo()]);
    await c.ask("my name is Justin");
    const again = new Conversation([echo()], kv, () => "", () => clock.t + 5_000);
    expect(again.history().map((t) => t.text)).toEqual(["my name is Justin", "Gemini: my name is Justin"]);
    expect(again.active).toBe(true);
    kv.set("lilpuppa.chat", "{broken");
    expect(new Conversation([echo()], kv, () => "").history()).toEqual([]);
  });

  it("lets Jarvis answer when Gemini is out of free uses, and skips Gemini for a while", async () => {
    const gemini = new ScriptBrain("Gemini", () => Promise.reject(new BrainError("out", "quota")));
    const jarvis = echo("Jarvis");
    const { c } = setup([gemini, jarvis]);
    expect((await c.ask("tell me a joke")).text).toBe("Jarvis: tell me a joke");
    expect((await c.ask("another")).text).toBe("Jarvis: another");
    expect(gemini.seen).toHaveLength(1);
    expect(c.lastOutcome).toMatchObject({ ok: true, brain: "Jarvis" });
    // Jarvis still sees the whole conversation, including what he said.
    expect(jarvis.seen[1]!.map((t) => t.text)).toEqual(["tell me a joke", "Jarvis: tell me a joke", "another"]);
  });

  it("says plainly when no brain can answer, and works again after a repair", async () => {
    let down = true;
    const g = new ScriptBrain("Gemini", (t) => (down ? Promise.reject(new BrainError("can't reach Gemini", "down")) : { text: `ok ${t.at(-1)?.text}` }));
    const { c } = setup([g, new ScriptBrain("Jarvis", () => ({ text: "x" }), false)]);
    expect((await c.ask("hi")).text).toBe(OFFLINE_SAY);
    expect((await c.ask("hi")).text).toBe(OFFLINE_SAY);
    expect(c.lastOutcome).toMatchObject({ ok: false, detail: "Gemini: can't reach Gemini" });
    down = false;
    expect((await c.ask("hi")).text).toBe(OFFLINE_SAY); // breaker open
    c.resetBreakers();
    expect(g.resets).toBe(1);
    expect((await c.ask("hi")).text).toBe("ok hi");
    // The failed questions were not kept as conversation.
    expect(c.history().map((t) => t.text)).toEqual(["hi", "ok hi"]);
  });

  it("says when this build has no brain at all", async () => {
    const { c } = setup([new ScriptBrain("Gemini", () => ({ text: "x" }), false)]);
    expect(c.available()).toBe(false);
    expect((await c.ask("hi")).text).toMatch(/no brain/);
  });
});

describe("self-test for the brain", () => {
  it("passes when one brain can be reached, and the repair resets the brains", async () => {
    let up = false;
    const g = new ScriptBrain("Gemini", () => (up ? { text: "" } : Promise.reject(new BrainError("down", "down"))));
    const c = new Conversation([g], new Kv(), () => "");
    const { check, repair } = brainCheck(c);
    expect(check.applies!()).toBe(true);
    expect(await check.run()).toEqual({ ok: false, detail: "Gemini: down" });
    up = true;
    expect(await check.run()).toEqual({ ok: true, detail: "Gemini can be reached." });
    await repair.apply();
    expect(g.resets).toBe(1);
  });

  it("Dark RSI repairs a brain that stopped answering and keeps the result", async () => {
    let fixed = false;
    const g = new ScriptBrain("Gemini", () => (fixed ? { text: "" } : Promise.reject(new BrainError("down", "down"))));
    g.reset = () => {
      fixed = true;
    };
    const c = new Conversation([g], new Kv(), () => "");
    const { check, repair } = brainCheck(c);
    const rsi = new DarkRsi([check], [repair], new Kv());
    await rsi.round(true);
    const state = rsi.states().find((s) => s.id === "brain.reach")!;
    expect(state.status).toBe("repaired");
  });
});

describe("spoken", () => {
  it("strips markdown, links and list marks so it reads aloud cleanly", () => {
    expect(spoken("# Hi\n- **one** [site](https://x.com)\n- two https://y.com ok")).toBe("Hi one site two ok");
  });
});
