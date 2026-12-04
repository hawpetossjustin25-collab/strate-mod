import { Assistant, CALL_ASK_MIN_MS } from "../src/core/assistant";
import { TownEvents } from "../src/core/events";
import { Navigator } from "../src/core/navigator";
import { PhoneHelper } from "../src/core/phone";
import { Planner } from "../src/core/planner";
import { ReportStore } from "../src/core/reports";
import { parseCommand } from "../src/core/voice";
import { AssistRouter, CAR, FakeCalendar, FakePhone, memoryKv } from "./assist-fakes";

const START = new Date(2026, 11, 2, 10, 0).getTime();

function setup() {
  const c = { t: START };
  const now = () => c.t;
  const router = new AssistRouter();
  const phone = new FakePhone();
  const cal = new FakeCalendar();
  const planner = new Planner(router, memoryKv(), cal, now);
  const helper = new PhoneHelper(router, phone, now);
  const events = new TownEvents(
    [{ name: "fake", fetch: async () => [{ id: "e", name: "Luke Combs", start: new Date(2026, 11, 2, 19).getTime(), end: null, venue: "FARGODOME", at: { lat: 46.9, lon: -96.8 }, kind: "Music", source: "fake" }, { id: "c", name: "Comedy Night", start: new Date(2026, 11, 2, 21).getTime(), end: null, venue: "Sidestreet", at: { lat: 46.87, lon: -96.79 }, kind: "Comedy", source: "fake" }] }],
    now,
  );
  const a = new Assistant(planner, helper, events, now);
  const said: string[] = [];
  let listens = 0;
  const store = new ReportStore({ load: () => null, save: () => undefined });
  const nav = new Navigator(router, store, { say: (t) => said.push(t) });
  nav.setAssistant((cmd, car) => a.handle(cmd, car), () => listens++);
  void nav.update({ at: CAR, headingDeg: 0, speedMps: 0, time: START });
  const hear = async (text: string) => {
    await nav.hear(text);
    await nav.settle();
    return said[said.length - 1];
  };
  return { c, a, nav, said, hear, phone, cal, planner, listens: () => listens };
}

