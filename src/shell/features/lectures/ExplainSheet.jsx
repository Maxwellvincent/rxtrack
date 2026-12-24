import { useState } from "react";
import { CONNECTION_ID, MARKS, MAX_ANSWER, bigIdeas, latestAttempt, latestGraded, selfGrade, ungraded } from "../../../engine/explain.js";
import { EXPLAIN_PASS } from "../../../engine/explainSchedule.js";
import { saveGrade, submitExplanation } from "../../../stores/explainActions.js";
import { requestGrade } from "../../reserve/explainGrading.js";
import { ERROR_REASON_LABEL } from "../exam/questionReading.js";
import { clearDraft, readDraft, writeDraft } from "./explainDraft.js";

const SELF_MARK_AFTER_MS = 2 * 60000;
const PRIMARY = "rounded border border-accent px-3 py-1.5 text-sm font-semibold text-accent disabled:opacity-40";
const PLAIN = "rounded border border-border px-3 py-1.5 text-sm text-text-2 hover:border-accent";
const dateLabel = (at) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** One line on where a concept stands: "Explained 83% · next check Jan 10". */
export function explainStatus(state, conceptId) {
  const attempt = latestAttempt(state, conceptId), card = state?.cards?.[conceptId], graded = latestGraded(state, conceptId);
  if (attempt?.status === "pending") return "◐ Being graded";
  if (attempt?.status === "failed") return "◐ Mark it yourself";
  if (!graded) return "○ Not explained yet";
  return `${graded.score >= EXPLAIN_PASS ? "✓" : "✕"} ${graded.score}%${card?.learnedAt ? " · learned" : card?.dueAt ? ` · next check ${dateLabel(card.dueAt)}` : ""}`;
}

function Answer({ label, value, onChange, autoFocus = false, rows = 3 }) {
  return <label className="flex flex-col gap-1 text-sm font-medium text-text-1">{label}
    <textarea value={value} onChange={(event) => onChange(event.target.value)} maxLength={MAX_ANSWER} rows={rows} autoFocus={autoFocus}
      className="w-full rounded border border-border bg-bg px-3 py-2 text-base font-normal text-text-1" /></label>;
}

