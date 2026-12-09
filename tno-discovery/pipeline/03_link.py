"""Step 3: link intra-night tracklets across nights.

For a trial geocentric distance D (grid 15-200 AU), each detection is turned
into a 3-D position P = R_obs + D * u (u: observed direction, R_obs: the
observatory's barycentric position) and viewed from one fixed point R_ref.
Seen from a fixed point, the observer's own motion (Earth's orbit and rotation)
is gone and a distant body drifts slowly along a nearly straight line.  Links
need >= 3 nights and every detection within 1 arcsec of the straight-line fit
(pre-registered).  The search runs with a slightly looser 1.5 arcsec, and the
final cut is applied afterwards.
"""
import os
import json
import time
from collections import defaultdict

import numpy as np
from scipy.spatial import cKDTree
from astropy.time import Time
from astropy.coordinates import EarthLocation, get_body_barycentric
import astropy.units as u

from common import WORK, OBS_LAT, OBS_LON, OBS_ALT

ARC = np.radians(1 / 3600)
GM = 2.959122082855911e-4        # AU^3/day^2
AU_KM = 1.495978707e8
D_MIN, D_MAX = 15.0, 200.0
G_STEP = 6e-4                    # step in 1/D (1/AU)
TOL_SEARCH, TOL_FINAL = 1.5, 1.0
MIN_NIGHTS = 3


def observer_bary(t):
    """Barycentric ICRS position (AU) of Palomar at JD(UTC) array t."""
    tt = Time(t, format="jd", scale="utc")
    loc = EarthLocation.from_geodetic(OBS_LON * u.deg, OBS_LAT * u.deg, OBS_ALT * u.m)
    pos, _ = loc.get_gcrs_posvel(tt)
    return (get_body_barycentric("earth", tt).xyz + pos.xyz).to(u.AU).value.T


def unit(ra, dec):
    ra, dec = np.radians(ra), np.radians(dec)
    return np.column_stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])


def line_fit(t, v):
    """Least-squares straight line in 3-D through unit vectors v(t); returns max residual (arcsec)."""
    A = np.column_stack([np.ones_like(t), t - t.mean()])
    coef, *_ = np.linalg.lstsq(A, v, rcond=None)
    pred = A @ coef
    pred /= np.linalg.norm(pred, axis=1)[:, None]
    res = np.linalg.norm(v - pred, axis=1) / ARC
    return res, coef


