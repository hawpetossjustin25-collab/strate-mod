import { parseCommand } from "../src/core/voice";

describe("voice commands", () => {
  it.each([
    ["Navigate to Hornbacher's on 8th Street", "hornbacher's on 8th street"],
    ["take me to the West Acres mall", "west acres mall"],
    ["Directions to 1104 2nd Ave S Moorhead", "1104 2nd ave s moorhead"],
    ["Hey Strate Mod, get me to Sanford Hospital.", "sanford hospital"],
    ["drive to NDSU", "ndsu"],
  ])("hears a destination in %s", (heard, place) => {
    expect(parseCommand(heard)).toEqual({ kind: "navigate", place });
  });

  it.each(["the hoe cakes are here", "Hoe cakes here!", "the ho cakes are right here", "there's the hoe cakes"])(
    "reports the hoe cakes from %s",
    (heard) => expect(parseCommand(heard)).toEqual({ kind: "report" }),
  );

  it.each(["the hoe cakes are gone", "hoe cakes left", "the hoe cakes aren't there anymore"])("clears from %s", (heard) =>
    expect(parseCommand(heard)).toEqual({ kind: "clear" }),
  );

  it("asks about nearby reports", () => {
    expect(parseCommand("are the hoe cakes around?").kind).toBe("nearby");
    expect(parseCommand("any hoe cakes near me?").kind).toBe("nearby");
  });

  it("puts pulling over ahead of everything else", () => {
    expect(parseCommand("I'm being pulled over")).toEqual({ kind: "pullOver" });
    expect(parseCommand("the hoe cakes are pulling me over")).toEqual({ kind: "pullOver" });
  });

  it("understands stop, resume and how far", () => {
    expect(parseCommand("stop navigation").kind).toBe("stop");
    expect(parseCommand("cancel").kind).toBe("stop");
    expect(parseCommand("resume").kind).toBe("resume");
    expect(parseCommand("how far is it").kind).toBe("howFar");
    expect(parseCommand("play some music")).toEqual({ kind: "unknown", heard: "play some music" });
    expect(parseCommand("  ").kind).toBe("unknown");
  });
});
