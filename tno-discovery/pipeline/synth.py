"""Synthetic distant bodies for testing the search (injection-recovery).

Each fake body is put on a random circular barycentric orbit (distance
20-100 AU, inclination 0-35 deg, random node), placed somewhere in the survey
area at the reference epoch, and given a random magnitude.  02_tracklets.py
inserts its detections into the real catalogs before anything else is done,
so it has to survive the same cuts as a real body.
"""
import json
import numpy as np

from orbit import GM, EPS, observer_state, predict_radec


def ecl_to_eq(v):
    c, s = np.cos(EPS), np.sin(EPS)
    return np.array([v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]])


def make_population(n, fields, t_ref, seed=1, mag=(17.5, 21.0), dist=(20.0, 100.0)):
    rng = np.random.default_rng(seed)
    tdb, R, _ = observer_state([t_ref])
    out = []
    for k in range(n):
        f = fields[rng.integers(len(fields))]
        ra = f["ra"] + rng.uniform(-3.4, 3.4) / np.cos(np.radians(f["dec"]))
        dec = f["dec"] + rng.uniform(-3.4, 3.4)
        D = rng.uniform(*dist)
        u_ = np.array([np.cos(np.radians(dec)) * np.cos(np.radians(ra)),
                       np.cos(np.radians(dec)) * np.sin(np.radians(ra)), np.sin(np.radians(dec))])
        r = R[0] + D * u_
        rn = np.linalg.norm(r)
        inc, node = np.radians(rng.uniform(0, 35)), rng.uniform(0, 2 * np.pi)
        pole = ecl_to_eq(np.array([np.sin(inc) * np.sin(node), -np.sin(inc) * np.cos(node), np.cos(inc)]))
        # project the pole perpendicular to r, then velocity = pole x r (prograde)
        pole = pole - np.dot(pole, r) / rn ** 2 * r
        pole /= np.linalg.norm(pole)
        v = np.sqrt(GM / rn) * np.cross(pole, r / rn)
        out.append(dict(id=k, state=list(np.concatenate([r, v])), epoch=float(tdb[0]),
                        mag=float(rng.uniform(*mag)), D=float(D), field=f["field"]))
    return out


def positions(pop, jd_utc):
    """RA/Dec (deg) of every synthetic body at the given UTC times: arrays (n_body, n_time)."""
    tdb, R, _ = observer_state(jd_utc)
    ra = np.empty((len(pop), len(tdb)))
    dec = np.empty_like(ra)
    for k, p in enumerate(pop):
        ra[k], dec[k], _ = predict_radec(np.array(p["state"]), p["epoch"], tdb, R)
    return ra, dec


if __name__ == "__main__":
    import os
    import sys
    from common import WORK
    sel = json.load(open(os.path.join(WORK, "selection.json")))["chosen"]["selected"]
    only = [int(x) for x in sys.argv[2].split(",")] if len(sys.argv) > 2 else None
    fields = [f for f in sel if only is None or f["field"] in only]
    exps = json.load(open(os.path.join(WORK, "exposures.json")))
    t_ref = 0.5 * (min(e["obsjd"] for e in exps) + max(e["obsjd"] for e in exps))
    pop = make_population(int(sys.argv[1]), fields, t_ref)
    json.dump(pop, open(os.path.join(WORK, "synthetic.json"), "w"), indent=1)
    print(len(pop), "synthetic bodies written")
