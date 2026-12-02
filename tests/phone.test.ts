import { appointmentInText, matchContacts, PhoneHelper, sayNumber, similarity } from "../src/core/phone";
import { AssistRouter, CAR, CONTACTS, FakePhone } from "./assist-fakes";

const NOW = new Date(2026, 11, 2, 10, 0).getTime();
const helper = (phone: FakePhone | null = new FakePhone(), router = new AssistRouter()) => ({ h: new PhoneHelper(router, phone, () => NOW), phone, router });

describe("sayNumber", () => {
  it.each([
    ["701-555-1234", "7 0 1, 5 5 5, 1 2 3 4"],
    ["+1 701-234-2000", "7 0 1, 2 3 4, 2 0 0 0"],
    ["(218) 555-0100", "2 1 8, 5 5 5, 0 1 0 0"],
    ["555-0100", "5 5 5, 0 1 0 0"],
    ["911", "9 1 1"],
  ])("%s", (raw, said) => expect(sayNumber(raw)).toBe(said));
});

describe("matchContacts", () => {
  const CASES: [string, string[], string][] = [
    ["mom", ["Mom"], "701-555-1000"],
    ["my mom", ["Mom"], "701-555-1000"],
    ["mother", ["Mom"], "701-555-1000"],
    ["mike johnson", ["Mike Johnson"], "701-555-2000"],
    ["mike johnson's work phone", ["Mike Johnson"], "701-555-2001"],
    ["mike johnson at work", ["Mike Johnson"], "701-555-2001"],
    ["mike jonson", ["Mike Johnson"], "701-555-2000"],
    ["johnson", ["Mike Johnson"], "701-555-2000"],
    ["sarah", ["Sarah Olson"], "218-555-4000"],
    ["sara olsen", ["Sarah Olson"], "218-555-4000"],
    ["dr anderson", ["Dr. Anderson Office"], "701-555-5000"],
    ["mike", ["Mike Johnson", "Mike Peterson"], "701-555-2000"],
  ];
  it.each(CASES)("%s", (said, names, number) => {
    const hits = matchContacts(said, CONTACTS);
    expect(hits.map((h) => h.name)).toEqual(names);
    expect(hits[0]!.number).toBe(number);
  });
  it.each(["grandpa", "the bank", "jessica", "zzz", ""])("finds nobody for %s", (said) => expect(matchContacts(said, CONTACTS)).toEqual([]));
  it("scores similarity from 0 to 1", () => {
    expect(similarity("abc", "abc")).toBe(1);
    expect(similarity("", "abc")).toBe(0);
    expect(similarity("johnson", "jonson")).toBeGreaterThan(0.8);
  });
});

