import {invalidateSessionReads} from '../../hooks/sessionReadCache.js';
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomStorage } from "../../../stores/testEnv.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const listExamSessionsMock = vi.fn();
const deleteExamSessionMock = vi.fn();
const readWeakConceptsMock = vi.fn();
let weakChanged;
const readLearnerEvidenceMock = vi.fn();
const activityMock = vi.hoisted(()=>({data:{}}));
const manualPracticeMock = vi.hoisted(()=>({data:{}}));
vi.mock('../../../stores/mentalModelImpact.js',()=>({read:()=>activityMock.data,subscribe:()=>()=>{},isHydrated:()=>true,readError:()=>null}));
vi.mock('../../../stores/atomProgress.js',()=>({read:()=>({}),subscribe:()=>()=>{},isHydrated:()=>true,readError:()=>null}));
vi.mock('../../../stores/practiceGoal.js',()=>({practiceGoalStore:{read:()=>({}),subscribe:()=>()=>{},write:vi.fn()}}));
vi.mock('../../../stores/manualPractice.js',()=>({manualPracticeStore:{read:()=>manualPracticeMock.data,subscribe:()=>()=>{},isHydrated:()=>true,readError:()=>null,write:vi.fn()}}));

vi.mock("../../../stores/questionRatings.js",()=>({read:()=>({ratings:{}}),subscribe:()=>()=>{},isHydrated:()=>true,readError:()=>null}));

vi.mock("../../../firebaseData.js", () => ({
  listExamSessions: (...args) => listExamSessionsMock(...args),
  deleteExamSession: (...args) => deleteExamSessionMock(...args),
}));

vi.mock("../../../questionPool.js", () => ({ releaseSessionQuestions: vi.fn() }));

vi.mock("../../../stores/weakConcepts.js", () => ({
  read: (...args) => readWeakConceptsMock(...args),
  subscribe: cb => { weakChanged = cb; return () => {}; },
}));

vi.mock("../../../stores/learnerEvidence.js", async importOriginal => ({
  ...await importOriginal(),
  isHydrated:()=>true,readError:()=>null,
  read: (...args) => readLearnerEvidenceMock(...args),
  subscribe: () => () => {},
}));
vi.mock("../../../stores/calibrationByBlock.js", () => ({
  isHydrated:()=>true,readError:()=>null,read:()=>({"b1":[{ts:1,concept:"Study question",correct:true}]}),
  readBlock: () => [{ts:1,concept:'Study question',correct:true}],
  subscribe: () => () => {},
}));

vi.mock("../../hooks/useLectures.js",()=>({useLectures:()=>({data:[],loading:false,error:null})}));

const { ExamDashboard, computeObjectiveReadiness, computePacingMetrics, buildLectureRepairContext } = await import("./ExamDashboard.jsx");

describe("buildLectureRepairContext", () => {
  it("collects missed items and orders struggling objectives for the lecture quiz", () => {
    const sessions = [{
      sessionId: "attempt-1", status: "submitted", title: "Week 4 Quiz", submittedAt: 500,
      questions: [
        { questionId: "q1", lectureId: "lec-1", stem: "A patient has X. What is the mechanism?", choices: { A: "Alpha", B: "Beta" }, correct: "A", objectiveIds: ["o1"] },
        { questionId: "q2", lectureId: "lec-2", stem: "Other lecture question", choices: { A: "Yes" }, correct: "A", objectiveIds: ["o2"] },
      ],
      answers: [{ questionId: "q1", value: "B" }, { questionId: "q2", value: "A" }],
    }];
    const result = buildLectureRepairContext(sessions, "lec-1", [
      { id: "o1", linkedLecId: "lec-1", objective: "Explain the mechanism", status: "struggling" },
      { id: "o3", linkedLecId: "lec-1", objective: "Predict the consequence", status: "untested" },
    ]);
    expect(result.focusObjectiveIds).toEqual(["o1"]);
    expect(result.weakObjectives).toEqual([{ id: "o1", label: "Explain the mechanism", misses: 1, attempts: 1 }]);
    expect(result.missedQuestions[0]).toMatchObject({ title: "Week 4 Quiz", stem: "A patient has X. What is the mechanism?", selected: "Beta", correct: "Alpha" });
  });
});

