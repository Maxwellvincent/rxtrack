import { unitCoverage, unitMastery, retentionStatus, COVERAGE } from "./lectureCompanion.js";
import { objectiveMatrix, MATRIX_COLUMNS, unitDashboardRows } from "./lectureMastery.js";
import { objectiveCodeOf } from "./ankiSearch.js";

/**
 * Lecture Companion phase 3: Obsidian + TaskNotes export. One "(C)" note per
 * lecture beside its Objective Map in the Medical Journey vault, and one
 * TaskNotes task per unresolved gap, each linking back to the lecture note
 * and unit. Vault rule: Claude/app files are prefixed "(C)"; Louis's own notes
 * are never written.
 */

const yamlStr = v => JSON.stringify(String(v ?? ""));
const fileSafe = v => String(v || "").replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim();
const day = ms => new Date(ms).toISOString().slice(0, 10);

export function lectureLabel(lecture = {}, title = "") {
  const num = lecture.lectureNumber ?? String(title).match(/(?:lec(?:ture)?|dla)\s*-?\s*(\d{1,3})/i)?.[1] ?? String(title).match(/\b(\d{2,3})\b/)?.[1];
  const type = /dla/i.test(lecture.lectureType || title) ? "DLA" : "Lec";
  return num != null ? `${type} ${num}` : fileSafe(title).slice(0, 40);
}

/** Vault paths, mirroring "Knowledge Bank/(C) Objective Maps/<Term>/<Module>/(C) <Module> Lec n — Objective Map.md". */
export function vaultPaths({ termName, blockName, lecture, title }) {
  const label = lectureLabel(lecture, title);
  const folder = ["Knowledge Bank/(C) Objective Maps", fileSafe(termName) || "Unfiled", fileSafe(blockName) || "Unfiled"].join("/");
  const name = `(C) ${fileSafe(blockName)} ${label} — Companion`.replace(/\s+/g, " ");
  return { label, noteName: name, notePath: `${folder}/${name}.md`, mapName: `(C) ${fileSafe(blockName)} ${label} — Objective Map`, taskFolder: "System/TaskNotes/Tasks" };
}

const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

export function gapTasks(targets = [], { paths, units = [], lectureId, title, now = Date.now() }) {
  return targets.slice(0, 25).map(t => {
    const unit = units.find(u => u.id === t.unitId);
    const short = fileSafe(t.text).slice(0, 60);
    const name = `(C) ${paths.label} — ${t.kind} — ${short}`.slice(0, 120).trim();
    const next = t.code === "T" ? "Close the slides and rebuild the unit from memory, then pass its recall check"
      : t.code === "M" ? "Rebuild the causal chain step by step, then quiz the unit"
      : t.code === "D" ? "Retest weaknesses in the Companion (fresh discrimination questions)"
      : "Re-read the slide, then answer fresh questions on it";
    const body = [
      "---", "status: open", `priority: ${t.priority === "high" ? "high" : "normal"}`, `scheduled: ${day(now)}`, "contexts:", "  - Study",
      "projects:", `  - ${yamlStr(`[[${paths.noteName}]]`)}`, `dateCreated: ${new Date(now).toISOString()}`, "tags:", "  - task", "  - rxtrack",
      `  - rxtrack/${t.code}`, `id: ${yamlStr(`rxt-${lectureId}-${hash(t.id + t.text)}`)}`, `rxtrackLecture: ${yamlStr(title)}`, ...(unit ? [`rxtrackUnit: ${yamlStr(unit.title)}`] : []), `errorCode: ${t.code}`, "---",
      `# ${t.kind[0].toUpperCase()}${t.kind.slice(1)}: ${fileSafe(t.text).slice(0, 80)}`, "",
      `- Gap: ${t.text}`, `- Lecture: [[${paths.noteName}]]${unit ? ` · unit **${unit.title}** (slides ${unit.start}–${unit.end})` : ""}${t.slide ? ` · slide ${t.slide}` : ""}`,
      `- Error code: ${t.code} · priority ${t.priority}`, `- Next: ${next}`, "",
    ].join("\n");
    return { path: `${paths.taskFolder}/${fileSafe(name)}.md`, name, body };
  });
}

