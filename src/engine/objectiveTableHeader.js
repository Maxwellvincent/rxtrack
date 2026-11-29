/**
 * A row of an objectives table's heading ("Lecture Objectives Code
 * Description") is sometimes parsed as an objective, and can borrow the next
 * row's school code. Such a row can never be tested, so it would block the
 * lecture's first pass forever. A heading ends in a run of column words with
 * at least two core column names, or consists only of column words.
 */
const COLUMN_WORDS = new Set(["lecture", "lectures", "learning", "session", "activity", "type", "title", "id", "no", "objective", "objectives", "code", "codes", "description", "descriptions", "number", "outcome", "outcomes"]);
const CORE_WORDS = new Set(["objective", "objectives", "code", "codes", "description", "descriptions", "number", "outcome", "outcomes"]);

export function isObjectiveTableHeader(text) {
  const words = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  if (!words.length) return false;
  let run = 0, core = 0;
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const word = words[i];
    if (!COLUMN_WORDS.has(word) && !/^\d+$/.test(word)) break;
    run += 1;
    if (CORE_WORDS.has(word)) core += 1;
  }
  if (run === words.length) return core >= 1;
  return core >= 2;
}
