// Runs the llama-server that comes with Ollama, stops it if memory or disk space runs low,
// and answers Ollama's /api/chat so the coding tasks run unchanged.
import fs from 'node:fs';import http from 'node:http';import path from 'node:path';import {spawn,execFileSync,execFile} from 'node:child_process';
const GB=1e9,E=process.env,LIB=path.join(E.LOCALAPPDATA,'Programs/Ollama/lib/ollama');
const SRV=11502;export const PORT=11501;
const free=d=>{const s=fs.statfsSync(d);return s.bavail*s.bsize};
const L={minC:+(E.MIN_FREE_GB??12)*GB,dropC:2*GB,commit:+(E.MIN_COMMIT_GB??2.5)*GB,min:+(E.MAX_MIN??30)};
const mem=()=>new Promise(r=>execFile('powershell',['-NoProfile','-Command','$o=Get-CimInstance Win32_OperatingSystem;"$($o.FreeVirtualMemory) $($o.FreePhysicalMemory)"'],{encoding:'utf8',timeout:8000},(e,o)=>r(e?null:o.trim().split(' ').map(n=>n*1024))));
export async function start(){
 const model=E.MODEL,first=free('C:\\');
 if(!model||!fs.existsSync(model))throw Error('Set MODEL to a .gguf file');
 if(first<L.minC)throw Error(`Not started: C: has only ${(first/GB).toFixed(1)} GB free`);
 const ps=await fetch('http://127.0.0.1:11434/api/ps').then(r=>r.json()).catch(()=>null);if(ps?.models?.length)throw Error('Not started: your own Ollama has a model loaded');
 const m0=await mem();if(!m0||m0[0]<L.commit)throw Error('Not started: too little memory free');
 const logFile=path.join(import.meta.dirname,'server.log'),log=fs.openSync(logFile,'w'),cuda=path.join(LIB,'cuda_v13');
 const args=['-m',model,'--host','127.0.0.1','--port',String(SRV),'--offline','--no-webui','-c',E.CTX??'16384','-np','1','--jinja','--load-mode','mmap','--lazy-mode','on','--cache-ram','512','--ctx-checkpoints','4','--top-p','0.95','--top-k','20','--min-p','0.01',...(E.ARGS??'').split(' ').filter(Boolean)];
 const child=spawn(path.join(LIB,'llama-server.exe'),args,{windowsHide:true,cwd:LIB,stdio:['ignore',log,log],env:{...E,PATH:cuda+';'+LIB+';'+E.PATH,GGML_BACKEND_PATH:path.join(cuda,'ggml-cuda.dll')}});
 let ended=false,exited;const t0=Date.now(),low={c:first,commit:m0[0],ram:m0[1]};child.on('exit',c=>exited=c??-1);
 const stop=()=>{if(ended)return;ended=true;clearInterval(timer);try{execFileSync('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'})}catch{}};
 process.on('exit',stop);for(const s of['SIGINT','SIGTERM','SIGHUP'])process.on(s,()=>process.exit(1));
 let busy=false;const timer=setInterval(async()=>{if(busy)return;busy=true;const c=free('C:\\');low.c=Math.min(low.c,c);let r;
  if(c<L.minC||first-c>L.dropC)r=`C: is down to ${(c/GB).toFixed(1)} GB free`;else if(Date.now()-t0>L.min*6e4)r=`time limit of ${L.min} minutes`;else if(fs.statSync(logFile).size>50e6)r='the log passed 50 MB';
  const m=await mem();if(m){low.commit=Math.min(low.commit,m[0]);low.ram=Math.min(low.ram,m[1]);if(m[0]<L.commit)r??=`memory is nearly used up (${(m[0]/GB).toFixed(1)} GB left)`}
  busy=false;if(r&&!ended){console.log('STOPPED BY THE GUARD: '+r);stop();process.exit(3)}},2000);
 for(;;){if(exited!==undefined)throw Error('the engine stopped while loading:\n'+fs.readFileSync(logFile,'utf8').slice(-1500));if((await fetch(`http://127.0.0.1:${SRV}/health`).catch(()=>null))?.ok)break;await new Promise(r=>setTimeout(r,500))}
 console.log(`guard: engine ready in ${((Date.now()-t0)/1000).toFixed(0)}s`);
 await new Promise(r=>http.createServer(relay).listen(PORT,'127.0.0.1',r));
 return{stop,report:()=>`guard: lowest C: ${(low.c/GB).toFixed(1)} GB, commit ${(low.commit/GB).toFixed(1)} GB, RAM ${(low.ram/GB).toFixed(1)} GB`};
}
async function relay(q,w){let b='';for await(const c of q)b+=c;const j=JSON.parse(b||'{}'),ac=new AbortController;w.on('close',()=>ac.abort());
 try{let n=0,ids=[];const messages=j.messages.map(m=>{if(m.tool_calls){ids=m.tool_calls.map(()=>'c'+n++);return{role:m.role,content:m.content,tool_calls:m.tool_calls.map((t,i)=>({id:ids[i],type:'function',function:{name:t.function.name,arguments:JSON.stringify(t.function.arguments)}}))}}
   if(m.role==='tool')return{role:'tool',content:m.content,tool_call_id:ids.shift()??'c0'};return{role:m.role,content:m.content}});
  const r=await fetch(`http://127.0.0.1:${SRV}/v1/chat/completions`,{method:'POST',signal:ac.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({messages,tools:j.tools,stream:true,stream_options:{include_usage:true},max_tokens:j.options?.num_predict,temperature:j.options?.temperature,chat_template_kwargs:{enable_thinking:!!j.think},response_format:j.format?{type:'json_schema',json_schema:{name:'reply',schema:j.format}}:undefined})});
  if(!r.ok){w.writeHead(r.status);w.end(await r.text());return}
  w.writeHead(200);const send=o=>w.write(JSON.stringify(o)+'\n'),calls=[];let buf='',why,u={},t={};const dec=new TextDecoder;
  for await(const c of r.body){buf+=dec.decode(c,{stream:true});const ls=buf.split('\n');buf=ls.pop();for(const l of ls){if(!l.startsWith('data: {'))continue;const d=JSON.parse(l.slice(6));if(d.error)throw Error(d.error.message);u=d.usage??u;t=d.timings??t;const ch=d.choices?.[0];if(!ch)continue;why=ch.finish_reason??why;
   if(ch.delta?.reasoning_content)send({message:{thinking:ch.delta.reasoning_content}});if(ch.delta?.content)send({message:{content:ch.delta.content}});
   for(const k of ch.delta?.tool_calls??[]){const o=calls[k.index]??={name:'',args:''};o.name+=k.function?.name??'';o.args+=k.function?.arguments??''}}}
  if(calls.length)send({message:{tool_calls:calls.map(o=>{let a={};try{a=JSON.parse(o.args||'{}')}catch{}return{function:{name:o.name,arguments:a}}})}});
  send({done:true,done_reason:why==='length'?'length':'stop',prompt_eval_count:u.prompt_tokens??0,eval_count:u.completion_tokens??0,prompt_eval_duration:Math.round((t.prompt_ms??0)*1e6),eval_duration:Math.round((t.predicted_ms??0)*1e6),new_prompt:t.prompt_n,tps:t.predicted_per_second});w.end()
 }catch(e){if(!w.headersSent)w.writeHead(500);w.end(JSON.stringify({error:String(e.message)})+'\n')}}
