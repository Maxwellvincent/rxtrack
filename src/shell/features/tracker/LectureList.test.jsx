import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installDomStorage } from "../../../stores/testEnv.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Task 12, Part B2 — focusLectureId addition. This repo has no existing
// LectureList render test, so this file mocks its data hooks (useToday,
// useLectures, useLectureQuestionStats) to keep it a scoped render test over
// the new prop, not a re-test of lectureRows.js's scoring (covered by
// tracker.test.js already).
const BLOCK = "b1";

function makeLecture(id, title) {
  return { id, blockId: BLOCK, lectureTitle: title, lectureType: "LEC", lectureNumber: 1 };
}

const useTodayMock = vi.fn();
const deleteLecturesFullyMock = vi.fn();
const setConfirmationMock = vi.fn();
vi.mock("../today/useToday.js", () => ({
  useToday: (...args) => useTodayMock(...args),
}));

vi.mock("../../hooks/useLectures.js", () => ({
  useLectures: () => ({ data: [], mutate: vi.fn() }),
}));

vi.mock("../../hooks/useLectureQuestionStats.js", () => ({
  useLectureQuestionStats: () => ({ data: {} }),
}));

vi.mock("../../logic/deleteLecture.js", async (importOriginal) => ({
  ...(await importOriginal()),
  deleteLecturesFully: (...args) => deleteLecturesFullyMock(...args),
}));

vi.mock("../../logic/lectureStatus.js", async (importOriginal) => ({
  ...(await importOriginal()),
  setLectureConfirmation: (...args) => setConfirmationMock(...args),
}));

const { __setQuestionBankJobsForTests } = await import("../../reserve/cloudQuestionBank.js");
const { LectureList } = await import("./LectureList.jsx");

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

function baseTodayReturn() {
  return {
    context: {
      blockId: BLOCK,
      lectures: [makeLecture("lec-1", "Lecture One"), makeLecture("lec-2", "Lecture Two")],
      objectives: [],
      completion: {},
      reviewedLectures: {},
      lecturePerformance: {},
      weakConcepts: {},
    },
    logActivity: vi.fn(),
    logPreRead: vi.fn(),
    objectivesForTask: () => [],
  };
}

beforeEach(() => {
  installDomStorage();
  useTodayMock.mockReset();
  deleteLecturesFullyMock.mockReset();
  useTodayMock.mockReturnValue(baseTodayReturn());
});