describe("computeObjectiveReadiness", () => {
  it("reports objective coverage, accuracy, ready, and weak counts", () => {
    const sessions = [{
      questions: [
        { questionId: "q1", correct: "A", objectiveIds: ["o1"] },
        { questionId: "q2", correct: "A", objectiveIds: ["o1"] },
        { questionId: "q3", correct: "A", objectiveIds: ["o2"] },
        { questionId: "q4", correct: "A", objectiveIds: ["o2"] },
      ],
      answers: [
        { questionId: "q1", value: "A" }, { questionId: "q2", value: "A" },
        { questionId: "q3", value: "B" }, { questionId: "q4", value: "B" },
      ],
    }];
    expect(computeObjectiveReadiness(sessions, [{ id: "o1" }, { id: "o2" }, { id: "o3" }])).toMatchObject({
      tested: 2, total: 3, ready: 0, provisional: 1, weak: 1, accuracy: 0.5,
    });
  });

  it("can exclude unlinked objective ids from exam readiness", () => {
    const sessions = [{
      questions: [
        { questionId: "q1", correct: "A", objectiveIds: ["linked", "sg-unlinked"] },
      ],
      answers: [{ questionId: "q1", value: "A" }],
    }];

    expect(computeObjectiveReadiness(
      sessions,
      [{ id: "linked" }],
      { restrictToKnown: true }
    )).toMatchObject({ tested: 1, total: 1, coverage: 1 });
  });
});

describe("computePacingMetrics", () => {
  it("reports overall pace, unanswered items, and accuracy by exam quarter", () => {
    const questions = Array.from({ length: 8 }, (_, i) => ({ questionId: `q${i}`, correct: "A" }));
    const answers = questions.slice(0, 7).map((q, i) => ({ questionId: q.questionId, value: i < 4 ? "A" : "B" }));
    const out = computePacingMetrics([{ questions, answers, startedAt: 1000, submittedAt: 121000 }]);
    expect(out.secondsPerQuestion).toBeCloseTo(120 / 7);
    expect(out.unanswered).toBe(1);
    expect(out.quarters[0].accuracy).toBe(1);
    expect(out.quarters[3].accuracy).toBe(0);
  });
});

