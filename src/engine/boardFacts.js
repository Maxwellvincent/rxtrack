// Board facts: standard USMLE Step 1 / First Aid-level facts a question may use
// when the lecture slides do not state them. Opt-in per config
// (cfg.allowBoardFacts). Board facts may fill in supporting vignette details,
// intermediate steps and distractor explanations. A board fact may also be
// the tested relationship, but only when the lecture names its topic (for
// example a slide that lists PCT allows "UROD deficiency causes PCT"); a
// topic the lecture never mentions stays rejected. Every board fact is listed
// on the question so the learner can tell it apart from slide content.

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
Prefer lecture facts whenever the lecture supports the point. You may use board facts for supporting vignette details, an intermediate reasoning step, or the explanation of a distractor. The relationship the question tests may itself be a board fact ONLY when the lecture names its topic (the disease, enzyme, drug or molecule appears in the lecture text, e.g. a slide lists PCT, so "uroporphyrinogen decarboxylase deficiency causes PCT" may be tested). Never build a question around a topic the lecture does not mention. List every board fact the question relies on, one short sentence each, in "boardFacts": [] on that question (empty array when the question uses lecture facts only). Never present a board fact as if it came from the lecture.`;
}

export function boardFactReviewPrompt(cfg = {}) {
  if (!cfg.allowBoardFacts) return "";
  return `\n\nBOARD FACT POLICY (overrides the curriculum-grounding rule above, and only for this): ${SCOPE}
A fact absent from the source catalog is NOT unsupported_fact when it is a board fact as defined here AND either (a) it only supports the question (vignette detail, intermediate step, distractor explanation), or (b) it is the tested relationship and the lecture names its topic: the disease, enzyme, drug or molecule appears in a catalog excerpt. For (b), cite in evidenceIds the excerpt that names the topic. Still reject as unsupported_fact: (1) a tested relationship whose topic no catalog excerpt names; (2) any niche, contested, wrong or lecture-contradicting claim; (3) a board fact the item uses but does not list. Every other check is unchanged: correct single best key, blind solve, ambiguity, vignette consistency, discrimination and order level.
In each review, return "boardFacts": [] (compact transport: "bf": []) listing the board facts the item relies on, one short sentence each.`;
}

export function boardFactSolvePrompt(cfg = {}) {
  if (!cfg.allowBoardFacts) return "";
  return `\n\nBOARD FACTS: ${SCOPE} While solving, you may also use board facts as defined here. The deciding relationship may be a board fact only when the supplied lecture evidence names its topic. If the answer depends on a niche or contested claim, do not choose an answer.`;
}