describe("Talk: planner, phone and town events", () => {
  it("adds an appointment by voice and reads the day back", async () => {
    const t = setup();
    expect(await t.hear("hey lil puppa remind me dentist today at 3 at Sanford")).toBe("Added dentist, 3 PM at Sanford Medical Center Fargo. It's in your phone's calendar too.");
    expect(await t.hear("what are my appointments today")).toBe("One appointment today. Dentist at 3 PM at Sanford Medical Center Fargo, 12 minutes away. Leave by 2:43 PM.");
    expect(await t.hear("cancel my dentist appointment")).toBe("Removed dentist, 3 PM.");
  });

  it("keeps the minutes and dates people say", async () => {
    const t = setup();
    expect(await t.hear("remind me dentist tomorrow at 3:30 at Sanford")).toContain("tomorrow at 3:30 PM");
    expect(await t.hear("remind me haircut on 12/5 at 3")).toContain("Saturday at 3 PM");
  });

  it("finds a business, calls the first one, saves it and takes me there", async () => {
    const t = setup();
    expect(await t.hear("find a plumber near me")).toContain("I found 3 places");
    expect(await t.hear("call the first one")).toBe("Calling Roto-Rooter Plumbing, 1 Main Ave.");
    expect(await t.hear("save that number to my contacts")).toBe("Saved Roto-Rooter Plumbing to your Google contacts.");
    expect(await t.hear("take me there")).toMatch(/^Starting directions to Roto-Rooter Plumbing/);
    expect(t.phone.calls).toEqual(["701-555-0101"]);
  });

  it("calls a contact by name", async () => {
    const t = setup();
    expect(await t.hear("call mom")).toBe("Calling Mom.");
    expect(await t.hear("call mike")).toContain("Which one?");
    expect(await t.hear("the second one")).toBe("Calling Mike Peterson.");
    expect(await t.hear("call mike")).toContain("Which one?");
    expect(await t.hear("call the second one")).toBe("Calling Mike Peterson.");
  });

  it("asks what was booked after a call, and saves the answer", async () => {
    const t = setup();
    await t.hear("call hornbacher's");
    t.c.t += CALL_ASK_MIN_MS + 5_000;
    const back = t.a.cameBack();
    expect(back).toEqual({ say: expect.stringContaining("Did you book anything"), listen: true });
    expect(await t.hear("yes dentist friday at 3 at Sanford")).toBe("Added dentist, Friday at 3 PM at Sanford Medical Center Fargo. It's in your phone's calendar too.");
    expect(t.a.cameBack()).toBeNull();
  });

  it("takes a plain answer after a call too, and no means no", async () => {
    const t = setup();
    await t.hear("call mom");
    t.c.t += CALL_ASK_MIN_MS;
    t.a.cameBack();
    expect(await t.hear("haircut tomorrow at 11")).toBe("Added haircut, tomorrow at 11 AM. It's in your phone's calendar too.");
    await t.hear("call mom");
    t.c.t += CALL_ASK_MIN_MS;
    t.a.cameBack();
    expect(await t.hear("i need a follow-up friday at 3")).toMatch(/^Added follow-up, Friday at 3 PM\./);
    await t.hear("call mom");
    t.c.t += CALL_ASK_MIN_MS;
    t.a.cameBack();
    expect(await t.hear("take me to sanford at 3 pm")).not.toMatch(/^Added/);
    expect(t.a.pending?.kind).toBe("afterCall");
    await t.hear("call mom");
    t.c.t += CALL_ASK_MIN_MS;
    t.a.cameBack();
    expect(await t.hear("no")).toBe("Okay.");
    expect(t.a.pending).toBeNull();
    await t.hear("call mom");
    t.c.t += CALL_ASK_MIN_MS;
    t.a.cameBack();
    expect(await t.hear("no they couldn't fit me in tomorrow at 3")).toBe("Okay.");
    expect(t.a.pending).toBeNull();
  });

  it("saves and goes to the business that was called, not the first one", async () => {
    const t = setup();
    await t.hear("find a plumber near me");
    expect(await t.hear("call the second one")).toBe("Calling Fargo Plumbing & Heating, 2 Main Ave.");
    expect(await t.hear("save that number")).toBe("Saved Fargo Plumbing & Heating to your Google contacts.");
    expect(await t.hear("take me there")).toMatch(/^Starting directions to Fargo Plumbing & Heating/);
    await t.hear("call the first one");
    expect(await t.hear("call fargo plumbing & heating")).toBe("Calling Fargo Plumbing & Heating, 2 Main Ave.");
    expect(await t.hear("save that number")).toBe("Saved Fargo Plumbing & Heating to your Google contacts.");
  });

  it("doesn't ask after a short call", async () => {
    const t = setup();
    await t.hear("call mom");
    t.c.t += 5_000;
    expect(t.a.cameBack()).toBeNull();
  });

  it("reads a text and adds the appointment in it on a yes", async () => {
    const t = setup();
    const r = t.a.hearText({ app: "sms", from: "Sanford", text: "Your appointment at Sanford is confirmed for Dec 5 at 3:00 PM", at: START });
    await t.nav.deliver(r);
    expect(t.said.at(-1)).toContain("Want me to add it to your planner?");
    expect(t.listens()).toBe(1);
    expect(await t.hear("yes")).toContain("Added Sanford appointment, Saturday at 3 PM");
    expect(await t.hear("read my texts")).toContain("The last text was from Sanford");
  });

  it("adds the event picked last, not the first one", async () => {
    const t = setup();
    await t.hear("what's going on tonight");
    expect(await t.hear("take me to the second one")).toContain("Starting directions to Sidestreet");
    expect(await t.hear("add it to my planner")).toContain("Added Comedy Night, 9 PM at Sidestreet");
    expect(await t.hear("add the 1st one to my planner")).toContain("Added Luke Combs");
  });

  it("tells what's going on in town and adds it to the planner", async () => {
    const t = setup();
    expect(await t.hear("what's going on in town tonight")).toContain("Luke Combs at FARGODOME, 7 PM");
    expect(await t.hear("add it to my planner")).toBe("Added Luke Combs, 7 PM at FARGODOME. I couldn't find that place on the map, so I'll remind you 15 minutes before. It's in your phone's calendar too.");
    await t.hear("what's going on tonight");
    expect(await t.hear("take me to the first one")).toMatch(/^Starting directions to FARGODOME/);
  });

  it("doesn't make up a start time for something already going on", async () => {
    const t = setup();
    t.c.t = new Date(2026, 11, 2, 18, 0).getTime();
    await t.hear("what's going on tonight");
    t.c.t = new Date(2026, 11, 2, 19, 30).getTime();
    expect(await t.hear("add it to my planner")).toBe("Luke Combs is already going on. Say take me there to go now.");
    expect(t.cal.created).toEqual([]);
  });

  it("briefs when a drive starts and says time to leave", async () => {
    const t = setup();
    await t.hear("remind me dentist today at 3 at Sanford");
    expect(await t.a.driveStarted(CAR)).toBe(
      "One appointment today. Dentist at 3 PM at Sanford Medical Center Fargo, 12 minutes away. Leave by 2:43 PM. Going on in town today: Luke Combs at FARGODOME, 7 PM. Comedy Night at Sidestreet, 9 PM.",
    );
    t.c.t = new Date(2026, 11, 2, 14, 43).getTime();
    expect(await t.a.tick(CAR)).toEqual(["Time to leave for dentist at 3 PM. Sanford Medical Center Fargo is 12 minutes away. Say take me there."]);
    expect(await t.hear("take me there")).toMatch(/^Starting directions to Sanford Medical Center Fargo/);
  });

  it.each(["what can you do", "lil puppa help", "how does this work", "who are you"])("explains itself on %s", async (q) => {
    const t = setup();
    expect(await t.hear(q)).toMatch(/^Hello, I'm Lil Puppa, your driving helper/);
  });

  it("still navigates like before", async () => {
    const t = setup();
    expect(await t.hear("take me to hornbacher's")).toMatch(/^Starting directions to Hornbacher's/);
    expect(await t.hear("yes")).toBe("I'm not waiting on an answer right now.");
  });
});

describe("parseCommand for the new commands", () => {
  const CASES: [string, string][] = [
    ["remind me dentist tomorrow at 3 at sanford", "addAppointment"],
    ["lil puppa set a reminder to call the bank at 2", "addAppointment"],
    ["add an appointment haircut friday at 10", "addAppointment"],
    ["put court on my calendar monday at 9", "addAppointment"],
    ["i have a doctor appointment tomorrow at 2", "addAppointment"],
    ["schedule oil change saturday at 9", "addAppointment"],
    ["what are my appointments today", "agenda"],
    ["what's on my schedule tomorrow", "agenda"],
    ["do i have any appointments", "agenda"],
    ["what do i have today", "agenda"],
    ["what's next", "agenda"],
    ["cancel my dentist appointment", "removeAppointment"],
    ["delete the haircut reminder", "removeAppointment"],
    ["take court off my calendar", "removeAppointment"],
    ["what's going on in town", "events"],
    ["any concerts this weekend", "events"],
    ["what's happening tonight", "events"],
    ["is there anything going on in fargo tomorrow", "events"],
    ["read my texts", "readTexts"],
    ["any new messages", "readTexts"],
    ["read that again", "readTexts"],
    ["find a plumber near me", "lookup"],
    ["what's the number for hornbacher's", "lookup"],
    ["phone number for sanford", "lookup"],
    ["look up hornbacher's phone number", "lookup"],
    ["find me an electrician to call", "lookup"],
    ["call mom", "call"],
    ["dial mike johnson", "call"],
    ["give sarah a call", "call"],
    ["call hornbacher's", "call"],
    ["call the first one", "callPick"],
    ["call number 2", "callPick"],
    ["call it", "callPick"],
    ["save that number", "saveContact"],
    ["save it to my contacts", "saveContact"],
    ["add that to my contacts", "saveContact"],
    ["save the second one", "saveContact"],
    ["take me there", "goThere"],
    ["take me to the first one", "goThere"],
    ["go there", "goThere"],
    ["yes", "confirm"],
    ["yeah add it", "confirm"],
    ["okay", "confirm"],
    ["no thanks", "confirm"],
    ["nope", "confirm"],
    ["take me to hornbacher's", "navigate"],
    ["ok take me to west acres", "navigate"],
    ["give me directions to sanford", "navigate"],
    ["show me the way to ndsu", "navigate"],
    ["find hornbacher's", "navigate"],
    ["where is the fargo theatre", "navigate"],
    ["the hoe cakes are here", "report"],
  ];
  it.each(CASES)("%s -> %s", (heard, kind) => expect(parseCommand(heard).kind).toBe(kind));

  it("keeps the details", () => {
    expect(parseCommand("call the second one")).toEqual({ kind: "callPick", index: 1 });
    expect(parseCommand("save the last one")).toEqual({ kind: "saveContact", index: -1 });
    expect(parseCommand("take me to the third one")).toEqual({ kind: "goThere", index: 2 });
    expect(parseCommand("what's on my calendar tomorrow")).toEqual({ kind: "agenda", day: 1 });
    expect(parseCommand("any concerts this weekend")).toEqual({ kind: "events", when: "weekend" });
    expect(parseCommand("what's the number for hornbacher's")).toEqual({ kind: "lookup", query: "hornbacher's" });
    expect(parseCommand("yes dentist friday at 3")).toEqual({ kind: "confirm", yes: true, extra: "dentist friday at 3" });
  });
});
