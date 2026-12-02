import { computeReviewDates } from "../../logic/completionLog.js";
import { studyDayDate, studyDayKey } from "../../../studyDay.js";
import { lectureCompletion } from "../../../engine/lectureCompletion.js";
import { objectivePracticePlan, OBJECTIVE_MIN_ACCURACY } from "../../../engine/objectivePractice.js";
import { lectureSourceGaps } from "../../../engine/objectiveSourceGaps.js";
import { firstPassQuestionsRemaining } from "../../../engine/objectiveParts.js";
import { lecturePasses } from "../../../engine/relearningPasses.js";

/**
 * How much a lecture still needs review, from independent answers on its objectives.
 * secure: first pass done, >=80% over enough questions, nothing struggling → no tail-end reviews.
 * need: 0 (secure) … 1 (weak or no evidence); low-need reviews give way when a day is full.
 */
export function lectureReviewNeed(objectives = [], evidence = {}, firstPass = null) {
  const rows = objectivePracticePlan(objectives, evidence).rows;
  const attempts = rows.reduce((n, row) => n + row.attempts, 0);
  const correct = rows.reduce((n, row) => n + row.correct, 0);
  const struggling = rows.filter((row) => row.state === "struggling").length;
  const accuracy = attempts ? correct / attempts : null;
  const enough = attempts >= Math.max(5, rows.length);
  const secure = !!firstPass?.complete && enough && accuracy >= OBJECTIVE_MIN_ACCURACY && struggling === 0;
  const need = secure ? 0 : accuracy == null ? 1 : Math.min(1, Math.max(0.1, 1 - accuracy + (struggling ? 0.3 : 0) + (enough ? 0 : 0.2)));
  return { accuracy, attempts, struggling, secure, need };
}

const pad = (n) => String(n).padStart(2, "0");
export const dateKey = (value) => { const d = new Date(value); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const keyToDate = (key) => { const [y, m, d] = String(key).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };

/** Monday of the week containing `value`, shifted by `weekOffset` weeks. */
export function weekStart(value, weekOffset = 0) {
  const d = new Date(value); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + weekOffset * 7);
  return d;
}

/** Upcoming review days for one lecture; stored dates are re-spaced against the exam. */
export function reviewDaysFor(entry, perfNextReview, examDate) {
  const days = new Set();
  if (entry?.lastActivityDate) {
    const recomputed = examDate ? computeReviewDates(entry.lastActivityDate, entry.lastConfidence || "okay", examDate) : [];
    for (const d of recomputed) days.add(dateKey(d));
    if (!recomputed.length) for (const d of entry.reviewDates || []) days.add(String(d).slice(0, 10));
  }
  if (perfNextReview) days.add(dateKey(perfNextReview));
  return days;
}

const shiftKey = (key, days) => { const d = keyToDate(key); d.setDate(d.getDate() + days); return dateKey(d); };
export const DAILY_LIMIT = 6;          // lectures per day, first passes and reviews together
export const DAILY_FIRST_PASS_LIMIT = 3; // new material per day
export const PASS_GAP_SHARE = 0.15;      // gap between passes: about 15% of the days left (Cepeda et al. 2008)

/**
 * Plan today … the day before the exam with at most DAILY_LIMIT lectures a day.
 * Lectures given on a day are placed on that day first; catch-up first passes
 * follow (oldest first, at most DAILY_FIRST_PASS_LIMIT first passes a day);
 * reviews fill the rest in order of need. A review whose window passes with no
 * room is dropped (lowest need first) instead of overloading a day; first passes
 * that cannot fit before the exam are returned as `unscheduled`.
 *
 * With an exam date, a lecture whose row carries `passes` (lecturePasses) is
 * reviewed by pass budget instead of fixed review days: pass 2 is required for
 * every lecture, pass 3 is the target (weak lectures first), pass 4 is for weak
 * lectures only. Passes are spaced about 15% of the days left apart; pass 3 and
 * later sit in the last days before the exam. A pass is never placed on or
 * before the day of the pass it follows. Lectures whose pass 2 cannot fit are
 * returned as `passShort`.
 */
