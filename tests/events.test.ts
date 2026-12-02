import { DowntownFargoSource, parseDowntownFargo, parseStamp, SeatGeekSource, TicketmasterSource, TownEvents, windowFor, type EventSource, type TownEvent } from "../src/core/events";

const NOW = new Date(2026, 11, 2, 10, 0).getTime(); // a Wednesday
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();

const PAGE = `<div class="event" role="listitem"> <div class="event-table c-event-date-stub"> <div class="c-event-date-stub__wrapper">
<div class="date-stub c-event-date-stub__start" title="Starts November 20, 2026 at 12:00 AM"> Nov <strong>20</strong> </div>
<div class="date-stub end-date c-event-date-stub__end-date" title="Ends December 13, 2026 at 12:00 AM"> Dec <strong>13</strong> </div> </div>
<div class="title c-event-date-stub__event-wrapper"> <a href="/events/2026-window-wonderland"> <strong class="c-event-date-stub__event-name" role="heading" aria-level="2"> 2026 Window Wonderland </strong> </a> </div> </div> </div>
<div class="event" role="listitem"> <div class="c-event-date-stub__wrapper"> <div class="date-stub c-event-date-stub__start" title="Starts December 2, 2026 at 5:30 PM"> Dec <strong>2</strong> </div> </div>
<div class="title"> <a href="/events/chicken-pot-pie-perfection--gluten-free"> <strong class="c-event-date-stub__event-name" role="heading" aria-level="2"> Chicken Pot Pie Perfection | Gluten Free! </strong> </a> </div> </div>
<div class="event" role="listitem"> <div title="Starts sometime soon"></div> <a href="/events/bad"><strong class="c-event-date-stub__event-name">Bad</strong></a></div>`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Downtown Fargo", () => {
  it("reads the list page", () => {
    const found = parseDowntownFargo(PAGE);
    expect(found.map((e) => [e.name, e.start])).toEqual([
      ["2026 Window Wonderland", at(-10, 0)],
      ["Chicken Pot Pie Perfection | Gluten Free!", at(2, 17, 30)],
    ]);
    expect(found[0]!.end).toBe(at(14, 0) - 1);
  });

  it("parses its dates", () => {
    expect(parseStamp("December 2, 2026 at 5:30 PM")).toBe(at(2, 17, 30));
    expect(parseStamp("December 2, 2026 at 12:15 AM")).toBe(at(2, 0, 15));
    expect(parseStamp("December 2, 2026")).toBe(at(2, 0));
    expect(parseStamp("Someday")).toBeNaN();
  });

  it("fetches and keeps only events in the window", async () => {
    const urls: string[] = [];
    const src = new DowntownFargoSource(async (u) => {
      urls.push(u);
      return new Response(urls.length === 1 ? PAGE : "", { status: 200 });
    });
    const found = await src.fetch(...windowFor("tonight", NOW));
    expect(found.map((e) => e.name)).toEqual(["2026 Window Wonderland", "Chicken Pot Pie Perfection | Gluten Free!"]);
    expect(urls).toEqual(["https://downtownfargo.com/events/", "https://downtownfargo.com/events/?Page=2"]);
  });
});

describe("SeatGeek", () => {
  it("asks for events near Fargo-Moorhead in UTC and reads venues", async () => {
    let asked = "";
    const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19);
    const src = new SeatGeekSource("CID", async (u) => {
      asked = u;
      return json({
        events: [
          { id: 1, title: "Lindsey Stirling with ARKIA", short_title: "Lindsey Stirling", datetime_utc: utc(at(2, 19)), type: "concert",
            venue: { name: "Scheels Arena", location: { lat: 46.8355, lon: -96.8755 } } },
          { id: 2, title: "Time TBD", datetime_utc: utc(at(2, 3)), time_tbd: true, venue: { name: "FARGODOME" } },
          { id: 3, title: "UC Davis Aggies at North Dakota State Bison", datetime_utc: utc(at(2, 20)), type: "ncaa_basketball", taxonomies: [{ name: "sports" }],
            venue: { name: "Scheels Center" } },
        ],
      });
    });
    const found = await src.fetch(...windowFor("today", NOW));
    expect(asked).toContain("client_id=CID");
    expect(asked).toContain("lat=46.8772&lon=-96.7898&range=20mi");
    expect(asked).toContain(`datetime_utc.gte=${encodeURIComponent(utc(windowFor("today", NOW)[0]))}`);
    expect(found.map((e) => [e.name, e.venue, e.start, e.kind])).toEqual([
      ["Lindsey Stirling", "Scheels Arena", at(2, 19), "Music"],
      ["UC Davis Aggies at North Dakota State Bison", "Scheels Center", at(2, 20), "Sports"],
    ]);
    expect(found[0]!.at).toEqual({ lat: 46.8355, lon: -96.8755 });
    expect(found[1]!.at).toBeNull();
  });

  it("fails clearly on a bad client id", async () => {
    await expect(new SeatGeekSource("BAD", async () => json({}, 403)).fetch(0, 1)).rejects.toThrow("403");
  });
});

