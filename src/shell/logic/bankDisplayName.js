// The name a learner gave a school question bank. Renaming a bank stores
// `displayName` on its one entry in rxt-question-bank-meta, keyed by bank id
// and matched by filename (or an earlier filename kept in `aliases`). Every
// screen that shows a bank or a question from it — the Exam tab in any block,
// CBSE Prep, the BSCE map, quiz headers — resolves the name here so a rename
// shows everywhere at once. Sessions keep the filename they were launched
// from, so past sessions also pick up a later rename.
import { cleanLectureTitle } from "../../lectureTitle.js";

/** The meta entry for a bank filename, matching current or earlier filenames. */
export function bankMetaEntry(meta, filename) {
  if (!filename || !meta) return null;
  const entries = Object.values(meta);
  return entries.find((entry) => entry?.filename === filename)
    || entries.find((entry) => Array.isArray(entry?.aliases) && entry.aliases.includes(filename))
    || null;
}

/** The learner's name for a bank, or its cleaned filename when never renamed. */
export function bankDisplayName(meta, filename) {
  const name = String(bankMetaEntry(meta, filename)?.displayName || "").trim();
  return name || cleanLectureTitle(filename);
}
