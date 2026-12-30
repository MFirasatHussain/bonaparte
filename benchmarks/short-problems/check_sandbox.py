import json,subprocess
T=[json.loads(l) for l in open("data/tasks.jsonl",encoding="utf8")]; H=[t for t in T if t["bench"]=="humaneval"]
prog=lambda t,sol:t["src"]+"\n    pass\n\n"+sol+"\n\n"+t["test"]+f"\n\ncheck({t['entry']})\n"
J=[dict(id="good:"+t["id"],code=prog(t,t["src"]+t["canon"])) for t in H]+[dict(id="stub:"+t["id"],code=prog(t,"")) for t in H]
J+=[dict(id="esc:"+k,code=v) for k,v in dict(js="import js\njs.fetch('http://example.com')",proc="import subprocess\nsubprocess.run(['cmd'])",sock="import socket\nsocket.create_connection(('1.1.1.1',80),2)",host="open('C:/Windows/win.ini').read()",loop="while True: pass").items()]
json.dump(J,open("data/_in.json","w")); subprocess.run(["node","sandbox/score.mjs","data/_in.json","data/_out.json"],check=True)
r=json.load(open("data/_out.json"))
print("reference solutions passing",sum(v["ok"] for k,v in r.items() if k[:4]=="good"),"/",len(H),[ (k,v) for k,v in r.items() if k[:4]=="good" and not v["ok"]])
print("empty stubs passing",sum(v["ok"] for k,v in r.items() if k[:4]=="stub")); print({k:v for k,v in r.items() if k[:3]=="esc"})
