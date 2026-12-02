// What's on the screen: Lil Puppa speaks; it doesn't also show what it says as text over the map (Justin found it
// annoying).
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

describe("screen", () => {
  it("has no box that shows the spoken words", () => {
    expect(html).not.toMatch(/id="say"/);
    expect(main).not.toMatch(/\$\("say"\)|sayBox/);
  });

  it("still speaks everything the navigator says", () => {
    expect(main).toMatch(/say: \(text\) => speaker\.say\(text\)/);
    // Nothing heard (or no microphone) is said out loud, since there's no text box any more.
    expect(main).toMatch(/else speaker\.say\("I didn't hear anything/);
  });
});
