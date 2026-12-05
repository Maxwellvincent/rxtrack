import { describe, expect, it } from "vitest";
import { nextReserveLecture, readyReserve, reserveLectures, RESERVE_CEILING, RESERVE_FIRST } from "./questionReserve.js";

const now = Date.parse("2026-12-05T12:00:00");
const lecture = (id, extra) => ({ id, blockId: "b", ...extra });

describe("question reserve planning", () => {
  it("picks this week's lectures and recent uploads in the block, uploads first then nearest", () => {
    const picked = reserveLectures([
      lecture("far", { lectureDate: "2026-11-01" }),
      lecture("tomorrow", { lectureDate: "2026-12-06" }),
      lecture("lastweek", { lectureDate: "2026-11-30" }),
      lecture("uploaded", { lectureDate: "2026-10-01", createdAt: now - 3600000 }),
      lecture("other", { blockId: "x", lectureDate: "2026-12-05" }),
    ], { blockId: "b", now });
    expect(picked.map(item => item.id)).toEqual(["uploaded", "tomorrow", "lastweek"]);
  });

  it("fills every lecture to the first target before growing any to the ceiling", () => {
    const ready = { a: 25, b: 10 };
    const lectures = [lecture("a"), lecture("b")];
    expect(nextReserveLecture(lectures, item => ready[item.id])).toMatchObject({ lecture: { id: "b" }, target: RESERVE_FIRST });
    ready.b = 20;
    expect(nextReserveLecture(lectures, item => ready[item.id])).toMatchObject({ lecture: { id: "a" }, target: RESERVE_CEILING });
    expect(nextReserveLecture(lectures, item => ready[item.id], new Set(["a"]))).toMatchObject({ lecture: { id: "b" } });
    ready.a = ready.b = RESERVE_CEILING;
    expect(nextReserveLecture(lectures, item => ready[item.id])).toBeNull();
  });

  it("counts only reviewed, unseen, non-fallback questions as ready", () => {
    expect(readyReserve([
      { stem: "fallback", generationMode: "grounded-fallback" },
      { stem: "old", generationVersion: "v1" },
    ])).toEqual([]);
  });
});
