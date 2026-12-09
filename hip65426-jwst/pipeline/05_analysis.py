"""Stage 4: measure the planet and the sensitivity of each final image.

planet model   stpsf PSF of a point source at the planet's position behind the
               coronagraph (mask attenuation + Lyot stop + measured 2022-07-29 wavefront),
               converted to MJy/sr for a given flux density in Jy.
fitting        "negative planet" method: subtract a model planet of trial
               (separation, PA, flux) from every science integration, redo the whole
               ADI+RDI KLIP reduction, and minimise the leftover light around the planet.
               This accounts for the partial self-subtraction by KLIP automatically.
errors         inject the best-fit planet at 12 other position angles of the empty
               (planet-subtracted) data and fit each: scatter = uncertainty, plus a
               systematic 0.1 px for the absolute star position (as in the paper).
SNR            aperture photometry vs. a ring of independent apertures at the same
               separation, with the small-sample t-statistic correction (Mawet+ 2014).
calibration    the data are in the current in-flight coronagraphic calibration (MASKRND,
               measured on standard stars away from the mask), so the planet model is
               normalised to an unocculted source (divided by the stpsf Lyot throughput).
               photcal() also converts the result to the calibration the paper used
               (CRDS jwst_1041, 2022) for a like-for-like comparison.
contrast       5-sigma-equivalent (false-alarm probability 2.9e-7) detection limit per
               separation, corrected for KLIP + coronagraph throughput from injections,
               divided by the stellar flux.

    python 05_analysis.py [filter ...]
"""
import sys, json
import numpy as np
from scipy.optimize import minimize
from scipy import stats
from scipy.ndimage import fourier_shift, gaussian_filter
from common import ALIGN, SUB, S2, WORK, PAPER, NIRCAM_FILTERS, quiet, load_opd
from photometry import filter_info, calibration_change
import importlib

psfsub = importlib.import_module('04_psfsub')
align = importlib.import_module('03_align')

K_FIT = 6                       # KL modes for fitting (paper: ADI+RDI, 6 modes)
MASK_CENTRE_F335M = (149.9, 174.4)
FILTER_SHIFT = {'F250M': (0.086, -2.049), 'F300M': (0.078, -0.531), 'F356W': (0.751, -0.121),
                'F410M': (0.177, -0.086), 'F444W': (0.157, -0.224)}   # Carter+ 2023 Table 2


def sky_to_det(meta, east, north):
    M = psfsub.north_matrix(meta)
    return np.linalg.solve(M, [east, north])


def _nircam(filt, mask='MASK335R'):
    import stpsf
    nc = stpsf.NIRCam()
    nc.filter, nc.image_mask, nc.pupil_mask = filt, mask, 'MASKRND'
    nc.set_position_from_aperture_name('NRCA5_MASK335R')
    load_opd(nc, '2022-07-29T23:00:00')
    return nc


def throughputs(filt):
    """Lyot-stop-only throughput (no occulter) and the radial transmission of MASK335R,
    both from stpsf (fraction of the light entering the telescope)."""
    cache = WORK / f'throughput_{filt}.json'
    if cache.exists():
        return json.loads(cache.read_text())
    nc = _nircam(filt, mask=None)
    t_lyot = float(nc.calc_psf(fov_pixels=255, oversample=2, nlambda=5)['DET_SAMP'].data.sum())
    nc = _nircam(filt)
    radii = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5, 2.0, 3.0, 4.5]
    tm = []
    for r in radii:
        nc.options['source_offset_x'], nc.options['source_offset_y'] = r / np.sqrt(2), r / np.sqrt(2)
        tm.append(float(nc.calc_psf(fov_pixels=255, oversample=2, nlambda=5)['DET_SAMP'].data.sum()) / t_lyot)
    out = dict(t_lyot=t_lyot, radii=radii, t_mask=tm)
    cache.write_text(json.dumps(out))
    return out


