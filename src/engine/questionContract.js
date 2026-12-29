import {ANSWER_ROUTE_CONTRACT} from './questionAnswerRoute.js';
/** Shared generated-question contract; source originals retain their own keys/layout. */
export const QUESTION_CONTRACT_VERSION='2026-11-08-necessary-observation';
export const QUESTION_REVIEW_POLICY='2026-11-08-independent-case-necessity';
export const QUESTION_CHOICE_CONTRACT='ANSWER CHOICES: Follow the assigned school example’s complete option count and table layout when supported by plausible, distinct same-category alternatives. Use consecutive option letters from A, including F and beyond when needed. Without an assigned example, prefer five choices. The JSON examples show five letters only to illustrate the shape; they are not an option-count rule, so add F, G, H or remove E to match the assigned template. When the matching school item enumerates combinations (for example ipsilateral/contralateral × touch/vibration versus pain/temperature × face/body), write a complete, non-overlapping combination grid as the choices so laterality, modality and region must each be reasoned out; never collapse such a grid to five loosely related options. Never invent weak distractors, truncate a valid source pattern, or reject an otherwise sound question solely to meet an aggregate option-count quota. TERMINOLOGY: Name the keyed answer, and the distractors it is compared with, using the term the lecture uses most often for that concept, not a synonym or secondary label the lecture mentions only once (for example, when the lecture mostly says "GABA-containing" VLPO neurons and lists galanin once, write "GABAergic VLPO neurons", not "galanin-containing VLPO neurons"). Difficulty should come from the reasoning, never from unfamiliar wording of a known fact. During repair preserve the original complete choice count and layout unless the reported defect requires changing them; independently review every changed question.';
export const GENERATED_QUESTION_CONTRACT=`GENERATED QUESTION CONTRACT ${QUESTION_CONTRACT_VERSION}: Lecture evidence establishes facts; one assigned primary objective establishes scope. Test the actual shortest supported reasoning route. Second-order requires interpreting clues and applying one relationship; third-order requires two connected relationships after clue interpretation. Preserve useful school task structure without decorative patient stories or unsupported complexity. Every admitted advanced question needs current source, objective, discriminator and key-hidden solve checks. Repaired questions receive the same checks; never silently rekey or downgrade a shortfall. ${QUESTION_CHOICE_CONTRACT} ${ANSWER_ROUTE_CONTRACT}`;

/** Same basic admission screen for reviewed drafts, repairs and saved reserves. No cosmetic option ceiling. */
export function questionAdmissionIssues(question={}) {
 // Firestore maps have no insertion-order guarantee. Validate the actual
 // letters without moving a value to another key or mutating the question.
 const choices=question.choices || {},entries=Object.entries(choices).sort(([a],[b])=>a.localeCompare(b)),issues=[];
 if(!String(question.stem || '').trim())issues.push('missing_stem');
 if(entries.length<2 || !Object.hasOwn(choices,question.correct))issues.push('invalid_key_or_choices');
 if(entries.some(([letter,value],index)=>letter!==String.fromCharCode(65+index) || value==null || (typeof value==='string' && !value.trim())))issues.push('incomplete_choices');
 const values=entries.map(([,value])=>String(JSON.stringify(value)).toLowerCase().replace(/\s+/g,' ').trim());
 if(new Set(values).size!==values.length)issues.push('duplicate_choices');
 if((question.objectiveIds || []).length>1)issues.push('multiple_primary_objectives');
 return issues;
}
