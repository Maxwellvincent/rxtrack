import { describe, it, expect } from "vitest";
import { numberedAuditEvidence, resolveAuditEvidence } from "./auditEvidence.js";
import { verifyReasoningReview } from "./questionOrder.js";

describe("numbered source evidence", () => {
  const source = "A taught causal relationship connects the upstream and downstream processes.";
  const prompt = numberedAuditEvidence({ lectureText: source }, `[Lecture excerpt 1]\n${source}`);
  it("resolves citations to actual source text without model transcription", () => {
    const result = resolveAuditEvidence({ reviews: [{ reasoning: { evidenceIds: ["E1"] } }] }, prompt);
    expect(result.reviews[0].reasoning.sourceQuotes).toEqual([source]);
  });
  it("rejects unknown IDs even when accompanied by a valid ID or forged quote", () => {
    expect(resolveAuditEvidence({ reviews: [{ reasoning: { evidenceIds: ["E1", "E99"], sourceQuotes: [source] } }] }, prompt).reviews[0].reasoning.sourceQuotes).toEqual([]);
  });
  it("excludes fabricated retrieval text and objective-only statements", () => {
    expect(numberedAuditEvidence({ lectureText: source, objectives: [{ text: source }] }, `[Lecture excerpt 1]\n${source}`)).toContain("[]");
    expect(numberedAuditEvidence({ lectureText: source }, "Invented medical mechanism absent from source.")).toContain("[]");
  });
  it("deduplicates citations and preserves legacy review compatibility", () => {
    expect(resolveAuditEvidence({ reviews: [{ reasoning: { evidenceIds: ["E1", "E1"] } }] }, prompt).reviews[0].reasoning.sourceQuotes).toHaveLength(1);
    const legacy = { reviews: [{ reasoning: { sourceQuotes: [source] } }] };
    expect(resolveAuditEvidence(legacy, prompt)).toEqual(legacy);
  });
  it("still requires connected reasoning after resolving valid evidence", () => {
    const reasoning = { evidenceIds: ["E1"], orderLevel: "second-order", steps: ["Interpret the changed upstream process", "Apply the taught relationship to predict the downstream result"], allStepsRequired: true, connectedChain: true, singleEndpoint: true, choiceShortcut: false };
    const review = resolveAuditEvidence({ reviews: [{ approved: true, reasoning }] }, prompt).reviews[0];
    expect(verifyReasoningReview(review, {}, { lectureText: source })).toBeTruthy();
    expect(verifyReasoningReview({ ...review, reasoning: { ...review.reasoning, choiceShortcut: true } }, {}, { lectureText: source })).toBeNull();
  });
});

it('labels an extracted fact separately from an actual lecture span',()=>{
 const lecture='The original lecture describes a specific supported anatomical relationship.';
 const prompt=numberedAuditEvidence({lectureText:lecture,atoms:[{term:'Derived label',content:'A derived claim not present in the original lecture.'}]},`[Lecture excerpt 1]\n${lecture}`);
 expect(prompt).toContain('"origin":"lecture"');expect(prompt).toContain('"origin":"extracted-fact"');
});

it('catalogs an explicitly trusted keyed school question as factual evidence',()=>{
 const example={factualAuthority:true,sourceKind:'examsoft',stem:'A lesion causes loss of function X.',choices:{A:'Structure Y',B:'Structure Z'},correct:'A',explanation:'Structure Y carries function X.'};
 const prompt=numberedAuditEvidence({examples:[example]},'');
 expect(prompt).toContain('"origin":"trusted-school-question"');
 expect(prompt).toContain('Correct answer: Structure Y');
});

it('bounds dense lecture facts and school evidence while prioritizing the assigned objective',()=>{
 const objectives=[{id:'target-objective',code:'SOM.NSCI.0043',text:'Explain the ocular reflex pathway'}];
 const atoms=Array.from({length:100},(_,index)=>({term:`Fact ${index}`,content:'x'.repeat(5000),objectiveIds:[index===99?'target-objective':'other']}));
 const examples=Array.from({length:30},(_,index)=>({factualAuthority:true,sourceKind:'homework',stem:`School question ${index} `+'y'.repeat(4000),choices:{A:`Answer ${index}`,B:'Alternative'},correct:'A',explanation:'z'.repeat(4000),objectiveIds:[index===29?'target-objective':'other']}));
 const prompt=numberedAuditEvidence({lectureText:'A short lecture fact establishes the ocular reflex pathway.',objectives,atoms,examples},'[Lecture excerpt 1]\nA short lecture fact establishes the ocular reflex pathway.');
 expect(prompt.length).toBeLessThan(70_000);
 expect(prompt).toContain('Fact 99');
 expect(prompt).toContain('School question 29');
 expect(prompt).toContain('"origin":"trusted-school-question"');
});

it("gives separate citation IDs to connected rules in the same lecture paragraph", () => {
  const rules = [
    "In this system a decrease in upstream activity removes tonic inhibition of the intermediate relay.",
    "Increasing intermediate relay activity then increases downstream signaling to the output stage."
  ];
  const lectureText = rules.join(" ");
  const catalog = numberedAuditEvidence({ lectureText, objectives: [{ _targetOrder: "third-order" }] }, lectureText);
  const result = resolveAuditEvidence({ reviews: [{ reasoning: { evidenceIds: ["E1", "E2"] } }] }, catalog);
  expect(result.reviews[0].reasoning.sourceQuotes).toEqual(rules);
});
