import { HEADS_UP_MS, LEAVE_BUFFER_MS, NO_PLACE_REMIND_MS, Planner, parseAppointment } from "../src/core/planner";
import { AssistRouter, CAR, FakeCalendar, memoryKv } from "./assist-fakes";

const START = new Date(2026, 11, 2, 10, 0).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const clock = () => {
  const c = { t: START };
  return { c, now: () => c.t };
};

describe("parseAppointment", () => {
  const CASES: [string, string, number, string | null][] = [
    ["remind me dentist tomorrow at 3 at Sanford", "dentist", at(3, 15), "sanford"],
    ["remind me about my dentist appointment tomorrow at 3 at Sanford", "dentist appointment", at(3, 15), "sanford"],
    ["add an appointment dentist friday at 9 am at Sanford", "dentist", at(4, 9), "sanford"],
    ["set a reminder for oil change at 4 pm at Valvoline", "oil change", at(2, 16), "valvoline"],
    ["schedule haircut tomorrow at 11 at Great Clips", "haircut", at(3, 11), "great clips"],
    ["i have a doctor appointment on december 15 at 2 at Essentia", "doctor appointment", at(15, 14), "essentia"],
    ["put court on monday at 10 on my calendar", "court", at(7, 10), null],
    ["remind me to go to Hornbacher's at 5", "go to hornbacher's", at(2, 17), "hornbacher's"],
    ["remind me to call mom in 20 minutes", "call mom", START + 20 * 60_000, null],
    ["dentist tomorrow at 3:30 pm at Sanford", "dentist", at(3, 15, 30), "sanford"],
    ["book an appointment with the vet tomorrow at noon at Red River Animal Hospital", "appointment with the vet", at(3, 12), "red river animal hospital"],
  ];
  it.each(CASES)("%s", (text, title, start, place) => {
    const p = parseAppointment(text, START);
    expect(p).toEqual({ ok: true, title, start, place });
  });

  it("asks for a time when there isn't one", () => {
    expect(parseAppointment("dentist tomorrow at 3 at 1104 2nd ave s", START)).toMatchObject({ ok: true, title: "dentist", place: "1104 2nd ave s" });
    expect(parseAppointment("dentist tomorrow at 23 broadway at 3 pm", START)).toMatchObject({ ok: true, title: "dentist", place: "23 broadway" });
    expect(parseAppointment("remind me dentist at Sanford", START)).toMatchObject({ ok: false, say: expect.stringContaining("What time") });
  });
});

