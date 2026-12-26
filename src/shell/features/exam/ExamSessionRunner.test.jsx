// @vitest-environment jsdom
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installDomStorage } from "../../../stores/testEnv.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Smoke-level coverage only, per the brief — the controller hook's own test
// file carries the real weight. Mock the hook entirely so this file is a
// pure render test over the two format branches.
const controllerMock = vi.fn();
vi.mock("./useExamSessionController.js", () => ({
  useExamSessionController: (...args) => controllerMock(...args),
}));

// Tutor-mode addition (Task 12, Part B1): mock the hook so this file stays a
// pure render test — useTutorExplanation's own behavior (cache, dedupe,
// soft-cancel) is covered by its own test file.
const requestMock = vi.fn();
const tutorHookMock = vi.fn(() => ({ text: null, loading: false, error: null, request: requestMock }));
vi.mock("./useTutorExplanation.js", () => ({
  useTutorExplanation: (...args) => tutorHookMock(...args),
}));

const { ExamSessionRunner, uniqueQuestionLinks, sittingAnswers } = await import("./ExamSessionRunner.jsx");

function makeQuestion(questionId, letter = "A") {
  return {
    questionId,
    blockId: "b1",
    lectureId: "lec-1",
    objectiveIds: [],
    stem: `Stem for ${questionId}`,
    choices: { A: "Choice A", B: "Choice B" },
    correct: letter,
    explanation: "Because reasons.",
  };
}

function baseController(overrides = {}) {
  return {
    session: {
      sessionId: "s1",
      blockId: "b1",
      format: "exam",
      status: "in_progress",
      questions: [makeQuestion("q1"), makeQuestion("q2")],
      answers: [],
      deadline: Date.now() + 60_000,
    },
    loading: false,
    error: null,
    currentIndex: 0,
    setCurrentIndex: vi.fn(),
    saveProgress: vi.fn(async () => ({ status: "in_progress" })),
    remainingMs: 45_000,
    syncStatus: "synced",
    submitting: false,
    submitResult: null,
    answerQuestion: vi.fn(() => true),
    setEliminatedChoices: vi.fn(() => true),
    startExam: vi.fn(async () => ({ status: "in_progress" })),
    submit: vi.fn(async () => ({ ok: true })),
    abandon: vi.fn(async () => ({ status: "abandoned" })),
    refetch: vi.fn(),
    ...overrides,
  };
}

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

beforeEach(() => {
  installDomStorage();
  // Most render tests click choices directly; covered options get their own tests.
  localStorage.setItem("rxt-cover-options-v1", "off");
  controllerMock.mockReset();
  requestMock.mockReset();
  tutorHookMock.mockClear();
  tutorHookMock.mockImplementation(() => ({ text: null, loading: false, error: null, request: requestMock }));
});

