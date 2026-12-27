// Necessary causal facts belong in the stem, never only in the explanation.
export const QUESTION_CLARITY_CONTRACT = `QUESTION CLARITY: The lead-in must name one precise requested finding, structure, mechanism or prediction. Every necessary intervention and its relevant effect must be explicit in the stem. Applying an enzyme does not establish digestion, removal or loss: state the confirmed effect, or describe its source-supported action. Never introduce the decisive event only in the explanation. Distinguish adjacent histological layers and their basement membranes; do not treat nearby names as synonyms without source support. Reject missing causal premises as inconsistent_vignette and uncertain layer/key identity as ambiguous_key. Prefer patient presentations with meaningful symptoms, examination and investigations whenever lecture evidence supports them. Do not invent diseases or decorative ages to simulate clinical reasoning. Experimental scenarios are occasional alternatives, not the default; changing tracer, dye or marker names is not diversity.
SOURCE CLUE SUFFICIENCY: Include the characteristic symptoms, examination findings, imaging descriptions, laboratory patterns, or anatomic relationships explicitly taught in the supplied lecture text, slides, or PowerPoint that distinguish the key from each plausible distractor. Do not omit those distinguishing features to manufacture difficulty. Use only source-supported clues; if the source cannot support a clear distinction, replace or withhold the question. Before approval, solve using only the stem and choices, without the explanation or supplied key. Identify the exact stem clue supporting each necessary inference and the source passage supporting that clue. Reject a key that depends on an unstated finding as non_discriminating_clues. The explanation must reason from the clues actually provided: never attribute additional symptoms or findings to this patient. General teaching facts may be discussed only as general facts, not as observed patient findings. Check that symptoms and developmental milestones are appropriate for the stated age. Repair inconsistent_vignette by removing invented patient claims or adding necessary source-supported distinguishing clues to the stem, then independently review again. Never fix ambiguity by inventing unsupported clues or merely asserting the key is correct.
COMPETING ANSWER CHECK: Evaluate every choice against the exact lead-in and ALL source-supported effects. If the source teaches two listed outcomes of the same intervention, the item has multiple defensible answers even if the explanation discusses only the keyed one. Add a source-supported discriminator or replace the distractor; do not repair by asserting the key.
SCHOOL LANGUAGE: Match the familiar vocabulary, sentence structure and clue density of supplied ExamSoft, IMCQ and homework examples. Keep standard lecture terminology; do not substitute elaborate synonyms to hide a fact or manufacture difficulty. Say "paired cartilages", not "left and right homologs"; say "unpaired cartilages", not "single midline framework elements". Preserve necessary technical terms, but remove redundant controls such as "no cartilage has been fragmented" when they do not affect the inference. Difficulty comes from interpreting evidence and applying relationships, not decoding prose. Reject materially obscure circumlocution as school_style_mismatch. A specimen story that removes a named category and asks which complementary category remains is classification recall. Removing paired cartilages and choosing the unpaired list is first-order, regardless of sentence count, unfamiliar wording or a claimed two-step plan. Keep such items first-order or replace them with a genuinely supported application; never merely rename the categories.`;

export function isPairedCartilageRecall(question) {
  const stem = String(question?.stem || "");
  return /\bcartilages?\b/i.test(stem)
    && /\bpaired\b|left and right homologs/i.test(stem)
    && /\b(?:removed|remov\w+|unpaired)\b/i.test(stem)
    && /\b(?:which|what)\b[^?]*(?:group|cartilages?)[^?]*(?:remain|unpaired)|\b(?:which|what)\b[^?]*unpaired/i.test(stem)
    // Preserve genuine clinical functional consequences for semantic review.
    && !/\b(?:paralysis|weakness|hoarseness|dysphonia|stridor|nerve injury|muscle action)\b/i.test(stem);
}

