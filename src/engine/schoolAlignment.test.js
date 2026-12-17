import { describe,it,expect } from 'vitest';
import { alignSchoolQuestions,retrieveLectureEvidence,schoolEvidencePrompt,completeLectureEvidence,isObjectiveIndexText } from './schoolAlignment.js';
import { selectStyleExemplars,buildMcqPrompt,buildSchoolTemplatePlan } from './mcq.js';
import { numberedAuditEvidence } from './auditEvidence.js';
const objective={id:'o1',code:'SOM.MK.ER.PHYS.1076',text:'Granulosa aromatase converts androgen substrate into estrogen'};
const question={id:'q1',stem:'Which ovarian cells convert androgens?',choices:{A:'Granulosa cells',B:'Theca cells'},correct:'A',schoolObjectiveCode:objective.code,sourceFile:'ExamSoftPractice.pdf'};
describe('objective index slides',()=>{
  const index='Lecture Objectives\nSOM.MK.I.BPM2.4.NB.4.BEHS.0142 Differentiate dementias\nSOM.MK.II.BPM2.4.NB.2.BEHS.0173 Describe neuropathology\nSOM.MK.IV.BPM2.4.NB.4.BEHS.0143 Describe management';
  const slide='Frontotemporal dementia\n- Early disinhibition and apathy\n- Management: behavioral interventions and medications for behavioral symptoms (e.g., SSRIs)\n   SOM.MK.I.BPM2.4.NB.4.BEHS.0142; SOM.MK.II.BPM2.4.NB.2.BEHS.0173; SOM.MK.IV.BPM2.4.NB.4.BEHS.0143';
  it('keeps a teaching slide whose footer only tags three codes',()=>{
    expect(isObjectiveIndexText(index)).toBe(true);
    expect(isObjectiveIndexText('SOM.A.0001\nSOM.A.0002\nSOM.A.0003')).toBe(true);
    expect(isObjectiveIndexText(slide)).toBe(false);
    // A long extracted page of several slides, each tagged with its code, is teaching text.
    const taggedSlides=Array.from({length:6},(_,i)=>`SOM.1a.BPM2.3.DM.2.BCHM.MB.240${i}\nSlide ${i}: lead inhibits ALA dehydratase and ferrochelatase, so ALA and protoporphyrin accumulate; ${'teaching detail '.repeat(25)}`).join('\n');
    expect(isObjectiveIndexText(taggedSlides)).toBe(false);
    const text=[index,slide,'Alzheimer disease: donepezil and memantine for cognition'].join('\f');
    expect(completeLectureEvidence(text)).toContain('(e.g., SSRIs)');
    expect(retrieveLectureEvidence(text,[{id:'o',text:'Describe management of frontotemporal dementia'}],[],7000)).toContain('(e.g., SSRIs)');
  });
});

describe('school evidence alignment',()=>{
 it('preserves source-code evidence separately from candidate word matches',()=>{
   const [linked]=alignSchoolQuestions([question],[objective]);
   expect(linked.links[0]).toMatchObject({basis:'school-code',targetId:'o1',evidence:[objective.code]});
   expect(alignSchoolQuestions([{...question,schoolObjectiveCode:null,stem:objective.text}],[objective])[0].links[0].basis).toBe('candidate-overlap');
 });

it('keeps factual excerpts contiguous across removed objective pages',()=>{
  const first='Electrical coupling permits direct ion flow between adjacent cells. '.repeat(5);
  const index='SOM.MK.001 Describe synapses. SOM.MK.002 Describe receptors. SOM.MK.003 Describe transport.';
  const second='Metabotropic receptors activate G proteins to alter downstream signaling. '.repeat(5);
  const source=[first,index,second].join('\f');
  const retrieved=retrieveLectureEvidence(source,[],[],2500);
  const catalog=numberedAuditEvidence({lectureText:source},retrieved);
  expect(catalog).toContain('Electrical coupling');
  expect(catalog).toContain('Metabotropic receptors');
  const entries=JSON.parse(catalog.split('SOURCE EVIDENCE CATALOG:\n')[1].split('\nEND SOURCE EVIDENCE CATALOG')[0]);
  const normalize=x=>x.toLowerCase().replace(/\s+/g,' ').trim();
  expect(entries.every(entry=>normalize(source).includes(normalize(entry.text)))).toBe(true);
});

it('keeps multiple pinned contexts independently usable by the reviewer',()=>{
  const first='Calcium influx triggers vesicle fusion at the presynaptic terminal.';
  const second='Blocking degradation prolongs the transmitter effect at its receptor.';
  const source=[first,'Unrelated introductory material. '.repeat(100),second].join('\f');
  const retrieved=retrieveLectureEvidence(source,[],[{sourceQuotes:[first,second]}],2500);
  const catalog=numberedAuditEvidence({lectureText:source},retrieved);
  expect(catalog).toContain(first);
  expect(catalog).toContain(second);
});
 it('does not claim alignment without evidence or accept an unverified key',()=>{
   expect(alignSchoolQuestions([question],[{id:'x',text:'cardiac preload'}])[0].links).toEqual([]);
   expect(alignSchoolQuestions([{...question,answerKeyVerified:false}],[objective])).toEqual([]);
   expect(schoolEvidencePrompt([],[],[])).toContain('No supported link');
 });
 it('prefers relevant source examples and retrieves evidence after the initial 4000 characters',()=>{
   const irrelevant={...question,id:'other',schoolObjectiveCode:'SOM.OTHER.1',stem:'Unrelated question'};
   expect(selectStyleExemplars([irrelevant,question],1,'medium',{objectives:[objective]})).toEqual([question]);
   const text='Introduction. '.repeat(500)+objective.text;
   expect(retrieveLectureEvidence(text,[objective],[],1000)).toContain('Granulosa');
   expect(buildMcqPrompt({lectureText:text,objectives:[objective],examples:[question]})).toContain('school-code');
 });
});

