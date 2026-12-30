"""Ask one model file every question. One separate llama-server per run, stopped if memory or disk space runs low.
usage: run.py LABEL MODEL.gguf [--ngl 99] [--np 4] [--ctx 16384] [--think] [--only mmlu_pro] [--limit N] [--minutes 30] [--extra "..."]"""
import secrets,argparse,ctypes,json,os,shutil,subprocess,threading,time,urllib.request,http.client
from concurrent.futures import ThreadPoolExecutor
A=argparse.ArgumentParser(); A.add_argument("label"); A.add_argument("model")
for k,v in dict(ngl=99,np=4,ctx=16384,limit=0,minutes=30,port=11611,max=3500).items(): A.add_argument("--"+k,type=type(v),default=v)
A.add_argument("--think",action="store_true"); A.add_argument("--only"); A.add_argument("--extra",default=""); a=A.parse_args()
O=os.path.join(os.environ["LOCALAPPDATA"],r"Programs\Ollama\lib\ollama")
class MS(ctypes.Structure): _fields_=[("l",ctypes.c_uint32),("load",ctypes.c_uint32)]+[(x,ctypes.c_uint64) for x in("tp","ap","tc","ac","tv","av","ax")]
class PS(ctypes.Structure): _fields_=[("ac",ctypes.c_byte),("f",ctypes.c_byte),("pct",ctypes.c_ubyte),("r",ctypes.c_byte),("a",ctypes.c_uint32),("b",ctypes.c_uint32)]
def mem(): m=MS(); m.l=ctypes.sizeof(m); ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)); return m.ap/2**30,m.ac/2**30
def power(): p=PS(); ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(p)); return p.ac,p.pct
cfree=lambda: shutil.disk_usage("C:\\").free/2**30
c0=cfree(); m0=mem(); say=lambda *x: print(time.strftime("%H:%M:%S"),a.label,*x,flush=True)
say(f"start: C: {c0:.1f} GB free, RAM {m0[0]:.1f} GB, commit {m0[1]:.1f} GB, power {power()}")
if c0<12: raise SystemExit("LIMIT: less than 12 GB free on C:")
T=[json.loads(l) for l in open("data/tasks.jsonl",encoding="utf8")]
if a.only: T=[t for t in T if t["bench"]==a.only]
if a.limit: T=T[:a.limit]
out=f"results/{a.label}.jsonl"; done=set()
if os.path.exists(out): done={json.loads(l)["id"] for l in open(out,encoding="utf8")}
T=[t for t in T if t["id"] not in done]
os.makedirs("logs",exist_ok=True); os.makedirs("results",exist_ok=True); log=open(f"logs/{a.label}.server.log","w"); env=dict(os.environ); env["PATH"]=os.path.join(O,"cuda_v13")+";"+O+";"+env["PATH"]; KEY=env["LLAMA_API_KEY"]=secrets.token_hex(16); env["GGML_BACKEND_PATH"]=os.path.join(O,"cuda_v13","ggml-cuda.dll")
cmd=[os.path.join(O,"llama-server.exe"),"-m",a.model,"--host","127.0.0.1","--port",str(a.port),"-ngl",str(a.ngl),"-fit","off","-c",str(a.ctx),"-np",str(a.np),"--cache-ram","512","--jinja","--no-webui","--offline","--ctx-checkpoints","4"]+a.extra.split()
t0=time.time(); S=subprocess.Popen(cmd,stdout=log,stderr=log,env=env,cwd=O); stop=[None]; low=[m0[0],m0[1],c0]
def guard():
    n=0
    while S.poll() is None:
        r,cm=mem(); c=cfree(); low[0]=min(low[0],r); low[1]=min(low[1],cm); low[2]=min(low[2],c); n+=1
        why=("C: dropped 2 GB" if c<c0-2 else "commit memory below 2.5 GB" if cm<2.5 else f"{a.minutes} minute limit" if time.time()-t0>a.minutes*60 else "on battery power" if power()[0]==0 else None)
        if why: stop[0]=why; S.kill(); return
        time.sleep(.5)
