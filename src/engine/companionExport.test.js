import { describe, expect, it } from "vitest";
import { vaultPaths, lectureLabel } from "./companionExport.js";
import { lectureReflections } from "./lectureMastery.js";
import { buildCompanionExport } from "../shell/features/lectures/CompanionExport.jsx";

const units = [{ id: "u1", title: "Narcolepsy", start: 13, end: 18, objectiveIds: ["o1"] }, { id: "u2", title: "OSA", start: 19, end: 24, objectiveIds: ["o2"] }];
const objectives = [{ id: "o1", code: "SOM.0175", objective: "Describe narcolepsy" }, { id: "o2", code: "SOM.0176", objective: "Describe OSA" }];
const progress = { u1: { coverage: "covered", reconstruction: { score: 0.8, explanation: "Orexin neurons are lost.\nCataplexy keeps consciousness.", result: { correct: ["orexin loss"], missing: [{ point: "low CSF hypocretin", slide: 17 }], incorrect: [], incomplete: [] } } } };
const now = Date.UTC(2026, 11, 3, 20);

describe("Obsidian / TaskNotes export", () => {
  it("mirrors the Objective Map folder and naming", () => {
    expect(lectureLabel({}, "NB 62 Sleep-Wake Disorders")).toBe("Lec 62");
    expect(lectureLabel({ lectureType: "DLA", lectureNumber: 18 }, "x")).toBe("DLA 18");
    expect(vaultPaths({ termName: "Term 2", blockName: "NB 3", lecture: {}, title: "NB 62 Sleep-Wake Disorders" })).toMatchObject({
      notePath: "Knowledge Bank/(C) Objective Maps/Term 2/NB 3/(C) NB 3 Lec 62 — Companion.md", mapName: "(C) NB 3 Lec 62 — Objective Map" });
  });

  it("replays miss-reason labels for this lecture's questions", () => {
    const evidence = { evidenceJournal: [{ questionKey: "q1", objectiveIds: ["o1"] }, { questionKey: "q9", objectiveIds: ["other"] }],
      reflectionJournal: [{ questionKey: "q1", reason: "knowledge-gap", at: 1 }, { questionKey: "q1", reason: "missed-key-clue", at: 2 }, { questionKey: "q1", reason: null, previousReason: "knowledge-gap", at: 3 }, { questionKey: "q9", reason: "careless", at: 4 }] };
    expect(lectureReflections(evidence, objectives)).toEqual({ events: [{ questionKey: "q1", reason: "missed-key-clue", at: 2 }], counts: { "missed-key-clue": 1 } });
  });

  it("writes the lecture note with frontmatter and every section, plus one linked task per gap", () => {
    const evidence = { evidenceJournal: [{ questionKey: "q1", objectiveIds: ["o2"] }], reflectionJournal: [{ questionKey: "q1", reason: "missed-key-clue", at: 1 }] };
    const out = buildCompanionExport({ title: "NB 62 Sleep-Wake Disorders", lecture: { id: "L62" }, termName: "Term 2", blockName: "NB 3", units, progress, objectives,
      planRows: [{ id: "o1", attempts: 3, correct: 3, ready: true }], evidence, misconceptions: [{ key: "m", selected: "Central apnea", keyed: ["Airway collapse"], count: 2, objectiveIds: ["o2"], resolved: false }], intervals: [5, 15], studyMs: 25 * 60000, now });
    const note = out.note;
    expect(note.startsWith("---\ntype: lecture-companion\nlecture: \"NB 62 Sleep-Wake Disorders\"")).toBe(true);
    expect(note).toContain('  - "[[(C) NB 3 Lec 62 — Objective Map]]"');
    for (const h of ["## Progress", "## Units", "## Verified unit summaries", "## Knowledge gaps", "## Misconceptions", "## Reasoning errors", "## Objective coverage", "## Review tasks"]) expect(note).toContain(h);
    expect(note).toContain("> Orexin neurons are lost.\n> Cataplexy keeps consciousness.");
    expect(note).toContain("- [T] missed fact: low CSF hypocretin (slide 17)");
    expect(note).toContain('- ⚠ open · picked "Central apnea" on 2 questions');
    expect(note).toContain("- R · Missed a key clue: 1");
    expect(note).toContain("| 0175 · Describe narcolepsy | ✓ | ✓ | ✓ | ○ | ○ |");
    expect(out.tasks).toHaveLength(2);
    const task = out.tasks.find(t => t.body.includes("errorCode: T"));
    expect(task.path.startsWith("System/TaskNotes/Tasks/(C) Lec 62 — missed fact — low CSF hypocretin")).toBe(true);
    expect(task.body).toMatch(/^---\nstatus: open\npriority: normal\nscheduled: 2026-12-03\n/);
    expect(task.body).toContain('  - "[[(C) NB 3 Lec 62 — Companion]]"');
    expect(task.body).toContain("unit **Narcolepsy** (slides 13–18) · slide 17");
    expect(note).toContain(`- [[${task.name}]]`);
    expect(out.files.map(f => f.path)[0]).toBe(out.paths.notePath);
  });
});
