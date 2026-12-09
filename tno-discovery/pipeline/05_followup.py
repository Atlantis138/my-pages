"""Step 5: follow-up.  Predict, search, refit -- first within the 2020 season,
then in the other ZTF seasons (2018-2025), each success shrinking the
uncertainty for the next jump.

Detections come from ZTF's PSF catalogs of the quadrants that cover the
predicted position.  A night is accepted only if
  * the image passes the same quality test as in the survey (<= 15% of its
    sources without a reference counterpart),
  * two exposures that night both show a source that is not in the deep
    reference catalog, at positions consistent with each other and with the
    predicted motion between the two exposures (1.5"),
  * the offset from the nominal prediction is within the predicted
    uncertainty (Mahalanobis < 4, with a 2" floor),
  * the orbit refitted with the new night has chi^2/dof < 2 and no new
    residual above 3.5 sigma.
Precise astrometry (our own Gaia DR3 calibration) comes in step 6.
"""
import os
import io
import csv
import sys
import json
import time
import zlib
import subprocess
import urllib.parse
import urllib.request
from collections import defaultdict

import numpy as np
from scipy.optimize import least_squares
from scipy.spatial import cKDTree
from astropy.io import fits

from common import WORK, IBE, product_base, radec_offset, night_of
import orbit as ob

FU = os.path.join(WORK, "fu_psf")
REF = os.path.join(WORK, "ref")
ARC = np.radians(1 / 3600)
SIG_FLOOR = 0.08
SIG_VR = 1.5 / 1731.456836
JD_MIN, JD_MAX = 2458194.5, 2461040.5        # ZTF public data: 2018-03 .. 2025-12
ELONG_MIN = 75.0
MAX_FRAC = 0.15


# ------------------------------------------------------------------ data access
def ibe_query(ra, dec, jd1, jd2):
    q = urllib.parse.urlencode({"POS": f"{ra:.5f},{dec:.5f}", "ct": "csv",
                                "WHERE": f"obsjd>{jd1} AND obsjd<{jd2} AND exptime=30"})
    for k in range(6):
        try:
            data = urllib.request.urlopen(f"{IBE}/search/ztf/products/sci?{q}", timeout=180).read().decode()
            return list(csv.DictReader(io.StringIO(data)))
        except Exception:  # noqa
            time.sleep(5 + 10 * k)
    return []


def curl(url, dst):
    for k in range(8):
        p = subprocess.run(["curl", "-s", "--max-time", "180", "-o", dst, "-w", "%{http_code}", url],
                           capture_output=True, text=True)
        code = p.stdout.strip()
        if p.returncode == 0 and code == "200":
            return True
        if code == "404":
            return False
        time.sleep(3 + 5 * k)
    return False


def psfcat(r):
    name = f"{r['filefracday']}_{int(r['field']):06d}_{r['filtercode']}_q{int(r['rcid']):02d}"
    dst = os.path.join(FU, name + ".npz")
    if not os.path.exists(dst):
        tmp = dst + ".fits"
        if not curl(product_base(r) + "_psfcat.fits", tmp):
            np.savez(dst, ra=np.zeros(0), dec=np.zeros(0), mag=np.zeros(0), snr=np.zeros(0), zp=np.nan)
        else:
            with fits.open(tmp) as h:
                d, zp = h[1].data, float(h[0].header.get("MAGZP", np.nan))
                m = (d["flags"] == 0) & (d["snr"] >= 4.0)
                np.savez(dst, ra=d["ra"][m].astype(float), dec=d["dec"][m].astype(float),
                         mag=(d["mag"][m] + zp).astype(np.float32), snr=d["snr"][m].astype(np.float32), zp=zp)
            os.remove(tmp)
    return np.load(dst)


