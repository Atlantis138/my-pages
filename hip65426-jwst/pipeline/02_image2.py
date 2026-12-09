"""Stage 2: count rates (DN/s) -> calibrated surface brightness (MJy/sr), then pixel cleaning.

1. Official `calwebb_image2` (assign_wcs, flat_field, photom) -> *_calints.fits
2. Our pixel cleaning, following the recipe in Carter et al. (2023):
   * pixels with a bad data-quality flag (hot, dead, unreliable...), except
     cosmic-ray "jump" flags, are replaced by the median of their good neighbours;
   * temporal outliers: a pixel much brighter than in the other integrations
     (> 6 sigma, and the others below 20 % of it) is replaced by their median;
   * remaining static hot/cold pixels: a pixel that stands out from its 3x3
     neighbourhood by more than `k` times the local noise in every integration AND is
     isolated (none of its 8 neighbours deviates by more than 25 % as much).  Without
     the isolation test the rule also clips the peak of a real point source: the
     planet's two brightest pixels in one roll were 'cleaned' from 48 to 28 MJy/sr.
   * the hot-pixel map from `hotpix_map()` (outliers at the same detector pixel
     in all five filters: PSF features move with wavelength, hot pixels do not).
   Result -> *_clean.npz  (data, err, roll angle, star-free WCS info)

    python 02_image2.py [nircam|miri] [filter ...]
"""
import sys
import numpy as np
from scipy.ndimage import median_filter, maximum_filter, minimum_filter
from common import S1, S2, DEMO, header_table, quiet

JUMP = 4            # JUMP_DET: cosmic-ray hits were already handled in the ramp fit
BAD = np.uint32(0xFFFFFFFF ^ JUMP)   # any other data-quality flag counts as bad


def neighbour_median(img, bad):
    """Replace bad pixels by the median of their good 8-neighbours (iterate for clusters)."""
    out = img.copy()
    work = np.where(bad, np.nan, img)
    for _ in range(4):
        if not np.isnan(work).any():
            break
        pad = np.pad(work, 1, constant_values=np.nan)
        stack = np.stack([pad[1 + dy:pad.shape[0] - 1 + dy, 1 + dx:pad.shape[1] - 1 + dx]
                          for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx])
        with np.errstate(all='ignore'):
            import warnings
            with warnings.catch_warnings():
                warnings.simplefilter('ignore')
                med = np.nanmedian(stack, axis=0)
        fill = np.isnan(work) & np.isfinite(med)
        work[fill] = med[fill]
    work[np.isnan(work)] = 0.0
    out[:] = work
    return out


def clean_cube(sci, err, dq, k_static=8.0, k_time=6.0):
    """Return cleaned cube and a dict of masks (for illustration)."""
    nint = sci.shape[0]
    flagged = (dq & BAD) != 0
    flagged |= ~np.isfinite(sci)
    data = np.empty_like(sci)
    for i in range(nint):
        data[i] = neighbour_median(sci[i], flagged[i])
    # temporal outliers (jump residuals, snowball halos)
    # temporal outliers (cosmic-ray residuals, snowball halos).  Like Carter et al.: a
    # pixel is replaced only if it is much brighter than in another integration
    # (> k sigma, and the other integration below 20 % of it).  A pure sigma cut would
    # also catch the bright PSF core, where tiny pointing jitter changes the counts.
    tmask = np.zeros_like(flagged)
    if nint >= 2:
        for i in range(nint):
            others = np.delete(data, i, axis=0)
            ref = np.median(others, axis=0)
            sig = np.sqrt(np.nan_to_num(err[i]) ** 2 + np.nan_to_num(np.median(np.delete(err, i, axis=0), axis=0)) ** 2) + 1e-6
            dev = data[i] - ref
            tmask[i] = (dev > k_time * sig) & (ref < 0.2 * data[i])
        for i in range(nint):
            others = np.delete(data, i, axis=0)
            data[i][tmask[i]] = np.median(others, axis=0)[tmask[i]]
    # static hot/cold pixels: deviation from 3x3 median, relative to a local robust noise
    smask = np.ones(sci.shape[1:], bool)
    for i in range(nint):
        res = data[i] - median_filter(data[i], 3, mode='nearest')
        noise = 1.4826 * median_filter(np.abs(res), 9, mode='nearest') + 1e-6
        ring = np.ones((3, 3), bool)
        ring[1, 1] = False
        nmax = maximum_filter(res, footprint=ring, mode='nearest')   # brightest neighbour
        nmin = minimum_filter(res, footprint=ring, mode='nearest')
        isolated = np.where(res > 0, nmax < 0.25 * res, nmin > 0.25 * res)
        smask &= (np.abs(res) > k_static * noise) & isolated
    for i in range(nint):
        data[i] = neighbour_median(data[i], smask)
    return data, dict(flagged=flagged, temporal=tmask, static=smask)


