import {act} from 'react';import {createRoot} from 'react-dom/client';import {it,expect,vi,beforeEach,afterEach} from 'vitest';import {installDomStorage} from '../stores/testEnv.js';import {HelpMeReason} from './HelpMeReason.jsx';
globalThis.IS_REACT_ACT_ENVIRONMENT=true;let root,host;
beforeEach(()=>{installDomStorage();host=document.createElement('div');document.body.append(host);root=createRoot(host);});afterEach(()=>{act(()=>root.unmount());host.remove();});
const click=async text=>{await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===text).click());};
it('saves assistance before opening and offers a next step without forcing a guess',async()=>{
 const onAssist=vi.fn(async()=>{}),onState=vi.fn(),request=vi.fn(async()=>({feedback:'Start with the crossing level.',hint:'Separate face from body.',question:'Where does the body pathway first cross?'}));
 act(()=>root.render(<HelpMeReason question={{stem:'Which site?'}} onAssist={onAssist} onState={onState} request={request}/>));
 expect(host.querySelector('textarea')).toBeNull();await click('Help Me Reason');expect(onAssist).toHaveBeenCalledTimes(1);expect(request).not.toHaveBeenCalled();
 expect(host.textContent).toContain('Assisted practice');await click('Show next step');expect(request.mock.calls[0][0].action).toBe('next-step');expect(onState).toHaveBeenCalled();expect(host.textContent).toContain('Where does the body pathway first cross?');
});
it('does not display coaching when the assistance marker could not be saved',async()=>{
 act(()=>root.render(<HelpMeReason question={{}} onAssist={async()=>{throw Error('Save unavailable');}}/>));await click('Help Me Reason');expect(host.querySelector('textarea')).toBeNull();expect(host.querySelector('[role="alert"]').textContent).toContain('Save unavailable');
});
it('aborts stale question work on unmount and restores earlier turns on return',async()=>{
 let finish;const request=vi.fn(()=>new Promise(r=>{finish=r;}));
 act(()=>root.render(<HelpMeReason initialState={{turns:[{role:'learner',text:'I know the body crossing.'}]}} question={{}} request={request}/>));await click('Help Me Reason');expect(host.textContent).toContain('I know the body crossing.');
 await click('Show next step');const signal=request.mock.calls[0][0].signal;act(()=>root.unmount());expect(signal.aborted).toBe(true);finish({feedback:'Old response',question:'Why?'});root=createRoot(host);
});
it('does not wait indefinitely for an unsaved assistance marker',async()=>{
 vi.useFakeTimers();
 try{
  act(()=>root.render(<HelpMeReason question={{}} onAssist={()=>new Promise(()=>{})}/>));
  await click('Help Me Reason');await act(async()=>vi.advanceTimersByTimeAsync(15001));
  expect(host.querySelector('[role="alert"]').textContent).toContain('timed out');expect(host.querySelector('textarea')).toBeNull();
 }finally{vi.useRealTimers();}
});
it('Too hard opens the six-step walkthrough: hints stay on the current step, steps advance locally, the last step asks for a committed answer',async()=>{
 const onAssist=vi.fn(async()=>{}),onState=vi.fn(async()=>{}),request=vi.fn(async()=>({feedback:'Good start.',hint:'Think about which pathway crosses where.',question:'Which finding localizes the lesion?'}));
 act(()=>root.render(<HelpMeReason question={{stem:'Which site?'}} onAssist={onAssist} onState={onState} request={request}/>));
 await click('Too hard? Walk me through it');
 expect(onAssist).toHaveBeenCalledTimes(1);
 expect(host.textContent).toContain('Guided walkthrough');
 expect(host.querySelector('[aria-current="step"]').textContent).toContain('1. What is the question asking?');
 await click('Hint for this step');
 expect(request).toHaveBeenLastCalledWith(expect.objectContaining({action:'next-step',step:0}));
 expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({step:0}));
 await click('Next step (2/6) →');
 expect(request).toHaveBeenCalledTimes(1);
 expect(host.querySelector('[aria-current="step"]').textContent).toContain('2. Which findings are clinically significant?');
 expect(host.textContent).toContain('✓ 1. What is the question asking?');
 for(const n of [3,4,5,6])await click(`Next step (${n}/6) →`);
 expect(host.querySelector('[aria-current="step"]').textContent).toContain('6. What is the most likely answer?');
 expect(host.textContent).toContain('Last step: pick the answer');
 expect([...host.querySelectorAll('button')].some(b=>b.textContent==='Hint for this step')).toBe(false);
 expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({step:5}));
});
it('resumes a walkthrough at its saved step',async()=>{
 act(()=>root.render(<HelpMeReason initialState={{step:3,turns:[]}} question={{}} onAssist={async()=>{}}/>));
 await click('Too hard? Walk me through it');
 expect(host.querySelector('[aria-current="step"]').textContent).toContain('4. What mechanism could explain the presentation?');
});