export function planStudyLoad(rows, { todayKey, examKey = null, horizonDays = 14, limit = DAILY_LIMIT, firstPassLimit = DAILY_FIRST_PASS_LIMIT }) {
  // Exam today or passed: nothing left to plan. No exam date: plan a rolling horizon.
  const lastKey = examKey ? shiftKey(examKey, -1) : shiftKey(todayKey, horizonDays - 1);
  const clamp = (key) => key < todayKey ? todayKey : key > lastKey ? lastKey : key;
  if (lastKey < todayKey) return { byDay: new Map(), cap: limit, behind: 0, secure: 0, skipped: [], unscheduled: [], passShort: [], lastKey };
  const items = [];
  let behind = 0, secure = 0;
  const daysLeft = examKey ? Math.round((keyToDate(examKey) - keyToDate(todayKey)) / 86_400_000) : 0;
  const passGap = Math.max(1, Math.round(PASS_GAP_SHARE * daysLeft));
  for (const row of rows) {
    const needsFirstPass = row.firstPass.total > 0 && !row.firstPass.complete && row.givenOn;
    let firstItem = null;
    if (needsFirstPass && row.givenOn <= lastKey) {
      const late = row.givenOn < todayKey;
      if (late) behind += 1;
      const ideal = clamp(row.givenOn);
      firstItem = { row, kind: late ? "catchup" : "first", ideal, earliest: ideal, latest: lastKey };
      items.push(firstItem);
    }
    if (examKey && row.passes) {
      const p = row.passes;
      if (p.done < 1 && !firstItem) continue;
      let prev = firstItem;
      let prevIdeal = firstItem ? firstItem.ideal : (p.lastPassDay || shiftKey(todayKey, -1));
      const startPass = Math.max(2, p.done + 1);
      for (let pass = startPass; pass <= p.target; pass += 1) {
        let ideal = shiftKey(prevIdeal, passGap);
        if (pass >= 3) { const tail = shiftKey(lastKey, -(p.target - pass) * 2); if (tail > ideal) ideal = tail; }
        if (pass === startPass && !firstItem && p.today?.started && !p.today?.complete) ideal = todayKey;
        ideal = clamp(ideal);
        const tier = pass === 2 ? 0 : pass === 3 ? (p.weak ? 1 : 2) : 3;
        const item = { row, kind: "review", pass, tier, prev, ideal, earliest: clamp(shiftKey(ideal, -2)), latest: lastKey, need: row.strength?.need ?? 1 };
        items.push(item);
        prev = item; prevIdeal = ideal;
      }
      continue;
    }
    if (row.strength?.secure) { if (row.reviews.size) secure += 1; continue; } // ≥80% and stable: no reviews
    const need = row.strength?.need ?? 1;
    for (const key of row.reviews) {
      if (key < todayKey || key > lastKey || key === row.givenOn) continue;
      items.push({ row, kind: "review", ideal: key, earliest: clamp(shiftKey(key, -2)), latest: clamp(shiftKey(key, 1)), need });
    }
  }
  const dayKeys = [];
  for (let key = todayKey; key <= lastKey; key = shiftKey(key, 1)) dayKeys.push(key);
  const idealLoad = new Map(dayKeys.map((key) => [key, 0]));
  // Forecast everything that wants a day, first passes included, so reviews are pulled forward in time.
  for (const item of items) idealLoad.set(item.ideal, (idealLoad.get(item.ideal) || 0) + 1);

  const byDay = new Map(dayKeys.map((key) => [key, { items: [], units: 0 }]));
  const pending = new Set(items);
  const skipped = [];
  const placedOn = new Map();
  const firstOrder = (a, b) => a.ideal.localeCompare(b.ideal) || (a.row.number ?? 999) - (b.row.number ?? 999);
  const reviewOrder = (a, b) => (a.tier ?? 0) - (b.tier ?? 0) || b.need - a.need || a.latest.localeCompare(b.latest) || a.ideal.localeCompare(b.ideal);
  for (const key of dayKeys) {
    const day = byDay.get(key);
    const has = new Set();
    const room = () => day.items.length < limit;
    const place = (item) => { pending.delete(item); placedOn.set(item, key); has.add(item.row.id); day.items.push(item); day.units = day.items.length; };
    // A pass waits until the pass before it has a day of its own.
    const ready = [...pending].filter((item) => item.earliest <= key && (!item.prev || (placedOn.has(item.prev) && placedOn.get(item.prev) < key)));
    // 0. Lectures given today are today's work. The catch-up backlog flexes
    // around them; otherwise an older backlog pushes each new lecture later
    // until the exam leaves no room for it.
    let firsts = 0;
    for (const item of ready.filter((i) => i.kind === "first" && i.ideal === key).sort(firstOrder)) {
      if (!room()) break;
      if (has.has(item.row.id)) continue;
      place(item); firsts += 1;
    }
    // 1. Other first passes (catch-up), oldest first, capped so reviews still get time.
    for (const item of ready.filter((i) => i.kind !== "review" && pending.has(i)).sort(firstOrder)) {
      if (firsts >= firstPassLimit || !room()) break;
      if (has.has(item.row.id)) continue;
      place(item); firsts += 1;
    }
    const reviews = ready.filter((i) => i.kind === "review" && pending.has(i)).sort(reviewOrder);
    // 2. Reviews due by today (or already late), most needed first.
    for (const item of reviews) if (item.ideal <= key && room() && !has.has(item.row.id)) place(item);
    // 3. Pull later reviews forward only when their own day is already over the limit.
    for (const item of reviews) {
      if (!pending.has(item) || item.ideal <= key || !room() || has.has(item.row.id)) continue;
      if ((idealLoad.get(item.ideal) || 0) <= limit) continue;
      idealLoad.set(item.ideal, idealLoad.get(item.ideal) - 1);
      place(item);
    }
    // 4. Reviews whose window ends today and found no room are dropped.
    for (const item of reviews) if (pending.has(item) && item.latest <= key) { pending.delete(item); if (!has.has(item.row.id)) skipped.push(item); }
  }
  const unscheduled = dayKeys.length ? [...pending].filter((item) => item.kind !== "review").map((item) => item.row) : [];
  for (const item of pending) if (item.kind === "review") skipped.push(item);
  const passShort = [...new Set(skipped.filter((item) => item.pass === 2).map((item) => item.row))];
  return { byDay, cap: limit, behind, secure, skipped, unscheduled, passShort, lastKey };
}

