import { useMemo } from "react";
import { studyDayKey, studyDayRange } from "../../../studyDay.js";
import { useQuestionPractice } from "../../hooks/useQuestionPractice.js";
import { questionProgress } from "../exam/questionProgress.js";

export function performanceWeek(history, userId, day) {
  const date = new Date(day + "T12:00:00");
  return Array.from({length:7}, (_,i) => {
    const d = new Date(date);
    d.setDate(date.getDate() + i - 6);
    const p = questionProgress(history.studyAnswers, history.sessions, studyDayRange(d,userId), []);
    const total = p.gradedAnswered - (p.assistedGraded || 0);
    const right = p.correct - (p.assistedCorrect || 0);
    return {date:d, total, right, score:total ? 100*right/total : null};
  });
}

export function PerformanceRail({userId,blockId,onProgress}) {
  const history = useQuestionPractice(userId,blockId);
  const day = studyDayKey(new Date(),userId);
  const {studyAnswers,sessions} = history;
  const week = useMemo(()=>performanceWeek({studyAnswers,sessions},userId,day),
    [studyAnswers,sessions,userId,day]);
  const today = week.at(-1);
  const x = i => 24+i*45;
  const y = score => 115-score;
  return <aside className="ac-rail" aria-label="Independent practice">
    <h3>Independent accuracy</h3>
    {history.loading ? <p role="status">Syncing scores…</p> : <>
      <p><strong>{today.total ? Math.round(today.score)+'%' : '—'}</strong> {today.total ? today.right+' of '+today.total+' correct today' : 'No scored answers today'}</p>
      <svg viewBox="0 0 318 148" role="img" aria-label="Seven study days of unassisted scores. Dashed line at 80 percent.">
        {[0,40,80,100].map(t=><line key={t} x1="10" x2="308" y1={y(t)} y2={y(t)} stroke={t===80?'var(--status-amber)':'var(--border)'} strokeDasharray={t===80?'5 4':undefined}/>)}
        {week.map(({date,total,right,score},i)=><g key={i}>
          {total>0 && <>
            {week[i-1]?.total>0 && <line x1={x(i-1)} y1={y(week[i-1].score)} x2={x(i)} y2={y(score)} stroke="currentColor" strokeWidth="3"/>}
            <circle cx={x(i)} cy={y(score)} r="5" fill="currentColor"><title>{date.toLocaleDateString()} · {right}/{total} correct</title></circle>
          </>}
          <text x={x(i)} y="138" textAnchor="middle" fontSize="11" fill="var(--text-2)">{date.toLocaleDateString(undefined,{weekday:'short'})}</text>
        </g>)}
      </svg>
      <small>7 study days · 80% goal · in-app scores without coaching</small>
    </>}
    {history.error && <p role="alert">Some history could not load.</p>}
    <button type="button" onClick={onProgress}>View progress →</button>
  </aside>;
}
