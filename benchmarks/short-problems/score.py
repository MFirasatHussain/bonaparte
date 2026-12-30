# usage: score.py [folder with .jsonl answers]
import json,re,glob,os,subprocess,sys
D=sys.argv[1] if len(sys.argv)>1 else "results"
T={t["id"]:t for t in map(json.loads,open("data/tasks.jsonl",encoding="utf8"))}
def code(t,x):
    b=re.findall(r"```(?:python|py)?[ \t]*\n(.*?)(?:```|\Z)",x,re.S) or [x]; h=[c for c in b if f"def {t['entry']}" in c]
    return t["src"]+"\n    pass\n\n"+(h or b)[-1]+"\n\n"+t["test"]+f"\n\ncheck({t['entry']})\n"
def letter(x): m=re.findall(r"answer is:?\s*[\*\$\\a-z{]*\(?([A-J])\b",x) or re.findall(r"[Aa]nswer:?\**:?\s*\(?([A-J])\b",x); return m[-1] if m else None
def num(x):
    m=re.findall(r"[Aa]nswer:?\**:?\s*[^\d\n-]*(-?[\d,]*\.?\d+)",x) or re.findall(r"-?[\d,]*\.?\d+",x)
    try: return float(m[-1].replace(",",""))
    except (IndexError,ValueError): return None
S={}; jobs=[]
for f in sorted(glob.glob(D+"/*.jsonl")):
    l=os.path.basename(f)[:-6]; S[l]={}
    for r in map(json.loads,open(f,encoding="utf8")):
        t=T[r["id"]]
        if t["bench"]=="humaneval": jobs.append(dict(id=l+"|"+r["id"],code=code(t,r["text"]))); ok=None
        elif t["bench"]=="mmlu_pro": ok=r["finish"]=="stop" and letter(r["text"])==t["answer"]
        else: n=num(r["text"]); ok=r["finish"]=="stop" and n is not None and abs(n-float(t["answer"]))<1e-6
        S[l][r["id"]]=dict(ok=ok,bench=t["bench"],finish=r["finish"],tokens=r["tokens"])
json.dump(jobs,open("data/_in.json","w")); subprocess.run(["node","sandbox/score.mjs","data/_in.json","data/_out.json"],check=True)
for k,v in json.load(open("data/_out.json")).items(): l,i=k.split("|"); S[l][i].update(ok=v["ok"],err=v.get("err"))
json.dump(S,open("data/scored.json","w"))
for l,s in S.items():
    o=[]
    for b in("humaneval","mmlu_pro","gsm8k"):
        v=[x for x in s.values() if x["bench"]==b]
        if v: o.append(f"{b} {sum(x['ok'] for x in v)}/{len(v)}={100*sum(x['ok'] for x in v)/len(v):.0f}% (cut off {sum(x['finish']=='length' for x in v)})")
    print(l,"|"," | ".join(o))
