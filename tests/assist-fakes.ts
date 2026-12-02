import type { LatLon } from "../src/core/geo";
import type { CalendarEvent, CalendarPort } from "../src/core/planner";
import type { Contact, PhonePort } from "../src/core/phone";
import type { Place, Route, Router } from "../src/core/tomtom";

export const CAR: LatLon = { lat: 46.8739, lon: -96.7672 };
export const SANFORD: Place = { name: "Sanford Medical Center Fargo", address: "5225 23rd Ave S, Fargo, ND 58104", at: { lat: 46.8467, lon: -96.8411 }, poi: true, phone: "+1 701-234-2000" };
export const HORNBACHERS: Place = { name: "Hornbacher's", address: "2510 S University Dr, Fargo, ND 58103", at: { lat: 46.8508, lon: -96.8143 }, poi: true, phone: "(701) 293-5444" };
export const PLUMBERS: Place[] = [
  { name: "Roto-Rooter Plumbing", address: "1 Main Ave, Fargo, ND", at: { lat: 46.875, lon: -96.78 }, poi: true, phone: "701-555-0101" },
  { name: "Fargo Plumbing & Heating", address: "2 Main Ave, Fargo, ND", at: { lat: 46.88, lon: -96.79 }, poi: true, phone: "701-555-0102" },
  { name: "Moorhead Plumbing", address: "3 Center Ave, Moorhead, MN", at: { lat: 46.874, lon: -96.76 }, poi: true },
];

/** Search answers by keyword; routes take `minutes` minutes. */
export class AssistRouter implements Router {
  searches: string[] = [];
  minutes = 12;
  down = false;
  constructor(private readonly places: Record<string, Place[]> = { sanford: [SANFORD], hornbacher: [HORNBACHERS], plumb: PLUMBERS }) {}
  async search(q: string): Promise<Place[]> {
    this.searches.push(q);
    if (this.down) throw new Error("down");
    const k = Object.keys(this.places).find((key) => q.toLowerCase().includes(key));
    return k ? this.places[k]! : [];
  }
  async route(from: LatLon, to: LatLon): Promise<Route> {
    if (this.down) throw new Error("down");
    return { path: [from, to], lengthM: 5000, timeS: this.minutes * 60, instructions: [] };
  }
}

export class FakeCalendar implements CalendarPort {
  created: { title: string; start: number; end: number; location: string | null }[] = [];
  denied = false;
  constructor(public list: CalendarEvent[] = []) {}
  async events(from: number, to: number): Promise<CalendarEvent[]> {
    if (this.denied) throw new Error("Calendar permission was denied");
    return [...this.list, ...this.created.map((c, i) => ({ id: `new${i}`, title: c.title, start: c.start, location: c.location, allDay: false }))].filter((e) => e.start >= from && e.start < to);
  }
  async create(e: { title: string; start: number; end: number; location: string | null }): Promise<string> {
    if (this.denied) throw new Error("Calendar permission was denied");
    this.created.push(e);
    return `new${this.created.length - 1}`;
  }
}

export class FakePhone implements PhonePort {
  calls: string[] = [];
  saved: { name: string; phone: string; address: string }[] = [];
  how: "direct" | "dialer" = "direct";
  account: string | null = "hawpetossjustin25@gmail.com";
  deny = false;
  constructor(public people: Contact[] = CONTACTS) {}
  async contacts(): Promise<Contact[]> {
    if (this.deny) throw new Error("Contacts permission was denied");
    return this.people;
  }
  async save(c: { name: string; phone: string; address: string }) {
    if (this.deny) throw new Error("Contacts permission was denied");
    this.saved.push(c);
    return { account: this.account };
  }
  async call(number: string) {
    this.calls.push(number);
    return this.how;
  }
}

export const CONTACTS: Contact[] = [
  { id: "1", name: "Mom", phones: [{ number: "701-555-1000", label: "mobile" }] },
  { id: "2", name: "Mike Johnson", phones: [{ number: "701-555-2000", label: "mobile" }, { number: "701-555-2001", label: "work" }] },
  { id: "3", name: "Mike Peterson", phones: [{ number: "218-555-3000", label: "mobile" }] },
  { id: "4", name: "Sarah Olson", phones: [{ number: "218-555-4000", label: "home" }] },
  { id: "5", name: "Dr. Anderson Office", phones: [{ number: "701-555-5000", label: "work" }] },
  { id: "6", name: "Jessica", phones: [] },
];

export const memoryKv = () => {
  const m = new Map<string, string>();
  return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), m };
};
