import {isIndependentAttempt} from '../../../engine/practiceAssistance.js';
/** Use the study-answer log plus saved sessions, never the mixed lecture
 * counters that already include integrated exams (and older deleted attempts).
 */
export function questionProgress(studyAnswers = [], sessions = [], range = {}, manualEntries = [], historicalStudy = {}) {
  let assistedAnswered=0,assistedGraded=0,assistedCorrect=0;
  const inRange = ts => (range.startAt == null || ts >= range.startAt) && (range.endAt == null || ts <= range.endAt) && (!range.start || ts >= new Date(`${range.start}T00:00:00`).getTime()) && (!range.end || ts <= new Date(`${range.end}T23:59:59.999`).getTime());
  let lectureAnswered = 0;
  let correct = 0;
  const studySeen = new Set();
  for (const answer of studyAnswers) {
    if (!answer || typeof answer.correct !== 'boolean' || !Number.isFinite(answer.ts) || !answer.concept) continue;
    if (!inRange(answer.ts)) continue;
    const identity = answer.eventId || answer.answerId || answer.questionKey || answer.questionId;
    const key = identity ? JSON.stringify([identity, answer.sessionKey || answer.sessionId || null, answer.ts]) : JSON.stringify([answer.ts, answer.concept]);
    if (studySeen.has(key)) continue;
    studySeen.add(key);
    if(!isIndependentAttempt(answer)){assistedAnswered++;assistedGraded++;if(answer.correct)assistedCorrect++;}
    if (range.onIndependentScore && isIndependentAttempt(answer)) range.onIndependentScore(answer.ts, answer.correct);
    lectureAnswered++;
    if (answer.correct) correct++;
  }
  // Legacy baseline has no reliable per-answer dates. Include it only in
  // lifetime totals; never move old aggregate history into today's score.
  if (range.startAt == null && range.endAt == null && !range.start && !range.end) {
    const count=Math.max(0,Number(historicalStudy.answered)||0);
    lectureAnswered+=count;correct+=Math.min(count,Math.max(0,Number(historicalStudy.correct)||0));
  }
  let schoolAnswered = 0;
  let examAnswered = 0;
  let sessionGraded = 0;
  const seen = new Set();
  for (const session of sessions) {
    if (session.status && session.status !== 'submitted' && !session.isCheckpoint) continue;
    const id = session.sessionId || session.id;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const excluded = new Set(session.scoringExcludedQuestionIds || []);
    const questions = new Map((session.questions || []).map(q => [q.questionId, q]));
    const answers = new Map((session.answers || []).map(a => [a.questionId, a]));
    for (const [questionId, answer] of answers) {
      if (excluded.has(questionId)) continue;
      const value = answer.value;
      const at = answer.answeredAt ?? session.submittedAt;
      if ((range.startAt != null || range.endAt != null || range.start || range.end) && (!Number.isFinite(at) || !inRange(at))) continue;
      const question = questions.get(questionId);
      if (!question || value == null || !Object.hasOwn(question.choices || {}, value)) continue;
      const independent = isIndependentAttempt(question) && isIndependentAttempt(answer);
      if(!independent){assistedAnswered++;if(Object.hasOwn(question.choices || {},question.correct)){assistedGraded++;if(value===question.correct)assistedCorrect++;}}
      const school = session.sourceType === 'question-bank' || question.sourceType === 'question-bank';
      if (school) schoolAnswered++; else examAnswered++;
      if (Object.hasOwn(question.choices || {}, question.correct)) {
        if (range.onIndependentScore && independent) range.onIndependentScore(at, value === question.correct);
        sessionGraded++;
        if (value === question.correct) correct++;
      }
    }
  }
  let manualAnswered = 0;
  let manualGraded = 0;
  for (const entry of manualEntries || []) {
    const ts = Number(entry?.completedAt);
    const count = Number(entry?.questionCount);
    if (Number.isFinite(ts) && Number.isInteger(count) && count > 0 && inRange(ts)) {
      manualAnswered += count;
      if (entry.correctCount != null && entry.correctCount !== '' && Number.isInteger(Number(entry.correctCount)) && Number(entry.correctCount) >= 0 && Number(entry.correctCount) <= count) {
        manualGraded += count; correct += Number(entry.correctCount);
      }
    }
  }
  const gradedAnswered = lectureAnswered + sessionGraded + manualGraded;
  const answered = lectureAnswered + schoolAnswered + examAnswered + manualAnswered;
  return {...(assistedAnswered?{assistedAnswered,assistedGraded,assistedCorrect,independentAccuracy:gradedAnswered>assistedGraded?(correct-assistedCorrect)/(gradedAnswered-assistedGraded):null}:{}),answered, correct, lectureAnswered, schoolAnswered, examAnswered, manualAnswered, gradedAnswered, accuracy: gradedAnswered ? correct / gradedAnswered : null};
}