describe("Planner", () => {
  it("adds an appointment, finds the place on the map and puts it in the phone's calendar", async () => {
    const { now } = clock();
    const cal = new FakeCalendar();
    const p = new Planner(new AssistRouter(), memoryKv(), cal, now);
    const r = await p.add("remind me dentist tomorrow at 3 at Sanford", CAR);
    expect(r.ok).toBe(true);
    expect(r.say).toBe("Added dentist, tomorrow at 3 PM at Sanford Medical Center Fargo. It's in your phone's calendar too.");
    expect(cal.created).toEqual([{ title: "Dentist", start: at(3, 15), end: at(3, 16), location: "Sanford Medical Center Fargo, 5225 23rd Ave S, Fargo, ND 58104" }]);
    await p.refreshPhone();
    expect(p.list(START, at(4, 0))).toHaveLength(1);
  });

  it("keeps its own copy when the phone won't share the calendar", async () => {
    const { now } = clock();
    const cal = new FakeCalendar();
    cal.denied = true;
    const kv = memoryKv();
    const p = new Planner(new AssistRouter(), kv, cal, now);
    const r = await p.add("dentist tomorrow at 3 at Sanford", CAR);
    expect(r.say).not.toContain("calendar too");
    expect(new Planner(new AssistRouter(), kv, null, now).list(START, at(4, 0)).map((a) => a.title)).toEqual(["dentist"]);
  });

  it("says when a place can't be found and still saves it", async () => {
    const { now } = clock();
    const p = new Planner(new AssistRouter(), memoryKv(), null, now);
    const r = await p.add("lunch at 1 at Nowhere Diner", CAR);
    expect(r.say).toContain("couldn't find that place");
    expect(p.list(START, at(3, 0))[0]!.spot).toBeNull();
  });

  it("reads the phone's calendar and leaves out all-day events", async () => {
    const { now } = clock();
    const cal = new FakeCalendar([
      { id: "e1", title: "Eye exam", start: at(2, 14), location: "Sanford", allDay: false },
      { id: "e2", title: "Birthday", start: at(2, 0), location: null, allDay: true },
    ]);
    const p = new Planner(new AssistRouter(), memoryKv(), cal, now);
    await p.refreshPhone();
    expect(p.list(START, at(3, 0)).map((a) => [a.title, a.source])).toEqual([["Eye exam", "phone"]]);
    expect(await p.agenda(0, CAR)).toBe("One appointment today. Eye exam at 2 PM at Sanford Medical Center Fargo, 12 minutes away. Leave by 1:43 PM.");
  });

  it("briefs once when a drive starts, then not again for 2 hours", async () => {
    const { c, now } = clock();
    const p = new Planner(new AssistRouter(), memoryKv(), null, now);
    expect(await p.briefing(CAR)).toBeNull();
    c.t += 3 * 3_600_000;
    await p.add("dentist at 4 at Sanford", CAR);
    expect(await p.briefing(CAR)).toBe("One appointment today. Dentist at 4 PM at Sanford Medical Center Fargo, 12 minutes away. Leave by 3:43 PM.");
    c.t += 60 * 60_000;
    expect(await p.briefing(CAR)).toBeNull();
  });

  it("gives a heads-up 10 minutes before leaving, then says it's time to leave, once each", async () => {
    const { c, now } = clock();
    const router = new AssistRouter();
    router.minutes = 20;
    const p = new Planner(router, memoryKv(), null, now);
    await p.add("dentist at 2 at Sanford", CAR);
    const leaveAt = at(2, 14) - 20 * 60_000 - LEAVE_BUFFER_MS;
    c.t = leaveAt - HEADS_UP_MS - 60_000;
    expect(await p.tick(CAR)).toEqual([]);
    c.t = leaveAt - HEADS_UP_MS;
    expect(await p.tick(CAR)).toEqual(["Heads up: dentist at 2 PM. Leave in 10 minutes."]);
    expect(await p.tick(CAR)).toEqual([]);
    c.t = leaveAt;
    expect(await p.tick(CAR)).toEqual(["Time to leave for dentist at 2 PM. Sanford Medical Center Fargo is 20 minutes away. Say take me there."]);
    expect(p.lastPlace?.name).toBe("Sanford Medical Center Fargo");
    c.t += 60_000;
    expect(await p.tick(CAR)).toEqual([]);
  });

  it("goes by live traffic: a slower drive moves the reminder earlier", async () => {
    const { c, now } = clock();
    const router = new AssistRouter();
    const p = new Planner(router, memoryKv(), null, now);
    await p.add("dentist at 2 at Sanford", CAR);
    router.minutes = 45;
    c.t = at(2, 14) - 45 * 60_000 - LEAVE_BUFFER_MS;
    expect((await p.tick(CAR))[0]).toContain("Time to leave");
  });

  it("reminds 15 minutes before when there's no place", async () => {
    const { c, now } = clock();
    const p = new Planner(new AssistRouter(), memoryKv(), null, now);
    await p.add("call the bank at 3", CAR);
    c.t = at(2, 15) - NO_PLACE_REMIND_MS;
    expect(await p.tick(CAR)).toEqual(["Reminder: call the bank at 3 PM."]);
  });

  it("remembers what it already said across restarts", async () => {
    const { c, now } = clock();
    const kv = memoryKv();
    const p = new Planner(new AssistRouter(), kv, null, now);
    await p.add("call the bank at 3", CAR);
    c.t = at(2, 15) - NO_PLACE_REMIND_MS;
    expect(await p.tick(CAR)).toHaveLength(1);
    expect(await new Planner(new AssistRouter(), kv, null, now).tick(CAR)).toEqual([]);
  });

  it("still reminds when TomTom is down, using the last drive time", async () => {
    const { c, now } = clock();
    const router = new AssistRouter();
    const p = new Planner(router, memoryKv(), null, now);
    await p.add("dentist at 2 at Sanford", CAR);
    c.t = at(2, 12);
    await p.tick(CAR);
    router.down = true;
    c.t = at(2, 14) - 12 * 60_000 - LEAVE_BUFFER_MS;
    expect((await p.tick(CAR))[0]).toContain("Time to leave");
  });

  it("removes by name, and points phone calendar entries back to the calendar", async () => {
    const { now } = clock();
    const cal = new FakeCalendar([{ id: "e1", title: "Eye exam", start: at(2, 14), location: null, allDay: false }]);
    const p = new Planner(new AssistRouter(), memoryKv(), cal, now);
    await p.refreshPhone();
    await p.add("dentist tomorrow at 3", CAR);
    expect(p.remove("dentist")).toBe("Removed dentist, tomorrow at 3 PM.");
    expect(p.remove("eye exam")).toBe("That one is in your phone's calendar. Remove it there.");
    expect(p.remove("haircut")).toBe("I don't have an appointment called haircut.");
  });

  it("removes exactly the one picked when two have the same name", async () => {
    const { now } = clock();
    const p = new Planner(new AssistRouter(), memoryKv(), null, now);
    await p.add("dentist tomorrow at 3", CAR);
    await p.add("dentist friday at 3", CAR);
    const [, later] = p.list(START, at(9, 0));
    expect(p.removeId(later!.id)).toBe("Removed dentist, Friday at 3 PM.");
    expect(p.list(START, at(9, 0)).map((a) => a.start)).toEqual([at(3, 15)]);
    expect(p.removeId(later!.id)).toBe("That appointment is already gone.");
  });

  it("starts empty when the saved planner is damaged", () => {
    const kv = memoryKv();
    kv.set("strate-mod.planner", "{not json");
    expect(new Planner(new AssistRouter(), kv, null, () => START).list(0, Infinity)).toEqual([]);
  });

  it("refuses times that already passed", async () => {
    const p = new Planner(new AssistRouter(), memoryKv(), null, () => START);
    expect((await p.addParsed({ title: "x", start: START - 1, place: null }, CAR)).ok).toBe(false);
  });
});
