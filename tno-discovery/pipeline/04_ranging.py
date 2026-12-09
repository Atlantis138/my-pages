"""Step 4: preliminary orbits for each link by systematic ranging.

For a grid of geocentric distances rho (5-300 AU), the remaining attributable
parameters (alpha, delta, alpha_dot, delta_dot, rho_dot) are fitted to all
detections (barycentric two-body).  chi^2(rho) shows which distances fit;
for a distant body a 1-2 week arc already pins rho down through the curvature
of the parallax.  Pre-registered acceptance: chi^2/dof < 3 at the best
distance and a heliocentric distance > 15 AU.  (A weak prior on the radial
velocity is part of the fit, see fit_at_rho.)
"""
import os
import json

import numpy as np
from scipy.optimize import least_squares

from common import WORK
import orbit as ob

RHO_GRID = np.geomspace(5.0, 300.0, 120)
SIG_FLOOR = 0.08          # arcsec: ZTF catalog astrometric floor (incl. its Gaia DR2 tie)


def astrometric_sigma(snr, seeing):
    return np.sqrt(SIG_FLOOR ** 2 + (0.6 * np.asarray(seeing) / np.asarray(snr)) ** 2)


def link_obs(link, trk, seeing):
    t, ra, dec, snr, mag, filt, see = [], [], [], [], [], [], []
    for m in link["tracklets"]:
        tr = trk[m]
        t += tr["t"]; ra += tr["ra"]; dec += tr["dec"]; snr += tr["snr"]; mag += tr["mag"]; filt += tr["filt"]
        see += [seeing.get(e, 2.0) for e in tr["expid"]]
    o = np.argsort(t)
    t = np.array(t)[o]
    # the same exposure can appear twice when two overlapping fields saw it: keep one
    keep = np.concatenate([[True], np.diff(t) * 86400 > 1.0])
    o = o[keep]
    t = t[keep]
    tdb, R, _ = ob.observer_state(t)
    return dict(jd=t, tdb=tdb, R=R, ra=np.array(ra)[o], dec=np.array(dec)[o], snr=np.array(snr)[o],
                mag=np.array(mag)[o], filt=[filt[k] for k in o],
                sig=astrometric_sigma(np.array(snr)[o], np.array(see)[o]))


def residuals_state(state, t0, obs):
    ra, dec, _ = ob.predict_radec(state, t0, obs["tdb"], obs["R"])
    dra = ((ra - obs["ra"] + 180) % 360 - 180) * np.cos(np.radians(obs["dec"])) * 3600
    ddec = (dec - obs["dec"]) * 3600
    return np.concatenate([dra / obs["sig"], ddec / obs["sig"]])


SIG_VR = 1.5 / 1731.456836   # 1.5 km/s in AU/day: weak prior on the heliocentric radial velocity


def radial_velocity(st, epoch):
    r = st[:3] - ob.sun_position([epoch])[0]
    return float(np.dot(st[3:], r) / np.linalg.norm(r))


def fit_at_rho(rho, p0, t0, R0, V0, obs):
    """A 1-2 week arc barely constrains the radial velocity, and an unconstrained fit
    drifts to unbound orbits; a weak prior (sigma 1.5 km/s) on the heliocentric
    radial velocity keeps it physical without biasing the distance."""
    def res(p):
        st, lt = ob.attributable_to_state((p[0], p[1], p[2], p[3], rho, p[4]), R0, V0)
        return np.append(residuals_state(st, t0 - lt, obs), radial_velocity(st, t0 - lt) / SIG_VR)
    sol = least_squares(res, p0, x_scale=[1e-6, 1e-6, 1e-5, 1e-5, 1e-3], method="lm")
    st, lt = ob.attributable_to_state((*sol.x[:4], rho, sol.x[4]), R0, V0)
    return sol.x, float(np.sum(sol.fun ** 2)), st, t0 - lt


