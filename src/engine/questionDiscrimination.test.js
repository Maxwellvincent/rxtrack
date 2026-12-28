import {describe,expect,it} from 'vitest';
import {discriminationIssue,verifiedDiscrimination} from './questionDiscrimination.js';
const q={stem:'The response persists after the upstream input is blocked. Which mechanism applies?',choices:{A:'Local response',B:'Upstream response'},correct:'A'};
const claim={closestAlternative:'B',stemClue:'persists after the upstream input is blocked',whyAlternativeFails:'The preserved response cannot require the blocked input.',keyUniquelySupported:true,alternativeAlsoCorrect:false};
it('requires an actual non-key alternative and a clue in the final stem',()=>{
 expect(verifiedDiscrimination(claim,q)).toEqual(claim);
 for(const patch of [{closestAlternative:'A'},{closestAlternative:'F'},{stemClue:'An invented finding not in the stem'},{alternativeAlsoCorrect:true},{keyUniquelySupported:false},{whyAlternativeFails:''}])expect(verifiedDiscrimination({...claim,...patch},q)).toBeNull();
});
it('withholds missing or contradictory discrimination on the strict launch path',()=>{
 expect(discriminationIssue({approved:true},q,{requireDiscriminationAudit:true})).toBe('unverified_discriminator');
 expect(discriminationIssue({approved:true,discrimination:{...claim,alternativeAlsoCorrect:true}},q)).toBe('ambiguous_choices');
 expect(discriminationIssue({approved:true,discrimination:claim},q,{requireDiscriminationAudit:true})).toBeNull();
});
it('rejects source silence as a reason an alternative is false',()=>{
 for(const whyAlternativeFails of ['The lecture does not support ventral position as the discriminator.', 'Ventral positioning is not supported by the lecture.']) {
  expect(verifiedDiscrimination({...claim,whyAlternativeFails},q)).toBeNull();
  expect(discriminationIssue({approved:true,discrimination:{...claim,whyAlternativeFails}},q,{requireDiscriminationAudit:true})).toBe('unverified_discriminator');
 }
 expect(verifiedDiscrimination(claim,q)).not.toBeNull();
});
it('rejects an explanation attached to a substituted alternative rather than the actual choice',()=>{
 expect(verifiedDiscrimination({...claim,alternativeText:'A different connection'},q)).toBeNull();
 expect(verifiedDiscrimination({...claim,alternativeText:q.choices.B},q).alternativeText).toBe(q.choices.B);
});

import { discriminationSetField } from "./questionDiscrimination.js";
describe("discriminationSetField", () => {
  const choices = { A: "CBT", B: "SSRI", C: "Benzodiazepine", D: "Propranolol", E: "Haloperidol" };
  it("keeps a 3+ letter set that includes the key", () => {
    expect(discriminationSetField({ choices, correct: "B", discriminationSet: ["a", "B", "C", "D"] })).toEqual({ discriminationSet: ["A", "B", "C", "D"] });
  });
  it("drops pairs, unknown letters and sets without the key", () => {
    expect(discriminationSetField({ choices, correct: "B", discriminationSet: ["B", "C"] })).toEqual({});
    expect(discriminationSetField({ choices, correct: "B", discriminationSet: ["B", "C", "Z"] })).toEqual({});
    expect(discriminationSetField({ choices, correct: "B", discriminationSet: ["A", "C", "D"] })).toEqual({});
  });
});

describe("stem clues joined with an ellipsis", () => {
  const question = { stem: "She believes her internal organs are rotting as a punishment for a minor lie. She hears a voice telling her she is a worthless sinner. Which specifier applies?", choices: { C: "With mood-incongruent psychotic features", D: "With mood-congruent psychotic features" }, correct: "D" };
  const claim = (stemClue) => ({ closestAlternative: "C", stemClue, whyAlternativeFails: "Guilt and punishment themes match a depressive mood, so they are congruent.", keyUniquelySupported: true, alternativeAlsoCorrect: false });
  it("accepts exact stem fragments joined by an ellipsis, in stem order", () => {
    expect(verifiedDiscrimination(claim("organs are rotting as a punishment... a voice telling her she is a worthless sinner"), question)).toBeTruthy();
    expect(verifiedDiscrimination(claim("organs are rotting as a punishment … worthless sinner"), question)).toBeTruthy();
  });
  it("still rejects a fragment that is not in the stem, a too-short fragment, or fragments out of order", () => {
    expect(verifiedDiscrimination(claim("organs are rotting as a punishment... she hears commands to harm others"), question)).toBeNull();
    expect(verifiedDiscrimination(claim("organs are rotting as a punishment... lie"), question)).toBeNull();
    expect(verifiedDiscrimination(claim("a voice telling her she is a worthless sinner... organs are rotting as a punishment"), question)).toBeNull();
  });
});

it('requires a territory clue when both answer routes share the taught entry point',()=>{
 const cfg={lectureText:'The dorsal spinocerebellar pathway enters via the inferior cerebellar peduncle. Fibers enter inferior cerebellar peduncle as cuneocerebellar pathway.'};
 const item={stem:'A lesion interrupts the right inferior cerebellar peduncle. Which proprioceptive input is interrupted?', choices:{A:'Dorsal spinocerebellar tract',B:'Cuneocerebellar tract'}};
 expect(discriminationIssue({approved:true},item,cfg)).toBe('ambiguous_choices');
 expect(discriminationIssue({approved:true},{...item,stem:'Only the lower limb is affected. '+item.stem},cfg)).toBeNull();
});
