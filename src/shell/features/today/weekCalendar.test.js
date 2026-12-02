import { describe, expect, it } from "vitest";
import { passFocusObjectiveIds, queueItemDone, buildWeekCalendar, firstPassBudget, frozenDayQueue, lectureReviewNeed, planStudyLoad, weekStart, withStudiedSwaps } from "./weekCalendar.js";
import { setStudyDayUser } from "../../../studyDay.js";

const local = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const now = local("2026-11-25").getTime() + 9 * 3600000; // Wednesday

describe("buildWeekCalendar", () => {
  const lecScores = [
    { lec: { id: "a", lectureTitle: "Brainstem", lectureNumber: 59, lectureType: "Lec" }, availableDate: local("2026-11-23") },
    { lec: { id: "b", lectureTitle: "Cerebellum", lectureNumber: 60 }, availableDate: local("2026-11-23") },
    { lec: { id: "c", lectureTitle: "Thalamus", lectureNumber: 61 }, availableDate: local("2026-11-18") },
  ];
  const completion = { "c__blk": { lastActivityDate: "2026-11-24", lastConfidence: "okay", reviewDates: ["2026-12-24"] } };

  it("starts weeks on Monday and places lectures on the day they were given", () => {
    expect(weekStart(now).getDay()).toBe(1);
    const cal = buildWeekCalendar({ lecScores, completion, blockId: "blk", now, examDate: "2026-12-01" });
    expect(cal.days[0].given.map((row) => row.number)).toEqual([59, 60]);
    expect(cal.days[2].isToday).toBe(true);
  });

  it("shows exam-aware reviews on upcoming days, not the stale stored date", () => {
    const cal = buildWeekCalendar({ lecScores, completion, blockId: "blk", now, examDate: "2026-12-01" });
    const reviewDays = cal.days.filter((d) => d.reviews.some((row) => row.id === "c")).map((d) => d.key);
    expect(reviewDays).toContain("2026-11-25");
    expect(reviewDays.length).toBeGreaterThanOrEqual(2);
  });

  it("lists lectures studied on each past day from the answer journal, by study day", () => {
    setStudyDayUser("KX9K9IK4DgU0dBoAD6pj6Q4CEgr1");
    try {
      const at = (key, hour) => local(key).getTime() + hour * 3600000;
      const evidence = { evidenceJournal: [
        { at: at("2026-11-24", 14), lectureId: "a", correct: true },
        { at: at("2026-11-24", 15), lectureId: "a", correct: false },
        // 2 a.m. Wednesday still belongs to Tuesday's study day.
        { at: at("2026-11-25", 2), lectureId: "c", correct: true },
        // Lecture known only through its objective.
        { at: at("2026-11-23", 20), objectiveIds: ["ob-b"], correct: true },
      ] };
      const objectivesFor = (id) => id === "b" ? [{ id: "ob-b", linkedLecId: "b" }] : [];
      const cal = buildWeekCalendar({ lecScores, completion, blockId: "blk", now, examDate: "2026-12-01", evidence, objectivesFor });
      const tue = cal.days.find((d) => d.key === "2026-11-24");
      expect(tue.studied.map((row) => [row.id, row.answers])).toEqual([["a", 2], ["c", 1]]);
      expect(cal.days[0].studied.map((row) => row.id)).toEqual(["b"]);
      expect(cal.days[2].studied).toEqual([]);
    } finally { setStudyDayUser(null); }
  });

  it("navigates to the previous week and marks the exam day", () => {
    const prev = buildWeekCalendar({ lecScores, completion, blockId: "blk", now, weekOffset: -1, examDate: "2026-12-01" });
    expect(prev.days[2].given.map((row) => row.id)).toEqual(["c"]);
    const next = buildWeekCalendar({ lecScores, completion, blockId: "blk", now, weekOffset: 1, examDate: "2026-12-01" });
    expect(next.days[1].isExam).toBe(true);
  });
});

