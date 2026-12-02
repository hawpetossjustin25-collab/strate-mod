import { distanceM, bearingDeg } from "../src/core/geo";
import { Follow, LOOK_AHEAD_M, RECENTER_AFTER_MS } from "../src/core/follow";

const car = { lat: 46.8738, lon: -96.7678 };

describe("auto-center", () => {
  it("centers just ahead of the car in the direction it's driving", () => {
    const v = new Follow().view(car, 90, 0)!;
    expect(v.headingDeg).toBe(90);
    expect(distanceM(car, v.target)).toBeCloseTo(LOOK_AHEAD_M, 0);
    expect(bearingDeg(car, v.target)).toBeCloseTo(90, 0);
  });

  it("keeps the last heading when the car stops and the GPS has none", () => {
    const f = new Follow();
    f.view(car, 200, 0);
    expect(f.view(car, null, 1000)!.headingDeg).toBe(200);
    expect(f.view(car, Number.NaN, 2000)!.headingDeg).toBe(200);
    expect(f.view(car, -90, 3000)!.headingDeg).toBe(270);
  });

  it("lets the driver look around, then re-centers by itself", () => {
    const f = new Follow();
    f.touched(10_000);
    expect(f.view(car, 0, 10_000 + RECENTER_AFTER_MS - 1)).toBeNull();
    expect(f.view(car, 45, 10_000 + RECENTER_AFTER_MS)).not.toBeNull();
    expect(f.view(car, null, 10_000 + RECENTER_AFTER_MS)!.headingDeg).toBe(45);
  });
});
