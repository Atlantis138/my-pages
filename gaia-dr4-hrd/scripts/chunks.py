import sys, os
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(__file__)); import tap
base=open(sys.argv[1]).read().strip()
N=int(sys.argv[2]); outdir=sys.argv[3]; MAX=6917528997577384320
edges=[MAX*i//N for i in range(N+1)]; edges[-1]=MAX+1
def job(i):
    out=f"{outdir}/part{i:02d}.csv"
    if os.path.exists(out) and os.path.getsize(out)>100: return
    q=base+f" AND source_id >= {edges[i]} AND source_id < {edges[i+1]}"
    for attempt in range(3):
        try: tap.run(q,out); return
        except SystemExit: print("retry",i,flush=True)
        except Exception as e: print("exc",i,e,flush=True)
with ThreadPoolExecutor(3) as ex: list(ex.map(job, range(N)))
