import { describe, expect, it } from "vitest";
import { guessSource, isUnconfirmed, numbersAfterRenumber, OFFICIAL, PRIOR_TERM, provenanceBadge, provenanceFor, withoutRemovedObjectives } from "./lectureProvenance.js";

describe("lecture provenance", () => {
  it("treats lectures saved before this existed as the course's own", () => {
    expect(isUnconfirmed({ id: "old" })).toBe(false);
    expect(provenanceBadge({ id: "old" })).toBeNull();
  });

  it("stamps an earlier term's decks as unconfirmed and this term's as confirmed", () => {
    const prior = provenanceFor(PRIOR_TERM, { label: "Jun 2026 term" });
    expect(prior).toMatchObject({ contentSource: PRIOR_TERM, confirmation: "unconfirmed", confirmedAt: null });
    expect(provenanceBadge(prior)).toBe("Jun 2026 term · unconfirmed");
    expect(provenanceBadge(provenanceFor(OFFICIAL))).toBeNull();
  });

  it("guesses the source from the dates in the file names", () => {
    const now = new Date("2026-12-23T12:00:00");
    expect(guessSource([null, "2026-07-14", "2026-06-08"], now)).toEqual({ source: PRIOR_TERM, label: "Jun 2026 term" });
    expect(guessSource(["2026-12-20"], now).source).toBe(OFFICIAL);
    expect(guessSource([null], now).source).toBe(OFFICIAL);
    expect(guessSource([null], now, [2025])).toEqual({ source: PRIOR_TERM, label: "2025 term" });
    expect(guessSource([null], now, [null, 2026]).source).toBeNull();
  });

  it("hides objectives of a lecture not taught this term, including ones merged into it", () => {
    const objectives = [{ id: 1, linkedLecId: "gone" }, { id: 2, linkedLecId: "part" }, { id: 3, linkedLecId: "kept" }, { id: 4 }];
    const lectures = [{ id: "gone", confirmation: "removed", mergedFrom: [{ id: "part" }] }, { id: "kept" }];
    expect(withoutRemovedObjectives(objectives, lectures).map((o) => o.id)).toEqual([3, 4]);
  });

  it("remembers every number a lecture has had", () => {
    expect(numbersAfterRenumber({ lectureNumber: 7, previousLectureNumbers: [5] }, 9)).toEqual([5, 7]);
    expect(numbersAfterRenumber({ lectureNumber: 7 }, "7")).toEqual([]);
  });
});
