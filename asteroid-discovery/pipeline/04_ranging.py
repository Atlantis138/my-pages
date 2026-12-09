"""Step 6a: preliminary orbits for two-night links by systematic ranging.

For a grid of topocentric distances rho, the remaining attributable
parameters (alpha, delta, alpha_dot, delta_dot, rho_dot) are fitted to all
detections.  chi^2(rho) shows which distances are compatible with the data;
the family of acceptable orbits gives the predicted sky position (and its
uncertainty) on other nights.

Output: work/ranging.json
"""
import os
import json
import numpy as np
from astropy.table import Table
from scipy.optimize import least_squares

from common import WORK, load_frames
import orbit as ob

RHO_GRID = np.geomspace(0.25, 8.0, 90)


def astrometric_sigma(snr, seeing):
    """Per-axis astrometric uncertainty (arcsec): centroid noise + calibration floor."""
    return np.sqrt(0.06 ** 2 + (0.6 * seeing / snr) ** 2)


def load_obs(ids, D, frames):
    ids = np.asarray(ids)
    jd = np.array(D["jd"][ids])
    see = np.array([frames[k]["seeing"] for k in D["frame"][ids]])
    sig = astrometric_sigma(np.array(D["snr"][ids]), see)
    tdb, R, V = ob.observer_state(jd)
    return dict(ra=np.array(D["ra"][ids]), dec=np.array(D["dec"][ids]), jd=jd, tdb=tdb, R=R,
                sig=sig, mag=np.array(D["mag"][ids]), filt=[str(f) for f in D["filt"][ids]],
                frame=[int(f) for f in D["frame"][ids]])


def residuals_state(state, t0, obs):
    ra, dec, _ = ob.predict_radec(state, t0, obs["tdb"], obs["R"])
    dra = ((ra - obs["ra"] + 180) % 360 - 180) * np.cos(np.radians(obs["dec"])) * 3600
    ddec = (dec - obs["dec"]) * 3600
    return np.concatenate([dra / obs["sig"], ddec / obs["sig"]])


def fit_at_rho(rho, p0, t0, R0, V0, obs):
    """Fit (a, d, ad, dd, rhod) with rho fixed. Returns params, chi2, state, epoch."""
    def res(p):
        att = (p[0], p[1], p[2], p[3], rho, p[4])
        st, lt = ob.attributable_to_state(att, R0, V0)
        return residuals_state(st, t0 - lt, obs)
    sol = least_squares(res, p0, x_scale=[1e-5, 1e-5, 1e-4, 1e-4, 1e-3], method="lm")
    att = (*sol.x[:4], rho, sol.x[4])
    st, lt = ob.attributable_to_state(att, R0, V0)
    chi2 = float(np.sum(sol.fun ** 2))
    dof = max(1, len(sol.fun) - 5)
    try:
        cov = np.linalg.inv(sol.jac.T @ sol.jac) * max(1.0, chi2 / dof)
    except np.linalg.LinAlgError:
        cov = np.diag([1e-12] * 5)
    return sol.x, chi2, st, t0 - lt, cov


def initial_attributable(obs, t0):
    ra = np.radians(obs["ra"])
    dec = np.radians(obs["dec"])
    dt = obs["tdb"] - t0
    pa = np.polyfit(dt, np.unwrap(ra), 1)
    pd = np.polyfit(dt, dec, 1)
    return np.array([pa[1], pd[1], pa[0], pd[0], 0.0])


def main():
    frames = load_frames()
    D = Table.read(os.path.join(WORK, "all_detections.fits"))
    links = json.load(open(os.path.join(WORK, "links.json")))["links"]
    out = []
    for n, L in enumerate(links):
        obs = load_obs(L["ids"], D, frames)
        jd0 = float(np.mean(obs["jd"]))
        t0a, R0, V0 = ob.observer_state([jd0])
        t0, R0, V0 = float(t0a[0]), R0[0], V0[0]
        p = initial_attributable(obs, t0)
        rows = []
        # sweep outward from a main-belt-like distance so each fit starts close
        order = np.argsort(np.abs(np.log(RHO_GRID / 1.5)))
        best_p = {}
        for k in order:
            rho = RHO_GRID[k]
            near = [kk for kk in best_p if abs(kk - k) == 1]
            p_start = best_p[near[0]] if near else p
            px, chi2, st, ep, cov = fit_at_rho(rho, p_start, t0, R0, V0, obs)
            best_p[k] = px
            el = ob.state_to_elements(st, ep)
            rows.append(dict(rho=float(rho), chi2=chi2, a=float(el["a"]), e=float(el["e"]),
                             i=float(el["i"]), q=float(el["q"]), state=st.tolist(), epoch=float(ep),
                             p=px.tolist(), cov5=cov.tolist()))
        rows.sort(key=lambda r: r["rho"])
        chi = np.array([r["chi2"] for r in rows])
        bound = np.array([0 < r["a"] and r["e"] < 1 for r in rows])
        cmin = chi[bound].min() if bound.any() else chi.min()
        ok = bound & (chi < cmin + 9.0)
        rr = [r["rho"] for r, o in zip(rows, ok) if o]
        aa = [r["a"] for r, o in zip(rows, ok) if o]
        print(f"obj{n:02d} mag {L['mag']:.2f}: ndet={len(obs['ra'])} chi2_min={cmin:.1f} (dof {2 * len(obs['ra']) - 5})"
              f"  acceptable rho {min(rr):.2f}-{max(rr):.2f} AU  a {min(aa):.2f}-{max(aa):.2f} AU", flush=True)
        out.append(dict(obj=n, mag=L["mag"], nights=L["nights"], ids=L["ids"], t0=t0, jd0=jd0,
                        R0=R0.tolist(), V0=V0.tolist(),
                        rows=rows, ok=ok.tolist(), chi2_min=float(cmin)))
    json.dump(out, open(os.path.join(WORK, "ranging.json"), "w"))


if __name__ == "__main__":
    main()
