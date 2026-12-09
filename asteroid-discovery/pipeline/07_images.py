"""Image assets for the web page.

- field.jpg : the full discovery quadrant (first exposure), downsampled
- blink/<name>_<k>.png : sky-aligned cutouts for blinking
Run after 05_followup (uses the orbit of obj00 to centre the blink stamps).
"""
import os
import json
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from scipy.ndimage import map_coordinates
from PIL import Image

from common import WORK, RAW, CAT, OUT, load_frames, frame_id

IMG = os.path.join(OUT, "img")


def stretch(a, lo, hi):
    x = np.clip((a - lo) / (hi - lo), 0, None)
    return np.clip(np.arcsinh(x * 8) / np.arcsinh(8), 0, 1)


def frame_wcs_and_data(fr):
    fid = frame_id(fr)
    h = fits.getheader(os.path.join(CAT, fid + ".fits"), 1)
    w = WCS(h, relax=True)
    img = fits.getdata(os.path.join(RAW, fid + "_sciimg.fits")).astype(float)
    return w, img, h


def sky_grid(ra0, dec0, size_px, scale_arcsec):
    g = WCS(naxis=2)
    g.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    g.wcs.crval = [ra0, dec0]
    g.wcs.crpix = [(size_px + 1) / 2, (size_px + 1) / 2]
    g.wcs.cdelt = [-scale_arcsec / 3600, scale_arcsec / 3600]
    return g


def resample(img, w_src, g, size_px):
    yy, xx = np.mgrid[0:size_px, 0:size_px]
    ra, dec = g.pixel_to_world_values(xx, yy)
    sx, sy = w_src.all_world2pix(ra, dec, 0)
    return map_coordinates(img, [sy, sx], order=1, mode="constant", cval=np.nan)


def save_png(a, path, lo, hi):
    a = np.where(np.isfinite(a), a, lo)
    s = (stretch(a, lo, hi) * 255).astype(np.uint8)[::-1]   # north up
    Image.fromarray(s).save(path, optimize=True)


def norm_levels(a):
    v = a[np.isfinite(a)]
    med = np.median(v)
    mad = 1.4826 * np.median(np.abs(v - med))
    return med, mad


def main():
    os.makedirs(IMG, exist_ok=True)
    frames = load_frames()
    # ---- full quadrant, first exposure, east-left north-up via WCS orientation check
    w, img, h = frame_wcs_and_data(frames[0])
    med, mad = norm_levels(img[::4, ::4])
    f = 3
    ny, nx = (img.shape[0] // f) * f, (img.shape[1] // f) * f
    small = img[:ny, :nx].reshape(ny // f, f, nx // f, f).mean(axis=(1, 3))
    s = (stretch(small, med - 1.0 * mad / f ** 0.5, med + 60 * mad) * 255).astype(np.uint8)
    # orientation: determine whether +x is east or west and +y north or south
    r0, d0 = w.pixel_to_world_values(1536, 1540)
    r1, d1 = w.pixel_to_world_values(1636, 1540)
    r2, d2 = w.pixel_to_world_values(1536, 1640)
    flip_x = (r1 - r0) > 0      # +x towards east -> flip so east is left
    flip_y = (d2 - d1) < 0
    if flip_x:
        s = s[:, ::-1]
    if not flip_y:
        s = s[::-1]
    Image.fromarray(s).save(os.path.join(IMG, "field.jpg"), quality=82, optimize=True)
    meta = dict(f=f, nx=nx // f, ny=ny // f, flip_x=bool(flip_x), flip_y=bool(flip_y),
                ra_c=float(r0), dec_c=float(d0))
    json.dump(meta, open(os.path.join(IMG, "field.json"), "w"))
    print("field.jpg", s.shape, meta)

    # ---- blink stamps around obj00 for the discovery nights (19 and 20 Feb)
    R = json.load(open(os.path.join(WORK, "followup", "obj00.json")))
    disc = [o for o in R["obs"] if o["stage"] == "discovery"]
    ra_c = float(np.mean([o["ra"] for o in disc if o["night"] == disc[0]["night"]]))
    dec_c = float(np.mean([o["dec"] for o in disc if o["night"] == disc[0]["night"]]))
    size, scale = 260, 1.0
    g = sky_grid(ra_c, dec_c, size, scale)
    blink = []
    for k, fr in enumerate(frames[:4]):
        w, img, h = frame_wcs_and_data(fr)
        a = resample(img, w, g, size)
        med, mad = norm_levels(a)
        p = os.path.join(IMG, f"blink_n1_{k}.png")
        save_png(a, p, med - 1.5 * mad, med + 30 * mad)
        blink.append(dict(file=os.path.basename(p), t=h["TMID_UTC"], filt=fr["filt"]))
    json.dump(dict(ra=ra_c, dec=dec_c, size=size, scale=scale, frames=blink),
              open(os.path.join(IMG, "blink_n1.json"), "w"), indent=1)
    print("blink stamps", len(blink))


if __name__ == "__main__":
    main()
