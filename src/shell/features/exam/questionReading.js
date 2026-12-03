// Why a question was missed. Several can apply to one miss. Codes follow the
// study diagnostic: U unstudied (a coverage gap, not forgetting), K knowledge,
// C conceptual, M mechanism, T retrieval, R reasoning, D discrimination,
// Q question interpretation, A attention, E endurance/time. Ids are stable:
// stored counts are keyed by them.
export const ERROR_REASONS = [
  ["unstudied", "U · Not studied yet"],
  ["knowledge-gap", "K · Knowledge gap"],
  ["concept-gap", "C · Couldn't connect the concepts"],
  ["mechanism-gap", "M · Mechanism wrong or incomplete"],
  ["retrieval-gap", "T · Knew it, couldn't recall it"],
  ["missed-key-clue", "R · Missed a key clue"],
  ["distractor-confusion", "D · Confused similar answers"],
  ["misread-lead-in", "Q · Misread the lead-in"],
  ["careless", "A · Careless slip"],
  ["overthinking", "Overthought it"],
  ["time-pressure", "E · Time pressure"],
];
export const ERROR_REASON_LABEL = Object.fromEntries(ERROR_REASONS);

/** Saved miss reasons as a list (older checkpoints stored one string). */
export const missReasonList = value => (Array.isArray(value) ? value.filter(Boolean) : value ? [value] : []);

export function extractLeadIn(stem) {
  const text = String(stem || "").trim();
  if (!text) return "";
  // Treat a trailing punctuation run as one terminator. Imported and fallback
  // questions can end in ".?"; slicing before only the final character made the
  // lead-in helper render a bare question mark.
  const match = text.match(/[.?!]+$/);
  const punctuation = match?.[0]?.includes("?") ? "?" : match?.[0]?.slice(-1) || "";
  const body = match ? text.slice(0, -match[0].length).trim() : text;
  const boundary = Math.max(body.lastIndexOf("?"), body.lastIndexOf("."), body.lastIndexOf("!"));
  const lead = body.slice(boundary + 1).trim() || body;
  return `${lead}${punctuation}`;
}

export function classifyLeadIn(stem) {
  const lead = extractLeadIn(stem).toLowerCase();
  if (/diagnos|condition|disorder/.test(lead)) return "diagnosis";
  if (/enzyme|reaction|pathway|conversion|metaboli/.test(lead)) return "enzyme-pathway";
  if (/mechanism|regulat|physiolog|\baction\b/.test(lead)) return "mechanism";
  if (/nerve|arter|vein|ligament|structure|anatomic|cell type|organ/.test(lead)) return "anatomy-structure";
  if (/treat|therapy|drug|management|next step/.test(lead)) return "treatment";
  if (/laborator|serum|finding|alteration|level|pattern/.test(lead)) return "lab-interpretation";
  return "other";
}
