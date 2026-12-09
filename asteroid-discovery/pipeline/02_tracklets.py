"""Step 4: remove stationary sources and build intra-night tracklets.

A detection is 'stationary' if it coincides with a Gaia star or with any
detection from another night.  The remaining ('orphan') detections are
searched, night by night, for sets of >=3 exposures that move on a straight
line at a constant rate.

Output: work/orphans.fits, work/tracklets.json
"""
import os
import json
import numpy as np
from astropy.io import fits
from astropy.table import Table, vstack
from scipy.spatial import cKDTree

from common import CAT, WORK, load_frames, frame_id, night_of, radec_offset

MIN_RATE = 0.03    # deg/day  (~4.5"/h)  slower = treated as stationary
MAX_RATE = 3.0     # deg/day
MIN_DT = 15 / 1440  # days: pair seed separation
TOL = 1.0          # arcsec: tolerance for a predicted position
STATIC_R = 2.0     # arcsec


def load_all():
    frames = load_frames()
    tabs = []
    for k, fr in enumerate(frames):
        fn = os.path.join(CAT, frame_id(fr) + ".fits")
        t = Table.read(fn)
        h = fits.getheader(fn, 1)
        t["frame"] = k
        t["jd"] = h["JDMID"]
        t["night"] = night_of(h["JDMID"])
        t["filt"] = fr["filt"]
        tabs.append(t)
    return frames, vstack(tabs)


def tangent(ra, dec, ra0, dec0):
    """Gnomonic projection in arcsec around (ra0, dec0)."""
    ra, dec, ra0, dec0 = map(np.radians, (ra, dec, ra0, dec0))
    cosc = np.sin(dec0) * np.sin(dec) + np.cos(dec0) * np.cos(dec) * np.cos(ra - ra0)
    xi = np.cos(dec) * np.sin(ra - ra0) / cosc
    eta = (np.cos(dec0) * np.sin(dec) - np.sin(dec0) * np.cos(dec) * np.cos(ra - ra0)) / cosc
    return np.degrees(xi) * 3600, np.degrees(eta) * 3600