export function lectureMarkdown({ title, lecture, paths, termName, blockName, units = [], progress = {}, objectives = [], planRows = [], evidence = {}, targets = [], misconceptions = [], reflections = { counts: {} }, reasonLabels = {}, intervals, studyMs = 0, tasks = [], now = Date.now() }) {
  const covered = units.filter(u => unitCoverage(progress, u.id) === "covered");
  const ready = planRows.filter(r => r.ready && objectives.some(o => o.id === r.id)).length;
  const matrix = objectiveMatrix(objectives, units, progress, planRows, evidence);
  const rows = unitDashboardRows(units, progress, planRows, now);
  const open = misconceptions.filter(m => !m.resolved);
  const mark = b => (b ? "✓" : "○");
  const lines = [
    "---", "type: lecture-companion", `lecture: ${yamlStr(title)}`, `module: ${yamlStr(blockName)}`, `term: ${yamlStr(termName)}`, `rxtrackLectureId: ${yamlStr(lecture?.id)}`,
    `unitsCovered: ${covered.length}`, `unitsTotal: ${units.length}`, `objectivesReady: ${ready}`, `objectivesTotal: ${objectives.length}`,
    `openGaps: ${targets.length}`, `openMisconceptions: ${open.length}`, `studyMinutes: ${Math.round(studyMs / 60000)}`, `updated: ${day(now)}`,
    "related:", `  - ${yamlStr(`[[${paths.mapName}]]`)}`, "tags:", "  - rxtrack", "  - lecture-companion", "---",
    `# ${title} — Companion`, "", `> Exported from RxTrack ${day(now)}. Coverage = studied the slides; mastery = shown on independent questions; retention = passed recall checks.`, "",
    "## Progress", `- Coverage: ${covered.length}/${units.length} units covered`, `- Mastery: ${ready}/${objectives.length} objectives shown on questions`,
    `- Open gaps: ${targets.length} · recurring wrong associations: ${open.length}`, `- Study time: ${Math.round(studyMs / 60000)} min`, "",
    "## Units", "| Unit | Slides | Coverage | Mastery | Retention | Next |", "|---|---|---|---|---|---|",
    ...rows.map(r => `| ${r.unit.title} | ${r.unit.start}–${r.unit.end} | ${COVERAGE[r.coverage]} | ${unitMastery(r.unit, planRows).mark} ${r.mastery.label} | ${retentionStatus(r.recall, intervals).mark} ${retentionStatus(r.recall, intervals).label} | ${r.next.label} |`), "",
    "## Verified unit summaries", "",
  ];
  const verified = units.filter(u => (progress?.[u.id]?.reconstruction?.score ?? 0) >= 0.7);
  if (!verified.length) lines.push("_None yet: a summary appears here once a rebuild scores 70% or more against the slides._", "");
  for (const u of verified) {
    const rec = progress[u.id].reconstruction;
    lines.push(`### ${u.title} (slides ${u.start}–${u.end})`, "", `> [!success]- My rebuild · ${Math.round(rec.score * 100)}% checked against the slides`, ...String(rec.explanation || "").split("\n").map(l => `> ${l}`), "",
      ...(rec.result?.correct || []).map(p => `- ✓ ${typeof p === "string" ? p : p.point || ""}`), "");
  }
  lines.push("## Knowledge gaps", ...(targets.length ? targets.map(t => `- [${t.code}] ${t.kind}: ${t.text}${t.slide ? ` (slide ${t.slide})` : ""}`) : ["- ✓ none open"]), "",
    "## Misconceptions", ...(misconceptions.length ? misconceptions.map(m => `- ${m.resolved ? "✓ resolved" : "⚠ open"} · picked "${m.selected}" on ${m.count} questions${m.keyed.length ? `; answer was "${m.keyed.join('" / "')}"` : ""}`) : ["- none recorded"]), "",
    "## Reasoning errors", ...(Object.keys(reflections.counts || {}).length ? Object.entries(reflections.counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${reasonLabels[k] || k}: ${n}`) : ["- no miss reasons recorded yet"]), "",
    "## Objective coverage", `| Objective | ${MATRIX_COLUMNS.map(c => c.label).join(" | ")} |`, `|---|${MATRIX_COLUMNS.map(() => "---").join("|")}|`,
    ...matrix.map(m => `| ${(objectiveCodeOf(m.objective).slice(-4) ? `${objectiveCodeOf(m.objective).slice(-4)} · ` : "") + String(m.objective.objective || m.objective.text || m.objective.id).replace(/\|/g, "/")} | ${MATRIX_COLUMNS.map(c => mark(m.cells[c.key])).join(" | ")} |`), "",
    "## Review tasks", ...(tasks.length ? tasks.map(t => `- [[${t.name}]]`) : ["- none"]), "");
  return lines.join("\n");
}