describe("PhoneHelper", () => {
  it("reads the closest businesses with their numbers", async () => {
    const { h } = helper();
    const say = await h.lookup("plumber", CAR);
    expect(say).toContain("I found 3 places. 1, Roto-Rooter Plumbing");
    expect(say).toContain("7 0 1, 5 5 5, 0 1 0 1");
    expect(say).toContain("no phone number listed");
    expect(say).toContain("Say call the first one, save that number, or take me there.");
  });

  it("calls the one picked from the list, and saves it to Google contacts", async () => {
    const { h, phone } = helper();
    await h.lookup("plumber", CAR);
    expect(await h.callPick(1)).toBe("Calling Fargo Plumbing & Heating, 2 Main Ave.");
    expect(phone!.calls).toEqual(["701-555-0102"]);
    expect(await h.save(0)).toBe("Saved Roto-Rooter Plumbing to your Google contacts.");
    expect(phone!.saved).toEqual([{ name: "Roto-Rooter Plumbing", phone: "701-555-0101", address: "1 Main Ave, Fargo, ND" }]);
    expect(await h.callPick(2)).toBe("There's no phone number listed for Moorhead Plumbing.");
    expect(await h.callPick(4)).toBe("I only found 3.");
    expect(h.pick(-1)?.name).toBe("Moorhead Plumbing");
  });

  it("saves to the phone when there's no Google account, and explains a denied permission", async () => {
    const { h, phone } = helper();
    await h.lookup("plumber", CAR);
    phone!.account = null;
    expect(await h.save(null)).toContain("to your phone's contacts. There's no Google account");
    phone!.deny = true;
    expect(await h.save(null)).toContain("I need permission to use your contacts");
  });

  it("calls a contact by name, asks when two match, and takes the answer", async () => {
    const { h, phone } = helper();
    expect(await h.call("mom", CAR)).toBe("Calling Mom.");
    expect(await h.call("mike", CAR)).toBe("I found Mike Johnson and Mike Peterson. Which one? Say the first one or the second one.");
    expect(await h.callPick(1)).toBe("Calling Mike Peterson.");
    expect(await h.call("mike", CAR)).toContain("Which one?");
    expect(await h.call("mike johnson", CAR)).toBe("Calling Mike Johnson.");
    expect(phone!.calls).toEqual(["701-555-1000", "218-555-3000", "701-555-2000"]);
  });

  it("asks when two contacts have the same name but different numbers", async () => {
    const twins = [
      { id: "a", name: "Mike", phones: [{ number: "701-555-2000", label: "mobile" }] },
      { id: "b", name: "Mike", phones: [{ number: "218-555-3000", label: "mobile" }] },
      { id: "c", name: "Mike", phones: [{ number: "701-555-2000", label: "mobile" }] },
    ];
    const phone = new FakePhone(twins);
    const { h } = helper(phone);
    expect(await h.call("mike", CAR)).toBe("I found Mike ending in 2 0 0 0 and Mike ending in 3 0 0 0. Which one? Say the first one or the second one.");
    expect(h.matchesChoice("mike")).toBe(false);
    expect(await h.call("mike", CAR)).toContain("Which one?");
    expect(phone.calls).toEqual([]);
  });

  it("calls the contact, not a business from the last search with the same name in it", async () => {
    const router = new AssistRouter({ mike: [{ name: "Mike's Automotive", address: "1 Main Ave, Fargo, ND", at: { lat: 46.87, lon: -96.78 }, poi: true, phone: "701-555-9999" }] });
    const phone = new FakePhone([{ id: "1", name: "Mike", phones: [{ number: "701-555-2000", label: "mobile" }] }]);
    const { h } = helper(phone, router);
    await h.lookup("mike's automotive", CAR);
    expect(await h.call("mike", CAR)).toBe("Calling Mike.");
    expect(await h.call("mike's automotive", CAR)).toContain("Calling Mike's Automotive");
    expect(phone.calls).toEqual(["701-555-2000", "701-555-9999"]);
  });

  it("calls a business when nobody in contacts matches", async () => {
    const { h, phone } = helper();
    expect(await h.call("hornbacher's", CAR)).toBe("Calling Hornbacher's, 2510 S University Dr.");
    expect(phone!.calls).toEqual(["(701) 293-5444"]);
  });

  it("opens the dialer when calling directly isn't allowed", async () => {
    const phone = new FakePhone();
    phone.how = "dialer";
    const { h } = helper(phone);
    expect(await h.call("mom", CAR)).toBe("Opening the dialer for Mom. Tap the green button to call.");
  });

  it("treats 'call a plumber' as a search", async () => {
    const { h, phone } = helper();
    expect(await h.call("a plumber", CAR)).toContain("I found 3 places");
    expect(phone!.calls).toEqual([]);
  });

  it("says what went wrong", async () => {
    const { h, router } = helper();
    expect(await h.call("nobody special", CAR)).toBe("I don't have nobody special in your contacts, and I couldn't find nobody special around Fargo-Moorhead.");
    expect(await h.lookup("plumber", null)).toContain("I don't have your location yet");
    router.down = true;
    expect(await h.lookup("plumber", CAR)).toContain("can't reach the map service");
    expect(await h.callPick(0)).toContain("Search for a business first");
    expect(await h.save(null)).toContain("Search for a business first");
  });

  it("works in a browser without a phone by reading out the number", async () => {
    const { h } = helper(null);
    expect(await h.call("hornbacher's", CAR)).toBe("Hornbacher's's number is 7 0 1, 2 9 3, 5 4 4 4. Calling only works in the app on your phone.");
  });
});

describe("texts", () => {
  const text = (body: string, from = "Mom") => ({ app: "com.google.android.apps.messaging", from, text: body, at: NOW });

  it("reads a text out loud", () => {
    const { h } = helper();
    expect(h.hearText(text("Are you on your way?"))).toEqual({ say: "Text from Mom: Are you on your way?", appointment: null });
    expect(h.readLast()).toBe("The last text was from Mom: Are you on your way?");
  });

  it("ends the text before asking about the appointment in it", () => {
    const { h } = helper();
    expect(h.hearText(text("Your appointment at Sanford is confirmed for Dec 9 at 10:30 AM", "Sanford Clinic")).say).toBe(
      "Text from Sanford Clinic: Your appointment at Sanford is confirmed for Dec 9 at 10:30 AM. That sounds like an appointment, December 9 at 10:30 AM. Want me to add it to your planner?",
    );
  });

  it("names the app when a message isn't a regular text", () => {
    const { h } = helper();
    expect(h.hearText({ app: "com.facebook.orca", appName: "Messenger", from: "Mom", text: "Call me", at: NOW }).say).toBe("Messenger message from Mom: Call me");
    expect(h.hearText({ app: "com.google.android.apps.messaging", appName: "Messages", from: "Mom", text: "Call me", at: NOW }).say).toBe("Text from Mom: Call me");
  });

  it("cuts very long texts", () => {
    const { h } = helper();
    expect(h.hearText(text("word ".repeat(200))).say.length).toBeLessThan(360);
  });

  it.each([
    ["Your appointment at Sanford is confirmed for Dec 5 at 3:00 PM. Reply C to cancel.", "Sanford Clinic", new Date(2026, 11, 5, 15).getTime(), "Sanford"],
    ["Reminder: appointment with Dr. Smith tomorrow at 9:30 AM at Essentia Health", "Essentia", new Date(2026, 11, 3, 9, 30).getTime(), "Essentia Health"],
    ["You're booked at Great Clips Friday at 2 pm", "Great Clips", new Date(2026, 11, 4, 14).getTime(), "Great Clips"],
  ])("finds the appointment in %s", (body, from, start, place) => {
    const a = appointmentInText(text(body, from));
    expect(a).toMatchObject({ start, place });
    const { h } = helper();
    expect(h.hearText(text(body, from)).say).toContain("Want me to add it to your planner?");
  });

  it.each(["See you at 5!", "Your package was delivered", "Your appointment was on Monday"])("finds no appointment in %s", (body) => {
    expect(appointmentInText(text(body))).toBeNull();
  });
});
