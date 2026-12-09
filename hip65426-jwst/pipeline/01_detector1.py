"""Stage 1: raw up-the-ramp reads (uncal, DN) -> count-rate images (rateints, DN/s).

NIRCam is run step by step with the official `jwst` pipeline and the
modifications described by Carter et al. (2023):
  * the coronagraphic subarray has no reference pixels, so the 4-pixel border
    is used as "pseudo reference pixels" to remove the per-group frame offset
    (our own `pseudo_refpix` below);
  * the dark-current step is skipped, and the jump threshold is 5 sigma.
The row-correlated 1/f readout noise is NOT well measured by 8 border pixels
per row (we tested: it makes the stripes worse), so it is removed with the
pipeline's newer `clean_flicker_noise` step, which masks the star and other
sources and fits each row from all remaining pixels.
For one exposure (F444W, first roll) the intermediate ramps of the first
integration are saved to work/demo/ for the web page.

MIRI is run through Detector1Pipeline with a jump threshold of 8 (as in the
paper); its large ramps are processed a few integrations at a time.

    python 01_detector1.py [nircam|miri] [filter ...]
"""
import sys
import numpy as np
from scipy.ndimage import median_filter
from common import RAW, S1, DEMO, header_table, select, quiet

DEMO_ROOT = 'jw01386002001_0310a_00001_nrcalong'   # HIP 65426, F444W, roll 1


def pseudo_refpix(data, w=4, smooth=11, rows=False):
    """Reference-pixel style correction using the outer `w` pixels of the subarray.

    data: (nint, ngroup, ny, nx), modified in place.  For every group:
    1. a frame offset, separately for odd and even columns, from the top/bottom w rows;
    2. (rows=True only) a row-by-row offset from the left/right w columns, median-smoothed
       over `smooth` rows -- kept for the comparison shown on the web page.
    Returns the subtracted row profiles (for illustration).
    """
    nint, ngrp, ny, nx = data.shape
    for i in range(nint):
        for g in range(ngrp):
            im = data[i, g]
            for p in (0, 1):
                v = np.concatenate([im[:w, p::2].ravel(), im[-w:, p::2].ravel()])
                im[:, p::2] -= np.median(v)
            if rows:
                side = np.median(np.hstack([im[:, :w], im[:, -w:]]), axis=1)
                side = median_filter(side, smooth, mode='nearest')
                im -= side[:, None]
    return data


def run_nircam(row):
    from jwst.group_scale import GroupScaleStep
    from jwst.dq_init import DQInitStep
    from jwst.saturation import SaturationStep
    from jwst.superbias import SuperBiasStep
    from jwst.linearity import LinearityStep
    from jwst.jump import JumpStep
    from jwst.clean_flicker_noise import CleanFlickerNoiseStep
    from jwst.ramp_fitting import RampFitStep
    from jwst.gain_scale import GainScaleStep
    from stdatamodels.jwst import datamodels

    out = S1 / f"{row['root']}_rateints.fits"
    if out.exists():
        return
    demo = row['root'] == DEMO_ROOT
    snap = {}
    m = datamodels.RampModel(str(RAW / row['file']))
    if demo:
        snap['raw'] = m.data[0].astype(np.float32).copy()
        snap['group_time'] = np.float32(m.meta.exposure.group_time)
    m = GroupScaleStep.call(m)
    m = DQInitStep.call(m)
    m = SaturationStep.call(m)
    if demo:
        snap['sat'] = (m.groupdq[0] & 2).astype(bool)
    m = SuperBiasStep.call(m)
    if demo:
        snap['superbias'] = m.data[0].copy()
    if demo:   # for the page: what the border-only row correction would have done
        snap['border_rows'] = pseudo_refpix(m.data[:1].copy(), rows=True)[0]
    pseudo_refpix(m.data)
    m.meta.cal_step.refpix = 'COMPLETE'
    if demo:
        snap['refpix'] = m.data[0].copy()
    m = LinearityStep.call(m)
    if demo:
        snap['linearity'] = m.data[0].copy()
    m = JumpStep.call(m, rejection_threshold=5.0)
    if demo:
        snap['jump'] = (m.groupdq[0] & 4).astype(bool)
    m = CleanFlickerNoiseStep.call(m, skip=False, fit_method='median', background_method='median')
    if demo:
        snap['flicker'] = m.data[0].copy()
    rate, rateints = RampFitStep.call(m)
    rateints = GainScaleStep.call(rateints)
    rateints.save(str(out))
    if demo:
        snap['rate'] = rateints.data[0].copy()
        snap['rate_err'] = rateints.err[0].copy()
        snap['rate_dq'] = rateints.dq[0].copy()
        np.savez_compressed(DEMO / 'stage1_demo.npz', **snap)
    print('  ->', out.name)


