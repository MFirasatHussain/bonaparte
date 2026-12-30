// usage: node score.mjs in.json out.json   (in: [{id, code}])
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import readline from 'node:readline';
const dir=import.meta.dirname, jobs=JSON.parse(fs.readFileSync(process.argv[2])), res={}; let next=0;
function start(){ const c=spawn(process.execPath,['--permission','--allow-fs-read='+dir+path.sep+'*','--no-warnings',path.join(dir,'worker.mjs')],{cwd:dir,stdio:['pipe','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot}});
  c.err='';c.stderr.on('data',d=>c.err=(c.err+d).slice(-400)); c.stdin.on('error',()=>{}); c.lines=readline.createInterface({input:c.stdout})[Symbol.asyncIterator](); return c; }
const take=(c,ms)=>{let t;return Promise.race([c.lines.next().then(r=>r.done?{dead:true}:{v:r.value}),new Promise(r=>t=setTimeout(()=>r({late:true}),ms))]).finally(()=>clearTimeout(t))};
async function lane(){ let c=null; while(next<jobs.length){ const j=jobs[next++];
  if(!c){ c=start(); const r=await take(c,60000); if(r.v!=='ready'){ c.kill(); throw new Error('sandbox did not start: '+c.err); } }
  c.stdin.write(JSON.stringify({code:j.code})+'\n'); const r=await take(c,15000);
  if(r.v) res[j.id]=JSON.parse(r.v); else { res[j.id]={ok:false,err:r.late?'timeout':'crash'}; c.kill(); c=null; } } c?.kill(); }
await Promise.all([1,2,3].map(lane)); fs.writeFileSync(process.argv[3],JSON.stringify(res));