def main():
    trk = json.load(open(os.environ.get("TRK", os.path.join(WORK, "tracklets.json"))))
    print(len(trk), "tracklets", flush=True)
    # flatten detections
    det_t = np.concatenate([tr["t"] for tr in trk])
    det_u = unit(np.concatenate([tr["ra"] for tr in trk]), np.concatenate([tr["dec"] for tr in trk]))
    det_k = np.concatenate([[k] * len(tr["t"]) for k, tr in enumerate(trk)])
    t_ref = 0.5 * (det_t.min() + det_t.max())
    R = observer_bary(det_t)
    R_ref = observer_bary(np.array([t_ref]))[0]
    night = np.array([tr["night"] for tr in trk])
    nights = np.unique(night)
    starts = np.concatenate([[0], np.cumsum([len(tr["t"]) for tr in trk])])
    t_mean = np.array([np.mean(tr["t"]) for tr in trk])

    gammas = np.arange(1 / D_MAX, 1 / D_MIN + G_STEP, G_STEP)
    links = {}
    t0 = time.time()
    for gi, g in enumerate(gammas):
        D = 1 / g
        P = R + D * det_u - R_ref
        w = P / np.linalg.norm(P, axis=1)[:, None]
        # tracklet mean direction in the corrected frame
        wm = np.add.reduceat(w, starts[:-1])
        wm /= np.linalg.norm(wm, axis=1)[:, None]
        r_helio = D + 1.0
        omega = np.sqrt(2 * GM / r_helio) / D           # rad/day, escape speed bound
        trees = {n: (np.where(night == n)[0], cKDTree(wm[night == n])) for n in nights}
        for a_i, n1 in enumerate(nights):
            ia, _ = trees[n1]
            if not len(ia):
                continue
            for n2 in nights[a_i + 1:]:
                ib, tb = trees[n2]
                if not len(ib):
                    continue
                dtn = n2 - n1 + 0.5
                r = omega * dtn + TOL_SEARCH * ARC
                hits = tb.query_ball_point(wm[ia], r)
                for a, hl in zip(ia, hits):
                    for hb in hl:
                        b = ib[hb]
                        dt = t_mean[b] - t_mean[a]
                        vel = (wm[b] - wm[a]) / dt
                        members, ns = [a, b], {n1, n2}
                        for n3 in nights:
                            if n3 in ns:
                                continue
                            ic, tc = trees[n3]
                            if not len(ic):
                                continue
                            # predict at the mean time of night n3 (approx) for each tracklet there
                            pred = wm[a] + vel * (n3 + 0.3 - t_mean[a] + 0.2 * 0)
                            pred /= np.linalg.norm(pred)
                            cand = tc.query_ball_point(pred, omega * 0.3 + 30 * ARC)
                            for hc in cand:
                                c = ic[hc]
                                pc = wm[a] + vel * (t_mean[c] - t_mean[a])
                                pc /= np.linalg.norm(pc)
                                if np.linalg.norm(wm[c] - pc) < 3 * TOL_SEARCH * ARC:
                                    members.append(c)
                                    ns.add(n3)
                        if len(ns) < MIN_NIGHTS:
                            continue
                        idx = np.concatenate([np.arange(starts[m], starts[m + 1]) for m in members])
                        res, _ = line_fit(det_t[idx], w[idx])
                        # iteratively drop the worst tracklet while the fit is bad
                        mem = list(members)
                        while res.max() > TOL_SEARCH and len(mem) > 2:
                            worst = det_k[idx][np.argmax(res)]
                            mem.remove(worst)
                            idx = np.concatenate([np.arange(starts[m], starts[m + 1]) for m in mem])
                            res, _ = line_fit(det_t[idx], w[idx])
                        if len({night[m] for m in mem}) < MIN_NIGHTS or res.max() > TOL_SEARCH:
                            continue
                        key = tuple(sorted(int(m) for m in mem))
                        rms = float(np.sqrt(np.mean(res ** 2)))
                        if key not in links or rms < links[key]["rms"]:
                            links[key] = dict(tracklets=list(key), D=float(D), rms=rms, max=float(res.max()),
                                              nights=sorted(int(night[m]) for m in set(mem)))
        if gi % 10 == 0:
            print(f"gamma {gi}/{len(gammas)} D={D:6.1f}  links so far {len(links)}  {time.time() - t0:.0f}s",
                  flush=True)
    # collapse links that are subsets of others
    keys = sorted(links, key=len, reverse=True)
    final = []
    for k in keys:
        s = set(k)
        if any(s <= set(f["tracklets"]) for f in final):
            continue
        final.append(links[k])
    for f in final:
        f["n_nights"] = len(set(f["nights"]))
        f["pass_final"] = f["max"] <= TOL_FINAL
        mags = np.concatenate([trk[m]["mag"] for m in f["tracklets"]])
        f["mag"] = float(np.median(mags))
        tt = np.concatenate([trk[m]["t"] for m in f["tracklets"]])
        rr = np.concatenate([trk[m]["ra"] for m in f["tracklets"]])
        dd = np.concatenate([trk[m]["dec"] for m in f["tracklets"]])
        f["ra0"], f["dec0"], f["t0"] = float(rr[np.argmin(tt)]), float(dd[np.argmin(tt)]), float(tt.min())
    final.sort(key=lambda f: (-f["n_nights"], f["rms"]))
    json.dump(dict(t_ref=t_ref, links=final), open(os.environ.get("LINKS", os.path.join(WORK, "links.json")), "w"), indent=1)
    print(len(final), "links;", sum(f["pass_final"] for f in final), "pass the 1\" cut")
    for f in final[:30]:
        print(f"{f['n_nights']} nights  D~{f['D']:6.1f}  rms {f['rms']:.2f}  max {f['max']:.2f}  "
              f"mag {f['mag']:.1f}  ra {f['ra0']:.3f} dec {f['dec0']:.3f}")


if __name__ == "__main__":
    main()