class PlanetModel:
    """Off-axis coronagraphic PSFs from stpsf, one per roll (planet sits at a different
    place relative to the occulter in each roll), re-centred on the source and divided by
    the Lyot-stop throughput: the pipeline's MASKRND flux calibration already corrects for
    the Lyot stop, so a source of F Jy gives sum(image) = F * (mask transmission)."""

    def __init__(self, filt, meta, star0, sep=0.82, pa=150.0, n=41):
        self.n = n
        self.sep0 = sep
        # 03_align smooths the undersampled F250M frames (Gaussian, sigma 1.3 px); the planet
        # model must be smoothed the same way, or the fit underestimates the flux ~2x
        self.smooth = 1.3 if filt == 'F250M' else 0.0
        th = throughputs(filt)
        self.tm = lambda r: np.interp(r, th['radii'], th['t_mask'])
        self.cache = WORK / f'model_planet_{filt}.npz'
        if self.cache.exists():
            z = np.load(self.cache)
            self.psf = {int(k[1:]): z[k] for k in z.files if k.startswith('r')}
            self.sep0 = float(z['sep0'])
            return
        nc = _nircam(filt)
        mc = np.array(MASK_CENTRE_F335M) + np.array(FILTER_SHIFT[filt])
        self.psf = {}
        e, nn = sep * np.sin(np.deg2rad(pa)), sep * np.cos(np.deg2rad(pa))
        for roll in (1, 2):
            m = next(x for x in meta if x['roll'] == roll)
            dxy = sky_to_det(m, e, nn)            # planet - star, detector pixels
            star_rel_mask = np.array([m['star_x'], m['star_y']]) - mc
            off = (star_rel_mask + dxy) * np.sqrt(abs(np.linalg.det(psfsub.north_matrix(m))))
            nc.options['source_offset_x'], nc.options['source_offset_y'] = off
            big = 2 * int(np.ceil(np.hypot(*off) / 0.0624)) + n + 4
            big += 1 - big % 2
            p = nc.calc_psf(fov_pixels=big, oversample=4, nlambda=9)
            img = p['DET_SAMP'].data.astype(np.float64)
            ps = p['DET_SAMP'].header['PIXELSCL']
            cx = (big - 1) / 2 + off[0] / ps
            cy = (big - 1) / 2 + off[1] / ps
            jx, jy = int(round(cx)), int(round(cy))
            h = n // 2
            crop = img[jy - h:jy + h + 1, jx - h:jx + h + 1]
            crop = np.fft.ifftn(fourier_shift(np.fft.fftn(np.pad(crop, 8)), (jy - cy, jx - cx))).real[8:-8, 8:-8]
            self.psf[roll] = crop / th['t_lyot']
        np.savez(self.cache, sep0=sep, **{f'r{k}': v for k, v in self.psf.items()})

    def stamp(self, roll, dx, dy, flux_jy, pixar, size, sep=None):
        """Planet image (MJy/sr) in a size x size frame centred on the star, planet at (dx,dy).
        If `sep` differs from the model separation, rescale by the mask transmission."""
        p = self.psf[roll]
        if sep is not None:
            p = p * self.tm(sep) / self.tm(self.sep0)
        out = np.zeros((size, size))
        c = (size - 1) // 2
        jx, jy = int(np.floor(c + dx)), int(np.floor(c + dy))
        fx, fy = c + dx - jx, c + dy - jy
        h = self.n // 2
        sh = np.fft.ifftn(fourier_shift(np.fft.fftn(np.pad(p, 4)), (fy, fx))).real[4:-4, 4:-4]
        if getattr(self, 'smooth', 0):
            sh = gaussian_filter(sh, self.smooth)
        y0, x0 = jy - h, jx - h
        ys, xs = slice(max(y0, 0), min(y0 + self.n, size)), slice(max(x0, 0), min(x0 + self.n, size))
        out[ys, xs] = sh[ys.start - y0:ys.stop - y0, xs.start - x0:xs.stop - x0]
        return out * flux_jy * 1e-6 / pixar      # Jy -> MJy, per steradian