/**
 * One week of lectures by the day they were given, plus reviews due each day.
 * lecScores rows come from generateDailySchedule (lec, availableDate, nextReview).
 */
export function buildWeekCalendar({ lecScores = [], completion = {}, blockId, now = Date.now(), weekOffset = 0, examDate = null, objectivesFor = () => [], evidence = {}, limit = DAILY_LIMIT, sourceGaps = null }) {
  // Late-night study counts toward the previous day until the personal rollover hour.
  const studyNow = studyDayDate(now);
  const start = weekStart(studyNow, weekOffset);
  const todayKey = dateKey(studyNow);
  const examKey = examDate ? dateKey(keyToDate(String(examDate).slice(0, 10))) : null;
  const journal = evidence?.evidenceJournal || evidence?.learningJournal || [];
  const rows = lecScores.map((row) => {
    const lec = row.lec;
    const entry = completion[`${lec.id}__${blockId}`];
    const objectives = objectivesFor(lec.id);
    const firstPass = lectureCompletion(objectives, evidence);
    const strength = lectureReviewNeed(objectives, evidence, firstPass);
    const passes = objectives.length ? lecturePasses(objectives, journal, { firstPassComplete: firstPass.complete, todayKey }) : null;
    const worked = new Set(objectivePracticePlan(objectives, evidence).rows.filter((plan) => plan.worked).map((plan) => plan.id));
    const left = firstPass.complete ? { questions: 0, parts: 0, partsTotal: 0 } : firstPassQuestionsRemaining(objectives, (objective) => worked.has(objective.id));
    return {
      // Questions still needed to finish this lecture's first pass (one per
      // unanswered part); unmapped = no part map yet, so the count is a floor.
      firstPassLeft: { ...left, unmapped: !firstPass.complete && !objectives.some((objective) => (objective._parts || []).length > 1) },
      id: lec.id,
      lec,
      title: lec.lectureTitle || lec.fileName || lec.filename || "Lecture",
      type: lec.lectureType || "Lec",
      number: lec.lectureNumber ?? null,
      givenOn: row.availableDate ? dateKey(row.availableDate) : null,
      reviews: reviewDaysFor(entry, row.nextReview, examDate),
      firstPass,
      strength,
      passes,
      // Objectives the quiz builder keeps failing to write from this lecture's text.
      sourceBlocked: firstPass.complete ? 0 : lectureSourceGaps(sourceGaps, objectives, { evidence, contentUpdatedAt: lec.contentUpdatedAt }).length,
      lastActivity: entry?.lastActivityDate || null,
    };
  });
  const studiedByDay = studiedLecturesByDay(evidence?.evidenceJournal || [], rows, objectivesFor);
  const plan = planStudyLoad(rows, { todayKey, examKey, limit, firstPassLimit: Math.min(4, Math.max(1, Math.floor(limit / 2))) });
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(start); date.setDate(start.getDate() + i);
    const key = dateKey(date);
    // Past days show what was given; today on shows the balanced plan.
    const planned = plan.byDay.get(key);
    const plannedHere = new Set((planned?.items || []).map((item) => item.row.id));
    // A lecture given today on whose first pass was planned elsewhere shows only on that day.
    const given = rows.filter((row) => row.givenOn === key && (!planned || plannedHere.has(row.id) || row.firstPass.complete || !row.firstPass.total))
      .sort((a, b) => (a.number ?? 999) - (b.number ?? 999) || a.title.localeCompare(b.title));
    const withMove = (item) => ({ ...item.row, movedFrom: item.ideal !== key ? item.ideal : null, ...(item.pass ? { plannedPass: item.pass } : {}) });
    const reviews = planned ? planned.items.filter((item) => item.kind === "review").map(withMove) : [];
    const catchUp = planned ? planned.items.filter((item) => item.kind === "catchup" || (item.kind === "first" && item.row.givenOn !== key)).map(withMove) : [];
    const load = planned ? { lectures: planned.items.length } : null;
    const studied = [...(studiedByDay.get(key) || new Map()).values()]
      .sort((a, b) => (a.number ?? 999) - (b.number ?? 999) || a.title.localeCompare(b.title));
    return { key, date, isToday: key === todayKey, isPast: key < todayKey, isExam: key === examKey, isWeekend: i >= 5, given, catchUp, reviews, studied, load };
  });
  return { start, days, rows, firstPassBudget: firstPassBudget(rows, studyNow, examKey), cap: plan.cap, behind: plan.behind, secure: plan.secure, skipped: plan.skipped.filter((item) => !item.pass).length, extraPassesShort: plan.skipped.filter((item) => item.pass >= 3).length, unscheduled: plan.unscheduled, passShort: plan.passShort, label: `${days[0].date.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${days[6].date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}` };
}

