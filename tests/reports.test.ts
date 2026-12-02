import { destination, FARGO_MOORHEAD } from "../src/core/geo";
import { MAX_LIFETIME_MS, MemoryStorage, REPORT_LIFETIME_MS, ReportStore } from "../src/core/reports";

function setup() {
  const clock = { t: 1_000_000 };
  const storage = new MemoryStorage();
  return { clock, storage, store: new ReportStore(storage, () => clock.t) };
}

describe("the hoe cakes reports", () => {
  it("adds a report that fades out after 30 minutes", () => {
    const { clock, store } = setup();
    store.report(FARGO_MOORHEAD);
    expect(store.active()).toHaveLength(1);
    clock.t += REPORT_LIFETIME_MS - 1;
    expect(store.active()).toHaveLength(1);
    clock.t += 2;
    expect(store.active()).toHaveLength(0);
  });

  it("counts a second report at the same spot as a confirmation and keeps it longer, up to 2 hours", () => {
    const { clock, store } = setup();
    const first = store.report(FARGO_MOORHEAD);
    clock.t += 20 * 60 * 1000;
    const again = store.report(destination(FARGO_MOORHEAD, 45, 80));
    expect(again.id).toBe(first.id);
    expect(again.confirmations).toBe(1);
    expect(again.expiresAt).toBe(clock.t + REPORT_LIFETIME_MS);
    for (let i = 0; i < 3; i++) {
      clock.t += 25 * 60 * 1000;
      store.report(FARGO_MOORHEAD);
    }
    expect(store.active()[0]).toMatchObject({ id: first.id, confirmations: 4, expiresAt: first.reportedAt + MAX_LIFETIME_MS });
    clock.t = first.reportedAt + MAX_LIFETIME_MS;
    expect(store.active()).toHaveLength(0);
  });

  it("keeps separate spots separate and clears only the near one", () => {
    const { store } = setup();
    store.report(FARGO_MOORHEAD);
    const far = destination(FARGO_MOORHEAD, 0, 2000);
    store.report(far);
    expect(store.active()).toHaveLength(2);
    expect(store.clearNear(FARGO_MOORHEAD)).toBe(1);
    expect(store.active().map((r) => r.at.lat)).toEqual([far.lat]);
  });

  it("survives a restart and drops broken saved data", () => {
    const { clock, storage, store } = setup();
    store.report(FARGO_MOORHEAD);
    const reopened = new ReportStore(storage, () => clock.t);
    expect(reopened.active()).toHaveLength(1);
    expect(reopened.report(destination(FARGO_MOORHEAD, 0, 3000)).id).toBe("hc-2");
    storage.save("{not json");
    expect(new ReportStore(storage, () => clock.t).active()).toHaveLength(0);
  });

  it("finds reports within a radius", () => {
    const { store } = setup();
    store.report(destination(FARGO_MOORHEAD, 90, 1000));
    store.report(destination(FARGO_MOORHEAD, 90, 5000));
    expect(store.within(FARGO_MOORHEAD, 2 * 1609.344)).toHaveLength(1);
  });
});
