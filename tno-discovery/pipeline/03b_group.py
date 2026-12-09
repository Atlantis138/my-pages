"""Step 3b: one body usually produces several links (overlapping fields give
duplicate tracklets; a stray tracklet can make a variant).  Links whose
detections coincide (same night, within 3 arcsec and 0.05 d) are grouped, and
each group is represented by its best link: most nights, then the smallest rms,
among those passing the 1" cut.
"""
import os
import json

import numpy as np
from scipy.spatial import cKDTree

from common import WORK


def main():
    trk = json.load(open(os.path.join(WORK, "tracklets.json")))
    L = json.load(open(os.path.join(WORK, "links.json")))
    links = L["links"]
    pts, owner = [], []
    for k, l in enumerate(links):
        for m in l["tracklets"]:
            for t, ra, dec in zip(trk[m]["t"], trk[m]["ra"], trk[m]["dec"]):
                c = np.cos(np.radians(dec))
                pts.append([ra * c * 3600, dec * 3600, t * 3.0 / 0.05])
                owner.append(k)
    pts = np.array(pts)          # time scaled so that 0.05 d counts as 3 arcsec
    owner = np.array(owner)
    parent = list(range(len(links)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    tree = cKDTree(pts)
    for i, j in tree.query_pairs(3.0):
        a, b = find(owner[i]), find(owner[j])
        if a != b:
            parent[a] = b
    groups = {}
    for k in range(len(links)):
        groups.setdefault(find(k), []).append(k)
    reps = []
    for g in groups.values():
        cand = [k for k in g if links[k]["pass_final"]] or g
        best = min(cand, key=lambda k: (-links[k]["n_nights"], links[k]["rms"]))
        rep = dict(links[best], group=sorted(g), group_size=len(g),
                   any_pass=any(links[k]["pass_final"] for k in g))
        reps.append(rep)
    reps.sort(key=lambda r: (-r["n_nights"], r["rms"]))
    json.dump(dict(t_ref=L["t_ref"], links=reps), open(os.path.join(WORK, "links_grouped.json"), "w"), indent=1)
    print(len(links), "links ->", len(reps), "groups;", sum(r["pass_final"] for r in reps), "pass the 1\" cut")
    for r in reps:
        print(f"{r['n_nights']} nights  D~{r['D']:6.1f}  rms {r['rms']:.2f}  max {r['max']:.2f}  mag {r['mag']:.1f}  "
              f"ra {r['ra0']:.3f} dec {r['dec0']:+.3f}  variants {r['group_size']}  pass {r['pass_final']}")


if __name__ == "__main__":
    main()