describe("planStudyLoad", () => {
  const fp = (complete, total = 4) => ({ complete, covered: complete ? total : 0, total });
  const row = (id, givenOn, reviews = [], firstPass = fp(true)) => ({ id, givenOn, reviews: new Set(reviews), firstPass });

  it("spreads clustered reviews so no day goes over the daily limit", () => {
    // Eight lectures all due for review on the same two days, as on the Today calendar.
    const rows = Array.from({ length: 8 }, (_, i) => row(`r${i}`, "2026-11-10", ["2026-11-25", "2026-11-27", "2026-11-30"]));
    const plan = planStudyLoad(rows, { todayKey: "2026-11-25", examKey: "2026-12-01" });
    const loads = [...plan.byDay.values()].map((day) => day.units);
    expect(Math.max(...loads)).toBeLessThanOrEqual(6);
    expect(loads.reduce((a, b) => a + b, 0) + plan.skipped.length).toBe(24); // each review placed or explicitly dropped
    expect(plan.byDay.get("2026-11-26").units).toBeGreaterThan(0); // the empty day takes some
  });

  it("schedules first passes that fell behind as catch-up from today, never in the past", () => {
    const rows = [row("late1", "2026-11-23", [], fp(false)), row("late2", "2026-11-24", [], fp(false)), row("noObj", "2026-11-20", [], fp(false, 0))];
    const plan = planStudyLoad(rows, { todayKey: "2026-11-25", examKey: "2026-12-01" });
    expect(plan.behind).toBe(2);
    const placed = [...plan.byDay.entries()].flatMap(([key, day]) => day.items.map((item) => [item.row.id, key, item.kind]));
    expect(placed.map(([id]) => id).sort()).toEqual(["late1", "late2"]);
    expect(placed.every(([, key, kind]) => key === "2026-11-25" && kind === "catchup")).toBe(true);
  });

  it("never goes over the daily limit, caps first passes per day and reports what cannot fit", () => {
    const behind = Array.from({ length: 30 }, (_, i) => row(`f${i}`, "2026-11-20", [], fp(false)));
    const plan = planStudyLoad(behind, { todayKey: "2026-11-25", examKey: "2026-12-01" });
    for (const day of plan.byDay.values()) expect(day.items.length).toBeLessThanOrEqual(3);
    expect(plan.unscheduled.length).toBe(30 - 3 * 6);
  });

  it("puts each day's assigned lectures on that day; the catch-up backlog flexes around them", () => {
    // A backlog large enough to fill every first-pass slot before the exam.
    const backlog = Array.from({ length: 20 }, (_, i) => row(`old${i}`, "2026-11-20", [], fp(false)));
    const assigned = ["73", "74", "75", "76"].map((n) => row(`LEC ${n}`, "2026-11-28", [], fp(false)));
    const plan = planStudyLoad([...backlog, ...assigned], { todayKey: "2026-11-25", examKey: "2026-12-01" });
    const onDay = plan.byDay.get("2026-11-28").items.map((item) => item.row.id);
    for (const item of assigned) expect(onDay).toContain(item.id);
    expect(plan.unscheduled.map((r) => r.id).filter((id) => id.startsWith("LEC"))).toEqual([]);
    for (const day of plan.byDay.values()) expect(day.items.length).toBeLessThanOrEqual(6);
  });
});

describe("review priority by mastery", () => {
  const done = { complete: true, covered: 4, total: 4 };
  const row = (id, need, secure = false) => ({ id, givenOn: "2026-11-10", reviews: new Set(["2026-11-29", "2026-11-30"]), firstPass: done, strength: { need, secure } });

  it("skips reviews for secure lectures and drops low-need reviews before weak ones when the tail end is full", () => {
    const rows = [row("secure", 0, true), ...Array.from({ length: 6 }, (_, i) => row(`weak${i}`, 0.9)), ...Array.from({ length: 6 }, (_, i) => row(`ok${i}`, 0.2))];
    const plan = planStudyLoad(rows, { todayKey: "2026-11-28", examKey: "2026-12-01" });
    const placed = [...plan.byDay.values()].flatMap((day) => day.items.map((item) => item.row.id));
    expect(plan.secure).toBe(1);
    expect(placed).not.toContain("secure");
    for (let i = 0; i < 6; i++) expect(placed.filter((id) => id === `weak${i}`).length).toBe(2);
    expect(plan.skipped.every((item) => item.row.id.startsWith("ok"))).toBe(true);
  });
});

describe("lectureReviewNeed", () => {
  const objectives = [{ id: "o1" }, { id: "o2" }];
  const ev = (a, c) => ({ objectives: { o1: { attempts: a, correct: c, recent: [true] }, o2: { attempts: a, correct: c, recent: [true] } } });
  it("marks a lecture secure at 80%+ with enough independent answers", () => {
    expect(lectureReviewNeed(objectives, ev(5, 5), { complete: true }).secure).toBe(true);
    expect(lectureReviewNeed(objectives, ev(5, 2), { complete: true }).secure).toBe(false);
    expect(lectureReviewNeed(objectives, {}, { complete: false }).need).toBe(1);
  });
});

