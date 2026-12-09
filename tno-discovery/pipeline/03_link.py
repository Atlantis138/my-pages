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
MAX_GAP = 5                      # a link is seeded by two of its nights at most 5 days apart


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
    first = starts[:-1]
    last = starts[1:] - 1
    span = det_t[last] - det_t[first]                       # days
    sig_v = np.where(span > 0, np.sqrt(2) * 0.3 * ARC / np.maximum(span, 1e-6), np.inf)
    links = {}
    t0 = time.time()
    n_pairs_tot = 0
    for gi, g in enumerate(gammas):
        D = 1 / g
        P = R + D * det_u - R_ref
        w = P / np.linalg.norm(P, axis=1)[:, None]
        wm = np.add.reduceat(w, first)
        wm /= np.linalg.norm(wm, axis=1)[:, None]
        vt = np.where(span[:, None] > 0, (w[last] - w[first]) / np.maximum(span, 1e-6)[:, None], 0.0)
        r_helio = D + 1.0
        omega = np.sqrt(2 * GM / r_helio) / D           # rad/day, escape-speed bound
        # a tracklet whose own motion (seen from the fixed point) is faster than allowed is skipped
        okv = np.linalg.norm(vt, axis=1) - 3 * sig_v <= omega
        idx_n = {n: np.where((night == n) & okv)[0] for n in nights}
        trees = {n: cKDTree(wm[i]) for n, i in idx_n.items() if len(i)}
        tmed = {n: float(np.median(t_mean[i])) for n, i in idx_n.items() if len(i)}
        for a_i, n1 in enumerate(nights):
            ia = idx_n[n1]
            if not len(ia):
                continue
            for n2 in nights[a_i + 1:]:
                if n2 - n1 > MAX_GAP:
                    break
                ib = idx_n[n2]
                if not len(ib):
                    continue
                r = omega * (n2 - n1 + 0.5) + TOL_SEARCH * ARC
                hits = trees[n2].query_ball_point(wm[ia], r)
                A = np.repeat(ia, [len(h) for h in hits])
                if not len(A):
                    continue
                B = ib[np.concatenate([np.asarray(h, int) for h in hits])]
                dt = t_mean[B] - t_mean[A]
                vel = (wm[B] - wm[A]) / dt[:, None]
                # consistency with each tracklet's own motion
                tol_v = lambda k: 3 * sig_v[k] + 2 * TOL_SEARCH * ARC / np.maximum(dt, 0.5)  # noqa
                ok = (np.linalg.norm(vel - vt[A], axis=1) <= tol_v(A)) & \
                     (np.linalg.norm(vel - vt[B], axis=1) <= tol_v(B)) & \
                     (np.linalg.norm(vel, axis=1) <= omega * 1.05)
                A, B, vel = A[ok], B[ok], vel[ok]
                n_pairs_tot += len(A)
                if not len(A):
                    continue
                extra = defaultdict(list)          # pair index -> matched tracklets on other nights
                for n3 in nights:
                    if n3 in (n1, n2) or n3 not in trees:
                        continue
                    pred = wm[A] + vel * (tmed[n3] - t_mean[A])[:, None]
                    pred /= np.linalg.norm(pred, axis=1)[:, None]
                    rr = omega * 0.3 + 3 * TOL_SEARCH * ARC
                    h3 = trees[n3].query_ball_point(pred, rr)
                    pi = np.repeat(np.arange(len(A)), [len(h) for h in h3])
                    if not len(pi):
                        continue
                    C = idx_n[n3][np.concatenate([np.asarray(h, int) for h in h3])]
                    pc = wm[A[pi]] + vel[pi] * (t_mean[C] - t_mean[A[pi]])[:, None]
                    pc /= np.linalg.norm(pc, axis=1)[:, None]
                    good = np.linalg.norm(wm[C] - pc, axis=1) < 3 * TOL_SEARCH * ARC
                    for p, c in zip(pi[good], C[good]):
                        extra[p].append(c)
                for p, cs in extra.items():
                    a, b = A[p], B[p]
                    mem = [a, b] + cs
                    idx = np.concatenate([np.arange(starts[m], starts[m + 1]) for m in mem])
                    res, _ = line_fit(det_t[idx], w[idx])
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
            print(f"gamma {gi}/{len(gammas)} D={D:6.1f}  pairs {n_pairs_tot}  links so far {len(links)}  "
                  f"{time.time() - t0:.0f}s", flush=True)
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
