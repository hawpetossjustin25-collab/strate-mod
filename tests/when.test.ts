import { parseWhen, sayTime, withoutWhen } from "../src/core/when";

// Wednesday, December 2, 2026, 10:00 AM local time.
const NOW = new Date(2026, 11, 2, 10, 0).getTime();
const at = (month: number, day: number, h: number, min = 0) => new Date(2026 + (month > 11 ? 1 : 0), month % 12, day, h, min).getTime();

describe("parseWhen", () => {
  const CASES: [string, number][] = [
    ["tomorrow morning at 6", at(11, 3, 6)],
    ["dentist tomorrow at 23 broadway at 3 pm", at(11, 3, 15)],
    ["dentist tomorrow at 5 main street at 3", at(11, 3, 15)],
    ["dentist tomorrow at 3 at main street", at(11, 3, 15)],
    ["appointment tomorrow at 3, arrive by 2:45 pm", at(11, 3, 15)],
    ["dentist december 5, 2027 at 3 pm", new Date(2027, 11, 5, 15).getTime()],
    ["dentist december 5 2027 at 3 pm", new Date(2027, 11, 5, 15).getTime()],
    ["dentist on 12/5/2027 at 3 pm", new Date(2027, 11, 5, 15).getTime()],
    ["dentist on 12/5/27 at 3 pm", new Date(2027, 11, 5, 15).getTime()],
    ["dentist tomorrow evening at 6", at(11, 3, 18)],
    ["Friday December 11 at 3", at(11, 11, 15)],
    ["friday the 11th at 3", at(11, 11, 15)],
    ["quarter to 12 pm", at(11, 2, 11, 45)],
    ["quarter to 12 am", at(11, 2, 23, 45)],
    ["tomorrow at quarter to 1", at(11, 3, 12, 45)],
    ["dentist tomorrow at 3", at(11, 3, 15)],
    ["dentist tomorrow at 3 pm", at(11, 3, 15)],
    ["dentist tomorrow at 3 p.m.", at(11, 3, 15)],
    ["dentist tomorrow at 3:30", at(11, 3, 15, 30)],
    ["dentist tomorrow at 9", at(11, 3, 9)],
    ["dentist tomorrow at 9 in the morning", at(11, 3, 9)],
    ["dentist tomorrow at 7 at night", at(11, 3, 19)],
    ["tomorrow morning at 8", at(11, 3, 8)],
    ["tomorrow evening at 7", at(11, 3, 19)],
    ["doctor at 2", at(11, 2, 14)],
    ["doctor at 2:15 pm", at(11, 2, 14, 15)],
    ["doctor at 11", at(11, 2, 11)],
    ["doctor at 9", at(11, 2, 21)],
    ["doctor at 9 am", at(11, 3, 9)],
    ["meeting at noon", at(11, 2, 12)],
    ["pick up at midnight", at(11, 3, 0)],
    ["oil change at 4 o'clock", at(11, 2, 16)],
    ["haircut at half past 3", at(11, 2, 15, 30)],
    ["haircut at quarter to 5", at(11, 2, 16, 45)],
    ["haircut at quarter past four", at(11, 2, 16, 15)],
    ["lunch at one", at(11, 2, 13)],
    ["lunch at twelve", at(11, 2, 12)],
    ["call mom in 20 minutes", NOW + 20 * 60_000],
    ["leave in an hour", NOW + 60 * 60_000],
    ["leave in 2 hours", NOW + 120 * 60_000],
    ["leave in half an hour", NOW + 30 * 60_000],
    ["dinner tonight at 6", at(11, 2, 18)],
    ["dinner tonight at 8", at(11, 2, 20)],
    ["court on friday at 9", at(11, 4, 9)],
    ["court friday at 1:30", at(11, 4, 13, 30)],
    ["court this friday at 9 am", at(11, 4, 9)],
    ["court next wednesday at 9", at(11, 9, 9)],
    ["court wednesday at 11", at(11, 2, 11)],
    ["court on monday at 10", at(11, 7, 10)],
    ["appointment on december 15 at 2", at(11, 15, 14)],
    ["appointment on dec 15th at 2 pm", at(11, 15, 14)],
    ["appointment january 4 at 10 am", at(12, 4, 10)],
    ["appointment on the 20th at 3", at(11, 20, 15)],
    ["appointment on the 1st at 3", at(12, 1, 15)],
    ["appointment 12/24 at 5 pm", at(11, 24, 17)],
    ["day after tomorrow at 10", at(11, 4, 10)],
    ["at 14:30", at(11, 2, 14, 30)],
    ["by 5", at(11, 2, 17)],
  ];
  it("takes the weekday out of the title along with the date", () => {
    const w = parseWhen("dentist friday december 11 at 3", NOW)!;
    expect(withoutWhen("dentist friday december 11 at 3", w)).toBe("dentist");
  });

  it("reads a numbered street as a place, not a date", () => {
    const text = "dentist friday at 3 at the 13th avenue clinic";
    const w = parseWhen(text, NOW)!;
    expect(w.at).toBe(at(11, 4, 15));
    expect(withoutWhen(text, w)).toBe("dentist at the 13th avenue clinic");
  });

  it("keeps the month when a word like drive comes after the date", () => {
    expect(parseWhen("remind me on the 13th of december drive to fargo at 3", NOW)?.at).toBe(at(11, 13, 15));
  });

  it.each(CASES)("%s", (text, want) => {
    expect(parseWhen(text, NOW)?.at).toBe(want);
  });

  it.each(["dentist", "go to Hornbacher's", "take me to 1104 2nd Ave S", "Hy-Vee on 13th", "call 701 555 1234", "the 45th parallel"])(
    "finds no time in %s",
    (text) => expect(parseWhen(text, NOW)).toBeNull(),
  );

  it("leaves the rest of the sentence", () => {
    const text = "dentist tomorrow at 3 at Sanford";
    expect(withoutWhen(text, parseWhen(text, NOW)!)).toBe("dentist at Sanford");
  });

  it("says times the way people do", () => {
    expect(sayTime(at(11, 2, 15), NOW)).toBe("3 PM");
    expect(sayTime(at(11, 2, 9, 5), NOW)).toBe("9:05 AM");
    expect(sayTime(at(11, 3, 12), NOW)).toBe("tomorrow at 12 PM");
    expect(sayTime(at(11, 4, 9), NOW)).toBe("Friday at 9 AM");
    expect(sayTime(at(11, 20, 15), NOW)).toBe("December 20 at 3 PM");
  });
});