describe("LectureList focusLectureId (Task 12, Part B2)", () => {
  it("with no focusLectureId, renders normally and highlights nothing", () => {
    const { host, unmount } = render(
      <LectureList blockId={BLOCK} userId="u1" onStudyLecture={vi.fn()} onStartObjectiveQuiz={vi.fn()} onBack={vi.fn()} />
    );

    expect(host.textContent).toMatch(/Lecture One/);
    expect(host.textContent).toMatch(/Lecture Two/);
    expect(host.querySelector(".bg-accent\\/10")).toBeFalsy();

    unmount();
  });

  it("with focusLectureId set, applies a highlight class to that lecture's row on mount", () => {
    const { host, unmount } = render(
      <LectureList
        blockId={BLOCK}
        userId="u1"
        onStudyLecture={vi.fn()}
        onStartObjectiveQuiz={vi.fn()}
        onBack={vi.fn()}
        focusLectureId="lec-2"
      />
    );

    const highlighted = host.querySelector(".bg-accent\\/10");
    expect(highlighted).toBeTruthy();
    expect(highlighted.textContent).toMatch(/Lecture Two/);

    unmount();
  });

  it("calls scrollIntoView on the focused row's element when present", () => {
    const scrollIntoViewSpy = vi.fn();
    const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView;
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy;

    const { unmount } = render(
      <LectureList
        blockId={BLOCK}
        userId="u1"
        onStudyLecture={vi.fn()}
        onStartObjectiveQuiz={vi.fn()}
        onBack={vi.fn()}
        focusLectureId="lec-1"
      />
    );

    expect(scrollIntoViewSpy).toHaveBeenCalled();

    unmount();
    window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  });

  it("does not throw when scrollIntoView is unavailable on the element (jsdom-like env)", () => {
    const { unmount } = render(
      <LectureList
        blockId={BLOCK}
        userId="u1"
        onStudyLecture={vi.fn()}
        onStartObjectiveQuiz={vi.fn()}
        onBack={vi.fn()}
        focusLectureId="lec-1"
      />
    );

    unmount();
  });

  it("review fix #4: scrollIntoView fires once per focusLectureId, not on every unrelated row recomputation (e.g. typing in search)", () => {
    const scrollIntoViewSpy = vi.fn();
    const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView;
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy;

    const { host, unmount } = render(
      <LectureList
        blockId={BLOCK}
        userId="u1"
        onStudyLecture={vi.fn()}
        onStartObjectiveQuiz={vi.fn()}
        onBack={vi.fn()}
        focusLectureId="lec-1"
      />
    );

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);

    // Typing in search recomputes `rows` (a dependency of the scroll
    // effect) without focusLectureId itself changing — this must not
    // re-trigger the scroll.
    const searchInput = host.querySelector('input[aria-label="Search lectures"]');
    act(() => {
      searchInput.value = "One";
      searchInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);

    unmount();
    window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  });

  it("focusLectureId absent is fully additive: no highlight class, no crash", () => {
    const { host, unmount } = render(
      <LectureList blockId={BLOCK} userId="u1" onStudyLecture={vi.fn()} onStartObjectiveQuiz={vi.fn()} onBack={vi.fn()} focusLectureId={null} />
    );

    expect(host.querySelector(".bg-accent\\/10")).toBeFalsy();
    unmount();
  });

  it("restores the selected lecture status filter after leaving and reopening the list", () => {
    const props = { blockId: BLOCK, userId: "u1", onStudyLecture: vi.fn(), onStartObjectiveQuiz: vi.fn() };
    const first = render(<LectureList {...props} />);
    act(() => Array.from(first.host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
    const select = first.host.querySelector('select[aria-label="Status filter"]');
    act(() => { select.value = "all"; select.dispatchEvent(new window.Event("change", { bubbles: true })); });
    expect(select.value).toBe("all");
    first.unmount();

    const reopened = render(<LectureList {...props} />);
    expect(reopened.host.querySelector('select[aria-label="Status filter"]').value).toBe("all");
    reopened.unmount();
  });

  it("lists the library in number order until another sort is picked", () => {
    const today = baseTodayReturn();
    today.context.lectures = [[3, "DLA"], [1, "DLA"], [2, "LEC"], [2, "DLA"], [1, "LEC"]].map(([n, type]) => ({ ...makeLecture(`${type}${n}`, `Topic ${n}`), lectureNumber: n, lectureType: type }));
    useTodayMock.mockReturnValue(today);
    // Saved by an earlier version, where priority was the default and not a choice.
    localStorage.setItem(`rxt-lecture-list-prefs:${BLOCK}`, JSON.stringify({ filter: "all", sort: "urgency" }));
    const props = { blockId: BLOCK, userId: "u1", onStudyLecture: vi.fn(), onStartObjectiveQuiz: vi.fn() };
    const open = () => {
      const view = render(<LectureList {...props} />);
      act(() => Array.from(view.host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
      return { ...view, select: view.host.querySelector('select[aria-label="Sort lectures"]') };
    };
    const first = open();
    expect(first.select.value).toBe("lecture");
    expect(first.host.textContent.match(/(?:LEC|DLA) \d/g)).toEqual(["LEC 1", "LEC 2", "DLA 1", "DLA 2", "DLA 3"]);
    act(() => { first.select.value = "urgency"; first.select.dispatchEvent(new window.Event("change", { bubbles: true })); });
    first.unmount();
    const again = open();
    expect(again.select.value).toBe("urgency");
    again.unmount();
  });

  it("restores the selected school-week filter after leaving and reopening the list", () => {
    const props = { blockId: BLOCK, userId: "u1", onStudyLecture: vi.fn(), onStartObjectiveQuiz: vi.fn() };
    const first = render(<LectureList {...props} />);
    act(() => Array.from(first.host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
    const select = first.host.querySelector('select[aria-label="School week filter"]');
    const unscheduled = Array.from(select.options).find((option) => /^Unscheduled/.test(option.textContent));
    act(() => { select.value = unscheduled.value; select.dispatchEvent(new window.Event("change", { bubbles: true })); });
    first.unmount();

    const reopened = render(<LectureList {...props} />);
    expect(reopened.host.querySelector('select[aria-label="School week filter"]').value).toBe(unscheduled.value);
    reopened.unmount();
  });

  it("keeps future-dated lectures out of the focus queue until their date", () => {
    useTodayMock.mockReturnValue({
      ...baseTodayReturn(),
      context: {
        ...baseTodayReturn().context,
        now: new Date("2026-10-02T10:00:00"),
        lectures: [
          makeLecture("lec-1", "Lecture One"),
          makeLecture("lec-2", "Lecture Two"),
          { ...makeLecture("lec-20", "Lecture Twenty"), lectureDate: "2026-10-20" },
        ],
      },
    });
    const { host, unmount } = render(
      <LectureList blockId={BLOCK} userId="u1" onStudyLecture={vi.fn()} onStartObjectiveQuiz={vi.fn()} onBack={vi.fn()} />
    );
    expect(host.textContent).not.toContain("Lecture Twenty");
    expect(host.textContent).toContain("2 next lectures to consider");
    unmount();
  });

  it("restores the Library tab after opening a lecture and reopening the list", () => {
    const props = { blockId: BLOCK, userId: "u1", onStudyLecture: vi.fn(), onStartObjectiveQuiz: vi.fn() };
    const first = render(<LectureList {...props} />);
    act(() => Array.from(first.host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
    expect(first.host.querySelector('[aria-label="Lecture library grouped by week"]')).toBeTruthy();
    first.unmount();

    const reopened = render(<LectureList {...props} />);
    expect(reopened.host.querySelector('[aria-label="Lecture library grouped by week"]')).toBeTruthy();
    expect(Array.from(reopened.host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).getAttribute("aria-selected")).toBe("true");
    reopened.unmount();
  });

  it("marks earlier-term lectures and lets them be confirmed or restored", async () => {
    setConfirmationMock.mockImplementation(async (_user, ids) => ({ saved: ids, failed: [] }));
    const today = baseTodayReturn();
    Object.assign(today.context.lectures[0], { contentSource: "prior-term", contentSourceLabel: "Jun 2026 term", confirmation: "unconfirmed" });
    today.context.removedLectures = [{ ...makeLecture("lec-3", "Dropped Lecture"), contentSource: "prior-term", confirmation: "removed" }];
    useTodayMock.mockReturnValue(today);
    const { host, unmount } = render(<LectureList userId="u1" />);
    const button = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(text));
    act(() => button("Library").click());
    expect(host.textContent).toContain("Jun 2026 term · unconfirmed");
    expect(host.textContent).toContain("Not taught this term (1)");

    await act(async () => button("Restore").click());
    expect(setConfirmationMock).toHaveBeenLastCalledWith("u1", ["lec-3"], "unconfirmed");

    act(() => button("⋯").click());
    await act(async () => button("Confirm for this term").click());
    expect(setConfirmationMock).toHaveBeenLastCalledWith("u1", ["lec-1"], "confirmed");
    expect(host.textContent).toContain("1 lecture confirmed for this term");
    unmount();
  });

  it("lets the learner select the current library view and review the exact delete set before confirmation", () => {
    const { host, unmount } = render(
      <LectureList blockId={BLOCK} userId="u1" onStudyLecture={vi.fn()} onStartObjectiveQuiz={vi.fn()} onBack={vi.fn()} />
    );
    act(() => Array.from(host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
    const selectAll = host.querySelector('input[aria-label="Select all 2 lectures in this view"]');
    act(() => selectAll.click());
    expect(host.textContent).toMatch(/2 selected/);
    act(() => Array.from(host.querySelectorAll("button")).find((button) => /Delete selected/.test(button.textContent)).click());
    expect(host.querySelector('[role="dialog"]').textContent).toMatch(/Delete 2 selected lectures/);
    expect(host.querySelector('[role="dialog"]').textContent).toMatch(/Lecture One/);
    expect(host.querySelector('[role="dialog"]').textContent).toMatch(/Lecture Two/);
    expect(deleteLecturesFullyMock).not.toHaveBeenCalled();
    unmount();
  });

  it("shows each lecture's question bank count without opening it", () => {
    __setQuestionBankJobsForTests("u1", [["lec-1", { status: "running", target: 60 }]]);
    const { host, unmount } = render(
      <LectureList blockId={BLOCK} userId="u1" onStudyLecture={vi.fn()} onStartObjectiveQuiz={vi.fn()} onBack={vi.fn()} />
    );
    act(() => Array.from(host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
    expect(host.textContent.match(/Bank: 0\/60 ready · building in the cloud/g)).toHaveLength(1);
    act(() => __setQuestionBankJobsForTests("u1", [["lec-1", { status: "ready", target: 60 }], ["lec-2", { status: "queued", target: 40 }]]));
    expect(host.textContent).toMatch(/Bank: 0\/40 ready · building/);
    act(() => __setQuestionBankJobsForTests("u1", []));
    unmount();
  });

  it("runs bulk deletion only after confirmation and reports the deleted count", async () => {
    deleteLecturesFullyMock.mockImplementation(async ({ lectures, onProgress }) => {
      onProgress(lectures.length);
      return { deletedIds: lectures.map((lecture) => lecture.id), failures: [], objectivesSaved: true };
    });
    const { host, unmount } = render(
      <LectureList blockId={BLOCK} userId="u1" onStudyLecture={vi.fn()} onStartObjectiveQuiz={vi.fn()} onBack={vi.fn()} />
    );
    act(() => Array.from(host.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent.startsWith("Library")).click());
    act(() => host.querySelector('input[aria-label="Select all 2 lectures in this view"]').click());
    act(() => Array.from(host.querySelectorAll("button")).find((button) => /Delete selected/.test(button.textContent)).click());
    const confirm = Array.from(host.querySelectorAll('[role="dialog"] button')).find((button) => /Confirm delete 2/.test(button.textContent));
    await act(async () => { confirm.click(); await Promise.resolve(); });
    expect(deleteLecturesFullyMock).toHaveBeenCalledTimes(1);
    expect(deleteLecturesFullyMock.mock.calls[0][0].lectures.map((lecture) => lecture.id)).toEqual(["lec-1", "lec-2"]);
    expect(host.textContent).toMatch(/Deleted 2 selected lectures/);
    unmount();
  });
});