def reduce(cube, meta, method='ADIRDI', k=K_FIT, sci_only_change=None):
    """Final north-up image for one method and one K (fast path of 04_psfsub)."""
    n = cube.shape[-1]
    mask = psfsub.annulus(n)
    sci, ref, libs = psfsub.libraries(meta)
    frames = []
    for i in sci:
        resid, _, _ = psfsub.klip(cube[i][mask], cube[libs[i][method]][:, mask], k)
        img = np.zeros((n, n))
        img[mask] = resid[-1]
        frames.append(psfsub.to_north_up(img, meta[i]))
    return np.nanmean(frames, axis=0)


def inject(cube, meta, model, sep, pa, flux, sign=+1, scale_mask=False):
    out = cube.copy()
    e, nn = sep * np.sin(np.deg2rad(pa)), sep * np.cos(np.deg2rad(pa))
    for i, m in enumerate(meta):
        if m['kind'] != 'sci':
            continue
        dx, dy = sky_to_det(m, e, nn)
        out[i] += sign * model.stamp(m['roll'], dx, dy, flux, m['pixar'], cube.shape[-1],
                                     sep=sep if scale_mask else None)
    return out


def ap_mask(n, x, y, r):
    yy, xx = np.mgrid[:n, :n]
    return np.hypot(xx - x, yy - y) <= r


def fit_planet(cube, meta, model, scale, guess, method='ADIRDI', k=K_FIT, rfit=None, bound_px=None):
    """Negative-planet fit. guess = (sep_arcsec, pa_deg, flux_jy).

    bound_px (MIRI): first fit the flux alone at the guessed position, then keep the
    position within bound_px of the guess.  With a broad PSF and strong self-subtraction
    the unconstrained fit can lower the residual by putting a bright negative source on
    the stellar residual instead of on the planet."""
    n = cube.shape[-1]
    c = (n - 1) / 2
    rfit = rfit or 5.0

    def region(sep, pa):
        x = c - sep * np.sin(np.deg2rad(pa)) / scale
        y = c + sep * np.cos(np.deg2rad(pa)) / scale
        return ap_mask(n, x, y, rfit)

    reg = region(guess[0], guess[1])

    def cost(p):
        sep, pa, lf = p
        img = reduce(inject(cube, meta, model, sep, pa, 10 ** lf, -1), meta, method, k)
        return np.nansum(img[reg] ** 2)

    x0 = [guess[0], guess[1], np.log10(guess[2])]
    if bound_px:
        from scipy.optimize import minimize_scalar
        f1 = minimize_scalar(lambda lf: cost([guess[0], guess[1], lf]),
                             bounds=(x0[2] - 1.5, x0[2] + 0.5), method="bounded", options=dict(xatol=0.003))
        x0[2] = f1.x
        unbounded = cost

        def cost(p):
            d = np.hypot(p[0] - guess[0], guess[0] * np.deg2rad(p[1] - guess[1])) / scale
            return unbounded(p) if d <= bound_px else 1e30
    r = minimize(cost, x0, method='Nelder-Mead',
                 options=dict(xatol=1e-4, fatol=1e-12, initial_simplex=[x0, [x0[0] + 0.01, x0[1], x0[2]],
                                                                        [x0[0], x0[1] + 0.7, x0[2]],
                                                                        [x0[0], x0[1], x0[2] + 0.05]],
                              maxiter=400))
    return r.x[0], r.x[1], 10 ** r.x[2], r


def peak_guess(img, scale, rmin=8, rmax=25):
    n = img.shape[-1]
    c = (n - 1) / 2
    yy, xx = np.mgrid[:n, :n]
    r = np.hypot(xx - c, yy - c)
    sel = (r > rmin) & (r < rmax) & np.isfinite(img)
    j = np.nanargmax(np.where(sel, img, -np.inf))
    y, x = np.unravel_index(j, img.shape)
    sep = np.hypot(x - c, y - c) * scale
    pa = np.rad2deg(np.arctan2(-(x - c), y - c)) % 360
    return sep, pa


