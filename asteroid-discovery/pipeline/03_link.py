"""Step 5: link tracklets across nights.

Two tracklets on different nights are compatible if the mean motion implied
by joining them agrees with each tracklet's own rate (allowing for the slow
change of the apparent motion), and their brightness agrees.  Compatible
tracklets are grown into chains, and each chain must fit a smooth (cubic in
time) path on the sky to within ~1 arcsec.  The final arbiter is the orbit
fit in step 6.

Output: work/links.json
"""
import os
import json
import itertools
import numpy as np
from astropy.table import Table

from common import WORK


def compatible(a, b):
    dt = b["jd"] - a["jd"]
    vx = (b["xi"] - a["xi"]) / dt
    vy = (b["eta"] - a["eta"]) / dt
    # Tracklet rates are topocentric: Earth's rotation adds a diurnal-parallax
    # rate of up to ~40"/day at main-belt distances, common to both nights when
    # they are observed at similar hour angles.  So: the two tracklet rates must
    # agree closely with each other, and with the mean motion up to that bias.
    dab = np.hypot(a["vxi"] - b["vxi"], a["veta"] - b["veta"])
    vm_x, vm_y = 0.5 * (a["vxi"] + b["vxi"]), 0.5 * (a["veta"] + b["veta"])
    dm = np.hypot(vx - vm_x, vy - vm_y)
    return dab < 20.0 + 15.0 * abs(dt) and dm < 70.0 + 15.0 * abs(dt) and abs(a["mag"] - b["mag"]) < 0.8


def chain_fit(chain, D):
    ids = np.concatenate([np.array(c["ids"]) for c in chain])
    t = np.array(D["jd"][ids]); x = np.array(D["xi"][ids]); y = np.array(D["eta"][ids])
    if len(chain) == 2:
        # Two nights: a smooth-path test has no power (and diurnal parallax
        # bends the path); rely on compatible() and the orbit fit in step 6.
        return 0.0, ids
    tm = t.mean()
    deg = min(3, len(chain) - 1)   # quadratic for 3 nights, cubic for 4
    px = np.polyfit(t - tm, x, deg)
    py = np.polyfit(t - tm, y, deg)
    r = np.hypot(x - np.polyval(px, t - tm), y - np.polyval(py, t - tm))
    return float(np.sqrt(np.mean(r ** 2))), ids


def main():
    T = json.load(open(os.path.join(WORK, "tracklets.json")))
    trk = T["tracklets"]
    D = Table.read(os.path.join(WORK, "all_detections.fits"))
    for i, t in enumerate(trk):
        t["k"] = i
    nights = sorted(set(t["night"] for t in trk))
    by_n = {n: [t for t in trk if t["night"] == n] for n in nights}

    # all chains with >=2 nights, at most one tracklet per night
    chains = []
    for r in range(len(nights), 1, -1):
        for ns in itertools.combinations(nights, r):
            def grow(ch, rest):
                if not rest:
                    chains.append(list(ch))
                    return
                for t in by_n[rest[0]]:
                    if all(compatible(c, t) if c["jd"] < t["jd"] else compatible(t, c) for c in ch):
                        grow(ch + [t], rest[1:])
            for t0 in by_n[ns[0]]:
                grow([t0], list(ns[1:]))
    scored = []
    for ch in chains:
        rms, ids = chain_fit(ch, D)
        if rms < 1.0:
            scored.append((-len(ch), rms, ch))
    scored.sort(key=lambda s: (s[0], s[1]))
    used = set()
    links = []
    for s in scored:
        ks = [c["k"] for c in s[2]]
        if used.intersection(ks):
            continue
        used.update(ks)
        ids = np.concatenate([np.array(c["ids"]) for c in s[2]])
        links.append(dict(tracklets=ks, nights=[c["night"] for c in s[2]], rms=s[1],
                          ids=[int(i) for i in ids], mag=float(np.mean([c["mag"] for c in s[2]])),
                          rate=float(np.mean([c["rate"] for c in s[2]]))))
    links.sort(key=lambda l: l["mag"])
    print(f"{len(trk)} tracklets -> {len(links)} linked objects (>=2 nights)")
    for i, l in enumerate(links):
        print(f"  obj{i:02d}  nights={len(l['nights'])}  ndet={len(l['ids'])}  mag={l['mag']:.2f}"
              f"  rate={l['rate']:.3f}  cubic-rms={l['rms']:.2f}\"")
    left = [t for t in trk if t["k"] not in used]
    print(f"unlinked tracklets: {len(left)}")
    for t in left:
        print(f"    night {t['night']} n={t['n']} rate={t['rate']:.3f} mag={t['mag']:.2f}")
    json.dump(dict(links=links, unlinked=[t["k"] for t in left]),
              open(os.path.join(WORK, "links.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
