"""Step 2: remove stationary sources and build intra-night tracklets of slow movers.

Pre-registered rule:
  * a source is stationary if, in the same readout quadrant of the same field,
    any exposure from a night >= 1 day away has a source within 2 arcsec,
    or (revision 1) the ZTF deep reference-image catalog of that quadrant
    (g or r) has a source within 2 arcsec; detections with no reference source
    within 30 arcsec lie outside the reference footprint and are not used;
  * two remaining sources from two exposures of the same night form a pair if
    their offset corresponds to 0.2-8 arcsec/hour within a 1 arcsec tolerance.
Pairs sharing detections, or extendable by a third exposure along the same
line, are merged into tracklets.
"""
import os
import sys
import json
import time
import zlib
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy.spatial import cKDTree

from common import WORK, night_of

CAT = os.path.join(WORK, "psf")
REF = os.path.join(WORK, "ref")
STAT_R = 2.0            # arcsec
COVER_R = 30.0          # no reference source within this: outside the reference footprint
RATE_MIN, RATE_MAX = 0.2, 8.0   # arcsec / hour
TOL = 1.0               # arcsec
ARC = np.radians(1 / 3600)


def unit(ra, dec):
    ra, dec = np.radians(ra), np.radians(dec)
    return np.column_stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])


def name_of(r):
    return f"{r['filefracday']}_{r['field']:06d}_{r['filtercode']}_q{r['rcid']:02d}"


SYN = None
if os.environ.get("INJECT"):
    import synth
    SYN = json.load(open(os.environ["INJECT"]))
    _ra0, _dec0 = synth.positions(SYN, [SYN[0]["epoch"] - 69.184 / 86400])
    SYN_XYZ0 = unit(_ra0[:, 0], _dec0[:, 0])


def inject(exps, cats):
    """Add detections of synthetic bodies to the per-exposure catalogs (in place)."""
    c0 = np.concatenate([c["xyz"] for c in cats])
    centre = c0.mean(0)
    centre /= np.linalg.norm(centre)
    near = np.where(SYN_XYZ0 @ centre > np.cos(np.radians(1.3)))[0]
    if not len(near):
        return 0
    pop = [SYN[i] for i in near]
    times = np.array([r["obsjd"] + 15.0 / 86400.0 for r in exps])
    ra, dec = synth.positions(pop, times)
    rng = np.random.default_rng(zlib.crc32((exps[0]["filefracday"] + str(exps[0]["rcid"])).encode()))
    n_added = 0
    for k, (r, c) in enumerate(zip(exps, cats)):
        if not len(c["ra"]):
            continue
        tree = cKDTree(c["xyz"])
        for j, p in enumerate(pop):
            x = unit(ra[j, k:k + 1], dec[j, k:k + 1])
            dmin, _ = tree.query(x)
            if dmin[0] > 60 * ARC:          # outside this quadrant
                continue
            m = p["mag"] + (0.9 if r["filtercode"] == "zg" else 0.0)
            snr = 5 * 10 ** (-0.4 * (m - r["maglimit"])) * np.exp(rng.normal(0, 0.15))
            if snr < 5:
                continue
            sig = np.hypot(0.05, 0.6 * r["seeing"] / snr)
            dra, ddec = rng.normal(0, sig, 2)
            rr = ra[j, k] + dra / 3600 / np.cos(np.radians(dec[j, k]))
            dd = dec[j, k] + ddec / 3600
            for col, val in (("ra", rr), ("dec", dd), ("mag", m + rng.normal(0, 1.0857 / snr)),
                             ("sigmag", 1.0857 / snr), ("snr", snr), ("sharp", 0.0), ("chi", 1.0),
                             ("syn", p["id"])):
                c[col] = np.append(c[col], val)
            c["xyz"] = np.vstack([c["xyz"], unit(np.array([rr]), np.array([dd]))])
            n_added += 1
    return n_added