def run(row):
    from jwst.pipeline import Image2Pipeline
    from stdatamodels.jwst import datamodels
    root = row['root']
    cal = S2 / f'{root}_calints.fits'
    if not cal.exists():
        Image2Pipeline.call(str(S1 / f'{root}_rateints.fits'), output_dir=str(S2), save_results=True,
                            steps={'resample': {'skip': True}})
    out = S2 / f'{root}_clean.npz'
    if out.exists():
        return
    m = datamodels.open(str(cal))
    sci = m.data.astype(np.float32)
    err = m.err.astype(np.float32)
    data, masks = clean_cube(sci, err, m.dq)
    # local sky orientation: angle of celestial north measured from +y towards +x (deg),
    # and the pixel area, both from the pipeline WCS at the subarray centre
    w = m.meta.wcs
    ny, nx = sci.shape[1:]
    x0, y0 = nx / 2, ny / 2
    ra0, de0 = w(x0, y0)
    ra1, de1 = w(x0, y0 + 1)
    ra2, de2 = w(x0 + 1, y0)
    cosd = np.cos(np.deg2rad(de0))
    vy = np.array([(ra1 - ra0) * cosd, de1 - de0]) * 3600  # arcsec (east, north) per +y pixel
    vx = np.array([(ra2 - ra0) * cosd, de2 - de0]) * 3600
    np.savez_compressed(out, data=data, err=err, raw=sci, dq=m.dq,
                        flagged=masks['flagged'], temporal=masks['temporal'], static=masks['static'],
                        vx=vx, vy=vy, roll=row['roll'], pixar_sr=m.meta.photometry.pixelarea_steradians,
                        target=row['target'], filter=row['filter'], kind=row['kind'], dither=row['dither'],
                        date=row['date'])
    print(f"  -> {out.name}: flagged {masks['flagged'].sum()}, temporal {masks['temporal'].sum()},"
          f" static {masks['static'].sum()}  scale {np.hypot(*vx) * 1e3:.2f}/{np.hypot(*vy) * 1e3:.2f} mas/pix")


def hotpix_map(inst='NIRCAM', k=4.0):
    """Pixels that stand out from their 3x3 neighbourhood (median over all integrations of a
    filter) by > k local sigma, with the same sign, in EVERY filter.  Applied to all files."""
    import glob
    from collections import defaultdict
    tag = 'nrcalong' if inst == 'NIRCAM' else 'mirimage'
    files = sorted(glob.glob(str(S2 / f'*{tag}_clean.npz')))
    byf = defaultdict(list)
    for f in files:
        z = np.load(f)
        for im in z['data']:
            res = im - median_filter(im, 3, mode='nearest')
            byf[str(z['filter'])].append(res / (1.4826 * median_filter(np.abs(res), 9, mode='nearest') + 1e-9))
    M = np.array([np.median(v, axis=0) for v in byf.values()])
    hot = (M > k).all(0) | (M < -k).all(0)
    np.save(S2 / f'hotmap_{tag}.npy', hot)
    for f in files:
        z = dict(np.load(f))
        if 'hot' in z:
            continue
        z['data'] = np.array([neighbour_median(im, hot) for im in z['data']])
        z['hot'] = hot
        np.savez_compressed(f, **z)
    print(f'hot-pixel map ({len(byf)} filters): {hot.sum()} pixels')


if __name__ == '__main__':
    quiet()
    which = sys.argv[1] if len(sys.argv) > 1 else 'nircam'
    filters = sys.argv[2:]
    inst = 'NIRCAM' if which == 'nircam' else 'MIRI'
    rows = [r for r in header_table() if r['inst'] == inst and (not filters or r['filter'] in filters)
            and (S1 / f"{r['root']}_rateints.fits").exists()]
    for k, r in enumerate(rows):
        print(f"[{k + 1}/{len(rows)}] {r['root']} {r['filter']} {r['kind']}")
        run(r)
    if not filters:
        hotpix_map(inst)