function render(ui) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(ui));
  return {
    host,
    rerender: (nextUi) => act(() => root.render(nextUi)),
    unmount: () => act(() => root.unmount()),
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const USER = "u1";
const BLOCK = "b1";
const LECTURES = {
  "lec-1": { lectureType: "LEC", lectureNumber: 1, lectureTitle: "Lecture One" },
  "lec-2": { lectureType: "LEC", lectureNumber: 2, lectureTitle: "Lecture Two" },
};

function makeSession({ id, blockId = BLOCK, questions, answers }) {
  return {
    id,
    blockId,
    status: "submitted",
    questions,
    answers,
  };
}

function q(questionId, lectureId, correct = "A") {
  return { questionId, lectureId, correct, choices:{A:"Alpha",B:"Beta"} };
}

function a(questionId, value) {
  return { questionId, value };
}

beforeEach(() => {
  invalidateSessionReads();
  installDomStorage();
  listExamSessionsMock.mockReset();
  readWeakConceptsMock.mockReset();
  readWeakConceptsMock.mockReturnValue({});
  readLearnerEvidenceMock.mockReturnValue({ testTaking: { reasons: {}, timedAnswers: 0, totalResponseMs: 0, answerChanges: 0 } });
  manualPracticeMock.data = {};
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("ExamDashboard", () => {
  it("maps all lecture practice and objective gaps independently of integrated-exam history", async () => {
    listExamSessionsMock.mockResolvedValue([]);
    readLearnerEvidenceMock.mockReturnValue({
      objectives: { seen: { attempts: 2, recent: [true, false] } },
      testTaking: { reasons: {}, timedAnswers: 0, totalResponseMs: 0, answerChanges: 0 },
    });
    const { host, unmount } = render(<ExamDashboard
      blockId={BLOCK}
      userId={USER}
      lectures={[{ id: "lec-1", blockId: BLOCK, lectureType: "LEC", lectureNumber: 1, lectureTitle: "Lecture One" }, { id: "lec-2", blockId: BLOCK, lectureType: "LEC", lectureNumber: 2, lectureTitle: "Lecture Two" }]}
      lecturesById={LECTURES}
      objectives={[{ id: "seen", linkedLecId: "lec-1", status: "untested" }, { id: "new-1", linkedLecId: "lec-1", status: "untested" }, { id: "new-2", linkedLecId: "lec-2", status: "untested" }]}
      questionStats={{ "lec-1": { answered: 5, correct: 2 }, "lec-2": { answered: 3, correct: 3 } }}
    />);
    await flush();

    const map = host.querySelector('[aria-label="Overall weak-area map"]');
    expect(map.textContent).toContain("Overall weak-area map");
    expect(map.textContent).toContain("LEC 1 · Lecture One");
    expect(map.textContent).toContain("40% correct · 3 missed of 5");
    expect(map.textContent).toContain("1/2 objectives seen · 1 untested");
    expect(host.textContent).toContain("No linked homework, quiz or exam answers yet for this block");
    unmount();
  });

  it('moves a lecture practiced today below untouched exam weaknesses',async()=>{
    activityMock.data={'lec-1':{attempts:[{at:Date.now(),correct:true}]}};
    listExamSessionsMock.mockResolvedValue([{...makeSession({id:'s',questions:[q('a','lec-1'),q('b','lec-2')],answers:[a('a','B'),a('b','B')]}),title:"Week 4 Quiz",format:"exam",submittedAt:Date.now()-86400000}]);
    const {host,unmount}=render(<ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES}/>);await flush();
    const section=[...host.querySelectorAll('details')].find(d=>d.textContent.includes('Weakest lectures first'));
    expect(section.textContent.indexOf('Lecture Two')).toBeLessThan(section.textContent.indexOf('Lecture One'));
    expect(section.textContent).toContain('✓ Worked today');
    expect(section.textContent).toContain('0%');
    expect(section.textContent).toContain('LEC 1 · Lecture One');
    expect(section.textContent).toContain('Week 4 Quiz');
    unmount();activityMock.data={};
  });
  it("shows school homework in the 1000-question goal without mixing exam analytics", async () => {
    listExamSessionsMock.mockResolvedValue([{
      sessionId:'school', status:'submitted', sourceType:'question-bank',
      questions:[{questionId:'q1',correct:'A',choices:{A:'First',B:'Second'}}],
      answers:[{questionId:'q1',value:'B'}],
    }]);
    const {host, unmount} = render(<ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} />);
    await flush();
    const card=host.querySelector('[aria-label="Overall block question progress"]');
    expect(card.textContent).toContain('2 questions answered');
    expect(card.textContent).toContain('Set an optional personal goal');
    expect(card.textContent).toContain('Overall accuracy: 50%');
    expect(card.textContent).toContain('1 school homework / exam answers');
    expect(card.querySelector('progress')).toBeNull();
    unmount();
  });
  it("includes outside-app question logs in the bold block total but not accuracy", async () => {
    manualPracticeMock.data = { [BLOCK]: [{ id: "ipad-set", questionCount: 30, completedAt: Date.now() }] };
    listExamSessionsMock.mockResolvedValue([{
      sessionId:'school', status:'submitted', sourceType:'question-bank',
      questions:[{questionId:'q1',correct:'A',choices:{A:'First',B:'Second'}}],
      answers:[{questionId:'q1',value:'A'}],
    }]);
    const {host, unmount} = render(<ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES}/>);
    await flush();
    const card = host.querySelector('[aria-label="Overall block question progress"]');
    expect(card.textContent).toContain('32 questions answered');
    expect(card.textContent).toContain('30 logged outside-app answers');
    expect(card.textContent).toContain('Overall accuracy: 100% · 2 correct');
    unmount();
  });
  it("shows loading state before the fetch resolves, not an empty state", async () => {
    let resolveFetch;
    listExamSessionsMock.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    );

    const { host, unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()} />
    );

    expect(host.textContent).toMatch(/Loading/);
    expect(host.textContent).not.toMatch(/No Integrated Exam attempts/);

    resolveFetch([]);
    await flush();
    unmount();
  });

  it("shows empty state when there are no submitted sessions for the block", async () => {
    listExamSessionsMock.mockResolvedValue([]);

    const { host, unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()} />
    );
    await flush();

    expect(host.textContent).toMatch(/No linked homework, quiz or exam answers yet for this block/);
    unmount();
  });

  it("computes per-lecture accuracy using answered questions only", async () => {
    const sessionA = makeSession({
      id: "s1",
      questions: [q("q1", "lec-1"), q("q2", "lec-1"), q("q3", "lec-1")],
      // q1 correct, q2 wrong, q3 unanswered (not graded)
      answers: [a("q1", "A"), a("q2", "B")],
    });
    const sessionB = makeSession({
      id: "s2",
      questions: [q("q4", "lec-1")],
      answers: [a("q4", "A")],
    });
    listExamSessionsMock.mockResolvedValue([sessionA, sessionB]);

    const { host, unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()} />
    );
    await flush();

    // 3 answered questions, 1 miss -> 67% accuracy
    expect(host.textContent).toMatch(/Lecture One/);
    expect(host.textContent).toMatch(/3 questions/);
    expect(host.textContent).toMatch(/67%/);
    unmount();
  });

  it("offers model repair for stored weak lectures and objectively low exam accuracy", async () => {
    const strugglingSession = makeSession({
      id: "s1",
      questions: [q("q1", "lec-1")],
      answers: [a("q1", "B")], // wrong -> 0% accuracy, lec-1
    });
    const lowAccuracyButNotFlaggedSession = makeSession({
      id: "s2",
      questions: [q("q2", "lec-2")],
      answers: [a("q2", "B")], // also wrong -> 0% accuracy, lec-2, but NOT in weakConcepts
    });
    listExamSessionsMock.mockResolvedValue([strugglingSession, lowAccuracyButNotFlaggedSession]);
    readWeakConceptsMock.mockReturnValue({
      [BLOCK]: [
        {
          id: `exam:${BLOCK}:lec-1`,
          masteryLevel: "struggling",
          linkedLecIds: ["lec-1"],
        },
      ],
    });

    const { host, unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()} />
    );
    await flush();

    const lecOneRow = Array.from(host.querySelectorAll("div")).find(
      (el) => el.textContent.startsWith("LEC 1 · Lecture One")
    );
    const lecTwoRow = Array.from(host.querySelectorAll("div")).find(
      (el) => el.textContent.startsWith("LEC 2 · Lecture Two")
    );
    expect(lecOneRow.querySelector("button")).toBeTruthy();
    expect(lecTwoRow.querySelector("button")).toBeTruthy();
    unmount();
  });

  it("updates weakness flags without downloading exam history again",async()=>{
    listExamSessionsMock.mockResolvedValue([makeSession({
      id:"s1",questions:[q("q1","lec-1")],answers:[a("q1","A")],
    })]);
    const {host,unmount}=render(<ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()}/>);
    await flush();
    const flag=()=>host.querySelector('button[title^="flagged struggling"]');
    expect(flag()).toBeNull();
    const loads=listExamSessionsMock.mock.calls.length;
    readWeakConceptsMock.mockReturnValue({[BLOCK]:[{id:"exam:"+BLOCK+":lec-1",masteryLevel:"struggling",linkedLecIds:["lec-1"]}]});
    act(()=>weakChanged());
    expect(flag()).toBeTruthy();
    expect(listExamSessionsMock.mock.calls).toHaveLength(loads);
    unmount();
  });

  it("calls onNavigateToLecture with the lectureId when the weak-lecture link is clicked", async () => {
    const session = makeSession({
      id: "s1",
      questions: [q("q1", "lec-1")],
      answers: [a("q1", "B")],
    });
    listExamSessionsMock.mockResolvedValue([session]);
    readWeakConceptsMock.mockReturnValue({
      [BLOCK]: [{ id: `exam:${BLOCK}:lec-1`, masteryLevel: "struggling", linkedLecIds: ["lec-1"] }],
    });

    const onNavigateToLecture = vi.fn();
    const { host, unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={onNavigateToLecture} />
    );
    await flush();

    const button = [...host.querySelectorAll("button")].find(b=>b.textContent.includes('Study lecture'));
    act(() => button.click());

    expect(onNavigateToLecture).toHaveBeenCalledWith("lec-1", expect.objectContaining({ missedQuestions: [expect.objectContaining({ selected: "Beta", correct: "Alpha" })] }));
    unmount();
  });

  it("I7 fix: a rejected listExamSessions fetch shows a visible error instead of hanging on 'Loading…' forever", async () => {
    listExamSessionsMock.mockRejectedValue(new Error("firestore unavailable"));

    const { host, unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()} />
    );
    await flush();

    expect(host.textContent).not.toMatch(/Loading/);
    expect(host.querySelector('[data-testid="exam-dashboard-error"]')).toBeTruthy();
    expect(host.textContent).toMatch(/firestore unavailable/);
    unmount();
  });

  it("scopes the listExamSessions call by blockId and excludes mixed-block weak-concept entries", async () => {
    listExamSessionsMock.mockResolvedValue([]);
    readWeakConceptsMock.mockReturnValue({
      [BLOCK]: [],
      "other-block": [{ id: "exam:other-block:lec-9", masteryLevel: "struggling", linkedLecIds: ["lec-9"] }],
    });

    const { unmount } = render(
      <ExamDashboard blockId={BLOCK} userId={USER} lecturesById={LECTURES} onNavigateToLecture={vi.fn()} />
    );
    await flush();

    expect(listExamSessionsMock).toHaveBeenCalledWith(USER, BLOCK);
    unmount();
  });
});