/**
 * Block-wide first-pass workload against the exam: questions left (one per
 * unanswered objective part), lectures still in first pass, and questions per
 * day needed to finish before the exam day. Lectures without a part map count
 * one per unanswered objective, so the total is a floor until their first quiz.
 */
export function firstPassBudget(rows = [], today = new Date(), examKey = null) {
  const open = rows.filter((row) => row.firstPassLeft?.questions > 0);
  const questions = open.reduce((sum, row) => sum + row.firstPassLeft.questions, 0);
  const unmapped = open.filter((row) => row.firstPassLeft.unmapped).length;
  const daysLeft = examKey ? Math.max(0, Math.round((keyToDate(examKey) - keyToDate(dateKey(today))) / 86_400_000)) : null;
  return { questions, lectures: open.length, unmapped, daysLeft, perDay: daysLeft ? Math.ceil(questions / daysLeft) : null };
}

/**
 * Lectures answered on each study day (late-night work counts toward the day
 * before the rollover hour). Returns Map<dayKey, Map<lectureId, row + {answers, correct}>>.
 * An answer without a lectureId is credited through its objective's lecture.
 */
export function studiedLecturesByDay(journal = [], rows = [], objectivesFor = () => []) {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const lectureByObjective = new Map();
  for (const row of rows) for (const objective of objectivesFor(row.id) || []) {
    const id = objective?.id || objective?.code;
    if (id && !lectureByObjective.has(id)) lectureByObjective.set(id, row.id);
  }
  const byDay = new Map();
  for (const event of journal) {
    if (!Number.isFinite(event?.at)) continue;
    const lectureId = rowById.has(event.lectureId) ? event.lectureId
      : (event.objectiveIds || []).map((id) => lectureByObjective.get(id)).find(Boolean);
    if (!lectureId) continue;
    const key = studyDayKey(event.at);
    if (!key) continue;
    if (!byDay.has(key)) byDay.set(key, new Map());
    const day = byDay.get(key);
    const entry = day.get(lectureId) || { ...rowById.get(lectureId), answers: 0, correct: 0 };
    entry.answers += 1;
    if (event.correct) entry.correct += 1;
    day.set(lectureId, entry);
  }
  return byDay;
}

/** The order a day is worked through: new lectures, catch-up first passes, then reviews. */
export function dayQueue(day) {
  if (!day) return [];
  return [
    ...day.given.filter((row) => !row.firstPass.complete && row.firstPass.total > 0).map((row) => ({ row, kind: "first" })),
    ...day.catchUp.map((row) => ({ row, kind: "first" })),
    ...day.reviews.map((row) => ({ row, kind: "review" })),
  ];
}