def run_miri(row, chunk=12):
    """Detector1 for MIRI.  Large exposures are cut into segments of `chunk`
    integrations (the INTSTART/INTEND mechanism the pipeline uses for segmented
    exposures) to bound memory, then the rateints are stitched together."""
    from astropy.io import fits
    from jwst.pipeline import Detector1Pipeline
    from stdatamodels.jwst import datamodels
    out = S1 / f"{row['root']}_rateints.fits"
    if out.exists():
        return
    src = RAW / row['file']
    seg_dir = S1 / 'segments'
    seg_dir.mkdir(exist_ok=True)
    with fits.open(src, memmap=False) as h:        # data come back as uint16
        nint = h['SCI'].data.shape[0]
        starts = list(range(0, nint, chunk))
        segs = []
        for i0 in starts:
            i1 = min(nint, i0 + chunk)
            f = seg_dir / f"{row['root']}_seg{i0:03d}_uncal.fits"
            if not f.exists():
                hdus = []
                for hdu in h:
                    if hdu.name in ('SCI', 'ZEROFRAME') and hdu.data is not None:
                        hh = fits.ImageHDU(data=np.ascontiguousarray(hdu.data[i0:i1]), header=hdu.header, name=hdu.name)
                    else:
                        hh = hdu.copy()
                    hdus.append(hh)
                hl = fits.HDUList(hdus)
                hl[0].header['INTSTART'] = i0 + 1
                hl[0].header['INTEND'] = i1
                hl.writeto(f, overwrite=True)
            segs.append(f)
    parts = []
    for f in segs:
        ri = seg_dir / f.name.replace('_uncal.fits', '_rateints.fits')
        if not ri.exists():
            Detector1Pipeline.call(str(f), steps={'jump': {'rejection_threshold': 8.0}},
                                   save_results=True, output_dir=str(seg_dir))
            (seg_dir / f.name.replace('_uncal.fits', '_rate.fits')).unlink(missing_ok=True)
        ints = datamodels.open(str(ri))
        parts.append(ints)
        print(f'    {f.name}: {ints.data.shape}')
    model = parts[0]
    if len(parts) > 1:
        for k in ('data', 'err', 'dq', 'var_poisson', 'var_rnoise', 'var_flat'):
            if getattr(model, k, None) is not None and getattr(model, k).size:
                setattr(model, k, np.concatenate([getattr(p, k) for p in parts]))
        model.meta.exposure.integration_start = 1
        model.meta.exposure.integration_end = nint
    model.save(str(out))
    for f in segs:
        f.unlink()
        (seg_dir / f.name.replace('_uncal.fits', '_rateints.fits')).unlink()
    print('  ->', out.name, model.data.shape)


if __name__ == '__main__':
    quiet()
    which = sys.argv[1] if len(sys.argv) > 1 else 'nircam'
    filters = sys.argv[2:]
    rows = header_table()
    inst = 'NIRCAM' if which == 'nircam' else 'MIRI'
    todo = [r for r in rows if r['inst'] == inst and (not filters or r['filter'] in filters)]
    todo.sort(key=lambda r: r['root'] != DEMO_ROOT)
    for k, r in enumerate(todo):
        print(f"[{k + 1}/{len(todo)}] {r['root']} {r['target']} {r['filter']} {r['kind']}")
        (run_nircam if inst == 'NIRCAM' else run_miri)(r)
