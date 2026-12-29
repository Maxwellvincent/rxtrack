// Pull this account's own jobs from Firebase. No inbound port or bridge
// credential is exposed to the cloud. Run only on the owner's signed-in Mac.
const {createRequire} = require('node:module');
const fromFunctions = createRequire(require.resolve('../functions/package.json'));
const admin = fromFunctions('firebase-admin');
const bank = require('../functions/questionBank.js');
const {FieldValue} = fromFunctions('firebase-admin/firestore');
const {execFileSync} = require('node:child_process');

const fs = require('node:fs');
const path = require('node:path');
const cache = path.join(require('node:os').homedir(),'Library','Caches','rxtrack-reserves');
const pause = path.join(cache,'resume-at');
function cooldown(minutes) {
  fs.mkdirSync(cache,{recursive:true,mode:0o700});
  fs.writeFileSync(pause,String(Date.now()+minutes*60000),{mode:0o600});
}
function codexOnly(onLimit=()=>{}) {
  const route = {
    name:'codex', provider:'codex', model:'codex',
    async complete({system,prompt,maxTokens,signal}) {
      const response = await fetch('http://127.0.0.1:4319/complete', {
        method:'POST', headers:{'content-type':'application/json'}, redirect:'error',
        signal: AbortSignal.any([AbortSignal.timeout(150000), ...signal ? [signal] : []]),
        body:JSON.stringify({backend:'codex',backendOnly:true,backgroundReserve:true,json:true,purpose:'lecture-questions',
          system,prompt,maxTokens})
      });
      const reply = await response.json();
      if (!response.ok || reply.backend !== 'codex' || !reply.text?.trim()) {
        const limited = /usage limit|quota|429|rate limit|budget paused/i.test(reply.error?.message || reply.error);
        if (limited) onLimit();
        throw new Error(limited ? 'Codex usage limit reached' : 'Codex bridge unavailable');
      }
      return {text:reply.text,inputTokens:0,outputTokens:0};
    }
  };
  return {writer:[route],reviewer:[route]};
}
async function main() {
  if(process.argv.length===2 && fs.existsSync(pause) && Number(fs.readFileSync(pause,'utf8'))>Date.now()) return;
  if(process.argv.length===2){
    const reply=await fetch('http://127.0.0.1:4319/reserve-capacity',{signal:AbortSignal.timeout(16000),redirect:'error'});
    if(!reply.ok)throw Error('Budget guard unavailable');
    const {allowed,retryAt,remaining}=await reply.json();
    if(!allowed || !(remaining>=4)){
      cooldown(retryAt>Date.now()?Math.min(300,Math.ceil((retryAt-Date.now())/60000)):15);
      console.log(new Date().toISOString(),'Background reserve paused by usage guard');
      return;
    }
  }
  const projectId = 'rxtrack-med';
  const env = JSON.parse(execFileSync('gcloud',['functions','describe','processQuestionBankJob',
    '--region','us-east1','--project',projectId,'--format=json'],{encoding:'utf8'})).serviceConfig.environmentVariables;
  const uid=env.QUESTION_BANK_CODEX_UID;
  if (!uid || uid !== env.QUESTION_BANK_BACKFILL_UID || uid.includes('/') ||
      (env.ALLOWED_UIDS && !env.ALLOWED_UIDS.split(',').map(s=>s.trim()).includes(uid))) throw Error('No matching account configured');
  admin.initializeApp({projectId,storageBucket:JSON.parse(env.FIREBASE_CONFIG).storageBucket});
  const db=admin.firestore(), bucket=admin.storage().bucket(), providers=codexOnly(()=>cooldown(30));
  const jobs=db.collection('users/'+uid+'/questionBankJobs');
  const logger={info:(message,{queued,unlinked,missingText,candidates})=>{
    if(queued!=null) console.log(message,{queued,unlinked,missingText,candidates});
  },warn:()=>{},error:()=>console.warn('Reserve job error')};
  if(process.argv.includes('--discover')){
    await bank.discoverReserves({db,bucket,uid,logger,now:Date.now(),codex:true,limit:Infinity,
      jobs:(await jobs.get()).docs,assertAllowed:req=>{if(req.auth.uid!==uid)throw Error('Account mismatch')}});
    return;
  }
  if(process.argv.includes('--status')){
    const rows=(await jobs.get()).docs.map(d=>d.data());
    const statuses={};
    for(const row of rows) statuses[row.status]=(statuses[row.status]||0)+1;
    const ran=rows.filter(row=>row.lastRun?.route==='codex');
    console.log({statuses, mixedReady:rows.filter(row=>row.status==='ready'&&require('../functions/lib/questionEngine.cjs').hasPracticeMix(row.secondOrder,row.thirdOrder)).length,
      codexJobs:ran.length, latest:ran.sort((a,b)=>b.finishedAtMs-a.finishedAtMs).slice(0,3).map(({secondOrder,thirdOrder,lastRun})=>({secondOrder,thirdOrder,added:lastRun.added,stop:lastRun.stopReason}))});
    return;
  }
  const health=await (await fetch('http://127.0.0.1:4319/health',{signal:AbortSignal.timeout(5000)})).json();
  if(!health.backends?.includes('codex'))throw Error('Codex unavailable');
  if(health.questionPreparation?.codexReadyAt>Date.now())return;
  const pending=(await jobs.where('status','==','codex-pending').get()).docs;
  // New course uploads get a first pass ahead of the historical backfill.
  const priority=job=>Number(job.interactiveUpload===true || job.recentLecture===true);
  pending.sort((a,b)=> priority(b.data())-priority(a.data()) ||
    (a.data().lastRun?.route==='codex')-(b.data().lastRun?.route==='codex') ||
    a.data().queuedAtMs-b.data().queuedAtMs);
  const doc=pending[0];
  if(!doc)return;
  const result=await bank.processQuestionBankJobHandler({uid,ref:doc.ref,after:doc.data()},{
    db,bucket,providers,macWorker:true,logger,serverTimestamp:()=>FieldValue.serverTimestamp(),increment:n=>FieldValue.increment(n)
  });
  console.log(new Date().toISOString(),{pending:pending.length,status:result.status,added:result.added,
    second:result.secondOrder,third:result.thirdOrder,stop:result.stopReason,calls:result.calls,issues:result.rejections});
  if(result.stopReason==='providers'||result.providerFailures?.['usage-limit']||result.providerFailures?.['rate-limit']){
    cooldown(30);
    process.exitCode=75;
  }
}
if(require.main===module) main().catch(e=>{console.error('Worker unavailable',e.code||e.name);process.exitCode=1});
module.exports={codexOnly};