def snr_ring(img, sep_px, pa, rap, exclude=None):
    """Mawet et al. 2014: signal aperture vs. N-1 independent apertures on the same ring."""
    n = img.shape[-1]
    c = (n - 1) / 2
    nap = int(np.floor(2 * np.pi * sep_px / (2 * rap)))
    angles = pa + np.arange(nap) * 360.0 / nap
    fl = []
    for a in angles:
        x = c - sep_px * np.sin(np.deg2rad(a))
        y = c + sep_px * np.cos(np.deg2rad(a))
        m = ap_mask(n, x, y, rap)
        fl.append(np.nansum(img[m]))
    fl = np.array(fl)
    sig, bkg = fl[0], fl[1:]
    if exclude:   # drop apertures next to the planet (its wings)
        bkg = fl[1 + exclude:len(fl) - exclude]
    snr = (sig - bkg.mean()) / (bkg.std(ddof=1) * np.sqrt(1 + 1 / len(bkg)))
    return snr, sig, bkg


def contrast_curve(img_clean, scale, rap, throughput, fstar_mjysr_equiv, seps_px):
    """5-sigma-equivalent (FPF 2.9e-7) flux limit per separation, in units of the star."""
    n = img_clean.shape[-1]
    c = (n - 1) / 2
    out = []
    fpf = 2.9e-7
    for s in seps_px:
        nap = int(np.floor(2 * np.pi * s / (2 * rap)))
        if nap < 3:
            out.append(np.nan)
            continue
        fl = []
        for a in np.arange(nap) * 360.0 / nap:
            x = c - s * np.sin(np.deg2rad(a))
            y = c + s * np.cos(np.deg2rad(a))
            fl.append(np.nansum(img_clean[ap_mask(n, x, y, rap)]))
        fl = np.array(fl)
        tau = stats.t.ppf(1 - fpf, nap - 1)
        lim = tau * fl.std(ddof=1) * np.sqrt(1 + 1 / nap) + fl.mean()
        out.append(lim)
    return np.array(out) / throughput / fstar_mjysr_equiv