/** The three short answers, or for a memory check the single "explain it" answer. */
function Write({ userId, lectureId, concept, pack, kind, onSubmit, onSkip }) {
  const draftId = [userId, lectureId, concept.id, kind];
  const [draft, setDraft] = useState(() => readDraft(...draftId) || { step: 0, answers: kind === "check" ? { recall: "" } : { literal: "", mechanism: "", ideas: {}, connection: "" } });
  const [kept, setKept] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { step, answers } = draft;
  const change = (next) => { setDraft(next); setKept(writeDraft(next, ...draftId)); };
  const set = (patch) => change({ ...draft, answers: { ...answers, ...patch } });
  const last = kind === "check" || step === 2;
  const current = kind === "check" ? answers.recall : step === 0 ? answers.literal : answers.mechanism;
  const next = async () => {
    if (!last) { change({ ...draft, step: step + 1 }); return; }
    setSaving(true); setError("");
    try { await onSubmit(answers); clearDraft(...draftId); }
    catch { setError("Couldn't save your answer. It's still here: check your connection and try again."); setSaving(false); }
  };
  return <div className="flex flex-col gap-3">
    <p className="text-xs text-text-3">{kind === "check" ? "Memory check" : `Answer ${step + 1} of 3`} · slides closed, a sentence or two is enough</p>
    {kind === "check" && <Answer autoFocus rows={6} label={`Explain ${pack.name} from memory: what it says, why it happens, and how the pieces connect.`} value={answers.recall} onChange={(recall) => set({ recall })} />}
    {kind !== "check" && step === 0 && <Answer key="literal" autoFocus label={pack.literal.q} value={answers.literal} onChange={(literal) => set({ literal })} />}
    {kind !== "check" && step === 1 && <Answer key="mechanism" autoFocus label={pack.mechanism.q} value={answers.mechanism} onChange={(mechanism) => set({ mechanism })} />}
    {kind !== "check" && step === 2 && <>
      {bigIdeas(pack).map((idea, index) => <Answer key={idea.id} autoFocus={index === 0} rows={2} label={idea.ask} value={answers.ideas?.[idea.id] || ""} onChange={(value) => set({ ideas: { ...answers.ideas, [idea.id]: value } })} />)}
      <Answer rows={2} label="How do these fit together?" value={answers.connection} onChange={(connection) => set({ connection })} />
      <p className="text-xs text-text-3">Leave blank anything you don't know. Ideas you already explained count.</p>
    </>}
    {!kept && <p className="text-xs text-text-2">⚠ This browser can't keep a draft, so finish before closing the tab.</p>}
    {error && <p role="alert" className="text-sm text-text-2">{error}</p>}
    <div className="flex flex-wrap items-center gap-2">
      {step > 0 && <button type="button" className={PLAIN} disabled={saving} onClick={() => change({ ...draft, step: step - 1 })}>Back</button>}
      <button type="button" className={PRIMARY} disabled={saving} onClick={() => void next()}>{saving ? "Saving…" : step === 2 ? "Finish" : !String(current || "").trim() ? "I don't know" : last ? "Finish" : "Next"}</button>
      <button type="button" className={`${PLAIN} ml-auto`} disabled={saving} onClick={onSkip}>Skip for now</button>
    </div>
  </div>;
}

function SelfMark({ pack, onSave }) {
  const [marks, setMarks] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const items = [...bigIdeas(pack), { id: CONNECTION_ID, text: "How the ideas fit together" }];
  const save = async () => {
    setSaving(true); setError("");
    try { await onSave(selfGrade(pack, marks)); } catch { setError("Couldn't save. Try again."); setSaving(false); }
  };
  return <div className="flex flex-col gap-2 rounded border border-border p-3">
    <p className="text-sm font-semibold text-text-1">Mark it yourself against the model answers</p>
    {items.map((item) => <div key={item.id} role="group" aria-label={item.text} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 text-text-2">{item.text}</span>
      {["got", "partly", "missed"].map((mark) => <button key={mark} type="button" aria-pressed={marks[item.id] === mark} onClick={() => setMarks({ ...marks, [item.id]: mark })}
        className={`rounded border px-2 py-0.5 text-xs ${marks[item.id] === mark ? "border-accent font-semibold text-accent" : "border-border text-text-2"}`}>{MARKS[mark].mark} {MARKS[mark].label}</button>)}
    </div>)}
    {error && <p role="alert" className="text-sm text-text-2">{error}</p>}
    <button type="button" className={`${PRIMARY} self-start`} disabled={saving || items.some((item) => !marks[item.id])} onClick={() => void save()}>Save my marks</button>
  </div>;
}

const ModelPart = ({ label, model, mine }) => <div className="text-sm">
  <p className="font-medium text-text-1">{label}</p>
  <p className="mt-0.5 text-text-1">{model}</p>
  {mine != null && <p className="mt-0.5 text-text-3">You wrote: {mine || "nothing"}</p>}
</div>;

function Result({ pack, attempt, card, now, onSelfMark, realSlides }) {
  const [selfMarking, setSelfMarking] = useState(false);
  const { answers = null } = attempt;
  const graded = attempt.status === "graded", waited = now - attempt.at > SELF_MARK_AFTER_MS;
  const big = attempt.items?.filter((item) => item.big) || [], small = attempt.items?.filter((item) => !item.big) || [];
  return <div className="flex flex-col gap-4">
    {graded ? <div role="status">
      <p className="text-lg font-semibold text-text-1">{attempt.score}% of the big ideas</p>
      <p className="text-sm text-text-2">{card?.learnedAt ? "✓ Learned. It only comes back if you miss a question on it." : card?.dueAt ? `Next memory check: ${dateLabel(card.dueAt)}` : ""}</p>
      {attempt.feedback && <p className="mt-1 text-sm text-text-1">{attempt.feedback}</p>}
    </div> : attempt.status === "failed" ? <p role="status" className="text-sm text-text-2">Grading didn't work this time. Your answer is saved.</p>
      : <p role="status" className="text-sm text-text-2">◐ Saved. Grading runs in the background, so you can move on.</p>}
    {graded && <ul className="flex flex-col gap-1 text-sm">
      {big.map((item) => <li key={item.id} className="flex gap-2"><span className="w-24 shrink-0 text-text-2">{MARKS[item.mark].mark} {MARKS[item.mark].label}</span><span className="min-w-0 flex-1 text-text-1">{item.text}</span></li>)}
    </ul>}
    {attempt.mixups?.length > 0 && <div className="rounded border border-bad p-3 text-sm">
      <p className="font-semibold text-bad">Mix-up to fix</p>
      {attempt.mixups.map((row) => <p key={row.said} className="mt-1 text-text-1">You wrote “{row.said}”. {row.fix}</p>)}
    </div>}
    {attempt.reasons?.length > 0 && <p className="text-xs text-text-3">Why marks were lost: {attempt.reasons.map((reason) => ERROR_REASON_LABEL[reason] || reason).join(", ")}</p>}
    {(attempt.status === "failed" || selfMarking) && !graded && <SelfMark pack={pack} onSave={onSelfMark} />}
    {attempt.status === "pending" && waited && !selfMarking && <button type="button" className={`${PLAIN} self-start`} onClick={() => setSelfMarking(true)}>Mark it myself instead</button>}
    <section aria-label="Model answers" className="flex flex-col gap-3 border-t border-border pt-3">
      {answers?.recall != null && <p className="text-sm text-text-3">You wrote: {answers.recall || "nothing"}</p>}
      <ModelPart label={pack.literal.q} model={pack.literal.a} mine={answers?.literal} />
      <ModelPart label={pack.mechanism.q} model={pack.mechanism.a} mine={answers?.mechanism} />
      {bigIdeas(pack).map((idea) => <ModelPart key={idea.id} label={idea.ask} model={realSlides ? `${idea.text} (slide ${idea.slide})` : idea.text} mine={answers?.ideas ? answers.ideas[idea.id] || "" : null} />)}
      <ModelPart label="How do these fit together?" model={pack.connection} mine={answers?.connection} />
      {pack.ideas.some((idea) => !idea.big) && <div className="text-xs text-text-3"><p>Small facts (not in your score)</p>
        <ul>{pack.ideas.filter((idea) => !idea.big).map((idea) => { const mark = small.find((item) => item.id === idea.id)?.mark; return <li key={idea.id}>{mark ? `${MARKS[mark].mark} ` : "• "}{idea.text}</li>; })}</ul></div>}
    </section>
  </div>;
}

/**
 * "Explain it in your own words" for one or more concepts in turn. Answers are
 * kept as they are typed and saved before the model answers show; grading
 * happens in the background and fills in when it arrives. realSlides: the lecture's
 * text is stored one slide at a time, so slide numbers can be shown.
 */
export function ExplainSheet({ userId, lectureId, lectureTitle, concepts, packs, state, kind = "answers", examDate = null, now, onDone, grade = requestGrade, realSlides = false }) {
  const [position, setPosition] = useState(0);
  // The answer just finished here; until then the writing view shows, even over an older graded one.
  const [submittedId, setSubmittedId] = useState(null);
  const concept = concepts[position], pack = packs[concept?.id];
  if (!concept || !pack) return <p className="text-sm text-text-2">The prompts for this concept aren't ready yet.</p>;
  const latest = latestAttempt(state, concept.id);
  const attempt = latest && (ungraded(latest) || latest.id === submittedId) ? latest : null;
  const more = position < concepts.length - 1;
  const advance = () => { if (more) { setPosition(position + 1); setSubmittedId(null); } else onDone?.(); };
  const submit = async (answers) => {
    const saved = await submitExplanation({ userId, lectureId, conceptId: concept.id, conceptName: pack.name, lectureTitle, kind, answers, examDate });
    setSubmittedId(saved.id);
    // Not awaited: an answer that isn't graded now is picked up later.
    if (userId) grade({ lectureId, conceptId: concept.id, attemptId: saved.id }).catch(() => {});
  };
  return <div className="flex flex-col gap-3">
    <h3 className="text-base font-semibold text-text-1">{pack.name}{concepts.length > 1 && <span className="ml-2 text-xs font-normal text-text-3">concept {position + 1} of {concepts.length}</span>}</h3>
    {attempt ? <>
      <Result key={attempt.id} pack={pack} attempt={attempt} card={state.cards?.[concept.id]} now={now} realSlides={realSlides}
        onSelfMark={(marks) => saveGrade({ userId, lectureId, conceptId: concept.id, attemptId: attempt.id, grade: marks })} />
      <button type="button" className={`${PRIMARY} self-start`} onClick={advance}>{more ? "Next concept" : "Done"}</button>
    </> : <Write key={`${concept.id}:${kind}`} userId={userId} lectureId={lectureId} concept={concept} pack={pack} kind={kind} onSubmit={submit} onSkip={advance} />}
  </div>;
}

/** Every concept of the lecture that has prompts, with its latest result. */
export function ExplainList({ concepts, state, onOpen, onReview, realSlides = false }) {
  return <ol className="divide-y divide-border rounded border border-border">
    {concepts.map((concept) => {
      const latest = latestAttempt(state, concept.id);
      return <li key={concept.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 font-medium text-text-1">{concept.name}{realSlides && concept.pages && <span className="ml-2 text-xs font-normal text-text-3">slides {concept.pages[0]}–{concept.pages[1]}</span>}</span>
        <span className="text-xs text-text-2">{explainStatus(state, concept.id)}</span>
        {latest && !ungraded(latest) && <button type="button" className="rounded border border-border px-2 py-0.5 text-xs" onClick={() => onReview(concept)}>See result</button>}
        <button type="button" className="rounded border border-border px-2 py-0.5 text-xs" onClick={() => onOpen(concept)}>{ungraded(latest) ? "Open" : latest ? "Explain again" : "Explain"}</button>
      </li>;
    })}
  </ol>;
}

/** An earlier result, read only. */
export function ExplainReview({ concept, packs, state, now, realSlides = false }) {
  const attempt = latestAttempt(state, concept.id);
  return <div className="flex flex-col gap-3"><h3 className="text-base font-semibold text-text-1">{packs[concept.id].name}</h3>
    <Result pack={packs[concept.id]} attempt={attempt} card={state.cards?.[concept.id]} now={now} realSlides={realSlides} /></div>;
}
