import { useState } from "react";
import { Button } from "../../../ui/Button.jsx";
import { callAIJSON } from "../../../aiClient.js";
import { questionPreparationDeps } from "../../../questionPreparation.js";
import { retrieveLectureEvidence } from "../../../engine/schoolAlignment.js";
import * as questionBanksStore from "../../../stores/questionBanks.js";
import * as questionBankMetaStore from "../../../stores/questionBankMeta.js";
import { KEY_SYSTEM, LECTURE_QUESTION_KIND, applyLectureQuestionKeys, keyLectureQuestionsPrompt, lectureQuestionBankName, lectureQuestionForPractice } from "../../../engine/lectureSlideQuestions.js";

/** Key detected in-lecture questions (one AI call) and save them as this lecture's bank. */
export async function prepareLectureSlideQuestions({ userId, blockId, title, detected, objectives = [], lectureText = "" }, deps = {}) {
  const needKey = detected.filter(q => !q.correct || !q.explanation);
  let keyed = detected;
  if (needKey.length) {
    const route = deps.callAIJSON || (await questionPreparationDeps(callAIJSON)).callAIJSON;
    const excerpt = needKey.some(q => !q.debriefText) ? retrieveLectureEvidence(lectureText, objectives, needKey.map(q => ({ content: q.stem, sourceQuotes: [] })), 6000) : "";
    const reply = await route(KEY_SYSTEM, keyLectureQuestionsPrompt(needKey, { objectives, lectureExcerpt: excerpt }), { items: [] }, 8000, undefined, 0.1, { timeoutMs: 240000 });
    keyed = applyLectureQuestionKeys(detected, reply, objectives);
  }
  const filename = lectureQuestionBankName(title);
  const stored = keyed.map(({ rawChoices: _raw, ...q }) => ({ ...q, blockId }));
  if (userId) {
    await questionBanksStore.writeAwait(userId, { ...(questionBanksStore.read(userId) || {}), [filename]: stored });
    await questionBankMetaStore.writeAwait(userId, questionBankMetaStore.withRecordedUpload(questionBankMetaStore.read(userId) || {}, {
      filename, blockId, sourceKind: LECTURE_QUESTION_KIND, expectedQuestions: stored.length, extractionMethod: "lecture-slides", analysisStatus: "ready",
    }));
  }
  return stored;
}

export function LectureSlideQuestions({ userId, blockId, title, detected = [], saved = null, objectives = [], lectureText = "", busy = false, onPractice }) {
  const [working, setWorking] = useState(false), [notice, setNotice] = useState("");
  const questions = saved?.length ? saved : detected;
  const keyed = questions.filter(q => q.correct);
  const fromSlides = keyed.filter(q => q.answerKeySource !== "lecture-text-ai").length;
  const ready = saved?.length && saved.length >= detected.length && keyed.length;
  const practice = async () => {
    setNotice("");
    let list = saved;
    if (!ready) {
      setWorking(true);
      try { list = await prepareLectureSlideQuestions({ userId, blockId, title, detected, objectives, lectureText }); }
      catch (error) { setNotice(`Could not key the questions: ${error?.message || error}. Nothing was saved.`); return; }
      finally { setWorking(false); }
    }
    const items = (list || []).filter(q => q.correct).map(lectureQuestionForPractice);
    if (!items.length) { setNotice("No answer could be determined for these questions. Check the answer slides in your lecture."); return; }
    onPractice(items);
  };
  if (!detected.length && !saved?.length) return <p className="text-sm text-text-2">No practice questions were found on this lecture's slides. Questions your lecturer writes on slides (practice, post-lecture, formative) appear here automatically.</p>;
  return <div className="flex flex-col gap-2">
    <p className="text-sm text-text-2">
      {questions.length} question{questions.length === 1 ? "" : "s"} your lecturer put on the slides (slides {questions.map(q => q.sourcePage).join(", ")}).
      {" "}{saved?.length ? <>✓ {keyed.length} keyed — {fromSlides} from the lecturer's answer slides{keyed.length > fromSlides ? `, ${keyed.length - fromSlides} from the lecture text (check those)` : ""}.</> : "○ Not keyed yet — one AI read of the answer slides when you start."}
    </p>
    <p className="text-xs text-text-3">Lecturer-written questions are also used as the closest style examples when this lecture's quizzes are generated, and count toward High-Yield.</p>
    <div className="flex flex-wrap items-center gap-3">
      <Button onClick={practice} disabled={busy || working}>{working ? "Reading the answer slides…" : `▸ Practice ${ready ? keyed.length : questions.length} lecture question${(ready ? keyed.length : questions.length) === 1 ? "" : "s"}`}</Button>
      {saved?.length > 0 && <button type="button" className="text-xs text-text-2 underline" disabled={busy || working} onClick={async () => {
        setWorking(true); setNotice("");
        try { await prepareLectureSlideQuestions({ userId, blockId, title, detected: detected.map(q => ({ ...q, correct: q.answerKeySource === "slide-text" ? q.correct : null })), objectives, lectureText }); setNotice("✓ Re-read and saved."); }
        catch (error) { setNotice(`Re-read failed: ${error?.message || error}`); }
        finally { setWorking(false); }
      }}>Re-read answer slides</button>}
    </div>
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </div>;
}
