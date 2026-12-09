"""Step 6: our own astrometry and the final orbit.

For every object that follow-up recovered in at least two seasons, each
detection (up to MAX_PER_NIGHT per night) is re-measured on a cutout of the
ZTF image: our own source extraction, our own TAN-SIP fit to Gaia DR3 stars
propagated to the epoch (extract.py, the same code as in the asteroid
re-discovery).  The final orbit is a 6-parameter barycentric two-body fit
without any prior; element uncertainties come from sampling the covariance.

Photometry: ZTF's own calibrated PSF magnitudes (PS1 system) give r and g-r;
H_r = r - 5 log10(r_helio * Delta) - beta * phase, beta = 0.14 mag/deg.
"""
import os
import sys
import json
import time
import subprocess
import urllib.parse
import urllib.request
from collections import defaultdict

import numpy as np
from astropy.table import Table
from scipy.optimize import least_squares

from common import WORK, IBE, product_base, radec_offset, night_of
import orbit as ob
import extract

CUT = os.path.join(WORK, "cutouts")
GAIA = os.path.join(WORK, "gaia")
MAX_PER_NIGHT = 2
CUT_ARCMIN = 7.0


def fetch_cutout(r, ra, dec):
    base = product_base(r)
    name = os.path.basename(base) + f"_{ra:.4f}_{dec:.4f}"
    out = []
    for suf in ("sciimg", "mskimg"):
        dst = os.path.join(CUT, f"{name}_{suf}.fits")
        if not (os.path.exists(dst) and os.path.getsize(dst) > 0):
            url = f"{base}_{suf}.fits?center={ra:.5f},{dec:.5f}&size={CUT_ARCMIN}arcmin&gzip=false"
            for k in range(6):
                p = subprocess.run(["curl", "-sf", "--max-time", "180", "-o", dst, url])
                if p.returncode == 0:
                    break
                time.sleep(3 + 5 * k)
            else:
                return None
        out.append(dst)
    return name, out[0], out[1]


