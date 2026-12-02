import { greetOnOpen, GREETING, INTRO } from "../src/core/greeting";
import { memoryKv } from "./assist-fakes";

describe("greeting", () => {
  it("explains itself on the 1st open, then says hello every 4th open", () => {
    const kv = memoryKv();
    const said = Array.from({ length: 13 }, () => greetOnOpen(kv));
    expect(said.map((s, i) => (s ? i + 1 : 0)).filter(Boolean)).toEqual([1, 5, 9, 13]);
    expect(said[0]).toBe(INTRO);
    expect(said.slice(1).filter(Boolean)).toEqual([GREETING, GREETING, GREETING]);
    for (const part of ["Lil Puppa", "the hoe cakes", "Atlanta radio", "appointments", "call your contacts", "Gmail contacts", "texts", "going on in town", "what can you do"]) {
      expect(INTRO).toContain(part);
    }
    expect(GREETING).toBe("Hello, I'm Lil Puppa.");
  });
  it("starts over from a damaged count", () => {
    const kv = memoryKv();
    kv.set("lil-puppa.opens", "banana");
    expect(greetOnOpen(kv)).toBe(INTRO);
  });
});
