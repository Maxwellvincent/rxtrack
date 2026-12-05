import {beforeEach,it,expect,vi} from 'vitest';
const complete=vi.hoisted(()=>vi.fn());
vi.mock('../llmBridge.js',()=>({bridgeComplete:complete,parseBridgeJSON:JSON.parse}));
import {createCurriculumReviewer} from './semanticObjectiveMapping.js';
beforeEach(()=>complete.mockReset());
it('uses Ollama Cloud quality without consuming Codex and enforces a per-batch budget',async()=>{
 complete.mockImplementation(async request=>{request?.onUsage?.({costUsd:0.009});return '{"decision":"unresolved"}';});
 const review=createCurriculumReviewer({budgetUsd:0.025});
 await review('system','prompt');
 await review('system','prompt');
 await expect(review('system','prompt')).rejects.toThrow('processing budget');
 expect(complete).toHaveBeenCalledTimes(2);
 for(const [request] of complete.mock.calls)expect(request).toMatchObject({backend:'ollama-cloud',backendOnly:true,modelTier:'quality'});
});

it('falls from DeepSeek quality to Kimi escalation without touching Codex',async()=>{
 complete.mockRejectedValueOnce(Error('quality capacity reached')).mockResolvedValueOnce('{"decision":"unresolved"}');
 await expect(createCurriculumReviewer()('system','prompt')).resolves.toEqual({decision:'unresolved'});
 expect(complete.mock.calls.map(([request])=>request.modelTier)).toEqual(['quality','escalation']);
 expect(complete.mock.calls.every(([request])=>request.backend==='ollama-cloud' && request.backendOnly)).toBe(true);
});

it('falls through Ollama Cloud, Gemini and an unparseable reply to the Claude CLI, never Codex',async()=>{
 complete
  .mockRejectedValueOnce(Error('Ollama Cloud usage limit reached'))
  .mockResolvedValueOnce(null)
  .mockRejectedValueOnce(Error('bridge 500'))
  .mockResolvedValueOnce('not json at all')
  .mockResolvedValueOnce('{"decision":"unresolved"}');
 await expect(createCurriculumReviewer()('system','prompt')).resolves.toEqual({decision:'unresolved'});
 expect(complete.mock.calls.map(([request])=>request.backend)).toEqual(['ollama-cloud','ollama-cloud','ollama-cloud','gemini-api','claude']);
});

it('names every failed route when all of them fail',async()=>{
 const backends=[];
 const down=async request=>{backends.push(request.backend);throw new Error('down');};
 const error=await createCurriculumReviewer({complete:down})('system','prompt').catch(e=>e);
 expect(backends).toEqual(['ollama-cloud','ollama-cloud','ollama-cloud','gemini-api','claude']);
 expect(error.message).toMatch(/Every mapping route failed.*Gemini: down.*Claude CLI: down/);
});