export function questionClarityIssues(question) {
  const stem = String(question?.stem || "");
  const explanation = String(question?.explanation || "");
  // Narrow screen for the demonstrated failure, not a claim that all enzyme
  // experiments need to describe removal or that every removal is valid.
  const appliedEnzyme = /\benzyme\b.{0,100}\b(?:applied|added|administered)\b|\b(?:applied|added|administered)\b.{0,100}\benzyme\b/i.test(stem);
  const asksLoss = /\b(?:absent|lost|missing|disappear|removed)\b/i.test(stem);
  const explicitEffect = /\b(?:digests?|digesting|digested|degrades?|degrading|degraded|dissolves?|dissolving|dissolved|removes?|removing|removed|destroys?|destroyed|cleaves?|cleaved)\b/i.test(stem.split(/\b(?:which|what)\b/i)[0]);
  const assumesRemoval = /\b(?:removed|digested|degraded|destroyed|dissolved|cleaved)\b/i.test(explanation);
  const issues = appliedEnzyme && asksLoss && assumesRemoval && !explicitEffect ? ["inconsistent_vignette"] : [];
  // Deliberately narrow: only symptoms explicitly attributed to this patient,
  // not general teaching statements about a disease's possible features.
  const symptomPatterns = [
    /\bheadaches?\b/i, /\bnausea\b/i, /\bvomit(?:ing|s)?\b/i,
    /\b(?:difficulty swallowing|dysphagia)\b/i, /\b(?:facial weakness|weakness.{0,25}face)\b/i,
  ];
  const patientClaims = [...explanation.matchAll(/\b(?:the |this )?patient(?:'s|’s)\s+(?:symptoms?|findings?|presentation|history)[^.!?]*/gi)].map(match => match[0]);
  if (patientClaims.some(claim => symptomPatterns.some(pattern => pattern.test(claim) && !pattern.test(stem)))) {
    issues.push("inconsistent_vignette");
  }
  if (/\bnewborn\b/i.test(stem) && /\bdevelopmental delays?\b/i.test(stem)) issues.push("inconsistent_vignette");
  // An additional finding at the same examination cannot contradict an explicit bilateral negative.
  const keyedFinding = String(question?.choices?.[question?.correct] || "");
  const bilateralPreservation = /\b(?:preserved|intact|normal) vibration(?: and (?:joint )?position sense)? bilaterally\b|\bvibration(?: and (?:joint )?position sense)? (?:is |are )?(?:preserved|intact|normal) bilaterally\b/i;
  if (/\badditional (?:(?:motor|sensory|neurologic(?:al)?) )?(?:findings?|deficits?|signs?|symptoms?)\b/i.test(stem) && bilateralPreservation.test(stem) &&
      /\b(?:loss of|absent|reduced|decreased|impaired) vibration\b/i.test(keyedFinding) &&
      !/\b(?:subsequently|later develops|would develop|if the lesion)\b/i.test(stem)) issues.push("inconsistent_vignette");
  // A single abnormal sensory pathway cannot establish the extent of a cord lesion.
  if (/\badditional (?:(?:motor|sensory|neurologic(?:al)?) )?(?:findings?|deficits?|signs?|symptoms?)\b/i.test(stem) && /\b(?:hemicord|hemisection|brown.s[eé]quard)\b/i.test(explanation) &&
      !/\b(?:hemicord|hemisection|brown.s[eé]quard|MRI|weakness|spastic\w*|hyperreflexia|clonus|babinski|paralysis)\b/i.test(stem)) {
    const abnormal = /\b(?:loss of|absent|reduced|decreased|impaired|diminished)\s+(?:the\s+)?(vibration|pain|temperature|proprioception|position sense)\b/i;
    const pathway = text => {
      const match = text.match(abnormal);
      return match && (/pain|temperature/i.test(match[1]) ? "pain" : "position");
    };
    const requested = /\b(?:weakness|spastic\w*|hyperreflexia|clonus|babinski|paralysis)\b/i.test(keyedFinding)
      ? "motor" : pathway(keyedFinding);
    const supplied = new Set(stem.split(/[.;,]/).map(pathway).filter(Boolean));
    if (requested && supplied.size === 1 && !supplied.has(requested)) issues.push("inconsistent_vignette");
  }
  const asksCranialNerve = /which (?:of the following )?(?:cranial )?nerve\b[^?]*\?/i.test(stem.slice(-240));
  const options = Object.values(question?.choices || {}).map(String);
  if (asksCranialNerve && options.length >= 2 && options.every(option => /\b(?:pouch|groove|cleft)\b/i.test(option))) issues.push("invalid_answer_choices");
  return [...new Set(issues)];
}

/** Complete-inventory subtraction does not become application through a specimen story. */
export function isClosedSetInventoryRecall(question = {}) {
 const stem=String(question.stem || "");
 const ask=stem.split(/(?<=[.!?])\s+/).at(-1) || stem;
 return /\b(?:inventory|recovered|recovery)\b/i.test(stem)
  && /\b(?:complete|every|all)\b/i.test(stem)
  && /\b(?:missing|remaining|remain)\b/i.test(ask)
  && /\b(?:layers?|tunics?|components?|structures?)\b/i.test(ask)
  && !/\b(?:function|finding|symptom|consequence|effect|change|deficit|explain\w*|cause\w*|predict\w*|result\w*|impair\w*|contraction)\b/i.test(ask);
}
/** Narrow regressions from live NB31 tests, not a general localization classifier. */
export function isMotorMapLookup(question = {}) {
  const stem = String(question.stem || "");
  return /primary motor cortex/i.test(stem)
    && /electrical stimulation/i.test(stem)
    && /produces movement of (?:the |a |patient.s )*(?:contralateral )?(?:hand|foot|leg|face|arm)\b/i.test(stem)
    && /which (?:of the following )?cortical regions?[^?]*stimulated\?/i.test(stem);
}

export function isNamedMotorRouteLookup(question = {}) {
  const stem = String(question.stem || "");
  const choices = Object.values(question.choices || {}).map(value => String(value).trim());
  return /corticospinal/i.test(stem)
    && /intact[^.!?]*corona radiata/i.test(stem)
    && /(?:before reaching|before entering)[^.!?]*crus cerebri/i.test(stem)
    && /which (?:of the following )?structures?[^?]*(?:damaged|interrupted)\?/i.test(stem)
    && choices.length >= 3
    && choices.every(value => /^(?:internal capsule|cerebral cortex|corona radiata|medullary pyramid|basilar pons|crus cerebri)$/i.test(value));
}

// A patient preamble cannot change a self-contained, named lesion lookup.
export function isNamedLesionRecall(question = {}) {
  const ask = String(question.stem || "").trim().split(/(?<=[.!?])\s+/).at(-1);
  // A writer sometimes supplies the keyed tract in the question itself.
  const named = ask.match(/^(?:which|what) (?:of the following )?(?:pathway|tract|structure|region)s? is (?:most likely )?(?:affected|damaged|injured|involved) if the lesion is (?:located )?in (?:the )?([\w -]+)\?$/i);
  const key = String(question.choices?.[question.correct] || "").trim().toLowerCase();
  if (named && key && named[1].trim().toLowerCase() === key) return true;
  return /^(?:which|what) (?:of the following )?is (?:a |the )?(?:most )?(?:characteristic|classic|typical|hallmark) (?:sign|symptom|finding|manifestation|feature) (?:of|associated with) (?:a |the )?(?:lesion (?:of|in)|damage to) (?:the )?[\w -]+\?$/i.test(ask)
    && !/\b(?:this|patient|if|after|when|during|described|above)\b/i.test(ask);
}

export const isDemonstratedRecall = question => isNamedLesionRecall(question) || isPairedCartilageRecall(question)
  || isClosedSetInventoryRecall(question) || isMotorMapLookup(question) || isNamedMotorRouteLookup(question);