it("recovers older homework lecture labels into the weak overview and repair context", async () => {
  const question = { questionId: "q", sourceType: "question-bank", sourceSection: "NB 05", sourceSectionTitle: "Neurons and Glia", stem: "A child has seizures. Which organelle?", choices: { A: "Lysosome", B: "Golgi" }, correct: "A", explanation: "The clinical signs reflect undegraded material accumulating." };
  listExamSessionsMock.mockResolvedValue([{ ...makeSession({ id: "hw", questions: [question], answers: [a("q", "B")] }), sourceType: "question-bank" }]);
  const navigate = vi.fn();
  const lecture = { id: "l5", blockId: BLOCK, lectureNumber: 5, lectureTitle: "NB 05 Neurons and Glia" };
  const { host, unmount } = render(<ExamDashboard userId={USER} blockId={BLOCK} lectures={[lecture]} lecturesById={{ l5: lecture }} onNavigateToLecture={navigate} />);
  await flush();
  expect(host.textContent).toContain("Neurons and Glia");
  expect(host.textContent).not.toContain("No linked homework");
  const repair = [...host.querySelectorAll("button")].find(b => b.textContent.includes("Repair model"));
  act(() => repair.click());
  expect(navigate.mock.calls[0][0]).toBe("l5");
  expect(navigate.mock.calls[0][1].missedQuestions[0]).toMatchObject({ explanation: question.explanation, stem: question.stem });
  unmount();
});

