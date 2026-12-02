import { bearingDeg, boxAround, destination, distanceM, FARGO_MOORHEAD, headingDiff, miles, nearestOnPath, pathLengthM } from "../src/core/geo";

const MOORHEAD_CENTER = { lat: 46.8738, lon: -96.7678 };

describe("geo", () => {
  it("measures Fargo to Moorhead downtown at about 1.7 km", () => {
    const d = distanceM(FARGO_MOORHEAD, MOORHEAD_CENTER);
    expect(d).toBeGreaterThan(1600);
    expect(d).toBeLessThan(1800);
  });

  it("goes out and comes back along a bearing", () => {
    const p = destination(FARGO_MOORHEAD, 90, 2000);
    expect(distanceM(FARGO_MOORHEAD, p)).toBeCloseTo(2000, 0);
    expect(bearingDeg(FARGO_MOORHEAD, p)).toBeCloseTo(90, 0);
  });

  it("compares headings across north", () => {
    expect(headingDiff(350, 10)).toBe(20);
    expect(headingDiff(10, 190)).toBe(180);
  });

  it("finds the distance from a point to a path and how far along it is", () => {
    const a = FARGO_MOORHEAD;
    const b = destination(a, 90, 1000);
    const c = destination(b, 0, 1000);
    const p = destination(destination(a, 90, 1500), 90, 0);
    const side = destination(destination(b, 0, 400), 90, 50);
    expect(pathLengthM([a, b, c])).toBeCloseTo(2000, -1);
    expect(nearestOnPath([a, b, c], side).offsetM).toBeCloseTo(50, -1);
    expect(nearestOnPath([a, b, c], side).alongM).toBeCloseTo(1400, -1);
    expect(nearestOnPath([a, b], p).alongM).toBeCloseTo(1000, -1);
    expect(nearestOnPath([], a).offsetM).toBe(Infinity);
  });

  it("makes a box around a point", () => {
    const b = boxAround(FARGO_MOORHEAD, 250);
    expect(distanceM({ lat: b.south, lon: FARGO_MOORHEAD.lon }, { lat: b.north, lon: FARGO_MOORHEAD.lon })).toBeCloseTo(500, -1);
    expect(distanceM({ lat: FARGO_MOORHEAD.lat, lon: b.west }, { lat: FARGO_MOORHEAD.lat, lon: b.east })).toBeCloseTo(500, -1);
  });

  it("speaks distances in miles and feet", () => {
    expect(miles(1609.344)).toBe("1.0 mile");
    expect(miles(1931)).toBe("1.2 miles");
    expect(miles(100)).toBe("330 feet");
  });
});
