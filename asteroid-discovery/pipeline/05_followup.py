"""Step 6b: follow-up / recovery and orbit improvement.

Starting from the two-night discovery, predict where each object is on
other nights, fetch the ZTF exposures that cover the prediction (any field,
via the IRSA image search), cut out the region around it, measure the
cutout against Gaia DR3, look for a moving source at the predicted spot,
refit the orbit, and repeat outward in time while the prediction stays
tight.  This is exactly how a fresh discovery is turned into a secure orbit.

Usage: python 05_followup.py [obj ...] [--days N]
Output: work/followup/objNN.json
"""
import os
import sys
import json
import time
import subprocess
import urllib.parse
import urllib.request
import io
import csv
import numpy as np
from astropy.table import Table
from astropy.io import fits
from scipy.optimize import least_squares

from common import WORK, load_frames, night_of
import orbit as ob
import importlib
ext = importlib.import_module("01_extract")
rng_mod = importlib.import_module("04_ranging")

FU = os.path.join(WORK, "followup")
CUT = os.path.join(WORK, "cutouts")
IBE = "https://irsa.ipac.caltech.edu/ibe"
MAX_SPREAD = 1500.0     # arcsec: don't search nights where the prediction is looser than this


# ---------------------------------------------------------------- orbit fit
def fit_orbit(obs, state0, ep0):
    """6-parameter least-squares fit of a heliocentric state at a fixed epoch.
    Returns state, epoch, covariance, normalised residuals, chi2."""
    t_ref = float(np.round(np.mean(obs["tdb"]), 1))
    r, v = ob.kepler_prop(np.array(state0[:3]), np.array(state0[3:]), [t_ref - ep0])
    x0 = np.concatenate([r[0], v[0]])

    def res(x):
        return rng_mod.residuals_state(x, t_ref, obs)
    sol = least_squares(res, x0, x_scale=[1e-4] * 3 + [1e-6] * 3, method="lm")
    J = sol.jac
    dof = max(1, len(sol.fun) - 6)
    chi2 = float(np.sum(sol.fun ** 2))
    try:
        cov = np.linalg.inv(J.T @ J) * max(1.0, chi2 / dof)
    except np.linalg.LinAlgError:
        cov = None
    return sol.x, t_ref, cov, sol.fun, chi2


def sample_states(fit, n=300, seed=1):
    st, ep, cov = fit["state"], fit["epoch"], fit["cov"]
    rs = np.random.default_rng(seed)
    S = rs.multivariate_normal(st, cov, size=n)
    return [(s, ep) for s in S]


def predict(states, jd_utc):
    """Predicted RA/Dec of a family of (state, epoch) at one UTC time."""
    tdb, R, _ = ob.observer_state([jd_utc])
    out = []
    for st, ep in states:
        ra, dec, _ = ob.predict_radec(np.asarray(st), ep, tdb, R)
        out.append((ra[0], dec[0]))
    return np.array(out)


def spread_of(P, nominal):
    dx = ((P[:, 0] - nominal[0] + 180) % 360 - 180) * np.cos(np.radians(nominal[1])) * 3600
    dy = (P[:, 1] - nominal[1]) * 3600
    return dx, dy


# ---------------------------------------------------------------- data access
def ibe_query(ra, dec, jd1, jd2):
    q = urllib.parse.urlencode({"POS": f"{ra:.5f},{dec:.5f}", "ct": "csv",
                                "WHERE": f"obsjd>{jd1} AND obsjd<{jd2}"})
    for k in range(4):
        try:
            data = urllib.request.urlopen(f"{IBE}/search/ztf/products/sci?{q}", timeout=120).read().decode()
            return list(csv.DictReader(io.StringIO(data)))
        except Exception as e:  # noqa
            time.sleep(2 + 3 * k)
    return []


def product_base(r):
    ffd = r["filefracday"]
    return (f"{IBE}/data/ztf/products/sci/{ffd[:4]}/{ffd[4:8]}/{ffd[8:]}/"
            f"ztf_{ffd}_{int(r['field']):06d}_{r['filtercode']}_c{int(r['ccdid']):02d}_o_q{r['qid']}")