threading.Thread(target=guard,daemon=True).start()
def ask(prompt,maxt,extra={}):
    b=dict(messages=[dict(role="user",content=prompt)],temperature=0,seed=1,max_tokens=maxt,chat_template_kwargs=dict(enable_thinking=a.think),cache_prompt=False,**extra)
    c=http.client.HTTPConnection("127.0.0.1",a.port,timeout=1800); c.request("POST","/v1/chat/completions",json.dumps(b),{"Content-Type":"application/json","Authorization":"Bearer "+KEY}); r=c.getresponse(); d=json.loads(r.read())
    if r.status!=200: raise RuntimeError(str(d)[:300])
    return d
try:
    while True:
        if S.poll() is not None: raise SystemExit(f"server exited while loading: {stop[0] or 'see log'}")
        try:
            if urllib.request.urlopen(f"http://127.0.0.1:{a.port}/health",timeout=2).status==200: break
        except OSError: time.sleep(.5)
    say(f"loaded in {time.time()-t0:.0f}s")
    if "no usable GPU" in open(f"logs/{a.label}.server.log",errors="replace").read(): raise SystemExit("ERROR: running without the graphics card")
    meta=dict(label=a.label,model=os.path.basename(a.model),args=vars(a),load_s=round(time.time()-t0,1))
    text=" ".join(f"Item {i}: the quick brown fox number {i*37%101} jumps over the lazy dog." for i in range(90))
    ask("hi",8); d=ask(text+"\n\nWrite a long story about these foxes.",200,dict(ignore_eos=True)); tm=d["timings"]
    meta.update(read_tps=round(tm["prompt_per_second"],1),write_tps=round(tm["predicted_per_second"],1))
    try: meta["vram_mb"]=int(subprocess.run(["nvidia-smi","--query-gpu=memory.used","--format=csv,noheader,nounits"],capture_output=True,text=True).stdout)
    except ValueError: pass
    say("speed one at a time: read",meta["read_tps"],"write",meta["write_tps"],"tok/s, VRAM",meta.get("vram_mb"))
    f=open(out,"a",encoding="utf8"); lk=threading.Lock(); n=[0]; errs=[]
    def one(t):
        if stop[0] or S.poll() is not None: return
        try: d=ask(t["prompt"],a.max)
        except Exception as e:
            if not stop[0]: errs.append(f"{t['id']}: {e}")
            return
        ch=d["choices"][0]; m=ch["message"]
        with lk:
            f.write(json.dumps(dict(id=t["id"],text=m.get("content") or "",think=len(m.get("reasoning_content") or ""),finish=ch["finish_reason"],tokens=d["usage"]["completion_tokens"]))+"\n"); f.flush(); n[0]+=1
            if n[0]%50==0: say(f"{n[0]}/{len(T)} after {(time.time()-t0)/60:.1f} min")
    with ThreadPoolExecutor(a.np) as ex: list(ex.map(one,T))
    meta.update(answered=n[0],wanted=len(T),stopped=stop[0],errors=errs[:5],n_errors=len(errs),minutes=round((time.time()-t0)/60,1),low_ram=round(low[0],2),low_commit=round(low[1],2),low_c=round(low[2],2))
    json.dump(meta,open(f"results/{a.label}.meta.json","w"),indent=1)
    say("LIMIT: "+stop[0] if stop[0] else "FINISHED",f"{n[0]}/{len(T)} in {meta['minutes']} min, {len(errs)} errors, lowest RAM {low[0]:.1f} commit {low[1]:.1f} C: {low[2]:.1f} GB",errs[:2])
except (OSError,http.client.HTTPException) as e: say("ERROR:",stop[0] or repr(e))
finally:
    S.kill(); S.wait(); log.close()
