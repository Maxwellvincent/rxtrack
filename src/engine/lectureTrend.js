import { isIndependentAttempt } from './practiceAssistance.js';
import { excludedEvidenceKeys, evidenceIdentity } from './questionScoringPolicy.js';
import { studyDayHour } from '../studyDay.js';

/** Group dated attempts by the same local rollover as Today, including across DST. */
export function lectureTrends(model = {}, {
  blockId, lectureId, ratings = {}, timeZone, rollover = studyDayHour(),
} = {}) {
  const excluded = excludedEvidenceKeys(ratings), seen = new Set(), exposed = new Set();
  const groups = { independent: new Map(), first: new Map(), coached: new Map(), repeat: new Map() };
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23',
  });
  const events = model.evidenceJournal ?? [...(model.learningJournal || []), ...(model.assistedJournal || [])];
  const eligible = events.filter(e => e && e.lectureId === lectureId && e.blockId === blockId &&
    (e.eventId || e.questionKey) && typeof e.correct === 'boolean' && Number.isFinite(e.at) &&
    e.at > 0 && e.at <= 8640000000000000 && !excluded.has(evidenceIdentity(e.questionKey)));
  for (const e of eligible.sort((a,b) => a.at - b.at)) {
    const id = e.eventId || JSON.stringify([e.questionKey,e.sessionKey,e.at]);
    if (seen.has(id)) continue;
    seen.add(id);
    const {year,month,day,hour} = Object.fromEntries(format.formatToParts(e.at).map(p=>[p.type,p.value]));
    const date = new Date(Date.UTC(+year,+month-1,+day - Number(+hour < rollover))).toISOString().slice(0,10);
    const record = group => {
      const row = group.get(date) || {day:date,answered:0,correct:0};
      row.answered++;
      row.correct += Number(e.correct);
      group.set(date,row);
    };
    if (isIndependentAttempt(e)) {
      record(groups.independent);
      if (e.questionKey) record(exposed.has(e.questionKey) ? groups.repeat : groups.first);
    } else record(groups.coached);
    // Getting help also exposes the question, even if the next try is independent.
    if (e.questionKey) exposed.add(e.questionKey);
  }
  return Object.fromEntries(Object.entries(groups).map(([key,days]) => {
    let total = 0, correct = 0;
    return [key, [...days.values()].sort((a,b)=>a.day.localeCompare(b.day)).map(row => {
      total += row.answered;
      correct += row.correct;
      return {...row,accuracy:100*row.correct/row.answered,runningAccuracy:100*correct/total,cumulative:total};
    })];
  }));
}

export function lectureTrend(model, options) {
  return lectureTrends(model,options).independent;
}
