"""Step 10: image stamps for the page, from the cutouts already fetched in step 6.

- blink_<link>_<k>.png : discovery-window frames resampled onto one sky grid
  (north up, east left), for blinking
- season_<link>_<year>.png : one 64" stamp per season, centred on our
  measured position -- the same object across the years
Writes ../data/img/*.png and ../data/img/stamps.json
"""
import os
import glob
import json

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from scipy.ndimage import map_coordinates
from PIL import Image

from common import WORK, OUT, radec_offset, night_of

CUT = os.path.join(WORK, "cutouts")
IMG = os.path.join(OUT, "img")
JD_2019 = 2458849.5


def season_of(jd):
    return int(np.floor((jd - JD_2019 + 180) / 365.25)) + 2019


def find_cutout(o):
    qid = o["rcid"] % 4 + 1
    pat = os.path.join(CUT, f"ztf_{o['expid']}_{o['field']:06d}_{o['filt']}_c*_q{qid}_*_sciimg.fits")
    best, bd = None, 1e9
    for p in glob.glob(pat):
        parts = os.path.basename(p).split("_")
        ra, dec = float(parts[-3]), float(parts[-2])
        d = float(np.hypot(*radec_offset(ra, dec, o["ra"], o["dec"])))
        if d < bd:
            best, bd = p, d
    return best


def sky_grid(ra0, dec0, size_px, scale):
    g = WCS(naxis=2)
    g.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    g.wcs.crval = [ra0, dec0]
    g.wcs.crpix = [(size_px + 1) / 2, (size_px + 1) / 2]
    g.wcs.cdelt = [-scale / 3600, scale / 3600]
    return g


def resample(path, g, size_px):
    with fits.open(path) as h:
        img = h[0].data.astype(float)
        w = WCS(h[0].header, relax=True)
    yy, xx = np.mgrid[0:size_px, 0:size_px]
    ra, dec = g.pixel_to_world_values(xx, yy)
    sx, sy = w.all_world2pix(ra, dec, 0)
    return map_coordinates(img, [sy, sx], order=1, mode="constant", cval=np.nan)


def save(a, path, lo_k=1.5, hi_k=25):
    v = a[np.isfinite(a)]
    med = np.median(v)
    mad = 1.4826 * np.median(np.abs(v - med))
    lo, hi = med - lo_k * mad, med + hi_k * mad
    a = np.where(np.isfinite(a), a, lo)
    x = np.clip((a - lo) / (hi - lo), 0, None)
    s = (np.clip(np.arcsinh(x * 8) / np.arcsinh(8), 0, 1) * 255).astype(np.uint8)[::-1]
    Image.fromarray(s).save(path, optimize=True)


def main():
    os.makedirs(IMG, exist_ok=True)
    final = [f for f in json.load(open(os.path.join(WORK, "final.json"))) if "obs" in f]
    rg = {c["link"]: c for c in json.load(open(os.path.join(WORK, "ranging.json")))}
    meta = {}
    for F in final:
        lk = F["link"]
        obs = sorted(F["obs"], key=lambda o: o["jd"])
        # --- blink: one frame per night in the discovery season, choosing the run of nights
        # (at most 4) whose positions all fit within 160" so every frame covers the grid
        per_night = {}
        for o in obs:
            if season_of(o["jd"]) != 2020:
                continue
            n = int(night_of(o["jd"]))
            if n in per_night and (per_night[n][0]["filt"] == "zr" or o["filt"] != "zr"):
                continue
            p = find_cutout(o)
            if p:
                per_night[n] = (o, p)
        nights = sorted(per_night)
        best_run = []
        for i in range(len(nights)):
            run = [per_night[nights[i]]]
            for j in range(i + 1, len(nights)):
                o = per_night[nights[j]][0]
                if np.hypot(*radec_offset(run[0][0]["ra"], run[0][0]["dec"], o["ra"], o["dec"])) > 160 or len(run) == 4:
                    break
                run.append(per_night[nights[j]])
            if len(run) > len(best_run):
                best_run = run
        fr = best_run
        ra_c = float(np.mean([o["ra"] for o, _ in fr]))
        dec_c = float(np.mean([o["dec"] for o, _ in fr]))
        size = 300
        g = sky_grid(ra_c, dec_c, size, 1.0)
        bl = []
        for k, (o, p) in enumerate(fr):
            a = resample(p, g, size)
            name = f"blink_{lk}_{k}.png"
            save(a, os.path.join(IMG, name))
            dx, dy = radec_offset(ra_c, dec_c, o["ra"], o["dec"])   # arcsec, east/north of centre
            bl.append(dict(file=name, jd=round(o["jd"], 5), filt=o["filt"], x=round(float(dx), 2),
                           y=round(float(dy), 2), mag=round(o["mag_psf"], 2)))
        # --- one stamp per season, best S/N
        best = {}
        for o in obs:
            s = season_of(o["jd"])
            if s not in best or o["snr"] > best[s]["snr"]:
                best[s] = o
        st = []
        for s, o in sorted(best.items()):
            p = find_cutout(o)
            if not p:
                continue
            a = resample(p, sky_grid(o["ra"], o["dec"], 64, 1.0), 64)
            name = f"season_{lk}_{s}.png"
            save(a, os.path.join(IMG, name), 1.5, 40)
            st.append(dict(file=name, season=s, jd=round(o["jd"], 4), filt=o["filt"], snr=round(o["snr"], 1),
                           ra=round(o["ra"], 5), dec=round(o["dec"], 5)))
        meta[lk] = dict(blink=dict(size=size, ra=ra_c, dec=dec_c, frames=bl), seasons=st)
        print(lk, "blink", len(bl), "size", size, "seasons", [x["season"] for x in st], flush=True)
    json.dump(meta, open(os.path.join(IMG, "stamps.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
