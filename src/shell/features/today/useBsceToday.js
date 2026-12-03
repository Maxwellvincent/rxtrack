import { useEffect, useState } from "react";
import { listExamSessions } from "../../../firebaseData.js";
import { useExamDates } from "../../hooks/useExamDates.js";
import { useTerms } from "../../hooks/useTerms.js";
import { studyDayKey } from "../../../studyDay.js";
import { CBSE_BLOCK_ID, bsceScheduleInputs } from "../cbse/cbsePrep.js";
import { bsceDailyTarget, bsceAnsweredOn } from "../../../engine/bsceDaily.js";

/**
 * Today's BSCE daily set for the Today plan row: { count, phase, nextOther,
 * done } or null when there is no BSCE date ahead (or the row is off).
 * `todayKey` re-reads answered sessions when the study day rolls over.
 */
export function useBsceToday(userId, enabled, todayKey) {
  const terms = useTerms(userId), examDates = useExamDates(userId);
  const [sessions, setSessions] = useState([]);
  useEffect(() => {
    if (!enabled || !userId) return undefined;
    let alive = true;
    listExamSessions(userId, CBSE_BLOCK_ID).then((rows) => { if (alive) setSessions(rows || []); }).catch(() => {});
    return () => { alive = false; };
  }, [userId, enabled, todayKey]);
  if (!enabled) return null;
  const dayKey = studyDayKey(new Date(), userId);
  const target = bsceDailyTarget({ todayKey: dayKey, ...bsceScheduleInputs(terms.data || [], examDates.data || {}) });
  if (target.phase === "none") return null;
  return { ...target, done: bsceAnsweredOn(sessions, dayKey, { blockId: CBSE_BLOCK_ID, dayKeyOf: (at) => studyDayKey(at, userId) }) };
}