def refcat(field, rcid, filt):
    dst = os.path.join(REF, f"{field:06d}_{rcid:02d}_{filt}.npz")
    if not os.path.exists(dst):
        ccd, q = rcid // 4 + 1, rcid % 4 + 1
        url = (f"{IBE}/data/ztf/products/ref/{field // 1000:03d}/field{field:06d}/{filt}/ccd{ccd:02d}/q{q}/"
               f"ztf_{field:06d}_{filt}_c{ccd:02d}_q{q}_refpsfcat.fits")
        tmp = dst + ".fits"
        if not curl(url, tmp):
            np.savez(dst, ra=np.zeros(0), dec=np.zeros(0))
        else:
            with fits.open(tmp) as h:
                np.savez(dst, ra=h[1].data["ra"].astype(float), dec=h[1].data["dec"].astype(float))
            os.remove(tmp)
    return np.load(dst)


_QUAL = {}


def image_quality(c, ref):
    """Fraction of catalog sources (inside the reference footprint) with no reference
    counterpart within 2": the same per-image test as in 02a_quality.py."""
    key = (len(c["ra"]), float(c["ra"][0]) if len(c["ra"]) else 0.0)
    if key in _QUAL:
        return _QUAL[key]
    xyz = unit(c["ra"], c["dec"])
    dmin = np.full(len(xyz), np.inf)
    for rc in ref:
        if len(rc["ra"]):
            d, _ = cKDTree(unit(rc["ra"], rc["dec"])).query(xyz, distance_upper_bound=30 * ARC)
            dmin = np.minimum(dmin, d)
    inside = np.isfinite(dmin)
    q = float(np.mean(dmin[inside] > 2 * ARC)) if inside.sum() > 50 else 1.0
    _QUAL[key] = q
    return q


def unit(ra, dec):
    ra, dec = np.radians(ra), np.radians(dec)
    return np.column_stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])


# ------------------------------------------------------------------ orbit
def obs_arrays(obs):
    jd = np.array([o["jd"] for o in obs])
    tdb, R, _ = ob.observer_state(jd)
    return dict(jd=jd, tdb=tdb, R=R, ra=np.array([o["ra"] for o in obs]), dec=np.array([o["dec"] for o in obs]),
                sig=np.array([o["sig"] for o in obs]))


def residuals(state, epoch, A):
    ra, dec, _ = ob.predict_radec(state, epoch, A["tdb"], A["R"])
    dra = ((ra - A["ra"] + 180) % 360 - 180) * np.cos(np.radians(A["dec"])) * 3600
    return dra, (dec - A["dec"]) * 3600


def fit_orbit(obs, state0, epoch):
    """6-parameter least squares (barycentric two-body).  While the arc is shorter than
    60 days a weak prior (1.5 km/s) on the heliocentric radial velocity is kept."""
    A = obs_arrays(obs)
    arc = A["jd"].max() - A["jd"].min()
    sun = ob.sun_position([epoch])[0]

    def res(s):
        dra, ddec = residuals(s, epoch, A)
        r = np.concatenate([dra / A["sig"], ddec / A["sig"]])
        if arc < 60:
            rv = s[:3] - sun
            r = np.append(r, np.dot(s[3:], rv) / np.linalg.norm(rv) / SIG_VR)
        return r
    sol = least_squares(res, state0, x_scale=np.r_[np.full(3, 1e-3), np.full(3, 1e-5)], method="lm",
                        max_nfev=2000)
    dra, ddec = residuals(sol.x, epoch, A)
    chi2 = float(np.sum((dra / A["sig"]) ** 2 + (ddec / A["sig"]) ** 2))
    dof = max(1, 2 * len(obs) - 6)
    try:
        cov = np.linalg.inv(sol.jac.T @ sol.jac) * max(1.0, chi2 / dof)
    except np.linalg.LinAlgError:
        cov = np.eye(6) * 1e-10
    return sol.x, cov, chi2, dof, dra / A["sig"], ddec / A["sig"]


