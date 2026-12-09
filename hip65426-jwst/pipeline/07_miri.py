"""MIRI four-quadrant-phase-mask coronagraphy (F1140C, F1550C): stage 2 to final image.

Differences from NIRCam, following Carter et al. (2023):
  * a stray-light "glow stick" along the FQPM edges dwarfs the stellar residual;
    it is removed with the dedicated background observations of an empty field
    (median background integration, science-like and reference-like settings);
  * the first integration of every exposure suffers a detector reset anomaly
    and is dropped;
  * the star is assumed to sit exactly at the measured mask centre, and the
    frames are NOT re-aligned to each other (the MIRI residual PSF changes shape,
    rather than moving, when the pointing changes slightly);
  * jump threshold 8 (stage 1).
Then the same KLIP code, planet model fit (stpsf FQPM PSF) and SNR as NIRCam.

    python 07_miri.py [F1140C] [F1550C]
"""
import sys, json, glob
import numpy as np
from scipy.ndimage import shift as spline_shift
from common import S1, S2, ALIGN, SUB, WORK, PAPER, header_table, quiet, load_opd
from photometry import filter_info
import importlib

img2 = importlib.import_module('02_image2')
psfsub = importlib.import_module('04_psfsub')
ana = importlib.import_module('05_analysis')

MASK_CENTRE = {'F1140C': (119.749, 112.236), 'F1550C': (119.746, 113.289)}  # zero-indexed (Carter+ 2023)
HALF = 40
K_FIT = 6


def stage2(row):
    from jwst.pipeline import Image2Pipeline
    from stdatamodels.jwst import datamodels
    root = row['root']
    cal = S2 / f'{root}_calints.fits'
    if not cal.exists():
        Image2Pipeline.call(str(S1 / f'{root}_rateints.fits'), output_dir=str(S2), save_results=True,
                            steps={'resample': {'skip': True}})
    m = datamodels.open(str(cal))
    sci = m.data.astype(np.float32)[1:]          # drop the first integration (reset anomaly)
    err = m.err.astype(np.float32)[1:]
    data, masks = img2.clean_cube(sci, err, m.dq[1:])
    w = m.meta.wcs
    ny, nx = sci.shape[1:]
    x0, y0 = MASK_CENTRE[row['filter']]
    ra0, de0 = w(x0, y0)
    ra1, de1 = w(x0, y0 + 1)
    ra2, de2 = w(x0 + 1, y0)
    cosd = np.cos(np.deg2rad(de0))
    vy = np.array([(ra1 - ra0) * cosd, de1 - de0]) * 3600
    vx = np.array([(ra2 - ra0) * cosd, de2 - de0]) * 3600
    return dict(data=data, err=err, raw=sci, vx=vx, vy=vy, pixar=m.meta.photometry.pixelarea_steradians,
                masks=masks, photmjsr=m.meta.photometry.conversion_megajanskys)


def cutout(img, cx, cy):
    jx, jy = int(round(cx)), int(round(cy))
    big = np.pad(img, 60)[jy - HALF - 10 + 60:jy + HALF + 11 + 60, jx - HALF - 10 + 60:jx + HALF + 11 + 60]
    return spline_shift(big, (-(cy - jy), -(cx - jx)), order=3, mode='nearest')[10:-10, 10:-10]


