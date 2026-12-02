import { greetOnOpen, GREETING } from "../src/core/greeting";
import { memoryKv } from "./assist-fakes";

describe("greeting", () => {
  it("says hello on the 1st open, then every 4th open", () => {
    const kv = memoryKv();
    const said = Array.from({ length: 13 }, () => greetOnOpen(kv));
    expect(said.map((s, i) => (s ? i + 1 : 0)).filter(Boolean)).toEqual([1, 5, 9, 13]);
    expect(said[0]).toBe("Hello, I'm Lil Puppa.");
    expect(GREETING).toBe("Hello, I'm Lil Puppa.");
  });
  it("starts over from a damaged count", () => {
    const kv = memoryKv();
    kv.set("lil-puppa.opens", "banana");
    expect(greetOnOpen(kv)).toBe(GREETING);
  });
});