def footprint(args):
    key, exps = args
    cols = defaultdict(list)
    cats = []
    for r in exps:
        d = np.load(os.path.join(CAT, name_of(r) + ".npz"))
        c = {k: d[k] for k in ("ra", "dec", "mag", "sigmag", "snr", "sharp", "chi")}
        c["syn"] = np.full(len(c["ra"]), -1)
        c["xyz"] = unit(c["ra"], c["dec"])
        cats.append(c)
    n_syn = inject(exps, cats) if SYN is not None else 0
    for k, (r, c) in enumerate(zip(exps, cats)):
        n = len(c["ra"])
        tmid = r["obsjd"] + 15.0 / 86400.0
        for col in ("ra", "dec", "mag", "sigmag", "snr", "sharp", "chi", "syn"):
            cols[col].append(c[col])
        cols["t"].append(np.full(n, tmid))
        cols["exp"].append(np.full(n, k, dtype=np.int32))
    if not cols["ra"]:
        return key, [], dict(n=0)
    a = {c: np.concatenate(v) for c, v in cols.items()}
    a["night"] = night_of(a["t"])
    xyz = unit(a["ra"], a["dec"])
    tree = cKDTree(xyz)
    # stationary: a neighbour within 2" on another night
    pairs = tree.query_pairs(STAT_R * ARC, output_type="ndarray")
    stat = np.zeros(len(xyz), bool)
    if len(pairs):
        other = a["night"][pairs[:, 0]] != a["night"][pairs[:, 1]]
        stat[pairs[other, 0]] = True
        stat[pairs[other, 1]] = True
    n_cand0 = int((~stat).sum())
    field, rcid = (int(v) for v in key.split("_"))
    covered = np.zeros(len(xyz), bool)
    for filt in ("zg", "zr"):
        p = os.path.join(REF, f"{field:06d}_{rcid:02d}_{filt}.npz")
        if os.path.exists(p):
            d = np.load(p)
            rt = cKDTree(unit(d["ra"], d["dec"]))
            dd, _ = rt.query(xyz, distance_upper_bound=COVER_R * ARC)
            stat |= dd < STAT_R * ARC
            covered |= np.isfinite(dd)
    stat |= ~covered            # outside the reference footprint: cannot be vetted
    cand = np.where(~stat)[0]
    stats = dict(n=int(len(xyz)), n_exp=len(exps), n_cand0=n_cand0, n_cand=int(len(cand)), n_syn=n_syn,
                 n_syn_cand=int((a["syn"][cand] >= 0).sum()))
    tracklets = []
    for nt in np.unique(a["night"][cand]):
        idx = cand[a["night"][cand] == nt]
        if len(idx) < 2:
            continue
        t = a["t"][idx]
        dt_max = (t.max() - t.min()) * 24
        rmax = RATE_MAX * dt_max + TOL
        sub = cKDTree(xyz[idx])
        pp = sub.query_pairs(rmax * ARC, output_type="ndarray")
        if not len(pp):
            continue
        i, j = idx[pp[:, 0]], idx[pp[:, 1]]
        keep = a["exp"][i] != a["exp"][j]
        i, j = i[keep], j[keep]
        swap = a["t"][i] > a["t"][j]
        i, j = np.where(swap, j, i), np.where(swap, i, j)
        dt = (a["t"][j] - a["t"][i]) * 24
        sep = np.degrees(np.arccos(np.clip(np.sum(xyz[i] * xyz[j], 1), -1, 1))) * 3600
        ok = (dt > 0) & (sep <= RATE_MAX * dt + TOL) & (sep >= RATE_MIN * dt - TOL)
        i, j = i[ok], j[ok]
        # merge: try to extend each pair with detections in other exposures along the line
        seen = set()
        for p, q in zip(i, j):
            members = {int(p), int(q)}
            t0, t1 = a["t"][p], a["t"][q]
            v = (xyz[q] - xyz[p]) / (t1 - t0)
            others = idx[(a["exp"][idx] != a["exp"][p]) & (a["exp"][idx] != a["exp"][q])]
            if len(others):
                pred = xyz[p] + v * (a["t"][others] - t0)[:, None]
                d = np.linalg.norm(xyz[others] - pred, axis=1) / ARC
                for e in np.unique(a["exp"][others]):
                    m = (a["exp"][others] == e) & (d < TOL)
                    if m.any():
                        members.add(int(others[m][np.argmin(d[m])]))
            fs = frozenset(members)
            if fs in seen:
                continue
            seen.add(fs)
            mem = sorted(members, key=lambda m: a["t"][m])
            tracklets.append(dict(
                key=key, night=int(nt), t=[float(a["t"][m]) for m in mem],
                ra=[float(a["ra"][m]) for m in mem], dec=[float(a["dec"][m]) for m in mem],
                mag=[float(a["mag"][m]) for m in mem], snr=[float(a["snr"][m]) for m in mem],
                sharp=[float(a["sharp"][m]) for m in mem], syn=[int(a["syn"][m]) for m in mem],
                filt=[exps[a["exp"][m]]["filtercode"] for m in mem],
                expid=[exps[a["exp"][m]]["expid"] for m in mem]))
    # drop tracklets that are strict subsets of a longer one
    sets = [frozenset(zip(tr["expid"], np.round(tr["ra"], 7))) for tr in tracklets]
    holders = defaultdict(set)
    for k, s_ in enumerate(sets):
        for m in s_:
            holders[m].add(k)
    keep = []
    for k, s_ in enumerate(sets):
        common = set.intersection(*(holders[m] for m in s_)) - {k}
        if not any(len(sets[o]) > len(s_) for o in common):
            keep.append(k)
    tracklets = [tracklets[k] for k in keep]
    stats["n_trk"] = len(tracklets)
    return key, tracklets, stats


def main():
    exps = json.load(open(os.path.join(WORK, "exposures_good.json")))
    groups = defaultdict(list)
    for r in exps:
        groups[f"{r['field']}_{r['rcid']:02d}"].append(r)
    print(len(groups), "footprints", flush=True)
    out, allstats, t0 = [], {}, time.time()
    with ProcessPoolExecutor(int(sys.argv[1]) if len(sys.argv) > 1 else 4) as ex:
        for k, (key, trk, st) in enumerate(ex.map(footprint, sorted(groups.items()), chunksize=4)):
            out.extend(trk)
            allstats[key] = st
            if k % 200 == 0:
                print(k, key, st, len(out), f"{time.time() - t0:.0f}s", flush=True)
    json.dump(out, open(os.environ.get("TRK", os.path.join(WORK, "tracklets.json")), "w"))
    json.dump(allstats, open(os.environ.get("TRK", os.path.join(WORK, "tracklets.json")).replace(".json", "_stats.json"), "w"))
    tot = {c: sum(s.get(c, 0) for s in allstats.values()) for c in ("n", "n_cand", "n_trk")}
    print("total", tot, f"{time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