def fetch_cutout(r, ra, dec, size_arcmin):
    base = product_base(r)
    name = os.path.basename(base) + f"_{ra:.4f}_{dec:.4f}_{size_arcmin:.0f}"
    sci = os.path.join(CUT, name + "_sci.fits")
    msk = os.path.join(CUT, name + "_msk.fits")
    for url, dst in [(base + "_sciimg.fits", sci), (base + "_mskimg.fits", msk)]:
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            continue
        full = f"{url}?center={ra:.5f},{dec:.5f}&size={size_arcmin:.1f}arcmin&gzip=false"
        for k in range(4):
            p = subprocess.run(["curl", "-sf", "--max-time", "180", "-o", dst, full])
            if p.returncode == 0:
                break
            time.sleep(2 + 3 * k)
        else:
            return None
    return name, sci, msk


def gaia_cone(ra, dec, radius_deg):
    q = (f"SELECT source_id, ra, dec, ra_error, dec_error, pmra, pmdec, parallax, ref_epoch, "
         f"phot_g_mean_mag, phot_bp_mean_mag, phot_rp_mean_mag, ruwe FROM gaiadr3.gaia_source "
         f"WHERE 1=CONTAINS(POINT('ICRS',ra,dec), CIRCLE('ICRS',{ra:.5f},{dec:.5f},{radius_deg:.4f})) "
         f"AND phot_g_mean_mag BETWEEN 11 AND 20.5")
    data = urllib.parse.urlencode({"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "csv", "QUERY": q}).encode()
    for k in range(4):
        try:
            txt = urllib.request.urlopen("https://gea.esac.esa.int/tap-server/tap/sync", data=data,
                                         timeout=180).read().decode()
            t = Table.read(txt, format="csv")
            t = t[np.isfinite(t["pmra"]) & np.isfinite(t["pmdec"])]
            return t
        except Exception:  # noqa
            time.sleep(3 + 3 * k)
    raise RuntimeError("Gaia query failed")


# ---------------------------------------------------------------- per object
def ranging_family(rg, rows, n_per=25, seed=3):
    """Two-night orbit family: for every acceptable distance rho, the best fit plus
    draws from the covariance of the other five attributable parameters."""
    R0, V0, t0 = np.array(rg["R0"]), np.array(rg["V0"]), rg["t0"]
    rs = np.random.default_rng(seed)
    fam = []
    for r in rows:
        draws = [np.array(r["p"])] + list(rs.multivariate_normal(r["p"], r["cov5"], n_per))
        for p in draws:
            st, lt = ob.attributable_to_state((p[0], p[1], p[2], p[3], r["rho"], p[4]), R0, V0)
            fam.append((st, t0 - lt))
    return fam


def obs_from_list(L):
    jd = np.array([o["jd"] for o in L])
    tdb, R, _ = ob.observer_state(jd)
    return dict(ra=np.array([o["ra"] for o in L]), dec=np.array([o["dec"] for o in L]), jd=jd, tdb=tdb, R=R,
                sig=np.array([o["sig"] for o in L]))


def run_object(rg, D, frames, days):
    n = rg["obj"]
    os.makedirs(FU, exist_ok=True)
    log = []

    def say(s):
        print(f"[obj{n:02d}] {s}", flush=True)
        log.append(s)

    # discovery detections
    L = []
    for i in rg["ids"]:
        k = int(D["frame"][i])
        L.append(dict(jd=float(D["jd"][i]), ra=float(D["ra"][i]), dec=float(D["dec"][i]),
                      sig=float(rng_mod.astrometric_sigma(D["snr"][i], frames[k]["seeing"])),
                      mag=float(D["mag"][i]), magerr=float(D["magerr"][i]), snr=float(D["snr"][i]),
                      filt=str(D["filt"][i]), seeing=frames[k]["seeing"], night=night_of(D["jd"][i]),
                      source=os.path.basename(frames[k]["base"]), x=float(D["x"][i]), y=float(D["y"][i]),
                      stage="discovery"))
    mag0 = float(np.median([o["mag"] for o in L]))
    rows = [r for r, ok in zip(rg["rows"], rg["ok"]) if ok]
    best = min(rows, key=lambda r: r["chi2"])
    fit = None
    family = ranging_family(rg, rows)

    def refit():
        nonlocal fit, family
        obs = obs_from_list(L)
        st0, ep0 = (fit["state"], fit["epoch"]) if fit else (np.array(best["state"]), best["epoch"])
        st, ep, cov, resn, chi2 = fit_orbit(obs, st0, ep0)
        nn = len(set(o["night"] for o in L))
        fit = dict(state=st, epoch=ep, cov=cov, chi2=chi2, n=len(L), nights=nn)
        if nn >= 3 and cov is not None:
            family = sample_states(fit)
        return resn

    disc_nights = sorted(set(o["night"] for o in L))
    center = 0.5 * (disc_nights[0] + disc_nights[-1])
    cand_nights = [int(center + d) for d in range(-days, days + 1)]
    cand_nights = [c for c in cand_nights if c not in disc_nights]
    cand_nights.sort(key=lambda c: abs(c - center))
    done, postponed = set(), set()
    if len(disc_nights) >= 3:
        refit()
    progress = True
    while progress:
        progress = False
        for night in cand_nights:
            if night in done:
                continue
            jd_mid = night + 0.83   # ~ local midnight at Palomar
            P = predict(family, jd_mid)
            nominal = predict([(fit["state"], fit["epoch"])], jd_mid)[0] if fit else \
                predict([(np.array(best["state"]), best["epoch"])], jd_mid)[0]
            dx, dy = spread_of(P, nominal)
            spread = float(np.max(np.hypot(dx, dy)))
            if spread > MAX_SPREAD:
                postponed.add(night)
                continue
            done.add(night)
            postponed.discard(night)
            rows_ibe = ibe_query(nominal[0], nominal[1], night + 0.5, night + 1.2)
            if not rows_ibe:
                continue
            new = []
            n_searched = 0
            for r in sorted(rows_ibe, key=lambda r: float(r["obsjd"])):
                jd_exp = float(r["obsjd"]) + float(r["exptime"]) / 2 / 86400
                if any(abs(o["jd"] - jd_exp) < 1e-4 for o in L):
                    continue
                P = predict(family, jd_exp)
                nom = predict([(fit["state"], fit["epoch"])], jd_exp)[0] if fit else \
                    predict([(np.array(best["state"]), best["epoch"])], jd_exp)[0]
                dx, dy = spread_of(P, nom)
                sp = float(np.max(np.hypot(dx, dy)))
                size = float(np.clip(2 * sp / 60 + 7, 8, 40))
                got = fetch_cutout(r, nom[0], nom[1], size)
                if got is None:
                    continue
                name, sci, msk = got
                catp = os.path.join(CUT, name + "_catd.fits")
                if not os.path.exists(catp):
                    try:
                        gpath = os.path.join(CUT, name + "_gaia.ecsv")
                        if os.path.exists(gpath):
                            g = Table.read(gpath)
                        else:
                            g = gaia_cone(nom[0], nom[1], size / 60 * 0.75)
                            g.write(gpath, overwrite=True)
                        ext.process_file(sci, msk, g, catp, name, r["filtercode"], bkg_box=64, deblend=True, verbose=False)
                    except Exception as e:  # noqa
                        say(f"  {r['obsdate'][:16]} extraction failed: {e}")
                        continue
                C = Table.read(catp)
                n_searched += 1
                cx, cy = spread_of(np.column_stack([C["ra"], C["dec"]]), nom)
                ok = (C["gaia_sep"] > 2.0) & (C["snr"] >= 4) & (C["badpix"] == 0) & ~C["edge"] & \
                     (np.abs(C["mag"] - mag0) < 1.2)
                if fit and fit["nights"] >= 3:
                    # Mahalanobis distance in the predicted 2-D distribution
                    cv = np.cov(np.vstack([dx, dy])) + np.eye(2) * 0.3 ** 2
                    ci = np.linalg.inv(cv)
                    dd = np.einsum("ij,jk,ik->i", np.column_stack([cx, cy]), ci, np.column_stack([cx, cy]))
                    score = np.sqrt(dd)
                    good = ok & (score < 5) & (np.hypot(cx, cy) < max(4.0, 5 * np.sqrt(np.trace(cv))))
                else:
                    # distance to the nearest member of the sampled two-night orbit family
                    d2 = (cx[:, None] - dx[None, :]) ** 2 + (cy[:, None] - dy[None, :]) ** 2
                    dmin = np.sqrt(d2.min(axis=1))
                    score = dmin
                    good = ok & (dmin < 2.5 + 0.05 * sp)
                idx = np.where(good)[0]
                if len(idx) == 0:
                    say(f"  {r['obsdate'][:16]} {r['filtercode']} spread {sp:7.1f}\"  not found "
                        f"(lim {r['maglimit'][:5]})")
                    continue
                j = idx[np.argmin(score[idx])]
                h = fits.getheader(catp, 1)
                o = dict(jd=float(h["JDMID"]), ra=float(C["ra"][j]), dec=float(C["dec"][j]),
                         sig=float(rng_mod.astrometric_sigma(C["snr"][j], float(r["seeing"]))),
                         mag=float(C["mag"][j]), magerr=float(C["magerr"][j]), snr=float(C["snr"][j]),
                         filt=r["filtercode"], seeing=float(r["seeing"]), night=night_of(float(h["JDMID"])),
                         source=name, x=float(C["x"][j]), y=float(C["y"][j]), stage="followup",
                         pred_off=[float(cx[j]), float(cy[j])], spread=sp,
                         field=int(r["field"]), rcid=int(r["rcid"]))
                new.append(o)
                say(f"  {r['obsdate'][:16]} {r['filtercode']} field {r['field']} spread {sp:7.1f}\"  FOUND "
                    f"offset {np.hypot(cx[j], cy[j]):6.1f}\" mag {o['mag']:.2f} snr {o['snr']:.0f}")
            if new:
                # While only two nights are known, one stray hit is too easy to get by chance
                # (another asteroid near the line of variations): demand two consistent detections.
                if (fit is None or fit["nights"] < 3) and len(new) < 2 and n_searched >= 2:
                    say(f"night {night}: only one of {n_searched} exposures matched -> not accepted")
                    continue
                saved = (list(L), fit, family)
                L.extend(new)
                resn = refit()
                m = len(L)
                rr = np.hypot(resn[:m], resn[m:])
                red = fit["chi2"] / max(1, 2 * m - 6)
                worst_new = max(rr[m - len(new):])
                if red > 2.0 or worst_new > 3.5:
                    say(f"night {night}: refit chi2/dof={red:.2f}, worst new residual {worst_new:.1f} sigma "
                        f"-> night rejected")
                    L[:] = saved[0]
                    fit, family = saved[1], saved[2]
                    continue
                # outlier rejection (never drop discovery points)
                for _ in range(3):
                    m = len(L)
                    rr = np.hypot(resn[:m], resn[m:])
                    bad = [i for i in range(m) if rr[i] > 4 and L[i]["stage"] != "discovery"]
                    if not bad:
                        break
                    for i in sorted(bad, reverse=True):
                        say(f"  reject {L[i]['source']} (residual {rr[i]:.1f} sigma)")
                        L.pop(i)
                    resn = refit()
                el = ob.state_to_elements(fit["state"], fit["epoch"])
                arc = max(o["jd"] for o in L) - min(o["jd"] for o in L)
                say(f"night {night}: +{len(new)} obs -> {len(L)} obs, {fit['nights']} nights, arc {arc:.1f} d, "
                    f"a={el['a']:.4f} e={el['e']:.4f} i={el['i']:.3f}  chi2/dof={fit['chi2'] / max(1, 2 * len(L) - 6):.2f}")
                progress = True
                break   # re-evaluate predictions from the improved orbit
    if fit is None:
        refit()
    el = ob.state_to_elements(fit["state"], fit["epoch"])
    res = {"obj": n, "obs": L, "state": fit["state"].tolist(), "epoch": fit["epoch"],
           "cov": fit["cov"].tolist() if fit["cov"] is not None else None, "chi2": fit["chi2"],
           "elements": {k: float(v) for k, v in el.items()}, "log": log}
    json.dump(res, open(os.path.join(FU, f"obj{n:02d}.json"), "w"), indent=1)
    return res


def main():
    args = sys.argv[1:]
    days = 25
    if "--days" in args:
        i = args.index("--days"); days = int(args[i + 1]); args = args[:i] + args[i + 2:]
    want = [int(a) for a in args]
    frames = load_frames()
    D = Table.read(os.path.join(WORK, "all_detections.fits"))
    R = json.load(open(os.path.join(WORK, "ranging.json")))
    os.makedirs(CUT, exist_ok=True)
    for rg in R:
        if want and rg["obj"] not in want:
            continue
        run_object(rg, D, frames, days)


if __name__ == "__main__":
    main()
