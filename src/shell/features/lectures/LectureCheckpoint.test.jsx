// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot} from 'react-dom/client';import {it,expect,vi} from 'vitest';import {LectureCheckpoint} from './LectureCheckpoint.jsx';
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
it('prepares the requested 20-question checkpoint and opens its durable session',async()=>{const host=document.createElement('div'),root=createRoot(host),load=vi.fn().mockResolvedValue([]),launch=vi.fn().mockResolvedValue({ok:true,sessionId:'checkpoint-20'}),open=vi.fn();await act(async()=>root.render(<LectureCheckpoint userId="u" blockId="b" lecture={{id:'l'}} config={{objectives:[{id:'o'}]}} launch={launch} loadSessions={load} onOpenSession={open}/>));const picker=host.querySelector('select');await act(async()=>{picker.value='20';picker.dispatchEvent(new Event('change',{bubbles:true}));});await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Prepare independent checkpoint').click());expect(launch.mock.calls[0][0]).toMatchObject({questionCount:20,blockId:'b',lecture:{id:'l'}});expect(open).toHaveBeenCalledWith('checkpoint-20');expect(load).toHaveBeenCalledWith('u','b','l');act(()=>root.unmount());});
it('surfaces an unfinished checkpoint as resume rather than generating another set',async()=>{const host=document.createElement('div'),root=createRoot(host),open=vi.fn(),launch=vi.fn();await act(async()=>root.render(<LectureCheckpoint userId="u" blockId="b" lecture={{id:'l'}} config={{objectives:[{id:'o'}]}} launch={launch} loadSessions={async()=>[{sessionId:'saved',purpose:'lecture-checkpoint',lectureIds:['l'],status:'in_progress'}]} onOpenSession={open}/>));act(()=>host.querySelector('button').click());expect(open).toHaveBeenCalledWith('saved');expect(launch).not.toHaveBeenCalled();act(()=>root.unmount());});
it('resumes the newest pending checkpoint in the current block',async()=>{
 const host=document.createElement('div'),root=createRoot(host),open=vi.fn();
 const load=async()=>[1,2,3].map(n=>({blockId:n===3?'other':'b',lectureIds:['l'],purpose:'lecture-checkpoint',status:'in_progress',createdAt:n,sessionId:String(n)}));
 await act(async()=>root.render(<LectureCheckpoint userId="u" blockId="b" lecture={{id:'l'}} config={{objectives:[{id:'o'}]}} loadSessions={load} onOpenSession={open}/>));
 act(()=>host.querySelector('button').click());
 expect(open).toHaveBeenCalledWith('2');
 act(()=>root.unmount());
});
