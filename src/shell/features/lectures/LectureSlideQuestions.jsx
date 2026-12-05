import { useState } from "react";
import { callAIJSON } from "../../../aiClient.js";
import { questionPreparationDeps } from "../../../questionPreparation.js";
import { retrieveLectureEvidence } from "../../../engine/schoolAlignment.js";
import * as questionBanksStore from "../../../stores/questionBanks.js";
import * as questionBankMetaStore from "../../../stores/questionBankMeta.js";
import { KEY_SYSTEM, LECTURE_QUESTION_KIND, applyLectureQuestionKeys, keyLectureQuestionsPrompt, lectureQuestionBankName } from "../../../engine/lectureSlideQuestions.js";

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

/**
 * Optional mix-in: the lecturer's own slide questions join this lecture's
 * quizzes (about a quarter, unanswered first). Turning it on the first time
 * keys them from the answer slides (one AI read) and saves them.
 */
export function LectureQuestionMixToggle({ userId, blockId, title, detected = [], saved = null, objectives = [], lectureText = "", on = false, onChange, disabled = false }) {
  const [working, setWorking] = useState(false), [notice, setNotice] = useState("");
  const total = saved?.length || detected.length;
  if (!total) return null;
  const keyed = (saved || []).filter(q => q.correct).length;
  const ready = saved?.length >= detected.length && keyed > 0;
  const toggle = async checked => {
    setNotice("");
    if (!checked) { onChange(false); return; }
    if (!ready) {
      setWorking(true);
      try { await prepareLectureSlideQuestions({ userId, blockId, title, detected, objectives, lectureText }); }
      catch (error) { setNotice(`Could not read the answer slides: ${error?.message || error}. Not turned on.`); return; }
      finally { setWorking(false); }
    }
    onChange(true);
  };
  return <div className="text-xs text-text-2">
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={on && !working} disabled={disabled || working} onChange={event => toggle(event.target.checked)} />
      <span>Mix in this lecture's own slide questions ({total} on slides {(saved || detected).map(q => q.sourcePage).join(", ")})</span>
    </label>
    {working && <p role="status" className="mt-1">Reading the lecturer's answer slides…</p>}
    {on && ready && <p className="mt-1 text-text-3">✓ {keyed} keyed{(saved || []).some(q => q.answerKeySource === "lecture-text-ai") ? " · keys marked “check against your slides” came from lecture text, not an answer slide" : ""}. About a quarter of each new quiz, unanswered ones first.</p>}
    {notice && <p role="status" className="mt-1">{notice}</p>}
  </div>;
}
