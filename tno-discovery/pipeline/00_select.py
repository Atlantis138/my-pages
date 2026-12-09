"""Step 0: choose the survey window and fields by the pre-registered rule.

Only ZTF coverage (which field was observed on which night) enters here;
no information on known solar-system bodies is used.  See ../PREREGISTRATION.md.
"""
import os
import csv
import json
from collections import defaultdict

import numpy as np
from astropy.time import Time
from astropy.coordinates import get_body, get_sun, GeocentricTrueEcliptic, SkyCoord
import astropy.units as u

from common import WORK, OUT, tap_csv, night_of

YEARS = range(2019, 2025)
WIN_HALF = 7            # nights either side of new moon
DLON, BETA_MAX, B_MIN = 30.0, 20.0, 20.0
MIN_NIGHTS, MIN_EXP, MIN_SPAN, MIN_MAGLIM = 3, 2, 4, 20.0
MAX_FIELDS = 40


def coverage(year):
    """Per field and per night: number of exposures, first/last JD, mean limiting mag."""
    path = os.path.join(WORK, "coverage", f"cov{year}.csv")
    if not os.path.exists(path):
        j1, j2 = int(Time(f"{year}-01-01").jd), int(Time(f"{year + 1}-01-01").jd)
        rows = tap_csv("SELECT field, nid, COUNT(*) AS n, MIN(obsjd) AS jd1, MAX(obsjd) AS jd2, "
                       "MIN(maglimit) AS mlmin, AVG(maglimit) AS mlavg FROM ztf.ztf_current_meta_sci "
                       f"WHERE rcid=0 AND field<880 AND obsjd BETWEEN {j1} AND {j2} GROUP BY field, nid")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            w.writeheader()
            w.writerows(rows)
    with open(path) as f:
        return list(csv.DictReader(f))


def new_moons(t1, t2):
    """New-moon times between t1 and t2 (minima of Sun-Moon elongation), to ~1 h."""
    t = Time(np.arange(Time(t1).jd, Time(t2).jd, 1 / 24), format="jd")
    el = np.empty(len(t))
    for k in range(0, len(t), 5000):
        tt = t[k:k + 5000]
        el[k:k + 5000] = get_sun(tt).separation(get_body("moon", tt)).deg
    i = np.where((el[1:-1] < el[:-2]) & (el[1:-1] <= el[2:]) & (el[1:-1] < 20))[0] + 1
    return t[i]


def load_fields():
    out = {}
    with open(os.path.join(WORK, "ZTF_Fields.txt")) as f:
        for line in f:
            if line.startswith("%") or not line.strip():
                continue
            p = line.split()
            fid = int(p[0])
            if fid < 880:
                out[fid] = dict(ra=float(p[1]), dec=float(p[2]), l=float(p[4]), b=float(p[5]))
    ids = np.array(sorted(out))
    c = SkyCoord([out[i]["ra"] for i in ids] * u.deg, [out[i]["dec"] for i in ids] * u.deg)
    return out, ids, c


def main():
    fields, ids, fc = load_fields()
    nights = defaultdict(dict)          # field -> night -> (n, mlavg, jd1, jd2)
    for y in YEARS:
        for r in coverage(y):
            f, n = int(r["field"]), int(night_of(float(r["jd1"])))
            nights[f][n] = (int(r["n"]), float(r["mlavg"]), float(r["jd1"]), float(r["jd2"]))
    nm = new_moons("2019-01-01", "2025-01-01")
    print(len(nm), "new moons")

    windows = []
    for t in nm:
        lam0 = (get_sun(t).transform_to(GeocentricTrueEcliptic(equinox=t)).lon.deg + 180) % 360
        ecl = fc.transform_to(GeocentricTrueEcliptic(equinox=t))
        dl = np.abs((ecl.lon.deg - lam0 + 180) % 360 - 180)
        cand = ids[(dl <= DLON) & (np.abs(ecl.lat.deg) <= BETA_MAX)
                   & (np.abs([fields[i]["b"] for i in ids]) >= B_MIN)]
        n0 = int(np.floor(t.jd - 0.2))
        qual = []
        for f in cand:
            good = [(n, v) for n, v in nights[f].items()
                    if abs(n - n0) <= WIN_HALF and v[0] >= MIN_EXP]
            if len(good) < MIN_NIGHTS:
                continue
            ns = sorted(n for n, _ in good)
            if ns[-1] - ns[0] < MIN_SPAN:
                continue
            ml = sum(v[0] * v[1] for _, v in good) / sum(v[0] for _, v in good)
            if ml < MIN_MAGLIM:
                continue
            qual.append(dict(field=int(f), nights=ns, n_exp=sum(v[0] for _, v in good),
                             maglim=round(ml, 2), dlon=round(float(dl[ids == f][0]), 1),
                             beta=round(float(ecl.lat.deg[ids == f][0]), 1),
                             b=fields[f]["b"], ra=fields[f]["ra"], dec=fields[f]["dec"]))
        windows.append(dict(new_moon=t.iso[:16], jd=t.jd, lam0=round(lam0, 2), n_cand=int(len(cand)),
                            n_qual=len(qual), fields=qual))
    order = sorted(windows, key=lambda w: (-w["n_qual"], w["jd"]))
    for w in order[:8]:
        print(f"{w['new_moon']}  opp lambda {w['lam0']:6.1f}  candidates {w['n_cand']:3d}  qualifying {w['n_qual']:3d}")
    best = order[0]
    sel = sorted(best["fields"], key=lambda q: (-len(q["nights"]), q["field"]))[:MAX_FIELDS]
    best = dict(best, selected=sorted(sel, key=lambda q: q["field"]))
    json.dump(dict(rule="PREREGISTRATION.md", ranking=[{k: w[k] for k in ("new_moon", "lam0", "n_cand", "n_qual")}
                                                         for w in order[:10]],
                   chosen=best, runner_up=[{k: w[k] for k in ("new_moon", "jd", "n_qual")} for w in order[1:3]]),
              open(os.path.join(WORK, "selection.json"), "w"), indent=1)
    os.makedirs(OUT, exist_ok=True)
    json.dump(dict(ranking=[{k: w[k] for k in ("new_moon", "lam0", "n_cand", "n_qual")} for w in order[:10]],
                   windows=[{k: w[k] for k in ("new_moon", "lam0", "n_cand", "n_qual")} for w in windows],
                   chosen={k: best[k] for k in ("new_moon", "lam0", "n_cand", "n_qual", "selected")}),
              open(os.path.join(OUT, "selection.json"), "w"), indent=1)
    print("chosen:", best["new_moon"], len(sel), "fields")


if __name__ == "__main__":
    main()