describe("review findings", () => {
  const fp = { complete: true, covered: 2, total: 2 };
  it("a lecture with a struggling objective is not secure even at high overall accuracy", () => {
    const objectives = [{ id: "o1" }, { id: "o2" }];
    const evidence = { objectives: { o1: { attempts: 10, correct: 10, recent: [true] }, o2: { attempts: 3, correct: 2, recent: [true, true, false] } } };
    const need = lectureReviewNeed(objectives, evidence, fp);
    expect(need.struggling).toBe(1);
    expect(need.secure).toBe(false);
  });
  it("counts tomorrow's first passes when deciding to pull reviews forward into today", () => {
    const first = Array.from({ length: 3 }, (_, i) => ({ id: `new${i}`, givenOn: "2026-11-26", reviews: new Set(), firstPass: { complete: false, covered: 0, total: 3 } }));
    const reviews = Array.from({ length: 4 }, (_, i) => ({ id: `rev${i}`, givenOn: "2026-11-10", reviews: new Set(["2026-11-26"]), firstPass: fp }));
    const plan = planStudyLoad([...first, ...reviews], { todayKey: "2026-11-25", examKey: "2026-12-01" });
    expect(plan.byDay.get("2026-11-25").items.some((item) => item.kind === "review")).toBe(true);
    expect(plan.skipped).toEqual([]);
  });
  it("plans nothing on or after the exam day", () => {
    const rows = [{ id: "a", givenOn: "2026-11-20", reviews: new Set(["2026-12-02"]), firstPass: { complete: false, covered: 0, total: 3 } }];
    const plan = planStudyLoad(rows, { todayKey: "2026-12-01", examKey: "2026-12-01" });
    expect(plan.byDay.size).toBe(0);
    expect(plan.unscheduled).toEqual([]);
  });
});

