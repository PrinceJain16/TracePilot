"""Evaluate deterministic local retrieval against the bundled labelled dataset."""
import json
import os
import re
import sys
from pathlib import Path
from main import embedding, embedding_identity, retrieve

live="--live" in sys.argv
if not live:
    os.environ["EMBEDDING_PROVIDER"]="local"
elif os.getenv("EMBEDDING_PROVIDER","local")=="local":
    raise SystemExit("Set a real EMBEDDING_PROVIDER before running --live")
root=Path(__file__).parent
dataset=json.loads((root/"evaluation.json").read_text(encoding="utf8"))
docs=[{**d,"embedding":embedding(d["content"])} for d in dataset["documents"]]
vectors={case["question"]:embedding(case["question"]) for case in dataset["questions"]}
k=3
results={}
for mode in ["vector","hybrid","reranked"]:
    measurements=[]
    for case in dataset["questions"]:
        q=case["question"]
        if mode=="vector":
            v=vectors[q]
            ranked=sorted(docs,key=lambda d:sum(a*b for a,b in zip(v,d["embedding"])),reverse=True)[:k]
        else:
            ranked=retrieve(q,docs,k,rerank=mode=="reranked",query_vector=vectors[q])
        ids=[d["id"] for d in ranked]
        relevant=set(case["relevant"])
        hits=len(set(ids)&relevant)
        first=next((i for i,d in enumerate(ids,1) if d in relevant),None)
        answer=" ".join(d["content"] for d in ranked)
        sentences=[s.strip() for s in re.split(r"(?<=[.!?])\s+",answer) if s.strip()]
        supported=sum(any(sentence in d["content"] for d in ranked) for sentence in sentences)
        measurements.append({"precision":hits/k,"recall":hits/len(relevant),"mrr":1/first if first else 0,
            "fact_coverage":sum(f.lower() in answer.lower() for f in case["facts"])/len(case["facts"]),
            "citation_accuracy":sum(i in case["citations"] for i in ids)/len(ids) if ids else 0,
            "extractive_faithfulness":supported/len(sentences) if sentences else 0.0})
    results[mode]={key:round(sum(m[key] for m in measurements)/len(measurements),4) for key in measurements[0]}
report={"configuration":{"k":k,"embedding":embedding_identity(),"live":live,"questions":len(dataset["questions"]),
    "faithfulness_method":"Extractive answers are exact source passages; no model faithfulness assessment."},"results":results}
print(json.dumps(report,indent=2))
(root/("evaluation-live-report.json" if live else "evaluation-report.json")).write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