/**
 * Today's queue once frozen. `stored` is `{ cap, items: [{id, kind}] }` (or a
 * bare items array saved before the cap was kept). Frozen items stay in order
 * whatever the recomputed plan says; an item whose lecture has not loaded yet
 * is left out for now but still holds its slot, so a reload never backfills a
 * new lecture. Newly planned items join only when the daily limit was raised
 * above the frozen cap.
 */
/** A queue item counts as done when checked today, or a first pass that is now complete. */
/**
 * A first pass (new or catch-up) is done only when every objective part has
 * been answered once; a quiz taken today does not finish it early. Reviews, and
 * lectures with no objectives to pass, are done once studied or checked today.
 */
export function queueItemDone(item, doneIds = new Set()) {
  const firstPass = item.row.firstPass;
  if (item.kind !== "review" && firstPass?.total > 0) return Boolean(firstPass.complete);
  // A pass is done once every objective has been answered correctly today.
  if (item.kind === "review" && item.row.passes?.today) return Boolean(item.row.passes.today.complete);
  return Boolean(doneIds?.has?.(item.row.id) || (item.kind === "first" && firstPass?.complete));
}

export function frozenDayQueue({ stored, fresh = [], rows = [], limit = DAILY_LIMIT }) {
  if (!stored) return fresh;
  const items = Array.isArray(stored) ? stored : Array.isArray(stored.items) ? stored.items : [];
  const cap = Array.isArray(stored) ? items.length : Number(stored.cap) || items.length;
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const kept = items.map((item) => rowsById.has(item.id) ? { row: rowsById.get(item.id), kind: item.kind } : null).filter(Boolean);
  const keys = new Set(items.map((item) => `${item.id}:${item.kind}`));
  const extra = fresh.filter((item) => !keys.has(`${item.row.id}:${item.kind}`)).slice(0, Math.max(0, limit - Math.max(cap, items.length)));
  return [...kept, ...extra];
}

/**
 * Fold lectures studied today outside the frozen plan into it. Each one takes
 * the slot of the last planned first pass that is neither done nor touched
 * today (reviews keep their slots: they are tied to a review window), and is
 * judged done by the same rule as a planned item. The displaced lecture is
 * returned as `bumped` (it stays in the first-pass backlog, so tomorrow's plan
 * picks it up). Studied lectures with no slot to take are returned as `extra`.
 * Deterministic from the frozen queue and today's answers, so nothing is stored.
 */
export function withStudiedSwaps(queue = [], studiedToday = []) {
  const items = [...queue];
  const studiedIds = new Set(studiedToday.map((row) => row.id));
  const planned = new Set(items.map((item) => item.row.id));
  const bumped = [], extra = [];
  for (const row of studiedToday) {
    if (planned.has(row.id)) continue;
    let slot = -1;
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.kind === "review" || item.studiedToday || studiedIds.has(item.row.id) || queueItemDone(item)) continue;
      slot = index; break;
    }
    if (slot < 0) { extra.push(row); continue; }
    bumped.push(items[slot].row);
    items[slot] = { row, kind: "first", studiedToday: true, replaced: items[slot].row.id };
    planned.add(row.id);
  }
  return { queue: items, bumped, extra };
}

/** Objectives a review quiz should aim at: struggling, then least accurate, then unanswered. */
export function weakFocusObjectiveIds(objectives = [], evidence = {}, n = 4) {
  return objectivePracticePlan(objectives, evidence).rows
    .map((row) => ({ id: row.id, score: row.state === "struggling" ? -1 : row.accuracy == null ? 0.5 : row.accuracy, ready: row.ready }))
    .filter((row) => !row.ready)
    .sort((a, b) => a.score - b.score)
    .slice(0, n)
    .map((row) => row.id);
}

/**
 * Objectives a pass quiz should ask: only those not yet answered correctly
 * today (the relearning criterion), weakest first, at most `n`.
 */
export function passFocusObjectiveIds(objectives = [], evidence = {}, remaining = [], n = 10) {
  const owed = new Set(remaining.map(String));
  const ranked = objectivePracticePlan(objectives, evidence).rows
    .filter((row) => owed.has(String(row.id)))
    .map((row) => ({ id: String(row.id), score: row.state === "struggling" ? -1 : row.accuracy == null ? 0.5 : row.accuracy }))
    .sort((a, b) => a.score - b.score)
    .map((row) => row.id);
  return [...new Set([...ranked, ...owed])].slice(0, n);
}