def predict_family(state, cov, epoch, jd, n=150, seed=0):
    rng = np.random.default_rng(seed)
    tdb, R, _ = ob.observer_state(np.atleast_1d(jd))
    S = rng.multivariate_normal(state, cov, n, method="eigh")
    ra0, dec0, d0 = ob.predict_radec(state, epoch, tdb, R)
    off = np.empty((n, len(tdb), 2))
    for k, s in enumerate(S):
        ra, dec, _ = ob.predict_radec(s, epoch, tdb, R)
        off[k, :, 0], off[k, :, 1] = radec_offset(ra0, dec0, ra, dec)
    return ra0, dec0, d0, off


def elongation(state, epoch, jd):
    tdb, R, _ = ob.observer_state(np.atleast_1d(jd))
    ra, dec, _ = ob.predict_radec(state, epoch, tdb, R)
    sun = ob.sun_position(tdb) - R
    u_ = unit(ra, dec)
    return np.degrees(np.arccos(np.sum(u_ * sun, 1) / np.linalg.norm(sun, axis=1)))


# ------------------------------------------------------------------ search
def search_window(state, cov, epoch, jd1, jd2, have_nights, max_nights=10):
    """Look for the body in [jd1, jd2].  Returns a list of candidate night detections:
    dict(night, dets=[(jd, ra, dec, mag, snr, filt, field, rcid, seeing)], maha)."""
    jgrid = np.arange(jd1, jd2 + 1e-6, 2.0)
    ra0, dec0, _, off = predict_family(state, cov, epoch, jgrid)
    spread = np.sqrt(np.max(np.sum(off ** 2, 2), 0))           # arcsec, per grid time
    if np.max(spread) > 3 * 3600:
        return None, float(np.max(spread))
    # query exposures: points along the uncertainty region, one query per ~8 days
    rows = {}
    for c0 in np.arange(jd1, jd2, 8.0):
        c1 = min(jd2, c0 + 8.0)
        k = np.argmin(np.abs(jgrid - 0.5 * (c0 + c1)))
        pts = [(0.0, 0.0)]
        if spread[k] > 1200:
            # sample the family's offsets at ~0.4 deg spacing
            o = off[:, k, :]
            sel = o[np.argsort(o[:, 0])][:: max(1, len(o) // int(spread[k] / 1200 + 1))]
            pts += [tuple(p) for p in sel]
        for dx, dy in pts:
            dec = dec0[k] + dy / 3600
            ra = ra0[k] + dx / 3600 / np.cos(np.radians(dec))
            for r in ibe_query(ra % 360, dec, c0, c1):
                # image status bits are not used: from 2023 most images carry a flag
                # (bit 22) although their catalogs are fine; quality is tested below
                rows[(r["filefracday"], r["field"], r["rcid"])] = r
    by_night = defaultdict(list)
    for r in rows.values():
        n = int(night_of(float(r["obsjd"])))
        if n not in have_nights:
            by_night[n].append(r)
    nights = sorted(by_night, key=lambda n: -len({x["filefracday"] for x in by_night[n]}))
    # prefer nights with >= 2 exposures, spread over the window
    nights = [n for n in nights if len({x["filefracday"] for x in by_night[n]}) >= 2]
    if len(nights) > max_nights:
        nights = sorted(nights)
        nights = [nights[i] for i in np.linspace(0, len(nights) - 1, max_nights).round().astype(int)]
    out = []
    for n in sorted(nights):
        exps = sorted(by_night[n], key=lambda r: float(r["obsjd"]))
        jds = np.array([float(r["obsjd"]) + 15 / 86400 for r in exps])
        pra, pdec, _, poff = predict_family(state, cov, epoch, jds, n=150, seed=n % 1000)
        dets = []
        for k, r in enumerate(exps):
            c = psfcat(r)
            if not len(c["ra"]):
                continue
            o = poff[:, k, :]
            C = np.cov(o.T) + np.eye(2) * 2.0 ** 2
            dx, dy = radec_offset(pra[k], pdec[k], c["ra"], c["dec"])
            Ci = np.linalg.inv(C)
            m2 = Ci[0, 0] * dx * dx + 2 * Ci[0, 1] * dx * dy + Ci[1, 1] * dy * dy
            near = np.where(m2 < 16)[0]
            if not len(near):
                continue
            ref = [refcat(int(r["field"]), int(r["rcid"]), f) for f in ("zg", "zr")]
            if image_quality(c, ref) > MAX_FRAC:
                continue
            xyz = unit(c["ra"][near], c["dec"][near])
            static = np.zeros(len(near), bool)
            covered = np.zeros(len(near), bool)
            for rc in ref:
                if len(rc["ra"]):
                    d, _ = cKDTree(unit(rc["ra"], rc["dec"])).query(xyz, distance_upper_bound=30 * ARC)
                    static |= d < 2 * ARC
                    covered |= np.isfinite(d)
            for i, s, cv in zip(near, static, covered):
                if s or not cv:
                    continue
                dets.append(dict(k=k, jd=float(jds[k]), ra=float(c["ra"][i]), dec=float(c["dec"][i]),
                                 mag=float(c["mag"][i]), snr=float(c["snr"][i]), filt=r["filtercode"],
                                 field=int(r["field"]), rcid=int(r["rcid"]), seeing=float(r["seeing"]),
                                 dx=float(dx[i]), dy=float(dy[i]), m2=float(m2[i]),
                                 expid=r["filefracday"]))
        # within-night pairs: same offset from the (moving) prediction within 1.5"
        pairs = []
        for a in range(len(dets)):
            for b in range(a + 1, len(dets)):
                da, db = dets[a], dets[b]
                if da["k"] == db["k"] or abs(da["jd"] - db["jd"]) * 86400 < 1:
                    continue
                if np.hypot(da["dx"] - db["dx"], da["dy"] - db["dy"]) < 1.5:
                    pairs.append((da["m2"] + db["m2"], a, b))
        if not pairs:
            continue
        pairs.sort()
        for _, a, b in pairs[:5]:
            out.append(dict(night=n, dets=[dets[a], dets[b]], maha=float(np.sqrt(0.5 * (dets[a]["m2"] + dets[b]["m2"])))))
    return out, float(np.max(spread))


def det_obs(d, stage):
    return dict(jd=d["jd"], ra=d["ra"], dec=d["dec"], mag=d["mag"], snr=d["snr"], filt=d["filt"],
                field=d["field"], rcid=d["rcid"], expid=d["expid"],
                sig=float(np.hypot(SIG_FLOOR, 0.6 * d["seeing"] / d["snr"])), stage=stage)


def try_add(obs, state, epoch, cands):
    """Greedy: test candidate night-pairs in order of Mahalanobis distance; keep those
    that leave the fit healthy."""
    added = []
    nights_done = set()
    for c in sorted(cands, key=lambda c: c["maha"]):
        if c["night"] in nights_done:
            continue
        new = obs + [det_obs(d, "followup") for d in c["dets"]]
        s, cov, chi2, dof, rx, ry = fit_orbit(new, state, epoch)
        nr = np.hypot(rx[-2:], ry[-2:])
        if chi2 / dof < 2.0 and nr.max() < 3.5:
            obs, state = new, s
            nights_done.add(c["night"])
            added.append(c["night"])
    return obs, state, added


def run(cand, log):
    obs = [dict(jd=float(j), ra=float(r), dec=float(d), mag=float(m), snr=float(s), filt=f,
                sig=float(g), stage="discovery")
           for j, r, d, m, s, f, g in zip(cand["obs"]["jd"], cand["obs"]["ra"], cand["obs"]["dec"],
                                          cand["obs"]["mag"], cand["obs"]["snr"], cand["obs"]["filt"],
                                          cand["obs"]["sig"])]
    kbest = int(np.argmin([r["chi2"] for r in cand["rows"]]))
    state, epoch = np.array(cand["rows"][kbest]["state"]), cand["rows"][kbest]["epoch"]
    state, cov, chi2, dof, *_ = fit_orbit(obs, state, epoch)
    t_c = 0.5 * (min(o["jd"] for o in obs) + max(o["jd"] for o in obs))
    # within-season steps, then other seasons ordered by distance in time
    steps = [15, 30, 60, 100]
    seasons = sorted(range(2018, 2026), key=lambda y: abs(y - 2020))
    plan = []
    for s in steps:
        plan += [("fwd", s), ("bwd", s)]
    for y in seasons:
        if y != 2020:
            plan.append(("season", y))
    for kind, val in plan:
        jd = np.array([o["jd"] for o in obs])
        if kind == "fwd":
            j1, j2 = jd.max() + 0.5, t_c + val
        elif kind == "bwd":
            j1, j2 = t_c - val, jd.min() - 0.5
        else:
            # +-50 days around the date of best elongation in that year
            grid = t_c + 365.25 * (val - 2020) + np.arange(-120, 121, 5.0)
            el = elongation(state, epoch, grid)
            mid = grid[np.argmax(el)]
            j1, j2 = mid - 50, mid + 50
        j1, j2 = max(j1, JD_MIN), min(j2, JD_MAX)
        if j2 - j1 < 2:
            continue
        el = elongation(state, epoch, np.array([j1, j2]))
        if el.min() < ELONG_MIN:
            # trim to the observable part
            grid = np.arange(j1, j2, 2.0)
            ok = elongation(state, epoch, grid) > ELONG_MIN
            if not ok.any():
                continue
            j1, j2 = grid[ok].min(), grid[ok].max()
        have = {int(night_of(o["jd"])) for o in obs}
        cands, spread = search_window(state, cov, epoch, j1, j2, have)
        if cands is None:
            log.append(dict(step=f"{kind} {val}", jd1=j1, jd2=j2, spread=spread, result="too uncertain"))
            print(f"   {kind} {val}: spread {spread / 3600:.1f} deg, skipped", flush=True)
            continue
        obs, state, added = try_add(obs, state, epoch, cands)
        state, cov, chi2, dof, *_ = fit_orbit(obs, state, epoch)
        el_ = ob.state_to_elements(state, epoch)
        log.append(dict(step=f"{kind} {val}", jd1=j1, jd2=j2, spread=spread, n_cand=len(cands),
                        nights_added=added, n_obs=len(obs), chi2_dof=chi2 / dof,
                        a=float(el_["a"]), e=float(el_["e"]), i=float(el_["i"])))
        print(f"   {kind} {val}: spread {spread:.0f}\"  candidates {len(cands)}  +{len(added)} nights  "
              f"n={len(obs)}  arc {np.ptp([o['jd'] for o in obs]):.0f} d  chi2/dof {chi2 / dof:.2f}  "
              f"a {el_['a']:.2f} e {el_['e']:.3f} i {el_['i']:.2f}", flush=True)
    return obs, state, cov, epoch, chi2, dof


def main():
    os.makedirs(FU, exist_ok=True)
    rg = json.load(open(os.path.join(WORK, "ranging.json")))
    only = [int(x) for x in sys.argv[1:]]
    os.makedirs(os.path.join(WORK, "followup"), exist_ok=True)
    for c in rg:
        if not c["accept"] or (only and c["link"] not in only):
            continue
        print(f"link {c['link']}: mag {c['mag']:.1f}, rho {c['rho_best']:.1f} AU", flush=True)
        log = []
        obs, state, cov, epoch, chi2, dof = run(c, log)
        el = ob.state_to_elements(state, epoch)
        json.dump(dict(link=c["link"], obs=obs, state=state.tolist(), cov=cov.tolist(), epoch=epoch,
                       chi2=chi2, dof=dof, elements={k: float(v) for k, v in el.items()}, log=log),
                  open(os.path.join(WORK, "followup", f"link{c['link']:03d}.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