def prepare(filt):
    rows = [r for r in header_table() if r['inst'] == 'MIRI' and r['filter'] == filt]
    out = {}
    for r in rows:
        f = S2 / f"{r['root']}_miri.npz"
        if not f.exists():
            d = stage2(r)
            np.savez_compressed(f, data=d['data'], err=d['err'], raw=d['raw'], vx=d['vx'], vy=d['vy'],
                                pixar=d['pixar'], flagged=d['masks']['flagged'], temporal=d['masks']['temporal'],
                                static=d['masks']['static'])
            print('  stage2', r['root'], d['data'].shape)
        out[r['root']] = (r, np.load(f))
    # background: median over all integrations of the matching background observation
    bg_sci = [z['data'] for r, z in out.values() if r['kind'] == 'bg' and r['nints'] == max(
        x['nints'] for x, _ in out.values() if x['kind'] == 'bg')]
    bg_ref = [z['data'] for r, z in out.values() if r['kind'] == 'bg' and r['nints'] == min(
        x['nints'] for x, _ in out.values() if x['kind'] == 'bg')]
    bsci = np.median(np.concatenate(bg_sci), axis=0)
    bref = np.median(np.concatenate(bg_ref), axis=0)
    cx, cy = MASK_CENTRE[filt]
    frames, meta, demo = [], [], {}
    sci_rolls = sorted({r['roll'] for r, _ in out.values() if r['kind'] == 'sci'})
    for root, (r, z) in sorted(out.items()):
        if r['kind'] == 'bg':
            continue
        bg = bsci if r['kind'] == 'sci' else bref
        roll = (sci_rolls.index(r['roll']) + 1) if r['kind'] == 'sci' else 0
        if r['kind'] == 'sci' and roll == 1:
            demo = dict(before=z['data'][0], bg=bg, after=z['data'][0] - bg)
        # an integration-averaged frame per block of ~5 integrations keeps the library small
        d = z['data'] - bg
        nb = max(1, d.shape[0] // 5)
        for b, blk in enumerate(np.array_split(d, nb)):
            frames.append(cutout(blk.mean(0), cx, cy))
            meta.append(dict(root=root, int=b, kind=r['kind'], roll=roll, dither=r['dither'], roll_ref=r['roll'],
                             star_x=cx, star_y=cy, vx=list(map(float, z['vx'])), vy=list(map(float, z['vy'])),
                             pixar=float(z['pixar'])))
    cube = np.array(frames, np.float32)
    np.savez_compressed(ALIGN / f'{filt}.npz', cube=cube, star0=np.array([cx, cy]), offsets=np.zeros((len(meta), 2)),
                        **{f'demo_{k}': v for k, v in demo.items()})
    (ALIGN / f'{filt}.json').write_text(json.dumps(meta, indent=1))
    print(f'  {filt}: {len(meta)} frames ({sum(m["kind"] == "sci" for m in meta)} science blocks)')


class MiriPlanetModel(ana.PlanetModel):
    def __init__(self, filt, meta, star0, sep=0.82, pa=150.0, n=31):
        import stpsf
        self.n, self.sep0 = n, sep
        self.tm = lambda r: 1.0
        self.cache = WORK / f'model_planet_{filt}.npz'
        # the FQPM attenuation depends strongly on where the planet sits relative to the
        # quadrant edges, so a cached model is only reused for (nearly) the same position
        if self.cache.exists():
            z = np.load(self.cache)
            if 'pa0' in z.files and abs(z['sep0'] - sep) < 0.03 and abs(((z['pa0'] - pa + 180) % 360) - 180) < 2:
                self.psf = {int(k[1:]): z[k] for k in z.files if k.startswith('r')}
                return
        mask = {'F1140C': 'FQPM1140', 'F1550C': 'FQPM1550'}[filt]
        mi = stpsf.MIRI()
        mi.filter, mi.image_mask, mi.pupil_mask = filt, mask, 'MASKFQPM'
        mi.set_position_from_aperture_name({'F1140C': 'MIRIM_MASK1140', 'F1550C': 'MIRIM_MASK1550'}[filt])
        load_opd(mi, '2022-07-17T18:00:00')
        # unocculted (Lyot stop only) throughput for normalisation, as for NIRCam
        mi2 = stpsf.MIRI()
        mi2.filter, mi2.image_mask, mi2.pupil_mask = filt, None, 'MASKFQPM'
        mi2.set_position_from_aperture_name(mi.aperturename)
        t_lyot = float(mi2.calc_psf(fov_pixels=161, oversample=2, nlambda=5)['DET_SAMP'].data.sum())
        e, nn = sep * np.sin(np.deg2rad(pa)), sep * np.cos(np.deg2rad(pa))
        self.psf = {}
        for roll in (1, 2):
            m = next(x for x in meta if x['roll'] == roll)
            off = ana.sky_to_det(m, e, nn) * np.sqrt(abs(np.linalg.det(psfsub.north_matrix(m))))
            mi.options['source_offset_x'], mi.options['source_offset_y'] = off
            big = 2 * int(np.ceil(np.hypot(*off) / 0.11)) + n + 4
            big += 1 - big % 2
            p = mi.calc_psf(fov_pixels=big, oversample=4, nlambda=9)
            img = p['DET_SAMP'].data.astype(np.float64)
            ps = p['DET_SAMP'].header['PIXELSCL']
            cx, cy = (big - 1) / 2 + off[0] / ps, (big - 1) / 2 + off[1] / ps
            jx, jy = int(round(cx)), int(round(cy))
            h = n // 2
            crop = img[jy - h:jy + h + 1, jx - h:jx + h + 1]
            crop = np.fft.ifftn(ana.fourier_shift(np.fft.fftn(np.pad(crop, 8)), (jy - cy, jx - cx))).real[8:-8, 8:-8]
            self.psf[roll] = crop / t_lyot
        np.savez(self.cache, sep0=sep, pa0=pa, t_lyot=t_lyot, **{f'r{k}': v for k, v in self.psf.items()})


def analyse(filt):
    z = np.load(ALIGN / f'{filt}.npz')
    meta = json.loads((ALIGN / f'{filt}.json').read_text())
    cube = z['cube'].astype(np.float64)
    psfsub.R_IN, psfsub.R_OUT = 2.5, 38.0
    sub = psfsub.run(filt, cube=cube)
    np.savez_compressed(SUB / f'{filt}.npz', **{k: v.astype(np.float32) for k, v in sub.items()})
    scale = np.sqrt(abs(np.linalg.det(psfsub.north_matrix(meta[0]))))
    info = filter_info(filt)
    final = ana.reduce(cube, meta, 'ADIRDI', K_FIT)
    sep0, pa0 = ana.peak_guess(final, scale, rmin=4, rmax=12)
    prev = SUB / 'F1140C_analysis.json'
    if filt != 'F1140C' and prev.exists():
        # the brightest residual at 15.5 um is not always the planet: start from the
        # F1140C position (observed hours earlier; the planet moves far less than 1 mas)
        r0 = json.loads(prev.read_text())
        sep0, pa0 = r0['sep_mas'] / 1e3, r0['pa']
    model = MiriPlanetModel(filt, meta, z['star0'], sep0, pa0)
    model_pos = (sep0, pa0)
    unit = ana.reduce(ana.inject(np.zeros_like(cube), meta, model, sep0, pa0, 1.0), meta, 'ADIRDI', K_FIT)
    n = final.shape[-1]
    ap0 = ana.ap_mask(n, (n - 1) / 2 - sep0 / scale * np.sin(np.deg2rad(pa0)),
                      (n - 1) / 2 + sep0 / scale * np.cos(np.deg2rad(pa0)), 2.5)
    f0 = np.nansum(final[ap0]) / np.nansum(unit[ap0])
    print(f'  first guess: sep {sep0 * 1e3:.0f} mas, PA {pa0:.1f}, flux {f0 * 1e6:.0f} uJy')
    sep, pa, flux, opt = ana.fit_planet(cube, meta, model, scale, (sep0, pa0, f0), rfit=3.0, bound_px=2.0)
    print(f'  fit: sep {sep * 1e3:.0f} mas  PA {pa:.1f}  flux {flux * 1e6:.1f} uJy  ({opt.nit} it)')
    for it in range(2):        # rebuild the model at the fitted position, refit
        if abs(sep - model_pos[0]) < 0.03 and abs(((pa - model_pos[1] + 180) % 360) - 180) < 2:
            break
        model_pos = (sep, pa)
        model = MiriPlanetModel(filt, meta, z['star0'], sep, pa)
        sep, pa, flux, opt = ana.fit_planet(cube, meta, model, scale, (sep, pa, flux), rfit=3.0, bound_px=2.0)
        print(f'  refit with model at the fitted position: sep {sep * 1e3:.0f} mas  PA {pa:.1f}  flux {flux * 1e6:.1f} uJy')
    empty = ana.inject(cube, meta, model, sep, pa, flux, -1)
    pas = [p for p in np.linspace(0, 360, 12, endpoint=False) + pa if abs(((p - pa + 180) % 360) - 180) > 50]
    # avoid the four FQPM quadrant edges (planet throughput collapses there): keep only PAs
    # whose detector position angle is >15 deg from the edges
    rec = []
    for p in pas[:8]:
        trial = ana.inject(empty, meta, model, sep, p % 360, flux, +1)
        s2, p2, f2, _ = ana.fit_planet(trial, meta, model, scale, (sep, p % 360, flux), rfit=3.0, bound_px=2.0)
        rec.append((s2 - sep, ((p2 - p + 180) % 360) - 180, f2 / flux - 1))
    rec = np.array(rec)
    sys_px = 0.1 * scale
    esep = np.hypot(np.std(rec[:, 0], ddof=1), sys_px)
    epa = np.hypot(np.std(rec[:, 1], ddof=1), np.rad2deg(sys_px / sep))
    eflux = np.std(rec[:, 2], ddof=1)
    mb = -2.5 * np.log10(flux / info['zp_jy'])
    fstar = info['zp_jy'] * 10 ** (-0.4 * PAPER[filt]['mstar'])
    rap = max(1.0, 0.75 * info['pivot'] * 1e-6 / 6.5 * 206265 / scale)
    snrs = {k: float(ana.snr_ring(sub[k], sep / scale, pa, rap, exclude=1)[0]) for k in ('raw', 'adi_classic', 'rdi_classic')}
    for meth in ('ADI', 'RDI', 'ADIRDI'):
        snrs[meth] = [float(ana.snr_ring(sub[meth][k], sep / scale, pa, rap, exclude=1)[0]) for k in range(sub[meth].shape[0])]
    res = dict(filter=filt, scale=scale, pivot=info['pivot'], sep_mas=sep * 1e3, pa=pa, flux_jy=flux,
               esep_mas=esep * 1e3, epa=epa, eflux_rel=eflux, mb=mb,
               emb=np.hypot(2.5 / np.log(10) * eflux, 2.5 / np.log(10) * 0.15),
               dmag=mb - PAPER[filt]['mstar'], fstar_jy=fstar, contrast=flux / fstar, snr=snrs, rap=rap,
               star0=list(map(float, z['star0'])))
    print(f'  fit: sep {sep * 1e3:.0f}+-{esep * 1e3:.0f} mas  PA {pa:.1f}+-{epa:.1f}  flux {flux * 1e6:.1f} uJy'
          f'  m_b {mb:.3f} dmag {mb - PAPER[filt]["mstar"]:.3f} (paper {PAPER[filt]["dmag"]})'
          f'  SNR ADI+RDI {snrs["ADIRDI"][K_FIT - 1]:.1f}')
    clean = ana.reduce(empty, meta, 'ADIRDI', K_FIT)
    np.savez_compressed(SUB / f'{filt}_analysis.npz', clean=clean, final=final, unit=unit)
    res = ana.photcal(res, meta)        # + the result in the paper's 2022 calibration
    (SUB / f'{filt}_analysis.json').write_text(json.dumps(res, indent=1, default=float))


if __name__ == '__main__':
    quiet()
    for f in (sys.argv[1:] or ['F1140C', 'F1550C']):
        print(f)
        prepare(f)
        analyse(f)