describe("Ticketmaster", () => {
  it("asks for events near Fargo-Moorhead and reads venues", async () => {
    let asked = "";
    const src = new TicketmasterSource("KEY", async (u) => {
      asked = u;
      return json({
        _embedded: {
          events: [
            { id: "1", name: "Luke Combs", dates: { start: { dateTime: new Date(at(2, 19)).toISOString() } }, classifications: [{ segment: { name: "Music" } }],
              _embedded: { venues: [{ name: "FARGODOME", location: { latitude: "46.9006", longitude: "-96.8003" } }] } },
            { id: "2", name: "Date TBD", dates: { start: { localDate: "2026-12-02", dateTBD: true } } },
            { id: "3", name: "Fargo Force", dates: { start: { localDate: "2026-12-02", localTime: "19:05:00" } }, _embedded: { venues: [{ name: "Scheels Arena" }] } },
          ],
        },
      });
    });
    const found = await src.fetch(...windowFor("today", NOW));
    expect(asked).toContain("latlong=46.8772%2C-96.7898");
    expect(asked).toContain("apikey=KEY");
    expect(found.map((e) => [e.name, e.venue, e.start, e.kind])).toEqual([
      ["Luke Combs", "FARGODOME", at(2, 19), "Music"],
      ["Fargo Force", "Scheels Arena", at(2, 19, 5), "Event"],
    ]);
    expect(found[0]!.at).toEqual({ lat: 46.9006, lon: -96.8003 });
  });

  it("fails clearly on a bad key", async () => {
    await expect(new TicketmasterSource("BAD", async () => json({}, 401)).fetch(0, 1)).rejects.toThrow("401");
  });
});

describe("TownEvents", () => {
  const ev = (name: string, start: number, extra: Partial<TownEvent> = {}): TownEvent => ({ id: name, name, start, end: null, venue: "FARGODOME", at: null, kind: "Music", source: "t", ...extra });
  const source = (list: TownEvent[], fail = false): EventSource & { calls: number } => ({
    name: "fake",
    calls: 0,
    async fetch() {
      this.calls++;
      if (fail) throw new Error("down");
      return list;
    },
  });

  it("reads what's going on tonight, soonest first, without duplicates", async () => {
    const s = source([ev("Luke Combs", at(2, 19)), ev("Comedy Night", at(2, 18)), ev("Luke Combs", at(2, 19)), ev("Tomorrow show", at(3, 19))]);
    const t = new TownEvents([s], () => NOW);
    expect(await t.say("tonight")).toBe(
      "2 things going on tonight. 1, Comedy Night at FARGODOME, 6 PM. 2, Luke Combs at FARGODOME, 7 PM. Say take me to the first one, or add the first one to my planner.",
    );
    expect(t.pick(1)?.name).toBe("Luke Combs");
    expect(t.pick(null)?.name).toBe("Luke Combs");
    await t.say("tonight");
    expect(t.pick(null)?.name).toBe("Comedy Night");
    expect(s.calls).toBe(1);
  });

  it("briefs once a day with real events, not long-running ones", async () => {
    const t = new TownEvents([source([ev("Window Wonderland", at(1, 0), { end: at(13, 0) }), ev("Luke Combs", at(2, 19))])], () => NOW);
    expect(await t.briefing()).toBe("Going on in town today: Luke Combs at FARGODOME, 7 PM.");
    expect(await t.briefing()).toBeNull();
  });

  it("keeps working when one listing is down, and says so when all are", async () => {
    expect(await new TownEvents([source([], true), source([ev("Luke Combs", at(2, 19))])], () => NOW).say("today")).toContain("Luke Combs");
    expect(await new TownEvents([source([], true)], () => NOW).say("today")).toBe("I can't reach the event listings right now. Try again in a few minutes.");
    expect(await new TownEvents([source([])], () => NOW).say("weekend")).toBe("I don't see anything listed this weekend.");
    expect(await new TownEvents([], () => NOW).say("today")).toBe("Town events aren't set up in this build yet.");
  });

  it("works out the weekend", () => {
    expect(windowFor("weekend", NOW)).toEqual([at(4, 17), at(7, 0)]);
    expect(windowFor("weekend", at(5, 12))).toEqual([at(5, 12), at(7, 0)]);
    expect(windowFor("tomorrow", NOW)).toEqual([at(3, 0), at(4, 0)]);
    expect(windowFor("tonight", NOW)).toEqual([at(2, 17), at(3, 0)]);
  });
});