it("keeps repeated objective slides from displacing the explanatory lecture evidence", () => {
  const index = "Lecture objectives\nSOM.MK.001 Describe CSF.\nSOM.MK.002 Describe hydrocephalus.\nSOM.MK.003 Describe communicating hydrocephalus.";
  const source = [...Array(10).fill(index), "Communicating hydrocephalus can arise from impaired absorption of CSF through arachnoid villi. A tracer injected into a lateral ventricle appears in lumbar CSF."].join("\f");
  const evidence = retrieveLectureEvidence(source, [{ objective: "Describe communicating hydrocephalus" }]);
  expect(evidence).toContain("impaired absorption");
  expect(evidence).not.toContain("SOM.MK.001");
});

it("preserves explanatory text when the extraction has no page separators", () => {
  const index = "SOM.MK.001 Describe CSF. SOM.MK.002 Describe hydrocephalus. SOM.MK.003 Describe ICP. ";
  const source = index.repeat(15) + "Communicating hydrocephalus arises from impaired absorption of CSF through the arachnoid villi. ".repeat(15);
  expect(retrieveLectureEvidence(source, [{ objective: "Describe communicating hydrocephalus" }])).toContain("impaired absorption");
});

 it('pins verified draft evidence but never promotes fabricated draft quotes to source',()=>{
   const quote='Gap junctions permit direct ion flow between adjacent cells.';
   const source=quote+' '+('Aromatase androgen estrogen. '.repeat(500));
   const result=retrieveLectureEvidence(source,[objective],[{term:'aromatase',content:'estrogen',sourceQuotes:[quote,'Fabricated lecture evidence about dopamine']}],1600);
   expect(result).toContain(quote);
   expect(result).not.toContain('Fabricated lecture evidence about dopamine');
   expect(result.length).toBeLessThanOrEqual(1600);
 });

it('prioritizes selected trigeminal objectives over unrelated glossopharyngeal atoms', () => {
  const trigeminal = 'Trigeminal nerve sensory divisions: the maxillary division exits through the foramen rotundum. The mandibular division supplies muscles of mastication.';
  const glossopharyngeal = 'Glossopharyngeal nerve pharynx stylopharyngeus parotid carotid sinus posterior tongue taste sensory motor ganglion. '.repeat(8);
  const source = Array(8).fill(glossopharyngeal).concat(trigeminal).join('\f');
  const evidence = retrieveLectureEvidence(source, [{text:'Describe the trigeminal nerve divisions and muscles of mastication'}], [{term:'Glossopharyngeal nerve',content:glossopharyngeal}], 1000);
  expect(evidence).toContain('foramen rotundum');
  expect(evidence).not.toContain('stylopharyngeus');
});
it('reserves excerpts across different selected objective targets', () => {
  const source = ['Trigeminal maxillary division passes through foramen rotundum.', 'The vagus internal laryngeal branch conveys sensation above the vocal folds.'].join('\f');
  const evidence = retrieveLectureEvidence(source, [{text:'Trigeminal maxillary division'}, {text:'Vagus internal laryngeal sensation'}], [], 2500);
  expect(evidence).toContain('foramen rotundum');
  expect(evidence).toContain('above the vocal folds');
});

it('retrieves detailed objective-coded and clinical-function slides instead of overview summaries alone', () => {
 const intro='Facial nerve overview: two parasympathetic nuclei. '.repeat(12);
 const detail='SOM.COURSE.0169 Facial parasympathetic branches supply glands. Lesion causes loss of lacrimal gland secretion and nasal secretion.';
 const source=[intro,detail].join('\f');
 const actual=retrieveLectureEvidence(source,[{id:'SOM.COURSE.0169',objective:'Describe facial parasympathetic nuclei'}],[{retrievalRole:'school-case',content:'A patient has loss of lacrimal secretion and dry nasal glands.'}],1900);
 expect(actual).toContain('Lesion causes loss of lacrimal gland secretion');
 expect(source).toContain(actual.match(/SOM.COURSE[^\n]+/)[0]);
});

