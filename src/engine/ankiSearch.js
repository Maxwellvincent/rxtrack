// Anki search for a set of RxTrack objectives.
//
// The Proper Learning refactor tags each Anki note with PL_Obj::<last 4 digits
// of the objective code> and PL_Lec::<module>::<lecture>. The 4-digit suffix
// repeats across courses (0175 exists in six of them), so a search must pair it
// with the lecture tag. The pairs come from the refactor's decision files and
// are stored once in rxt-anki-objective-tags-v1: { objectives: { code: [[obj, lecTag], ...] } }.

const quote = (tag) => (/[\s"()]/.test(tag) ? `"tag:${tag.replace(/"/g, '\\"')}"` : `tag:${tag}`);

/** Objective code for an RxTrack objective row. */
export const objectiveCodeOf = (objective) => String(objective?.objectiveCode || objective?.code || "").trim();

/**
 * Anki browser/filtered-deck search matching the notes for these objectives.
 * Returns { query, matched, missing } where missing are objectives with no
 * tagged Anki notes (not part of the refactor, or no card taught them).
 */
export function ankiSearchFor(objectives = [], map = null) {
  const table = map?.objectives || {};
  const clauses = [];
  const matched = [];
  const missing = [];
  for (const objective of objectives) {
    const pairs = table[objectiveCodeOf(objective)];
    if (!Array.isArray(pairs) || !pairs.length) { missing.push(objective); continue; }
    matched.push(objective);
    for (const [obj, lecTag] of pairs) {
      const clause = `(${quote(`PL_Obj::${obj}`)} ${quote(lecTag)})`;
      if (!clauses.includes(clause)) clauses.push(clause);
    }
  }
  // Superseded duplicates and split parents stay out. Suspended cards stay in:
  // a lecture's cards are suspended until it is studied, and this search is
  // how they are found to unsuspend.
  const query = clauses.length ? `(${clauses.join(" OR ")}) -tag:PL_Superseded::*` : "";
  return { query, matched, missing };
}
