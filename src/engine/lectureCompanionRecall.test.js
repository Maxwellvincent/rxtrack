import { describe, expect, it } from "vitest";
import { DEFAULT_RECALL_MINUTES, parseRecallIntervals, formatInterval, startRecall, countsAsRecall, recallDue, recordRecall,
  retentionStatus, formatCountdown, recallIntervals } from "./lectureCompanion.js";

const MIN = 60000;
const T0 = 1_000_000_000_000;

describe("spaced recall schedule", () => {
  it("starts 5 minutes out, then 15 minutes, then is done (longer intervals optional)", () => {
    const r0 = startRecall(null, T0);
    expect(r0).toMatchObject({ step: 0, dueAt: T0 + 5 * MIN });
    expect(startRecall(r0, T0 + 1000)).toBe(r0); // already scheduled: unchanged
    const r1 = recordRecall(r0, { score: 0.9, at: T0 + 5 * MIN });
    expect(r1).toMatchObject({ step: 1, dueAt: T0 + 5 * MIN + 15 * MIN, done: false });
    expect(r1.history[0]).toMatchObject({ passed: true, independent: true, mode: "write-up", step: 0 });
    const r2 = recordRecall(r1, { score: 0.7, at: T0 + 20 * MIN });
    expect(r2).toMatchObject({ done: true, dueAt: null, recalledAt: [5, 15] });
    expect(retentionStatus(r2)).toMatchObject({ mark: "✓", label: "Recalled at 5 and 15 min" });
    const long = recordRecall(r1, { score: 0.7, at: T0 + 20 * MIN }, [5, 15, 1440]);
    expect(long.dueAt).toBe(T0 + 20 * MIN + 1440 * MIN);
  });

  it("a failed check steps back and comes due sooner", () => {
    const r = { step: 2, dueAt: T0, history: [] };
    const failed = recordRecall(r, { score: 0.4, at: T0 }, [5, 15, 1440, 4320, 10080, 20160]);
    expect(failed).toMatchObject({ step: 1, dueAt: T0 + 15 * MIN });
    expect(retentionStatus(failed, [5, 15, 1440, 4320, 10080, 20160]).label).toBe("Slipping · step 1/6");
    expect(recordRecall({ step: 0, history: [] }, { score: 0, at: T0 })).toMatchObject({ step: 0, dueAt: T0 + 5 * MIN });
  });

  it("passing the last interval marks retention verified", () => {
    const done = recordRecall({ step: 1, dueAt: T0, history: [] }, { score: 1, at: T0 }, [5, 15]);
    expect(done).toMatchObject({ done: true, dueAt: null, step: 2 });
    expect(retentionStatus(done)).toMatchObject({ mark: "✓", label: "Recalled at 5 and 15 min" });
    expect(retentionStatus({ done: true, recalledAt: [5, 15, 1440] }).label).toBe("Recalled at 5 min, 15 min and 1 d");
    expect(startRecall(done, T0)).toBe(done);
    expect(retentionStatus(null).label).toBe("No recall yet");
    expect(retentionStatus({ step: 1, history: [{ passed: true }] }).label).toBe("Recall 1/2");
  });

  it("due checks: early by up to a minute counts, the alert waits for due time", () => {
    const r = { dueAt: T0 };
    expect(countsAsRecall(r, T0 - 30000)).toBe(true);
    expect(countsAsRecall(r, T0 - 2 * MIN)).toBe(false);
    expect(recallDue(r, T0 - 1)).toBe(false);
    expect(recallDue(r, T0)).toBe(true);
    expect(recallDue(null, T0)).toBe(false);
  });

  it("parses and formats configurable intervals", () => {
    expect(parseRecallIntervals("5, 15, 1d, 3d, 7 d, 2w")).toEqual([5, 15, 1440, 4320, 10080, 20160]);
    expect(parseRecallIntervals("10 30 2h")).toEqual([10, 30, 120]);
    expect(parseRecallIntervals("soon")).toBeNull();
    expect(parseRecallIntervals("")).toBeNull();
    expect(recallIntervals([])).toEqual(DEFAULT_RECALL_MINUTES);
    expect(DEFAULT_RECALL_MINUTES).toEqual([5, 15]);
    expect([5, 15, 1440, 4320, 10080, 20160].map(formatInterval)).toEqual(["5 min", "15 min", "1 d", "3 d", "1 w", "2 w"]);
    expect(formatCountdown(0)).toBe("due now");
    expect(formatCountdown(4 * MIN + 5000)).toBe("4:05");
    expect(formatCountdown(90 * MIN)).toBe("1 h 30 min");
    expect(formatCountdown(3 * 1440 * MIN)).toBe("3 d");
  });
});
