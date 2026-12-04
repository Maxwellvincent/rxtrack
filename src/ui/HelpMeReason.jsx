import {withDeadline} from '../asyncDeadline.js';
import {useEffect,useRef,useState} from 'react';
import {COACH_OPENING,WALKTHROUGH_STEPS,reasoningCoachTurn,walkthroughStep} from '../engine/reasoningCoach.js';

/**
 * Mounted only in untimed practice. Key by question identity to isolate turns.
 * Two ways in: free-form Help Me Reason, or Too Hard (the six-step guided
 * walkthrough, `step` 0-5, hints stronger each step). Both are assisted.
 */
export function HelpMeReason({question,userId,initialState={},onAssist,onState,onBusy,request=reasoningCoachTurn}) {
 const [open,setOpen]=useState(false),[step,setStep]=useState(initialState.step??null),[turns,setTurns]=useState(initialState.turns||[]),[input,setInput]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const busyRef=useRef(false),abort=useRef(null),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;abort.current?.abort();};},[]);
 const walking=step!=null;
 const begin=async(walk=false)=>{
  if(busyRef.current)return;if(walk&&step==null){setStep(0);void Promise.resolve(onState?.({turns,step:0})).catch(()=>{});}busyRef.current=true;setBusy(true);setError('');onBusy?.(true);
  abort.current=new AbortController();
  try{await withDeadline(()=>onAssist?.(),15000,abort.current.signal,'Saving assisted practice');if(mounted.current)setOpen(true);}
  catch(e){if(mounted.current)setError(e.message||'Could not save the assisted-practice marker. Retry before using help.');}
  finally{busyRef.current=false;if(mounted.current)setBusy(false);onBusy?.(false);}
 };
 const advance=()=>{const next=walkthroughStep(step+1);setStep(next);void Promise.resolve(onState?.({turns,step:next})).catch(()=>{});};
 const send=async(action)=>{
  if(busyRef.current || (action==='respond'&&!input.trim()))return;
  // Walkthrough: hints and checks stay on the current step; the last step gets no hint, only a committed answer.
  const atStep=walking?step:null;
  if(walking&&action==='next-step'&&step>=WALKTHROUGH_STEPS.length-1)return;
  busyRef.current=true;setBusy(true);setError('');onBusy?.(true);
  const history=input.trim()?[...turns,{role:'learner',text:input.trim().slice(0,2000)}]:turns;
  abort.current=new AbortController();
  try{
   await withDeadline(()=>onAssist?.(),15000,abort.current.signal,'Saving assisted practice');
   const reply=await request({question,userId,turns:history,action,...(walking?{step:atStep}:{}),signal:abort.current.signal});
   if(!mounted.current)return;
   const next=[...history,{role:'coach',text:[reply.feedback,reply.hint,reply.question].filter(Boolean).join('\n'),readyToTry:reply.readyToTry}].slice(-24);
   await withDeadline(()=>onState?.({turns:next,...(walking?{step:atStep}:{})}),15000,abort.current.signal,'Saving the reasoning conversation');
   if(!mounted.current)return;
   setTurns(next);setInput('');
  }catch(e){if(mounted.current)setError(e.message||'Could not load the next step. Your answer has not been revealed.');}
  finally{busyRef.current=false;if(mounted.current)setBusy(false);onBusy?.(false);}
 };
 return <section className="my-3 rounded-lg border border-accent/30 bg-panel p-3" aria-label="Help Me Reason" onKeyDown={event=>event.stopPropagation()}>
  {!open?<div className="flex flex-wrap gap-4"><button type="button" className="text-sm font-semibold text-accent-text disabled:opacity-50" disabled={busy} onClick={()=>begin(false)}>Help Me Reason</button><button type="button" className="text-sm font-semibold text-accent-text disabled:opacity-50" disabled={busy} onClick={()=>begin(true)}>Too hard? Walk me through it</button></div>:<>
   <div className="flex items-center justify-between gap-2"><strong className="text-sm">{walking?'Guided walkthrough':'Help Me Reason'}</strong><button type="button" className="text-xs underline" disabled={busy} onClick={()=>setOpen(false)}>Back to question</button></div>
   <p className="my-2 text-xs text-text-3">Assisted practice · saved separately from independent readiness. The answer stays hidden until you check it.</p>
   {walking?<ol aria-label="Walkthrough steps" className="mb-2 space-y-0.5 text-sm">{WALKTHROUGH_STEPS.map((label,i)=><li key={label} aria-current={i===step?'step':undefined} className={i===step?'font-semibold text-text-1':'text-text-3'}><span aria-hidden="true" className="inline-block w-4 font-mono">{i<step?'✓':i===step?'▸':'○'}</span> {i+1}. {label}{i===step?' (current step)':''}</li>)}</ol>
   :<p className="text-sm">{COACH_OPENING}</p>}
   {walking&&step>=WALKTHROUGH_STEPS.length-1&&<p className="mt-2 text-sm text-accent-text">Last step: pick the answer your chain points to and check it. The answer was never shown, but this attempt counts as assisted.</p>}
   <div className="mt-2 max-h-72 space-y-3 overflow-auto" aria-live="polite">{turns.map((turn,i)=><p key={i} className="whitespace-pre-line text-sm text-text-2"><strong>{turn.role==='learner'?'You: ':'Coach: '}</strong>{turn.text}</p>)}</div>
   {turns.at(-1)?.readyToTry&&<p className="mt-2 text-sm text-accent-text">Try the original question now. A fresh question later will check independent transfer.</p>}
   <label className="mt-3 block text-sm">Your reasoning<textarea aria-label="Your reasoning for the coach" rows={3} maxLength={2000} className="mt-1 w-full rounded border border-border bg-bg p-2" value={input} disabled={busy} onChange={e=>setInput(e.target.value)} onKeyDown={e=>e.stopPropagation()} placeholder="Which clue are you using, and what connection are you making?" /></label>
   <div className="mt-2 flex flex-wrap gap-3"><button type="button" className="rounded bg-accent px-3 py-2 text-sm text-white disabled:opacity-50" disabled={busy||!input.trim()} onClick={()=>send('respond')}>Check my reasoning</button>{walking?<>
    {step<WALKTHROUGH_STEPS.length-1&&<button type="button" className="text-sm underline disabled:opacity-50" disabled={busy} onClick={()=>send('next-step')}>Hint for this step</button>}
    {step<WALKTHROUGH_STEPS.length-1&&<button type="button" className="text-sm underline disabled:opacity-50" disabled={busy} onClick={advance}>Next step ({step+2}/{WALKTHROUGH_STEPS.length}) →</button>}
   </>:<button type="button" className="text-sm underline disabled:opacity-50" disabled={busy} onClick={()=>send('next-step')}>Show next step</button>}</div>
  </>}
  {busy&&<p role="status" className="mt-2 text-xs">{open?'Checking the next connection…':'Saving assisted practice…'}</p>}
  {error&&<p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
 </section>;
}