def gaia_cone(ra, dec, radius_deg=0.08):
    path = os.path.join(GAIA, f"{ra:.3f}_{dec:.3f}.ecsv")
    if os.path.exists(path):
        return Table.read(path)
    q = (f"SELECT source_id, ra, dec, ra_error, dec_error, pmra, pmdec, parallax, ref_epoch, "
         f"phot_g_mean_mag, phot_bp_mean_mag, phot_rp_mean_mag, ruwe FROM gaiadr3.gaia_source "
         f"WHERE 1=CONTAINS(POINT('ICRS',ra,dec), CIRCLE('ICRS',{ra:.5f},{dec:.5f},{radius_deg:.4f})) "
         f"AND phot_g_mean_mag BETWEEN 11 AND 20.5")
    data = urllib.parse.urlencode({"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "csv", "QUERY": q}).encode()
    for k in range(5):
        try:
            txt = urllib.request.urlopen("https://gea.esac.esa.int/tap-server/tap/sync", data=data,
                                         timeout=180).read().decode()
            t = Table.read(txt, format="csv")
            t = t[np.isfinite(t["pmra"]) & np.isfinite(t["pmdec"])]
            t.write(path, overwrite=True)
            return t
        except Exception:  # noqa
            time.sleep(5 + 5 * k)
    raise RuntimeError("Gaia query failed")


def remeasure(o):
    """Re-measure one detection on a cutout; returns dict or None."""
    r = dict(filefracday=o["expid"], field=o["field"], rcid=o["rcid"], filtercode=o["filt"],
             ccdid=o["rcid"] // 4 + 1, qid=o["rcid"] % 4 + 1)
    got = fetch_cutout(r, o["ra"], o["dec"])
    if got is None:
        return None
    name, sci, msk = got
    gaia = gaia_cone(round(o["ra"], 3), round(o["dec"], 3))
    out = os.path.join(CUT, name + "_cat.fits")
    try:
        summ = extract.process_file(sci, msk, gaia, out, name, o["filt"], bkg_box=64, deblend=True,
                                    verbose=False)
    except Exception as e:  # noqa
        return dict(error=str(e)[:80])
    cat = Table.read(out)
    dx, dy = radec_offset(o["ra"], o["dec"], np.asarray(cat["ra"]), np.asarray(cat["dec"]))
    d = np.hypot(dx, dy)
    k = int(np.argmin(d))
    if d[k] > 1.5 or cat["saturated"][k] or cat["badpix"][k] > 0:
        return dict(error=f"no clean match ({d[k]:.1f}\")")
    from astropy.io import fits
    jd = float(fits.getheader(out, 1)["JDMID"])
    sx, sy = summ["ast_sig_ra"], summ["ast_sig_dec"]
    see = summ["seeing"]
    snr = float(cat["snr"][k])
    cen = 0.6 * see / snr
    return dict(jd=jd, ra=float(cat["ra"][k]), dec=float(cat["dec"][k]), snr=snr,
                sig=float(np.sqrt(0.5 * (sx ** 2 + sy ** 2) + cen ** 2)), ast_rms=summ["ast_rms_arcsec"],
                n_ref=summ["n_ast_ref"], dpsf=float(d[k]), filt=o["filt"], mag_psf=o["mag"],
                expid=o["expid"], field=o["field"], rcid=o["rcid"])


_DISC = None


def discovery_exposure(o):
    """The discovery detections come from the survey tracklets: look up which
    exposure (field, quadrant, file id) each one was measured on."""
    global _DISC
    if _DISC is None:
        exps = {(e["expid"], e["field"], e["rcid"]): e["filefracday"]
                for e in json.load(open(os.path.join(WORK, "exposures.json")))}
        _DISC = []
        for tr in json.load(open(os.path.join(WORK, "tracklets.json"))):
            f, rc = (int(v) for v in tr["key"].split("_"))
            for t, ra, dec, e, fl in zip(tr["t"], tr["ra"], tr["dec"], tr["expid"], tr["filt"]):
                _DISC.append((t, ra, dec, exps.get((e, f, rc)), f, rc, fl))
        _DISC = np.array(_DISC, dtype=object)
    t = _DISC[:, 0].astype(float)
    m = np.where((np.abs(t - o["jd"]) < 2e-5) & (np.abs(_DISC[:, 1].astype(float) - o["ra"]) < 1e-6))[0]
    if not len(m) or _DISC[m[0], 3] is None:
        return {}
    row = _DISC[m[0]]
    return dict(expid=row[3], field=int(row[4]), rcid=int(row[5]), filt=row[6])


def fit(obs, state0, epoch):
    jd = np.array([o["jd"] for o in obs])
    tdb, R, _ = ob.observer_state(jd)
    ra = np.array([o["ra"] for o in obs])
    dec = np.array([o["dec"] for o in obs])
    sig = np.array([o["sig"] for o in obs])

    def res(s):
        pra, pdec, _ = ob.predict_radec(s, epoch, tdb, R)
        dra = ((pra - ra + 180) % 360 - 180) * np.cos(np.radians(dec)) * 3600
        return np.concatenate([dra / sig, (pdec - dec) * 3600 / sig])
    sol = least_squares(res, state0, x_scale=np.r_[np.full(3, 1e-3), np.full(3, 1e-5)], method="lm")
    r = sol.fun
    n = len(obs)
    chi2 = float(np.sum(r ** 2))
    cov = np.linalg.inv(sol.jac.T @ sol.jac) * max(1.0, chi2 / (2 * n - 6))
    return sol.x, cov, chi2, r[:n] * sig, r[n:] * sig


def elements_sigma(state, cov, epoch, n=400, seed=1):
    rng = np.random.default_rng(seed)
    S = rng.multivariate_normal(state, cov, n, method="eigh")
    E = [ob.state_to_elements(s, epoch) for s in S]
    keys = ("a", "e", "i", "Omega", "omega", "q", "Q", "P_yr")
    return {k: float(np.std([e[k] for e in E if k in e])) for k in keys if k in E[0]}


def photometry(obs_psf, state, epoch):
    """H_r and g-r from ZTF PSF magnitudes (all follow-up detections)."""
    jd = np.array([o["jd"] for o in obs_psf])
    tdb, R, _ = ob.observer_state(jd)
    _, _, delta = ob.predict_radec(state, epoch, tdb, R)
    out = defaultdict(list)
    for o, t, Rr, dl in zip(obs_psf, tdb, R, delta):
        s0, _ = ob.kepler_prop(state[:3], state[3:], np.array([t - dl / ob.C_AU - epoch]))
        rv = s0[0] - ob.sun_position([t])[0]
        rh = np.linalg.norm(rv)
        ov = s0[0] - Rr
        phase = np.degrees(np.arccos(np.dot(rv, ov) / (rh * np.linalg.norm(ov))))
        red = o["mag"] - 5 * np.log10(rh * dl) - 0.14 * phase
        out[o["filt"]].append((int(night_of(o["jd"])), red, rh, dl, phase))
    res = {}
    for f, v in out.items():
        a = np.array([x[1] for x in v])
        res[f] = dict(n=len(a), H=float(np.median(a)), sd=float(1.4826 * np.median(np.abs(a - np.median(a)))))
    # g-r from nights with both filters
    by = defaultdict(dict)
    for f, v in out.items():
        for n, red, *_ in v:
            by[n].setdefault(f, []).append(red)
    gr = [np.median(d["zg"]) - np.median(d["zr"]) for d in by.values() if "zg" in d and "zr" in d]
    if gr:
        res["g_r"] = dict(n=len(gr), value=float(np.median(gr)),
                          sd=float(1.4826 * np.median(np.abs(np.array(gr) - np.median(gr)))))
    res["geometry"] = dict(r=[float(np.min([x[2] for v in out.values() for x in v])),
                              float(np.max([x[2] for v in out.values() for x in v]))],
                           phase_max=float(np.max([x[4] for v in out.values() for x in v])))
    return res


def main():
    os.makedirs(CUT, exist_ok=True)
    os.makedirs(GAIA, exist_ok=True)
    only = [int(x) for x in sys.argv[1:]]
    results = []
    for path in sorted(os.listdir(os.path.join(WORK, "followup"))):
        F = json.load(open(os.path.join(WORK, "followup", path)))
        if only and F["link"] not in only:
            continue
        seasons = {int(np.floor((o["jd"] - 2458849.5 + 180) / 365.25)) for o in F["obs"]}
        if len(seasons) < 2:
            print(f"link {F['link']}: only {len(seasons)} season(s), skipped", flush=True)
            results.append(dict(link=F["link"], confirmed=False, n_obs=len(F["obs"]),
                                arc=float(np.ptp([o["jd"] for o in F["obs"]]))))
            continue
        # choose up to MAX_PER_NIGHT detections per night
        by = defaultdict(list)
        for o in F["obs"]:
            if "expid" not in o:
                o.update(discovery_exposure(o))
            if "expid" in o:
                by[int(night_of(o["jd"]))].append(o)
        todo = [o for n in sorted(by) for o in sorted(by[n], key=lambda x: -x["snr"])[:MAX_PER_NIGHT]]
        print(f"link {F['link']}: re-measuring {len(todo)} detections on {len(by)} nights", flush=True)
        meas, fails = [], 0
        for k, o in enumerate(todo):
            m = remeasure(o)
            if m is None or "error" in m:
                fails += 1
                continue
            meas.append(m)
            if k % 20 == 0:
                print(f"   {k}/{len(todo)}  ok {len(meas)}  failed {fails}", flush=True)
        state, epoch = np.array(F["state"]), F["epoch"]
        state, cov, chi2, rx, ry = fit(meas, state, epoch)
        # one pass of 4-sigma outlier rejection
        sig = np.array([m["sig"] for m in meas])
        keep = np.hypot(rx, ry) / sig < 4 * np.sqrt(2)
        meas = [m for m, k_ in zip(meas, keep) if k_]
        state, cov, chi2, rx, ry = fit(meas, state, epoch)
        el = ob.state_to_elements(state, epoch)
        esig = elements_sigma(state, cov, epoch)
        phot = photometry([o for o in F["obs"] if "filt" in o], state, epoch)
        dof = 2 * len(meas) - 6
        print(f"   final: {len(meas)} positions, arc {np.ptp([m['jd'] for m in meas]):.0f} d, chi2/dof "
              f"{chi2 / dof:.2f}, rms {np.sqrt(np.mean(rx ** 2)):.3f}/{np.sqrt(np.mean(ry ** 2)):.3f}\"  "
              f"a {el['a']:.4f}+-{esig['a']:.4f}  e {el['e']:.4f}+-{esig['e']:.4f}  i {el['i']:.4f}+-{esig['i']:.4f}",
              flush=True)
        results.append(dict(link=F["link"], confirmed=True, obs=meas, res_ra=rx.tolist(), res_dec=ry.tolist(),
                            state=state.tolist(), cov=cov.tolist(), epoch=epoch, chi2=chi2, dof=dof,
                            elements={k: float(v) for k, v in el.items()}, sigma=esig, phot=phot,
                            n_rejected=int((~keep).sum()), n_failed=fails))
    json.dump(results, open(os.path.join(WORK, "final.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