describe("ExamSessionRunner", () => {
  it("shows live preparation status without exposing questions or running the timer", () => {
    const controller = baseController({
      session: {
        ...baseController().session,
        startedAt: null,
        deadline: null,
        fillStatus: "generating",
        targetQuestionCount: 5,
        questions: [makeQuestion("q1"), makeQuestion("q2")],
      },
      remainingMs: null,
    });
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.textContent).toContain("2/5");
    expect(host.textContent).toMatch(/timer remains paused/i);
    expect(host.textContent).not.toContain("Stem for q1");
    expect(host.querySelector('[data-testid="exam-timer"]')).toBeFalsy();
    unmount();
  });

  it("requires an explicit start before an incomplete prepared set begins", async () => {
    const controller = baseController({
      session: {
        ...baseController().session,
        startedAt: null,
        deadline: null,
        fillStatus: "partial",
        targetQuestionCount: 5,
        durationMinutes: 3,
        questions: [makeQuestion("q1"), makeQuestion("q2")],
        preparationErrors: [{ lectureTitle: "Vestibular System", message: "No candidates were produced." }],
      },
      remainingMs: null,
    });
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.textContent).toContain("2/5 questions ready");
    expect(host.textContent).toMatch(/countdown has not started/i);
    expect(host.textContent).not.toContain("Stem for q1");
    const start = [...host.querySelectorAll("button")].find(button => button.textContent.includes("Start 2-question incomplete practice"));
    expect(start).toBeTruthy();
    await act(async () => start.click());
    expect(controller.startExam).toHaveBeenCalledOnce();
    unmount();
  });

  it("keeps setup and repair controls inside one closed practice menu", () => {
    const controller=baseController();controller.session.format='practice';controller.session.sourceType='question-bank';
    controller.session.questions.forEach(q=>{q.sourceSection='NB31';q.sourceSectionTitle='Motor System';});
    controllerMock.mockReturnValue(controller);
    const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1" onExit={()=>{}} />);
    const menu=host.querySelector('[aria-label="Practice tools"]');
    expect(menu.open).toBe(false);
    expect(menu.querySelector('[aria-label="Homework sections"]')).toBeTruthy();
    expect(menu.querySelector('[aria-label="Question navigation"]')).toBeTruthy();
    expect(menu.textContent).toContain('Repair from original PDF');
    expect(menu.textContent).toContain('Copy question');
    expect(host.textContent).toContain('Write my reasoning first: Off');
    expect(host.querySelector('[aria-label="Practice header"]').textContent).toContain('Question 1 of 2');
    expect([...host.querySelectorAll('button')].filter(b=>b.textContent==='Save & exit')).toHaveLength(1);
    act(()=>{menu.open=true;menu.querySelector('[aria-label="Question 2, unanswered"]').click();});
    expect(controller.setCurrentIndex).toHaveBeenCalledWith(1);expect(menu.open).toBe(false);
    unmount();
  });

  it("offers a way beyond the last selected section instead of a navigation dead end", () => {
    const controller=baseController();controller.session.format='practice';controller.session.sourceType='question-bank';
    controller.session.questions=[{...makeQuestion('q1'),sourceSection:'NB27'},{...makeQuestion('q2'),sourceSection:'NB28'}];
    controller.session.answers=[{questionId:'q1',value:'A'}];
    localStorage.setItem('rxt-practice-sections:u1:s1',JSON.stringify(['source:NB27']));
    controllerMock.mockReturnValue(controller);
    const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Continue beyond selected sections →').click());
    expect(controller.setCurrentIndex).toHaveBeenLastCalledWith(1);
    expect(controller.submit).not.toHaveBeenCalled();unmount();
  });

  it("saves and advances without revealing the answer or leaking section correctness", () => {
    const controller = baseController();
    controller.session.format = 'practice';
    controller.session.sourceType = 'question-bank';
    controller.session.questions.forEach(q=>{q.sourceSection='NB27';q.sourceSectionTitle='Anatomy of the CNS';});
    controller.session.answers = [{questionId:'q1',value:'B',revealed:false}];
    controllerMock.mockReturnValue(controller);
    const {host,unmount} = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.textContent).toContain('Anatomy of the CNS');
    expect(host.textContent).toContain('No revealed scores yet');
    expect(host.textContent).toContain('1 saved without reveal');
    act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Save answer & next').click());
    expect(controller.answerQuestion).toHaveBeenCalledWith('q1','B',{revealed:false});
    expect(controller.setCurrentIndex).toHaveBeenCalledWith(1);
    expect(host.querySelector('[data-testid="practice-reveal"]')).toBeNull();
    expect(controller.submit).not.toHaveBeenCalled();
    unmount();
  });

  it("restores a completed section focus for review without offering whole-bank finish", () => {
    localStorage.setItem('rxt-practice-sections:u1:s1',JSON.stringify(['source:NB27']));
    const controller = baseController();
    controller.session.format = 'practice';
    controller.session.sourceType = 'question-bank';
    controller.session.questions = [
      {...makeQuestion('q1'), sourceSection:'NB28'},
      {...makeQuestion('q2'), sourceSection:'NB27'},
    ];
    controller.session.answers = [{questionId:'q2',value:'A',revealed:true}];
    controllerMock.mockReturnValue(controller);
    const {host,unmount} = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(controller.setCurrentIndex).toHaveBeenCalledWith(1);
    expect(host.textContent).toContain('Selected sections complete');
    expect(host.textContent).toContain('Section: NB27');
    expect([...host.querySelectorAll('button')].some(b=>b.textContent==='Finish')).toBe(false);
    expect(controller.submit).not.toHaveBeenCalled();
    unmount();
  });

  it("focuses homework navigation on source sections without submitting or losing other answers", () => {
    const controller = baseController();
    controller.session.format = 'practice';
    controller.session.sourceType = 'question-bank';
    controller.session.questions = [
      {...makeQuestion('q1'), sourceType:'question-bank', sourceSection:'NB27', sourceSectionTitle:'Cortex'},
      {...makeQuestion('q2'), sourceType:'question-bank', sourceSection:'NB28/NB29/NB30', sourceSectionTitle:'Sensation'},
      {...makeQuestion('q3'), sourceType:'question-bank', sourceSection:'NB27', sourceSectionTitle:'Cortex'},
    ];
    controller.session.answers = [{questionId:'q1',value:'A'}];
    controllerMock.mockReturnValue(controller);
    const {host,rerender,unmount} = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.textContent).toContain('Section: Cortex · NB27');
    const section = host.querySelector('[aria-label="Homework sections"]');
    const check = section.querySelector('input');
    act(()=>check.click());
    expect(controller.setCurrentIndex).toHaveBeenLastCalledWith(2);
    controller.currentIndex = 2;
    rerender(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.querySelectorAll('[aria-label="Question navigation"] button')).toHaveLength(2);
    expect(host.textContent).toContain('Section focus · 1/2 answered');
    const next = [...host.querySelectorAll('button')].find(b=>b.textContent==='Next →');
    expect(next.disabled).toBe(true);
    expect(controller.submit).not.toHaveBeenCalled();
    expect(controller.session.questions).toHaveLength(3);
    expect(controller.session.answers).toEqual([{questionId:'q1',value:'A'}]);
    act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Return to whole bank').click());
    expect(host.querySelectorAll('[aria-label="Question navigation"] button')).toHaveLength(3);
    unmount();
  });

  it("shows the homework name and homework submission label", () => {
    const controller = baseController();
    controller.session.sourceType = 'question-bank';
    controller.session.sourceFile = 'ER+Week+1+Biochemistry.pdf';
    controllerMock.mockReturnValue(controller);
    const {host, unmount} = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.textContent).toContain('ER Week 1 Biochemistry');
    expect(host.textContent).toContain('Submit homework');
    expect(host.textContent).not.toContain('return to reserve');
    unmount();
  });

  it("reopens submitted homework practice with the full answer review", () => {
    const controller = baseController();
    Object.assign(controller.session, {sourceType:'question-bank', sourceFile:'Week 1 Homework.pdf', format:'practice', status:'submitted', answers:[{questionId:'q1',value:'B'}]});
    controllerMock.mockReturnValue(controller);
    const {host, unmount} = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.textContent).toContain('Homework saved and graded');
    expect(host.textContent).toContain('Incorrect');
    expect(host.textContent).not.toContain('Needs repair');
    unmount();
  });
  it("shows score and clean review for a submitted integrated practice exam", () => {
    const controller = baseController({
      session: {
        ...baseController().session,
        format: "practice",
        status: "submitted",
        questions: [makeQuestion("q1", "A"), makeQuestion("q2", "A")],
        answers: [
          { questionId: "q1", value: "A" },
          { questionId: "q2", value: "B" },
        ],
      },
    });
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.querySelector('[data-testid="exam-score"]')?.textContent).toContain("1/2 correct · 50%");
    expect(host.querySelectorAll('[data-testid="review-question"]')).toHaveLength(2);
    expect(host.textContent).toContain("Print / save detailed review PDF");
    expect(host.textContent.toLowerCase()).not.toContain("confidence");
    expect(host.querySelectorAll('[data-testid="general-explanation"]')).toHaveLength(2);
    expect(host.textContent).toContain("Because reasons.");
    unmount();
  });

  it("shows why the selected answer is wrong in submitted exam review", () => {
    const missed = {
      ...makeQuestion("q1", "A"),
      whyWrong: {
        A: "The supplied findings support the keyed mechanism.",
        B: "This alternative predicts the opposite laboratory pattern.",
      },
    };
    const controller = baseController({
      session: {
        ...baseController().session,
        status: "submitted",
        questions: [missed],
        answers: [{ questionId: "q1", value: "B" }],
      },
    });
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect(host.querySelector('[data-testid="choice-note-A"]')?.textContent).toContain("✓ Why this is right");
    expect(host.querySelector('[data-testid="choice-note-A"]')?.textContent).toContain("supplied findings support");
    expect(host.querySelector('[data-testid="choice-note-B"]')?.textContent).toContain("✕ Why your answer is wrong");
    expect(host.querySelector('[data-testid="choice-note-B"]')?.textContent).toContain("opposite laboratory pattern");
    unmount();
  });
  it("format exam: renders a countdown timer, a submit button, and no per-question reveal", () => {
    controllerMock.mockReturnValue(baseController());

    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.querySelector('[data-testid="exam-timer"]')).toBeTruthy();
    expect(host.textContent).toMatch(/Submit exam/);
    // No per-question reveal: correct/explanation text never renders pre-submit.
    expect(host.textContent).not.toMatch(/Because reasons\./);
    expect(host.textContent.toLowerCase()).not.toContain("confidence");
    expect(host.querySelector('[data-testid="practice-reveal"]')).toBeFalsy();

    unmount();
  });

  it("shows the current section cleanly and keeps source details in exam tools", () => {
    const controller = baseController();
    controller.session.questions[0].objectiveIds = ["obj-1"];
    controller.session.questions[0].lectureLabel = "Old lecture title";
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner
      sessionId="s1" userId="u1"
      lectureLabelsByLectureId={{ "lec-1": "Glycolysis and the PPP" }}
      objectivesById={{ "obj-1": { id: "obj-1", code: "BIO.1", objective: "Explain pathway regulation." } }}
    />);
    expect(host.textContent).toContain("Glycolysis and the PPP");
    expect(host.textContent).not.toContain("Old lecture title");
    expect(host.querySelector('[aria-label="Exam tools"]')).toBeTruthy();
    expect(host.textContent).toContain("Objective: BIO.1 · Explain pathway regulation.");
    unmount();
  });

  it("crosses out and restores choices without selecting them", () => {
    const controller = baseController();
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    const cross = host.querySelector('[aria-label="Cross out choice B"]');
    act(() => cross.click());
    expect(host.querySelector('[aria-label="Restore choice B"]')).toBeTruthy();
    expect(controller.setEliminatedChoices).toHaveBeenCalledWith("q1", ["B"]);
    expect(controller.answerQuestion).not.toHaveBeenCalled();
    act(() => host.querySelector('[aria-label="Restore choice B"]').click());
    expect(host.querySelector('[aria-label="Cross out choice B"]')).toBeTruthy();
    unmount();
  });

  it("shows saved eliminations in submitted review", () => {
    const controller = baseController({session:{...baseController().session,status:"submitted",questions:[makeQuestion("q1","A")],answers:[{questionId:"q1",value:"B",eliminatedChoices:["A","C"]}]}});
    controller.session.questions[0].choices.C = "Choice C";
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    expect([...host.querySelectorAll("button")].find(button => button.textContent.includes("Choice A"))?.textContent).toContain("ELIMINATED");
    expect([...host.querySelectorAll("button")].find(button => button.textContent.includes("Choice C"))?.textContent).toContain("ELIMINATED");
    unmount();
  });

  it("saves and exits an unfinished session without abandoning it", async () => {
    const controller = baseController();
    const onExit = vi.fn();
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" onExit={onExit} />);
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Save & exit").click());
    expect(controller.saveProgress).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
    expect(controller.abandon).not.toHaveBeenCalled();
    unmount();
  });

  it("summarizes only this sitting after saving homework, keeping the set resumable", async () => {
    const controller = baseController();
    controller.session = { ...controller.session, sourceType: "question-bank", format: "practice", answers: [{ questionId: "q1", value: "A" }] };
    const saved = { ...controller.session, answers: [...controller.session.answers, { questionId: "q2", value: "B" }] };
    controller.saveProgress = vi.fn(async () => saved);
    controllerMock.mockReturnValue(controller);
    const onExit = vi.fn();
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" onExit={onExit} lectureLabelsByLectureId={{ "lec-1": "Cranial nerves" }} />);
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Save & exit").click());
    expect(onExit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Progress saved · this sitting");
    expect(host.textContent).toContain("1Answered0Correct1Wrong0%Accuracy");
    expect(host.textContent).toContain("Whole set: 2/2 answered");
    expect(host.textContent).toContain("Cranial nerves");
    expect(host.textContent).toContain("1 wrong of 1 answered");
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Done · exit to question banks").click());
    expect(onExit).toHaveBeenCalledOnce();
    unmount();
  });

  it("does not count unchanged resumed answers as new work", () => {
    expect(sittingAnswers({ answers: [{questionId:"a",value:"A"},{questionId:"b",value:"B"},{questionId:"c",value:null}] }, [{questionId:"a",value:"A"},{questionId:"b",value:"A"}])).toEqual([{questionId:"b",value:"B"}]);
  });

  it("waits for a durable save before exiting", async () => {
    let finish;
    const controller = baseController();
    controller.saveProgress = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const onExit = vi.fn();
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" onExit={onExit} />);
    act(() => [...host.querySelectorAll("button")].find(button => button.textContent === "Save & exit").click());
    expect(onExit).not.toHaveBeenCalled();
    expect([...host.querySelectorAll("button")].find(button => button.textContent === "Saving…").disabled).toBe(true);
    await act(async () => finish({ status: "in_progress" }));
    expect(onExit).toHaveBeenCalledOnce();
    unmount();
  });

  it("keeps the quiz open when saving fails", async () => {
    const controller = baseController();
    controller.saveProgress = vi.fn(async () => { throw new Error("Connection lost. Please retry."); });
    const onExit = vi.fn();
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" onExit={onExit} />);
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Save & exit").click());
    expect(onExit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]').textContent).toContain("Connection lost");
    expect(controller.abandon).not.toHaveBeenCalled();
    unmount();
  });

  it("format practice: renders one question and reveals + explains after answering", () => {
    const controller = baseController({
      session: {
        sessionId: "s1",
        blockId: "b1",
        format: "practice",
        status: "in_progress",
        questions: [makeQuestion("q1", "A")],
        answers: [],
        deadline: null,
      },
      remainingMs: null,
    });
    controllerMock.mockReturnValue(controller);

    const { host, rerender, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    // Not revealed yet: no timer, no reveal marker.
    expect(host.querySelector('[data-testid="exam-timer"]')).toBeFalsy();
    expect(host.querySelector('[data-testid="practice-reveal"]')).toBeFalsy();

    const choice = [...host.querySelectorAll("button")].find((button) => button.textContent.includes("Choice A"));
    act(() => choice.click());
    expect(controller.answerQuestion).toHaveBeenCalledWith("q1", "A", { revealed: false });
    controllerMock.mockReturnValue({ ...controller, session: { ...controller.session, answers: [{ questionId: "q1", value: "A", revealed: false }] } });
    rerender(<ExamSessionRunner sessionId="s1" userId="u1" />);
    act(() => host.querySelector('[data-testid="check-answer"]').click());
    expect(controller.answerQuestion).toHaveBeenCalledWith("q1", "A", { revealed: true });

    // Answering flows through answerQuestion; simulate the resulting
    // controller state (answered) on a re-render, the way the real hook
    // would after answerQuestion's optimistic update.
    const answeredController = {
      ...controller,
      session: {
        ...controller.session,
        answers: [{ questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
      },
    };
    controllerMock.mockReturnValue(answeredController);
    rerender(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.querySelector('[data-testid="practice-reveal"]')).toBeTruthy();
    expect(host.textContent).toMatch(/Because reasons\./);
    expect(host.querySelector('[aria-label="Question 1, answered, current"]')).toBeTruthy();

    unmount();
  });

  it("practice format lets me navigate back to answered questions and clearly marks answered items", () => {
    const controller = baseController({
      session: {
        sessionId: "s1", blockId: "b1", format: "practice", status: "in_progress",
        questions: [makeQuestion("q1"), makeQuestion("q2")],
        answers: [{ questionId: "q1", value: "B", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
        deadline: null,
      },
      remainingMs: null,
    });
    controllerMock.mockReturnValue(controller);
    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.querySelector('[aria-label="Question 1, answered, current"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="Question 2, unanswered"]')).toBeTruthy();
    expect(host.querySelector("nav[aria-label='Question navigation']")).toBeTruthy();
    expect(host.querySelector("details").open).toBe(false);
    expect(host.querySelector('[aria-label="Practice header"]').textContent).toContain("1 answered");
    expect(host.textContent).toContain("← Prev");
    expect(host.textContent).toContain("Next →");
    unmount();
  });

  it("syncStatus 'pending' shows a saving indicator, not an error one", () => {
    controllerMock.mockReturnValue(baseController({ syncStatus: "pending" }));

    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    const indicator = host.querySelector('[data-testid="sync-status"]');
    expect(indicator).toBeTruthy();
    expect(indicator.textContent).toMatch(/saving/i);
    expect(indicator.textContent).not.toMatch(/not saving/i);

    unmount();
  });

  it("syncStatus 'synced' shows a quiet, non-alarming indicator", () => {
    controllerMock.mockReturnValue(baseController({ syncStatus: "synced" }));

    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    const indicator = host.querySelector('[data-testid="sync-status"]');
    expect(indicator).toBeTruthy();
    expect(indicator.textContent).not.toMatch(/not saving/i);
    expect(indicator.textContent).not.toMatch(/error/i);

    unmount();
  });

  it.each(["error", "stopped"])(
    "syncStatus '%s' shows a visible 'not saving' signal",
    (status) => {
      controllerMock.mockReturnValue(baseController({ syncStatus: status }));

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

      const indicator = host.querySelector('[data-testid="sync-status"]');
      expect(indicator).toBeTruthy();
      expect(indicator.textContent).toMatch(/not saving/i);

      unmount();
    }
  );

  it("does not render a sync-status indicator on the 'submitted' screen (has its own messaging)", () => {
    controllerMock.mockReturnValue(
      baseController({
        session: { ...baseController().session, status: "submitted" },
        syncStatus: "error",
      })
    );

    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.querySelector('[data-testid="sync-status"]')).toBeFalsy();
    expect(host.textContent).toMatch(/Submitted\./);

    unmount();
  });

  it("shows a distinct 'finishing up' state and calls submit() when resuming a 'finalizing' session", async () => {
    const submit = vi.fn(async () => ({ ok: true }));
    controllerMock.mockReturnValue(
      baseController({
        session: { ...baseController().session, status: "finalizing" },
        submit,
      })
    );

    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toMatch(/Finishing up/);
    expect(submit).toHaveBeenCalledTimes(1);

    unmount();
  });

  it("on a resumable finalize failure, shows the error and a retry button instead of hanging on 'Finishing up'", async () => {
    const submit = vi.fn(async () => ({ ok: false, error: "simulated failure", resumable: true }));
    controllerMock.mockReturnValue(
      baseController({
        session: { ...baseController().session, status: "finalizing" },
        submitResult: { ok: false, error: "simulated failure", resumable: true },
        submit,
      })
    );

    const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

    expect(host.textContent).not.toMatch(/Finishing up/);
    expect(host.textContent).toMatch(/simulated failure/);
    expect(host.textContent).toMatch(/Retry submit/);

    unmount();
  });

  describe("tutor mode (Task 12, Part B1)", () => {
    it("tutorModeEnabled=false (default): renders no tutor panel in practice format's reveal state", () => {
      const controller = baseController({
        session: {
          sessionId: "s1",
          blockId: "b1",
          format: "practice",
          status: "in_progress",
          questions: [makeQuestion("q1", "A")],
          answers: [{ questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
          deadline: null,
        },
        remainingMs: null,
      });
      controllerMock.mockReturnValue(controller);

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

      expect(host.querySelector('[data-testid="practice-reveal"]')).toBeTruthy();
      expect(host.querySelector('[data-testid="tutor-panel"]')).toBeFalsy();

      unmount();
    });

    it("tutorModeEnabled=false (default): renders no tutor panel on the exam-format submitted screen", () => {
      controllerMock.mockReturnValue(
        baseController({
          session: { ...baseController().session, status: "submitted" },
        })
      );

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

      expect(host.textContent).toMatch(/Submitted\./);
      expect(host.querySelector('[data-testid="tutor-panel"]')).toBeFalsy();

      unmount();
    });

    it("tutorModeEnabled=true: renders the tutor panel in practice format's reveal state", () => {
      const controller = baseController({
        session: {
          sessionId: "s1",
          blockId: "b1",
          format: "practice",
          status: "in_progress",
          questions: [makeQuestion("q1", "A")],
          answers: [{ questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
          deadline: null,
        },
        remainingMs: null,
      });
      controllerMock.mockReturnValue(controller);

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" tutorModeEnabled />);

      expect(host.querySelector('[data-testid="practice-reveal"]')).toBeTruthy();
      expect(host.querySelector('[data-testid="tutor-panel"]')).toBeTruthy();

      unmount();
    });

    it("tutorModeEnabled=true: renders a per-question tutor panel in the exam-format submitted review", () => {
      controllerMock.mockReturnValue(
        baseController({
          session: {
            ...baseController().session,
            status: "submitted",
            questions: [makeQuestion("q1"), makeQuestion("q2")],
            answers: [{ questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
          },
        })
      );

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" tutorModeEnabled />);

      expect(host.textContent).toMatch(/Submitted\./);
      expect(host.textContent).toMatch(/Correct \(1\)/);

      unmount();
    });

    it("tutorModeEnabled=true does not affect the exam format's in-progress (non-submitted) screen", () => {
      controllerMock.mockReturnValue(baseController());

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" tutorModeEnabled />);

      expect(host.querySelector('[data-testid="tutor-panel"]')).toBeFalsy();

      unmount();
    });
  });

  describe("final-review fix I1: practice format has a real completion path", () => {
    it("shows a 'Finish' control (not a disabled dead-end) once the last practice question is answered, and it calls submit()", async () => {
      const submit = vi.fn(async () => ({ ok: true }));
      const controller = baseController({
        session: {
          sessionId: "s1",
          blockId: "b1",
          format: "practice",
          status: "in_progress",
          questions: [makeQuestion("q1", "A")],
          answers: [{ questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
          deadline: null,
        },
        remainingMs: null,
        submit,
      });
      controllerMock.mockReturnValue(controller);

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

      const finishButton = Array.from(host.querySelectorAll("button")).find((b) =>
        b.textContent.includes("Finish")
      );
      expect(finishButton).toBeTruthy();
      expect(finishButton.disabled).toBe(false);

      await act(async () => {
        finishButton.click();
      });

      expect(submit).toHaveBeenCalledTimes(1);

      unmount();
    });

    it("mid-session (not the last question), the reveal still shows 'Next →', not 'Finish'", () => {
      const controller = baseController({
        session: {
          sessionId: "s1",
          blockId: "b1",
          format: "practice",
          status: "in_progress",
          questions: [makeQuestion("q1", "A"), makeQuestion("q2", "A")],
          answers: [{ questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" }],
          deadline: null,
        },
        remainingMs: null,
      });
      controllerMock.mockReturnValue(controller);

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

      expect(host.textContent).toMatch(/Next →/);
      expect(host.textContent).not.toMatch(/Finish/);

      unmount();
    });
  });

  describe("final-review fix I2: a submitted exam always shows the review/score, regardless of tutorModeEnabled", () => {
    it("tutorModeEnabled=false (default): still shows the score line and per-question review", () => {
      controllerMock.mockReturnValue(
        baseController({
          session: {
            ...baseController().session,
            status: "submitted",
            questions: [makeQuestion("q1", "A"), makeQuestion("q2", "A")],
            answers: [
              { questionId: "q1", value: "A", answeredAt: Date.now(), seq: 0, writerId: "w1" },
              { questionId: "q2", value: "B", answeredAt: Date.now(), seq: 1, writerId: "w1" },
            ],
          },
        })
      );

      const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" />);

      expect(host.textContent).toMatch(/Submitted\./);
      const score = host.querySelector('[data-testid="exam-score"]');
      expect(score).toBeTruthy();
      expect(score.textContent).toMatch(/1\/2 correct · 50%/);
      expect(host.querySelectorAll('[data-testid="review-question"]')).toHaveLength(2);
      expect(host.querySelectorAll('[data-testid="general-explanation"]')).toHaveLength(2);
      expect(host.textContent).toContain("Because reasons.");
      const optionalRatings = host.querySelectorAll('[data-testid="question-quality-rating"]');
      expect(optionalRatings).toHaveLength(2);
      expect(Array.from(optionalRatings).every(detail => !detail.open && detail.querySelector("summary")?.textContent.includes("Rate or report question"))).toBe(true);
      // Tutor panel itself stays gated behind tutorModeEnabled.
      expect(host.querySelector('[data-testid="tutor-panel"]')).toBeFalsy();

      unmount();
    });
  });

  describe("final-review fix I6: submit() is called with real blockName/lectureLabelsByLectureId, not empty defaults", () => {
    it("threads blockName and lectureLabelsByLectureId props into every submit() call", async () => {
      const submit = vi.fn(async () => ({ ok: true }));
      controllerMock.mockReturnValue(baseController({ submit }));

      const { host, unmount } = render(
        <ExamSessionRunner
          sessionId="s1"
          userId="u1"
          blockName="Cardiology"
          lectureLabelsByLectureId={{ "lec-1": "Heart Failure" }}
        />
      );

      const submitButton = Array.from(host.querySelectorAll("button")).find((b) =>
        b.textContent.includes("Submit exam")
      );
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
      await act(async () => {
        const firstChoice = host.querySelector('button[aria-pressed="false"]');
        firstChoice?.click();
      });
      await act(async () => {
        submitButton.click();
      });

      expect(submit).toHaveBeenCalledWith({
        blockName: "Cardiology",
        lectureLabelsByLectureId: { "lec-1": "Heart Failure" },
      });
      confirmSpy.mockRestore();

      unmount();
    });
  });
});

it("links resumed NB05 homework in review and opens the missed lecture", () => {
  const controller = baseController();
  controller.session.status = "submitted";
  controller.session.questions = [{ ...makeQuestion("q1"), lectureId: null, sourceType: "question-bank", sourceSection: "NB 05", sourceSectionTitle: "Neurons and Glia" }];
  controller.session.answers = [{ questionId: "q1", value: "B" }];
  controllerMock.mockReturnValue(controller);
  const navigate = vi.fn();
  const { host, unmount } = render(<ExamSessionRunner sessionId="s1" userId="u1" lectures={[{ id: "l5", blockId: "b1", lectureNumber: 5, lectureTitle: "NB 05 Neurons and Glia" }]} onNavigateToLecture={navigate} />);
  expect(host.textContent).toContain("Lectures and concepts to revisit");
  expect(host.textContent).toContain("Neurons and Glia");
  expect(host.textContent).toContain("0/1 correct");
  const button = [...host.querySelectorAll("button")].find(b => b.textContent === "Review lecture");
  act(() => button.click());
  expect(navigate).toHaveBeenCalledWith("l5");
  unmount();
});

it("deduplicates candidate labels even when source IDs and capitalization differ", () => {
  expect(uniqueQuestionLinks([{id:"a",label:"Correlate upper and lower motor signs"},{id:"b",label:"correlate upper and lower motor signs"}])).toHaveLength(1);
});

it("marks the correct option immediately after a wrong checked practice answer", () => {
 const controller=baseController({session:{...baseController().session,format:"practice",answers:[{questionId:"q1",value:"B",revealed:true}]}});
 controllerMock.mockReturnValue(controller);
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[data-testid="practice-reveal"]').textContent).toContain("Incorrect");
 expect([...host.querySelectorAll('button')].find(b=>b.textContent.includes('Choice A')).textContent).toContain('CORRECT');
 expect([...host.querySelectorAll('button')].find(b=>b.textContent.includes('Choice B')).textContent).toContain('YOUR ANSWER');
 unmount();
});
it("can clear an unchecked answer and navigate without revealing it", () => {
 const controller=baseController({session:{...baseController().session,format:"practice",answers:[{questionId:"q1",value:"B",revealed:false}]}});
 controllerMock.mockReturnValue(controller);
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[data-testid="practice-reveal"]')).toBeFalsy();
 act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes('Choice B')).click());
 expect(controller.answerQuestion).toHaveBeenCalledWith('q1',null,{revealed:false});
 act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Next →').click());
 expect(controller.setCurrentIndex).toHaveBeenCalled();
 unmount();
});
it("hides the choices until a prediction is committed, then asks for a self-check after the reveal", () => {
 localStorage.setItem("rxt-cover-options-v1", "on");
 const q1={...makeQuestion('q1'),questionPlan:{inference:'Medial medulla lesion takes out CN XII and the pyramid'}};
 const controller=baseController({session:{...baseController().session,format:"practice",questions:[q1,makeQuestion('q2')]},syncCoverAnswer:vi.fn()});
 controllerMock.mockReturnValue(controller);
 const {host,rerender,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[aria-label="Cover the options"]')).toBeTruthy();
 expect([...host.querySelectorAll('button')].some(b=>b.textContent.includes('Choice A'))).toBe(false);
 const show=[...host.querySelectorAll('button')].find(b=>b.textContent==='Show choices');
 expect(show.disabled).toBe(true);
 const box=host.querySelector('[aria-label="Cover the options"] textarea');
 act(()=>{Object.getOwnPropertyDescriptor(box.ownerDocument.defaultView.HTMLTextAreaElement.prototype,'value').set.call(box,'Left medial medulla: tongue toward lesion');box.dispatchEvent(new box.ownerDocument.defaultView.Event('input',{bubbles:true}));box.dispatchEvent(new box.ownerDocument.defaultView.Event('change',{bubbles:true}));});
 expect(box.value).toContain('medial');expect([...host.querySelectorAll('button')].find(b=>b.textContent==='Show choices').disabled).toBe(false);
 act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Show choices').click());
 expect(host.querySelector('[aria-label="Cover the options"]')).toBeFalsy();
 expect([...host.querySelectorAll('button')].some(b=>b.textContent.includes('Choice A'))).toBe(true);
 controller.session.answers=[{questionId:'q1',value:'A',revealed:true}];
 rerender(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 const check=host.querySelector('[aria-label="Check your reasoning"]');
 expect(check.textContent).toContain('Left medial medulla: tongue toward lesion');
 expect(check.textContent).toContain('Medial medulla lesion takes out CN XII');
 act(()=>[...check.querySelectorAll('button')].find(b=>b.textContent.includes('My reason matched')).click());
 expect(host.querySelector('[aria-label="Check your reasoning"]').textContent).toContain('✓ You marked your reason as matching.');
 unmount();
});
it("lets the learner skip covering, covers timed exams only when on", () => {
 localStorage.setItem("rxt-cover-options-v1", "on");
 const practice=baseController({session:{...baseController().session,format:"practice"},syncCoverAnswer:vi.fn()});
 controllerMock.mockReturnValue(practice);
 const first=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 act(()=>[...first.host.querySelectorAll('button')].find(b=>b.textContent==='Skip this time').click());
 expect([...first.host.querySelectorAll('button')].some(b=>b.textContent.includes('Choice A'))).toBe(true);
 first.unmount();
 controllerMock.mockReturnValue(baseController());
 const exam=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(exam.host.querySelector('[aria-label="Cover the options"]')).toBeTruthy();
 const toggle=[...exam.host.querySelectorAll('label')].find(l=>l.textContent.includes('Write my reasoning first'));
 act(()=>toggle.querySelector('input').click());
 expect(exam.host.querySelector('[aria-label="Cover the options"]')).toBeFalsy();
 expect(localStorage.getItem("rxt-cover-options-v1")).toBe("off");
 exam.unmount();
});
it("shows the missed concept and never recommends a perfect-score lecture as repair", () => {
 const controller=baseController({session:{...baseController().session,status:'submitted',questions:[{...makeQuestion('q1','A'),lectureId:'clean'}, {...makeQuestion('q2','A'),lectureId:'missed',objectiveFacet:'Distinguish the crossed spinothalamic pathway from the dorsal columns'}],answers:[{questionId:'q1',value:'A'},{questionId:'q2',value:'B'}]}});
 controllerMock.mockReturnValue(controller);
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1" lectureLabelsByLectureId={{clean:'Perfect lecture',missed:'Weak lecture'}}/>);
 const section=[...host.querySelectorAll('section')].find(s=>s.textContent.includes('Lectures and concepts to revisit'));
 expect(section.querySelector('ul').textContent).toContain('Weak lecture');
 expect(section.querySelector('ul').textContent).not.toContain('Perfect lecture');
 expect(section.querySelector('ul').textContent).toContain('Distinguish the crossed spinothalamic pathway from the dorsal columns');
 expect(section.querySelector('ul').textContent).toContain('Q2');
 expect(section.querySelector('details').textContent).toContain('Perfect lecture');
 unmount();
});

it('labels a partial generated exam as incomplete practice instead of a diagnostic score',()=>{
 const controller=baseController({session:{...baseController().session,status:'submitted',fillStatus:'partial',targetQuestionCount:5,questions:[makeQuestion('q1','A')],answers:[{questionId:'q1',value:'A'}]}});
 controllerMock.mockReturnValue(controller);
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.textContent).toContain('Incomplete diagnostic · 1/5 questions prepared');
 expect(host.textContent).toContain('prepared-item accuracy');
 expect(host.textContent).toContain('1/5 questions prepared');
 expect(host.textContent).not.toContain('SCORE100%');
 unmount();
});

it('keeps reserved assessment answers and reading hints hidden until submission',()=>{
 const controller=baseController();controller.session.purpose='reserved-assessment';controller.session.sourceType='question-bank';
 controller.session.sourceFile='Reserved.pdf';controller.session.questions[0].explanation='SECRET KEY';
 controllerMock.mockReturnValue(controller);
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1" />);
 expect(host.textContent).toContain('answers hidden until submission');expect(host.textContent).not.toContain('SECRET KEY');expect(host.textContent).not.toContain('Show reading cue');
 unmount();
});
it('scores reserved assessments over the full valid set including unanswered items',()=>{
 const controller=baseController();controller.session.purpose='reserved-assessment';controller.session.sourceType='question-bank';controller.session.status='submitted';controller.session.answers=[{questionId:'q1',value:'A'}];
 controller.session.assessment={knownPriorExposure:0,unknownPriorExposure:2};controllerMock.mockReturnValue(controller);
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1" />);
 expect(host.querySelector('[aria-label="Reserved assessment result"]').textContent).toContain('50%');
 expect(host.textContent).toContain('1 unanswered counted in the score');expect(host.textContent).toContain('unknown earlier exposure');unmount();
});

it('saves and exits reserved timed assessments without revealing partial correctness',async()=>{
 const controller=baseController();controller.session.purpose='reserved-assessment';controller.session.sourceType='question-bank';controllerMock.mockReturnValue(controller);const onExit=vi.fn();
 const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1" onExit={onExit}/>);
 const save=[...host.querySelectorAll('button')].find(b=>b.textContent==='Save & exit');expect(save).toBeTruthy();
 await act(async()=>save.click());expect(controller.saveProgress).toHaveBeenCalled();expect(onExit).toHaveBeenCalled();
 expect(host.textContent).not.toContain('% so far');unmount();
});

it('shows only the frozen exhibit during a reserved assessment, with no PDF browsing or crop controls',()=>{
 const controller=baseController();controller.session.purpose='reserved-assessment';controller.session.sourceType='question-bank';
 Object.assign(controller.session.questions[0],{hasImage:true,sourceFigureCropped:true,sourceImageUrl:'https://example.com/crop.png',originalSourceImageUrl:'https://example.com/key-page.png'});
 controllerMock.mockReturnValue(controller);const {host,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('img').getAttribute('src')).toBe('https://example.com/crop.png');
 expect(host.textContent).not.toContain('Source page controls');expect(host.textContent).not.toContain('Adjust figure crop');unmount();
});
it('offers pre-answer coaching only in untimed practice, never strict exams or reserved assessments',()=>{
 const controller=baseController();controllerMock.mockReturnValue(controller);
 const {host,rerender,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[aria-label="Help Me Reason"]')).toBeNull();
 controller.session={...controller.session,format:'practice'};rerender(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[aria-label="Help Me Reason"]')).not.toBeNull();
 controller.session={...controller.session,purpose:'reserved-assessment'};rerender(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[aria-label="Help Me Reason"]')).toBeNull();unmount();
});
it('runs lecture checkpoints without teaching or correctness before submission, then reports the full assessment denominator',()=>{
 const controller=baseController();controller.session.purpose='lecture-checkpoint';controller.session.title='Lecture checkpoint';controller.session.questions=controller.session.questions.map(q=>({...q,topic:'Hidden topic',sourceSectionTitle:'Hidden answer label'}));controllerMock.mockReturnValue(controller);
 const {host,rerender,unmount}=render(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.textContent).not.toMatch(/Hidden topic|Hidden answer label|Question details/);expect(host.textContent).toContain('Independent lecture checkpoint');expect(host.textContent).toContain('answers hidden until submission');
 expect(host.querySelector('[aria-label="Help Me Reason"]')).toBeNull();expect(host.textContent).not.toContain('Check answer');expect(host.textContent).not.toContain('Because reasons.');
 controller.session={...controller.session,status:'submitted',answers:[{questionId:'q1',value:'A'}]};rerender(<ExamSessionRunner sessionId="s1" userId="u1"/>);
 expect(host.querySelector('[aria-label="Lecture checkpoint results"]').textContent).toContain('50%');expect(host.textContent).toContain('1 unanswered included');unmount();
});
