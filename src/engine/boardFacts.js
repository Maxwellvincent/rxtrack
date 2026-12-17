// Board facts: standard USMLE Step 1 / First Aid-level facts a question may use
// when the lecture slides do not state them. Opt-in per config
// (cfg.allowBoardFacts). The tested relationship must still come from the
// lecture; board facts only fill in supporting vignette details, intermediate
// steps and distractor explanations. Every board fact is listed on the
// question so the learner can tell it apart from slide content.

export const BOARD_FACT_LIMIT = 5;
const BOARD_FACT_LENGTH = 200;

/** Clean a model-supplied board-fact list: short unique strings, at most 5. */
export function normalizeBoardFacts(...lists) {
  const out = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, BOARD_FACT_LENGTH);
      if (text.length < 8) continue;
      const key = text.toLowerCase();
      if (!out.has(key)) out.set(key, text);
      if (out.size >= BOARD_FACT_LIMIT) return [...out.values()];
    }
  }
  return [...out.values()];
}

const SCOPE = `"Board fact" means a standard, uncontested USMLE Step 1 fact at First Aid level: classic enzyme deficiencies, inheritance patterns, classic presentations, well-known drug mechanisms and classic lab patterns. It does NOT include niche, contested, research-level, recent-guideline, numeric-threshold or textbook-edition-specific claims, and never a claim that contradicts the lecture.`;

export function boardFactWriterPrompt(cfg = {}) {
  if (!cfg.allowBoardFacts) return "";
  return `\n\nBOARD FACTS (allowed, labelled): ${SCOPE}
Prefer lecture facts whenever the lecture supports the point. The relationship the question tests must come from the lecture or its objectives. You may use board facts only for supporting vignette details, an intermediate reasoning step, or the explanation of a distractor. List every board fact the question relies on, one short sentence each, in "boardFacts": [] on that question (empty array when the question uses lecture facts only). Never present a board fact as if it came from the lecture.`;
}

export function boardFactReviewPrompt(cfg = {}) {
  if (!cfg.allowBoardFacts) return "";
  return `\n\nBOARD FACT POLICY (overrides the curriculum-grounding rule above, and only for this): ${SCOPE}
A fact absent from the source catalog is NOT unsupported_fact when it is a board fact as defined here AND it only supports the question (vignette detail, intermediate step, distractor explanation). Still reject as unsupported_fact: (1) a relationship the question primarily tests that the lecture does not support; (2) any niche, contested, wrong or lecture-contradicting claim; (3) a board fact the item uses but does not list. The tested relationship still needs lecture evidenceIds exactly as before. Every other check is unchanged: correct single best key, blind solve, ambiguity, vignette consistency, discrimination and order level.
In each review, return "boardFacts": [] (compact transport: "bf": []) listing the board facts the item relies on, one short sentence each.`;
}

export function boardFactSolvePrompt(cfg = {}) {
  if (!cfg.allowBoardFacts) return "";
  return `\n\nBOARD FACTS: ${SCOPE} While solving, you may also use board facts as defined here for supporting steps, but the deciding relationship must come from the supplied lecture evidence. If the answer depends on a niche or contested claim, do not choose an answer.`;
}