it("includes saved unfinished work, report topics and recent review priorities", async () => {
 readWeakConceptsMock.mockReturnValue({ [BLOCK]: [{ concept: "Pathway report topic", linkedLecIds: ["lec-1"], tags: ["exam-report"], masteryLevel: "struggling" }] });
 readLearnerEvidenceMock.mockReturnValue({ objectives: {}, lectures: { "lec-1": { recent: [false,false,true] } } });
 listExamSessionsMock.mockResolvedValue([{ sessionId: "saved", blockId: BLOCK, status: "in_progress", progressSavedAt: 100,
 questions: [q("saved-1","lec-1"),q("pending-2","lec-1")],
 checkpointAnswers: [a("saved-1","B")], answers: [a("saved-1","B"),a("pending-2","A")] }]);
 const { host, unmount } = render(<ExamDashboard blockId={BLOCK} userId={USER} lectures={[{ id:"lec-1",lectureTitle:"Lecture One" }]} lecturesById={LECTURES} objectives={[{id:"o",linkedLecId:"lec-1"}]} />);
 await flush();
 const map=host.querySelector('[aria-label="Overall weak-area map"]');
 expect(map.textContent).toContain("1 missed of 1");
 expect(map.textContent).toContain("Practice recorded · objective links incomplete");
 expect(map.textContent).toContain("Recent 3 answers: 33%");
 expect(map.textContent).toContain("Pathway report topic");
 unmount();
});

it('does not count repeat recognition as varied objective readiness',()=>{
 const sessions=Array.from({length:4},(_,i)=>({sessionId:`s${i}`,submittedAt:1000+i*86400000,
  questions:[{questionId:'q',questionKey:'same',correct:'A',objectiveIds:['o'],taskType:i%2?'mechanism':'clinical-application'}],answers:[{questionId:'q',value:'A'}]}));
 expect(computeObjectiveReadiness(sessions,[{id:'o'}]).ready).toBe(0);
});
it('uses the same fresh recovery rule in the exam summary and preserves historical accuracy',()=>{
 const audit={status:'verified',version:2,connectedChain:true,singleEndpoint:true,choiceShortcut:false,orderLevel:'second-order'};
 const sessions=Array.from({length:15},(_,i)=>({sessionId:`s${i}`,submittedAt:1000+i*86400000,
  questions:[{questionId:`q${i}`,questionKey:`fresh${i}`,stem:'A patient has a focal lesion. Which pathway explains the deficit?',correct:'A',objectiveIds:['o'],taskType:i%2?'mechanism':'clinical-application',orderLevel:'second-order',reasoningAudit:audit}],
  answers:[{questionId:`q${i}`,value:i>=11?'A':'B'}]}));
 const result=computeObjectiveReadiness(sessions,[{id:'o'}]);
 expect(result.ready).toBe(1);expect(result.weak).toBe(0);expect(result.accuracy).toBeCloseTo(4/15);
});