describe("frozenDayQueue", () => {
  const row = id => ({ id, title: id });
  const fresh = ids => ids.map(([id, kind]) => ({ row: row(id), kind }));
  const stored = { cap: 3, items: [{ id: "a", kind: "first" }, { id: "b", kind: "first" }, { id: "c", kind: "review" }] };

  it("never backfills a frozen plan when a planned lecture is not loaded yet", () => {
    const rows = [row("a"), row("c"), row("d")]; // "b" still loading
    const queue = frozenDayQueue({ stored, fresh: fresh([["a", "first"], ["d", "first"], ["c", "review"]]), rows, limit: 3 });
    expect(queue.map(item => item.row.id)).toEqual(["a", "c"]);
  });

  it("keeps the frozen items when the plan is recomputed after progress", () => {
    const rows = ["a", "b", "c", "d"].map(row);
    const queue = frozenDayQueue({ stored, fresh: fresh([["a", "review"], ["d", "first"], ["c", "review"]]), rows, limit: 3 });
    expect(queue.map(item => `${item.row.id}:${item.kind}`)).toEqual(["a:first", "b:first", "c:review"]);
  });

  it("adds newly planned items only when the daily limit is raised after freezing", () => {
    const rows = ["a", "b", "c", "d", "e"].map(row);
    const queue = frozenDayQueue({ stored, fresh: fresh([["d", "first"], ["e", "review"]]), rows, limit: 4 });
    expect(queue.map(item => item.row.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("reads a frozen plan saved before the cap was stored as its own size", () => {
    const rows = ["a", "b", "c", "d"].map(row);
    expect(frozenDayQueue({ stored: stored.items, fresh: fresh([["d", "first"]]), rows, limit: 3 }).map(item => item.row.id)).toEqual(["a", "b", "c"]);
  });

  it("uses the fresh plan until one is frozen", () => {
    expect(frozenDayQueue({ stored: null, fresh: fresh([["a", "first"]]), rows: [row("a")], limit: 3 }).map(item => item.row.id)).toEqual(["a"]);
  });
});

describe("buildWeekCalendar study day", () => {
  it("keeps the previous day as today until the 4 a.m. rollover", () => {
    setStudyDayUser("KX9K9IK4DgU0dBoAD6pj6Q4CEgr1");
    try {
      const lateNight = new Date(2026, 10, 27, 0, 15).getTime();
      expect(buildWeekCalendar({ now: lateNight }).days.find(day => day.isToday).key).toBe("2026-11-26");
      const morning = new Date(2026, 10, 27, 4, 5).getTime();
      expect(buildWeekCalendar({ now: morning }).days.find(day => day.isToday).key).toBe("2026-11-27");
      const mondayNight = new Date(2026, 10, 30, 1, 0).getTime();
      expect(buildWeekCalendar({ now: mondayNight }).days[0].key).toBe("2026-11-23");
    } finally { setStudyDayUser(null); }
  });
});

describe("withStudiedSwaps", () => {
  const row = (id, extra = {}) => ({ id, type: "LEC", number: Number(id.slice(1)) || 1, firstPass: { complete: false, covered: 0, total: 3 }, ...extra });
  const queue = [{ row: row("p1"), kind: "first" }, { row: row("p2"), kind: "first" }, { row: row("p3"), kind: "review" }];

  it("puts an off-plan lecture in the last untouched first-pass slot, keeping reviews", () => {
    const out = withStudiedSwaps(queue, [row("x9")]);
    expect(out.queue.map((item) => item.row.id)).toEqual(["p1", "x9", "p3"]);
    expect(out.queue[1]).toMatchObject({ kind: "first", studiedToday: true, replaced: "p2" });
    expect(out.bumped.map((r) => r.id)).toEqual(["p2"]);
    expect(out.extra).toEqual([]);
  });

  it("never displaces a planned lecture that was also touched today, a finished one, or a review", () => {
    const done = [{ row: row("p1", { firstPass: { complete: true, covered: 3, total: 3 } }), kind: "first" }, { row: row("p2"), kind: "first" }, { row: row("p3"), kind: "review" }];
    const out = withStudiedSwaps(done, [row("p2"), row("x9")]);
    expect(out.queue.map((item) => item.row.id)).toEqual(["p1", "p2", "p3"]);
    expect(out.extra.map((r) => r.id)).toEqual(["x9"]);
    expect(out.bumped).toEqual([]);
  });

  it("leaves the queue unchanged when nothing off-plan was studied", () => {
    expect(withStudiedSwaps(queue, [row("p1")]).queue).toEqual(queue);
  });
});

describe("firstPassBudget", () => {
  it("adds unanswered parts across lectures and spreads them over the days left", () => {
    const rows = [
      { firstPassLeft: { questions: 30, unmapped: false } },
      { firstPassLeft: { questions: 5, unmapped: true } },
      { firstPassLeft: { questions: 0, unmapped: false } },
    ];
    const budget = firstPassBudget(rows, new Date(2026, 11, 1), "2026-12-08");
    expect(budget).toEqual({ questions: 35, lectures: 2, unmapped: 1, daysLeft: 7, perDay: 5 });
  });
});

describe("queueItemDone", () => {
  const row = (firstPass) => ({ row: { id: "L74", firstPass } });
  const studiedToday = new Set(["L74"]);
  it("keeps a first pass open until every objective part has been answered, even after a quiz today", () => {
    expect(queueItemDone({ ...row({ complete: false, covered: 25, total: 26 }), kind: "first" }, studiedToday)).toBe(false);
    expect(queueItemDone({ ...row({ complete: false, covered: 25, total: 26 }), kind: "catchup" }, studiedToday)).toBe(false);
    expect(queueItemDone({ ...row({ complete: true, covered: 26, total: 26 }), kind: "catchup" })).toBe(true);
  });
  it("counts a review, or a lecture with no objectives to pass, as done once studied today", () => {
    expect(queueItemDone({ ...row({ complete: false, covered: 3, total: 6 }), kind: "review" }, studiedToday)).toBe(true);
    expect(queueItemDone({ ...row({ complete: false, covered: 0, total: 0 }), kind: "first" }, studiedToday)).toBe(true);
    expect(queueItemDone({ ...row({ complete: false, covered: 0, total: 0 }), kind: "first" })).toBe(false);
  });
});

describe("planStudyLoad with pass budgets (successive relearning)", () => {
  const fp = { complete: true, covered: 3, total: 3 };
  const passes = (over = {}) => ({ done: 1, target: 3, required: 2, weak: false, lastPassDay: "2026-11-30", today: { started: false, complete: false, remaining: ["a"] }, ...over });
  const row = (id, p = {}, extra = {}) => ({ id, givenOn: "2026-11-30", reviews: new Set(), firstPass: fp, strength: { need: 0.5 }, passes: passes(p), ...extra });
  const placements = (plan) => [...plan.byDay.entries()].flatMap(([key, day]) => day.items.map((item) => ({ key, id: item.row.id, pass: item.pass })));

  it("spaces pass 2 by about 15% of the days left and puts pass 3 in the last days before the exam", () => {
    const plan = planStudyLoad([row("L")], { todayKey: "2026-12-01", examKey: "2026-12-21" });
    const placed = placements(plan);
    expect(placed).toEqual([{ key: "2026-12-03", id: "L", pass: 2 }, { key: "2026-12-20", id: "L", pass: 3 }]);
  });

  it("gives strong lectures 3 passes, even secure ones, and weak lectures a 4th", () => {
    const plan = planStudyLoad([row("strong", {}, { strength: { need: 0, secure: true } }), row("weak", { weak: true, target: 4 })], { todayKey: "2026-12-01", examKey: "2026-12-21" });
    const placed = placements(plan);
    expect(placed.filter((p) => p.id === "strong").map((p) => p.pass)).toEqual([2, 3]);
    expect(placed.filter((p) => p.id === "weak").map((p) => p.pass)).toEqual([2, 3, 4]);
  });

  it("never places a pass on or before the day of the pass it follows", () => {
    const plan = planStudyLoad([row("L", { done: 0, lastPassDay: null }, { firstPass: { complete: false, covered: 0, total: 3 }, givenOn: "2026-12-02" })], { todayKey: "2026-12-01", examKey: "2026-12-06" });
    const placed = placements(plan);
    expect(placed.map((p) => p.key)).toEqual([...placed.map((p) => p.key)].sort());
    expect(new Set(placed.map((p) => p.key)).size).toBe(placed.length);
    expect(placed.filter((p) => p.pass).map((p) => p.pass)).toEqual([2, 3]);
  });

  it("fills pass 2 for everyone first, then pass 3 for weak lectures, then pass 3 for the rest", () => {
    const rows = [...Array.from({ length: 4 }, (_, i) => row(`ok${i}`)), ...Array.from({ length: 2 }, (_, i) => row(`weak${i}`, { weak: true, target: 4 }))];
    const plan = planStudyLoad(rows, { todayKey: "2026-12-01", examKey: "2026-12-04", limit: 3 });
    const placed = placements(plan);
    for (const r of rows) expect(placed.some((p) => p.id === r.id && p.pass === 2)).toBe(true);
    // Last day has room for 3: both weak lectures' third pass first, then one strong one.
    expect(placed.filter((p) => p.pass === 3).map((p) => p.id)).toEqual(["weak0", "weak1", "ok0"]);
    expect(plan.passShort).toEqual([]);
  });

  it("reports lectures whose required second pass cannot fit before the exam", () => {
    const rows = Array.from({ length: 5 }, (_, i) => row(`L${i}`));
    const plan = planStudyLoad(rows, { todayKey: "2026-12-01", examKey: "2026-12-03", limit: 2 });
    expect(plan.passShort.map((r) => r.id)).toEqual(["L4"]);
  });

  it("keeps a pass started today on today", () => {
    const plan = planStudyLoad([row("L", { today: { started: true, complete: false, remaining: ["a"] } })], { todayKey: "2026-12-01", examKey: "2026-12-21" });
    expect(placements(plan)[0]).toEqual({ key: "2026-12-01", id: "L", pass: 2 });
  });
});

describe("queueItemDone for a pass", () => {
  it("is done only when every objective has been answered correctly today", () => {
    const row = (complete) => ({ id: "L", firstPass: { complete: true, total: 3 }, passes: { today: { started: true, complete } } });
    expect(queueItemDone({ row: row(false), kind: "review" }, new Set(["L"]))).toBe(false);
    expect(queueItemDone({ row: row(true), kind: "review" }, new Set())).toBe(true);
  });
});

describe("passFocusObjectiveIds", () => {
  it("asks only objectives not yet right today, weakest first", () => {
    const objectives = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const evidence = { objectives: { a: { attempts: 4, correct: 1, recent: [false] }, b: { attempts: 4, correct: 4, recent: [true] }, c: { attempts: 4, correct: 3, recent: [true] } } };
    expect(passFocusObjectiveIds(objectives, evidence, ["b", "c", "a"])).toEqual(["a", "c", "b"]);
    expect(passFocusObjectiveIds(objectives, evidence, ["b"])).toEqual(["b"]);
  });
});