def run(filt):
    z = np.load(ALIGN / f'{filt}.npz')
    meta = json.loads((ALIGN / f'{filt}.json').read_text())
    cube = z['cube'].astype(np.float64)
    star0 = z['star0']
    m0 = meta[0]
    scale = np.sqrt(abs(np.linalg.det(psfsub.north_matrix(m0))))   # arcsec / pixel
    info = filter_info(filt)
    res = dict(filter=filt, scale=scale, star0=list(map(float, star0)), pivot=info['pivot'])

    final = reduce(cube, meta, 'ADIRDI', K_FIT)
    sep0, pa0 = peak_guess(final, scale)
    model = PlanetModel(filt, meta, star0, sep0, pa0)
    # flux guess from the peak ratio of data and a unit-flux model
    unit = reduce(inject(np.zeros_like(cube), meta, model, sep0, pa0, 1.0), meta, 'ADIRDI', K_FIT)
    n_ = final.shape[-1]
    ap0 = ap_mask(n_, (n_ - 1) / 2 - sep0 / scale * np.sin(np.deg2rad(pa0)),
                  (n_ - 1) / 2 + sep0 / scale * np.cos(np.deg2rad(pa0)), 4)
    f0 = np.nansum(final[ap0]) / np.nansum(unit[ap0])
    print(f'  first guess: sep {sep0 * 1e3:.0f} mas, PA {pa0:.1f} deg, flux {f0 * 1e6:.1f} uJy')
    sep, pa, flux, opt = fit_planet(cube, meta, model, scale, (sep0, pa0, f0))
    res.update(sep_mas=sep * 1e3, pa=pa, flux_jy=flux, fit_cost=float(opt.fun), fit_iter=int(opt.nit))
    print(f'  fit: sep {sep * 1e3:.1f} mas  PA {pa:.2f} deg  flux {flux * 1e6:.2f} uJy  ({opt.nit} it)')

    # planet-free data, and injection-recovery for error bars
    empty = inject(cube, meta, model, sep, pa, flux, -1)
    pas = [p for p in np.linspace(0, 360, 16, endpoint=False) + pa if abs(((p - pa + 180) % 360) - 180) > 40][:12]
    rec = []
    for p in pas:
        trial = inject(empty, meta, model, sep, p % 360, flux, +1)
        s2, p2, f2, _ = fit_planet(trial, meta, model, scale, (sep, p % 360, flux))
        rec.append((s2 - sep, ((p2 - p + 180) % 360) - 180, f2 / flux - 1))
    rec = np.array(rec)
    sys_px = 0.1 * scale
    esep = np.hypot(rec[:, 0].std(ddof=1), sys_px)
    epa = np.hypot(rec[:, 1].std(ddof=1), np.rad2deg(sys_px / sep))
    eflux = rec[:, 2].std(ddof=1)
    res.update(esep_mas=esep * 1e3, epa=epa, eflux_rel=eflux, inj_bias=list(rec.mean(0)))
    mb = -2.5 * np.log10(flux / info['zp_jy'])
    emb = np.hypot(2.5 / np.log(10) * eflux, 2.5 / np.log(10) * 0.05)  # + 5% absolute calibration
    fstar = info['zp_jy'] * 10 ** (-0.4 * PAPER[filt]['mstar'])     # stellar model flux (paper)
    res.update(mb=mb, emb=emb, dmag=mb - PAPER[filt]['mstar'], fstar_jy=fstar, contrast=flux / fstar)
    print(f'  errors: {esep * 1e3:.1f} mas, {epa:.2f} deg, {eflux * 100:.1f} %   m_b = {mb:.3f}  dmag = {mb - PAPER[filt]["mstar"]:.3f}'
          f'   (paper: {PAPER[filt]["sep"]} mas, {PAPER[filt]["pa"]} deg, dmag {PAPER[filt]["dmag"]})')

    # SNR in every method's final image (planet aperture radius ~ 1 lambda/D)
    lam_d = info['pivot'] * 1e-6 / 5.2 * 206265 / scale       # Lyot-reduced aperture ~5.2 m
    rap = max(1.0, 0.5 * lam_d * 1.5)
    sub = np.load(SUB / f'{filt}.npz')
    snrs = {}
    sep_px = sep / scale
    for key in ('adi_classic', 'rdi_classic'):
        snrs[key] = float(snr_ring(sub[key], sep_px, pa, rap, exclude=1)[0])
    for meth in ('ADI', 'RDI', 'ADIRDI'):
        kk = sub[meth].shape[0]
        snrs[meth] = [float(snr_ring(sub[meth][k], sep_px, pa, rap, exclude=1)[0]) for k in range(kk)]
    snrs['raw'] = float(snr_ring(sub['raw'], sep_px, pa, rap, exclude=1)[0])
    res['snr'] = snrs
    res['rap'] = rap
    print(f"  SNR ADI+RDI K={K_FIT}: {snrs['ADIRDI'][K_FIT - 1]:.1f}  RDI: {snrs['RDI'][K_FIT - 1]:.1f}  ADI: {snrs['ADI'][-1]:.1f}")

    # contrast curve: noise from the planet-subtracted ADI+RDI image; throughput from
    # injecting the planet model (rescaled by the mask transmission at each separation)
    seps_px = np.arange(6, 70, 2.0)
    clean = reduce(empty, meta, 'ADIRDI', K_FIT)
    thr = []        # aperture sum after KLIP, per Jy of injected source
    for s_ in seps_px:
        vals = []
        for a in (30, 120, 210, 300):
            p_ = (pa + a) % 360
            inj = reduce(inject(empty, meta, model, s_ * scale, p_, flux, scale_mask=True), meta, 'ADIRDI', K_FIT) - clean
            x = (inj.shape[-1] - 1) / 2 - s_ * np.sin(np.deg2rad(p_))
            y = (inj.shape[-1] - 1) / 2 + s_ * np.cos(np.deg2rad(p_))
            vals.append(np.nansum(inj[ap_mask(inj.shape[-1], x, y, rap)]) / flux)
        thr.append(np.median(vals))
    thr = np.array(thr)
    lim_ap = contrast_curve(clean, scale, rap, 1.0, 1.0, seps_px)   # 5-sigma aperture sum
    lim_jy = lim_ap / thr
    th = throughputs(filt)
    res.update(cc_sep=list(seps_px * scale), cc_contrast=list(lim_jy / fstar),
               mask_radii=th['radii'], mask_trans=th['t_mask'], t_lyot=th['t_lyot'])
    np.savez_compressed(SUB / f'{filt}_analysis.npz', clean=clean, final=final, unit=unit)
    res = photcal(res, meta)
    (SUB / f'{filt}_analysis.json').write_text(json.dumps(res, indent=1, default=float))
    return res


