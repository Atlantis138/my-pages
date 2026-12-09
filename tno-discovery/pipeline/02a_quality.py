"""Step 2a: per-image quality check (pre-registration, revision 2).

For every quadrant image, the fraction of its catalog sources that have no
counterpart within 2 arcsec in the deep reference catalog of the same quadrant
(inside the reference footprint).  Images hit by
scattered light, thin cloud or similar are flooded with spurious detections
(0.2-0.9).  Normal images sit at 0.03-0.06 (98% below 0.10); images above
0.15 are not used.
"""
import os
import sys
import json
import time
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy.spatial import cKDTree

from common import WORK

CAT = os.path.join(WORK, "psf")
REF = os.path.join(WORK, "ref")
ARC = np.radians(1 / 3600)
MAX_FRAC = 0.15


def unit(ra, dec):
    ra, dec = np.radians(ra), np.radians(dec)
    return np.column_stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])


def name_of(r):
    return f"{r['filefracday']}_{r['field']:06d}_{r['filtercode']}_q{r['rcid']:02d}"


def footprint(args):
    key, exps = args
    field, rcid = (int(v) for v in key.split("_"))
    trees = []
    for f in ("zg", "zr"):
        p = os.path.join(REF, f"{field:06d}_{rcid:02d}_{f}.npz")
        if os.path.exists(p):
            d = np.load(p)
            if len(d["ra"]):
                trees.append(cKDTree(unit(d["ra"], d["dec"])))
    out = []
    for r in exps:
        c = np.load(os.path.join(CAT, name_of(r) + ".npz"))
        if not trees or not len(c["ra"]):
            out.append((r, np.nan, len(c["ra"])))
            continue
        xyz = unit(c["ra"], c["dec"])
        dmin = np.full(len(xyz), np.inf)
        for t in trees:
            d, _ = t.query(xyz, distance_upper_bound=30 * ARC)
            dmin = np.minimum(dmin, d)
        inside = np.isfinite(dmin)
        frac = float(np.mean(dmin[inside] > 2 * ARC)) if inside.any() else np.nan
        out.append((r, frac, len(c["ra"])))
    return out


def main():
    exps = json.load(open(os.path.join(WORK, "exposures_ok.json")))
    groups = defaultdict(list)
    for r in exps:
        groups[f"{r['field']}_{r['rcid']:02d}"].append(r)
    good, stats, t0 = [], [], time.time()
    with ProcessPoolExecutor(int(sys.argv[1]) if len(sys.argv) > 1 else 4) as ex:
        for res in ex.map(footprint, sorted(groups.items()), chunksize=8):
            for r, frac, n in res:
                stats.append(dict(field=r["field"], rcid=r["rcid"], expid=r["expid"], jd=r["obsjd"],
                                  filt=r["filtercode"], frac=frac, n=n, maglimit=r["maglimit"]))
                if np.isfinite(frac) and frac <= MAX_FRAC:
                    good.append(r)
    json.dump(good, open(os.path.join(WORK, "exposures_good.json"), "w"))
    json.dump(stats, open(os.path.join(WORK, "quality.json"), "w"))
    fr = np.array([s["frac"] for s in stats], float)
    print(f"{len(good)} of {len(stats)} quadrant images kept; "
          f"frac percentiles 10/50/90/99: {np.nanpercentile(fr, [10, 50, 90, 99]).round(3)}; "
          f"no reference: {np.isnan(fr).sum()}  ({time.time() - t0:.0f}s)")
    bad = defaultdict(int)
    for s in stats:
        if not (np.isfinite(s["frac"]) and s["frac"] <= MAX_FRAC):
            bad[int(np.floor(s["jd"] - 0.2))] += 1
    print("rejected per night:", dict(sorted(bad.items())))


if __name__ == "__main__":
    main()