def main():
    frames, D = load_all()
    ra0, dec0 = float(np.median(D["ra"])), float(np.median(D["dec"]))
    D["xi"], D["eta"] = tangent(D["ra"], D["dec"], ra0, dec0)
    D["id"] = np.arange(len(D))
    print("total detections", len(D))

    # quality cuts for candidate movers
    seeing_px = {k: None for k in range(len(frames))}
    q = (D["snr"] >= 5) & (D["badpix"] == 0) & ~D["edge"] & ~D["saturated"] & (D["ellip"] < 0.5) & \
        (D["area"] >= 4)
    # cosmic rays / hot pixels: much sharper than the PSF of their frame
    fw_med = {k: np.median(D["fwhm"][(D["frame"] == k) & (D["gaia_sep"] < 1) & (D["snr"] > 20)])
              for k in range(len(frames))}
    fw_ratio = np.array([D["fwhm"][i] / fw_med[D["frame"][i]] for i in range(len(D))])
    D["fw_ratio"] = fw_ratio
    q &= (fw_ratio > 0.6) & (fw_ratio < 1.8)

    # stationary: Gaia star, or any detection (any quality) on another night within STATIC_R
    stat = np.asarray(D["gaia_sep"]) < STATIC_R
    nights = sorted(set(D["night"]))
    for n in nights:
        on = D["night"] == n
        other = cKDTree(np.column_stack([D["xi"][~on], D["eta"][~on]]))
        d, _ = other.query(np.column_stack([D["xi"][on], D["eta"][on]]))
        stat[np.where(on)[0][d < STATIC_R]] = True
    O = D[q & ~stat]
    print("quality detections", int(q.sum()), " stationary", int(stat.sum()), " orphans", len(O))
    for n in nights:
        for k in sorted(set(O["frame"][O["night"] == n])):
            print("   night", n, "frame", k, frames[k]["filt"], "orphans", int((O["frame"] == k).sum()))
    O.write(os.path.join(WORK, "orphans.fits"), overwrite=True)
    # keep every detection (incl. low-quality) for 'recovery' look-ups
    A = D

    tracklets = []
    for n in nights:
        fk = sorted(set(D["frame"][D["night"] == n]), key=lambda k: frames[k]["obsjd"])
        jd = {k: float(D["jd"][D["frame"] == k][0]) for k in fk}
        byf = {k: O[O["frame"] == k] for k in fk}
        trees = {k: cKDTree(np.column_stack([byf[k]["xi"], byf[k]["eta"]])) for k in fk}
        alltrees = {k: cKDTree(np.column_stack([A["xi"][A["frame"] == k], A["eta"][A["frame"] == k]]))
                    for k in fk}
        allidx = {k: np.where(A["frame"] == k)[0] for k in fk}
        found = []
        for a in range(len(fk)):
            for b in range(a + 1, len(fk)):
                ka, kb = fk[a], fk[b]
                dt = jd[kb] - jd[ka]
                if dt < MIN_DT:
                    continue
                rmax = MAX_RATE * 3600 * dt
                rmin = MIN_RATE * 3600 * dt
                Ta, Tb = byf[ka], byf[kb]
                for i in range(len(Ta)):
                    cand = trees[kb].query_ball_point([Ta["xi"][i], Ta["eta"][i]], rmax)
                    for j in cand:
                        dx = Tb["xi"][j] - Ta["xi"][i]
                        dy = Tb["eta"][j] - Ta["eta"][i]
                        if np.hypot(dx, dy) < rmin:
                            continue
                        # brightness consistency (allow g/r colour + noise)
                        if abs(Ta["mag"][i] - Tb["mag"][j]) > 1.0:
                            continue
                        vx, vy = dx / dt, dy / dt
                        members = {ka: int(Ta["id"][i]), kb: int(Tb["id"][j])}
                        for kc in fk:
                            if kc in members:
                                continue
                            px = Ta["xi"][i] + vx * (jd[kc] - jd[ka])
                            py = Ta["eta"][i] + vy * (jd[kc] - jd[ka])
                            d, m = trees[kc].query([px, py])
                            if d < TOL:
                                members[kc] = int(byf[kc]["id"][m])
                        if len(members) >= 3:
                            found.append(members)
        # fit, de-duplicate
        uniq = {}
        for m in found:
            key = tuple(sorted(m.items()))
            uniq[key] = m
        cands = []
        for m in uniq.values():
            ids = np.array([m[k] for k in sorted(m, key=lambda k: jd[k])])
            t = np.array(D["jd"][ids]); x = np.array(D["xi"][ids]); y = np.array(D["eta"][ids])
            tm = t.mean()
            px = np.polyfit(t - tm, x, 1); py = np.polyfit(t - tm, y, 1)
            res = np.hypot(x - np.polyval(px, t - tm), y - np.polyval(py, t - tm))
            rms = float(np.sqrt(np.mean(res ** 2)))
            if rms > 0.6:
                continue
            cands.append(dict(night=int(n), ids=ids.tolist(), n=len(ids), rms=rms,
                              rate=float(np.hypot(px[0], py[0]) / 3600), vxi=float(px[0]), veta=float(py[0]),
                              jd=float(tm), xi=float(px[1]), eta=float(py[1]),
                              mag=float(np.mean(D["mag"][ids])), snr=float(np.mean(D["snr"][ids]))))
        # greedy: longest, lowest rms first; no shared detections
        cands.sort(key=lambda c: (-c["n"], c["rms"]))
        used = set()
        kept = []
        for c in cands:
            if used.intersection(c["ids"]):
                continue
            used.update(c["ids"])
            kept.append(c)
        print(f"night {n}: {len(fk)} frames, seeds {len(found)}, tracklets {len(kept)}")
        for c in kept:
            print(f"    n={c['n']} rate={c['rate']:.3f} deg/d  PA={np.degrees(np.arctan2(c['vxi'], c['veta'])) % 360:5.1f}"
                  f"  mag={c['mag']:.2f} snr={c['snr']:.0f} rms={c['rms']:.2f}\"")
        tracklets += kept
    meta = dict(ra0=ra0, dec0=dec0)
    with open(os.path.join(WORK, "tracklets.json"), "w") as f:
        json.dump(dict(meta=meta, tracklets=tracklets), f, indent=1)
    D.write(os.path.join(WORK, "all_detections.fits"), overwrite=True)


if __name__ == "__main__":
    main()