def photcal(res, meta):
    """Add the result converted to the paper's (2022) calibration coefficients.

    The pipeline multiplies DN/s by PHOTMJSR; the same data reduced with the 2022 reference
    file would be brighter by old/new, and so would every fitted flux."""
    filt = res['filter']
    if 'flux_fit_jy' in res:                       # undo an earlier (withdrawn) Lyot rescaling
        corr = res['flux_jy'] / res['flux_fit_jy']
        res['flux_jy'] = res.pop('flux_fit_jy')
        res['cc_contrast'] = [c / corr for c in res['cc_contrast']]
        res.pop('photcal', None)
    info = filter_info(filt)
    mb = -2.5 * np.log10(res['flux_jy'] / info['zp_jy'])
    res.update(mb=mb, dmag=mb - PAPER[filt]['mstar'], contrast=res['flux_jy'] / res['fstar_jy'])
    old, new, old_ref, new_ref = calibration_change(S2 / f"{meta[0]['root']}_calints.fits")
    f22 = res['flux_jy'] * old / new
    # compare in flux density, so that the (convention-dependent) Vega zero point drops out:
    # dmag in the paper's own convention = paper dmag - 2.5 log10(F_lambda ours / F_lambda paper)
    flam22 = f22 * 1e-26 * 2.99792458e14 / info['pivot'] ** 2          # W m-2 um-1
    dmag22 = PAPER[filt]['dmag'] - 2.5 * np.log10(flam22 / PAPER[filt]['flux'])
    res['cal2022'] = dict(photmjsr_old=old, photmjsr_new=new, ref_old=old_ref, ref_new=new_ref,
                          factor=old / new, flux_jy=f22, flam=flam22, dmag=dmag22)
    print(f"  calibration: {new_ref} {new:.4f}  vs 2022 {old_ref} {old:.4f}  ->  dmag now {res['dmag']:.3f};"
          f" 2022 calibration, paper's zero point {dmag22:.3f}  (paper {PAPER[filt]['dmag']} +- {PAPER[filt]['edmag']})")
    return res

if __name__ == '__main__':
    quiet()
    args = sys.argv[1:]
    if args and args[0] == '--recal':      # apply photcal() to finished analyses only
        for f in (args[1:] or NIRCAM_FILTERS):
            p = SUB / f'{f}_analysis.json'
            if p.exists():
                print(f)
                res = photcal(json.loads(p.read_text()), json.loads((ALIGN / f'{f}.json').read_text()))
                p.write_text(json.dumps(res, indent=1, default=float))
        sys.exit()
    for f in (args or NIRCAM_FILTERS):
        print(f)
        run(f)