it('reserves source support for distractor claims separately from the keyed topic', () => {
 const source = [
  'Trigeminal ophthalmic sensory divisions and their anatomy. '.repeat(18),
  'The facial nerve exits through the stylomastoid foramen before entering the parotid gland.',
 ].join('\f');
 const result = retrieveLectureEvidence(source, [{ objective: 'Describe trigeminal ophthalmic sensory divisions' }], [
  { retrievalRole: 'review-claim', term: 'Facial nerve', content: 'Facial nerve stylomastoid foramen parotid gland' },
 ], 1900);
 expect(result).toContain('stylomastoid foramen');
 expect(result).toContain('ophthalmic sensory');
});

it('uses exact saved objective links as retrieval candidates without treating them as school annotations',()=>{
 const objective={id:'target',code:'SOM.TEST.0542',objective:'Describe neurulation'};
 const question={stem:'A fetal defect is observed. Which developmental process is impaired?',choices:{A:'Primary process',B:'Secondary process'},correct:'A',objectiveIds:['target']};
 const result=alignSchoolQuestions([question],[objective],[]);
 expect(result[0].links[0]).toMatchObject({targetId:'target',basis:'candidate-stored-link',score:50});
 expect(alignSchoolQuestions([question],[{...objective,id:'other',code:'SOM.TEST.9999'}],[])[0].links).toEqual([]);
});

it('prioritizes exact school annotations over stored retrieval candidates while keeping both source types',()=>{
 const objective={id:'short',code:'SOM.TEST.0542',objective:'Describe neurulation'};
 const homework={id:'hw',sourceFile:'Week 8 Practice Questions.pdf',objectiveIds:['short'],stem:'Which structure is induced by the embryonic signal?',choices:{A:'One structure',B:'Another structure'},correct:'A'};
 const imcq={...homework,id:'imcq',sourceFile:'IMCQ.pdf',objectiveIds:[],schoolObjectiveCode:objective.code};
 const [plan]=buildSchoolTemplatePlan({objectives:[objective],examples:[homework,imcq]});
 expect(plan.example.sourceKind).toBe('imcq');
 expect(plan.supportingExamples.map(q=>q.sourceKind)).toContain('homework');
 expect(plan.supportingExamples[0].candidateObjectiveLinks[0].basis).toBe('candidate-stored-link');
});

 it('preserves complete pathway pages without repeated objective inventories',()=>{
  const index='SOM.NB.1 First objective SOM.NB.2 Second objective SOM.NB.3 Third objective';
  const route='Specific input route through relay A. '+ 'Continuation of the pathway table. '.repeat(40)+'Distinct output route through relay B.';
  const text=[index,route,'Clinical distinction across the neighboring source page.'].join('\f');
  const complete=completeLectureEvidence(text);
  expect(complete).toContain(route);expect(complete).not.toContain(index);
  const catalog=numberedAuditEvidence({lectureText:text},complete);
  expect(catalog).toContain('Distinct output route through relay B.');
  expect(completeLectureEvidence(text,100)).toBeNull();
  expect(completeLectureEvidence(route)).toBeNull();
 });
it('does not turn generic phrasing into a cerebellar concept-matched template',()=>{
 const objective={id:'c',objective:'Describe the signs and symptoms associated with cerebellar lesions sites.'};
 const unrelated={id:'serotonin',sourceKind:'examsoft',stem:'A patient receives a drug that inhibits serotonin uptake. Which nucleus is most likely associated with synthesis?',choices:{A:'Raphe nuclei',B:'Locus ceruleus'},correct:'A'};
 expect(buildSchoolTemplatePlan({objectives:[objective],examples:[unrelated]})[0].templateId).toBeNull();
});
it('does not link an objective just because its words appear in a distractor',()=>{
 const o={id:'c',objective:'Explain cerebellar lesions motor coordination deficits'};
 const q={stem:'Which process causes a lumbosacral neural tube defect?',choices:{A:'Posterior neuropore failure',B:'Cerebellar lesions motor coordination deficits'},correct:'A'};
 expect(alignSchoolQuestions([q],[o])[0].links).toEqual([]);
});
it('retains a substantive phrase match rather than banning all common modifiers',()=>{
 const objective={id:'c',objective:'Describe the signs and symptoms associated with cerebellar lesions sites.'};const example={id:'real',sourceKind:'homework',stem:'Cerebellar lesions produce which coordination finding?',choices:{A:'Dysmetria',B:'Loss of primary sensation'},correct:'A'};
 expect(buildSchoolTemplatePlan({objectives:[objective],examples:[example]})[0].example.sourceQuestionId).toBe('real');
});

it('sends a whole 50,000-character lecture rather than keyword snippets, and still caps runaway documents',()=>{
 const pages=Array.from({length:40},(_,index)=>`Slide ${index+1}: `+'Mood episode criteria, duration thresholds and drug side effects. '.repeat(19));
 const text=pages.join('\f');
 expect(text.length).toBeGreaterThan(48000);
 const complete=completeLectureEvidence(text);
 expect(complete).toContain('Slide 1:');
 expect(complete).toContain('Slide 40:');
 expect(completeLectureEvidence(Array.from({length:80},()=> 'x'.repeat(1000)).join('\f'))).toBeNull();
});