def initial_attributable(obs, t0):
    dt = obs["tdb"] - t0
    pa = np.polyfit(dt, np.unwrap(np.radians(obs["ra"])), 1)
    pd = np.polyfit(dt, np.radians(obs["dec"]), 1)
    return np.array([pa[1], pd[1], pa[0], pd[0], 0.0])


def range_link(obs):
    jd0 = float(np.mean(obs["jd"]))
    t0a, R0, V0 = ob.observer_state([jd0])
    t0, R0, V0 = float(t0a[0]), R0[0], V0[0]
    p = initial_attributable(obs, t0)
    order = np.argsort(np.abs(np.log(RHO_GRID / 40.0)))
    best, rows = {}, []
    for k in order:
        near = [kk for kk in best if abs(kk - k) == 1]
        px, chi2, st, ep = fit_at_rho(RHO_GRID[k], best[near[0]] if near else p, t0, R0, V0, obs)
        best[k] = px
        el = ob.state_to_elements(st, ep)
        r_helio = float(np.linalg.norm(st[:3] - ob.sun_position([ep])[0]))
        rows.append(dict(rho=float(RHO_GRID[k]), chi2=chi2, r=r_helio, a=float(el["a"]), e=float(el["e"]),
                         i=float(el["i"]), state=st.tolist(), epoch=float(ep), p=px.tolist()))
    rows.sort(key=lambda r: r["rho"])
    chi = np.array([r["chi2"] for r in rows])
    bound = np.array([r["a"] > 0 and r["e"] < 1 for r in rows])
    cmin = float(chi[bound].min() if bound.any() else chi.min())
    ok = bound & (chi < cmin + 9.0)
    dof = max(1, 2 * len(obs["ra"]) - 6)
    kbest = int(np.argmin(np.where(bound, chi, np.inf)))
    return dict(t0=t0, jd0=jd0, rows=rows, ok=ok.tolist(), chi2_min=cmin, dof=dof,
                rho_best=rows[kbest]["rho"], r_best=rows[kbest]["r"],
                rho_range=[min(r["rho"] for r, o in zip(rows, ok) if o), max(r["rho"] for r, o in zip(rows, ok) if o)]
                if ok.any() else None,
                accept=bool(cmin / dof < 3.0 and rows[kbest]["r"] > 15.0))


def main():
    trk = json.load(open(os.environ.get("TRK", os.path.join(WORK, "tracklets.json"))))
    links = json.load(open(os.environ.get("LINKS", os.path.join(WORK, "links.json"))))["links"]
    seeing = {e["expid"]: e["seeing"] for e in json.load(open(os.path.join(WORK, "exposures.json")))}
    out = []
    for n, L in enumerate(links):
        if not L["pass_final"]:
            continue
        obs = link_obs(L, trk, seeing)
        rg = range_link(obs)
        syn = sorted({v for m in L["tracklets"] for v in trk[m].get("syn", [-1])})
        rr = rg["rho_range"] or [np.nan, np.nan]
        print(f"link {n:3d}: {L['n_nights']} nights, {len(obs['jd'])} det, mag {L['mag']:.1f}  "
              f"chi2/dof {rg['chi2_min'] / rg['dof']:.2f}  rho {rg['rho_best']:.1f} AU "
              f"[{rr[0]:.1f}-{rr[1]:.1f}]  r {rg['r_best']:.1f}  "
              f"{'ACCEPT' if rg['accept'] else 'reject'}  syn={syn}", flush=True)
        out.append(dict(link=n, nights=L["nights"], mag=L["mag"], syn=syn,
                        obs={k: (v.tolist() if isinstance(v, np.ndarray) else v) for k, v in obs.items()}, **rg))
    json.dump(out, open(os.environ.get("RANGING", os.path.join(WORK, "ranging.json")), "w"))
    print(sum(o["accept"] for o in out), "accepted of", len(out))


if __name__ == "__main__":
    main()
