import pyarrow.parquet as pq,random,json,collections
R=random.Random(20261229); rows=lambda f:pq.read_table(f"data/{f}.parquet").to_pylist()
he=[dict(id=r["task_id"],bench="humaneval",prompt="Complete this Python function. Reply with the complete function in one ```python code block.\n\n```python\n"+r["prompt"]+"\n```",src=r["prompt"],test=r["test"],entry=r["entry_point"],canon=r["canonical_solution"]) for r in rows("he")]
by=collections.defaultdict(list)
for r in rows("mmlu"):
    if len(r["question"])+sum(map(len,r["options"]))<4000: by[r["category"]].append(r)
mm=[]
for c in sorted(by):
    for r in R.sample(by[c],10)[:6]:
        o="\n".join(f"{'ABCDEFGHIJ'[i]}. {x}" for i,x in enumerate(r["options"]))
        mm.append(dict(id=f"mmlu/{r['question_id']}",bench="mmlu_pro",cat=c,answer=r["answer"],prompt=f"Answer this multiple choice question about {c}. Think step by step, then finish with \"The answer is (X)\", where X is the letter of the correct option.\n\nQuestion: {r['question']}\nOptions:\n{o}"))
g=rows("gsm"); gs=[dict(id=f"gsm/{i}",bench="gsm8k",answer=g[i]["answer"].split("####")[1].strip().replace(",",""),prompt="Solve this problem step by step. Finish with a line \"Answer: N\", where N is only the final number.\n\n"+g[i]["question"]) for i in sorted(R.sample(range(len(g)),100))]
# interleave so that any early stop still leaves the same balanced prefix for every model
mix=[]
for L in (he,mm,gs):
    R.shuffle(L); mix+=[((i+.5)/len(L),t) for i,t in enumerate(L)]
mix.sort(key=lambda x:x[0])
with open("data/tasks.jsonl","w",encoding="utf8") as f:
    for _,t in mix: f.write(json.dumps(t)+"\n")
print(len(he),len(mm),len(gs))
