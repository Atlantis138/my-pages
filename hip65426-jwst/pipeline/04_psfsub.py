"""Stage 3b: remove the residual starlight and reveal the planet.

All methods work on the registered cut-outs from 03_align.py (star at the centre).

classical ADI   roll-1 average minus roll-2 average.  The planet turns with the
                telescope (by ~10 deg) while the stellar speckles stay fixed, so it
                survives as a positive/negative pair.
classical RDI   average of the 9-dither reference star images, scaled to the
                science image by least squares, subtracted.
KLIP            Karhunen-Loeve Image Processing (Soummer, Pueyo & Larkin 2012):
                principal components of a library of PSF images; the first K
                components are projected out of every science integration.
                Libraries: ADI = the other roll, RDI = reference star,
                ADI+RDI = both.  Single zone (r_in < r < r_out), like the paper.
Every residual integration is then rotated to north-up/east-left using the
pipeline WCS and the integrations are averaged.

    python 04_psfsub.py [filter ...]
"""
import sys, json
import numpy as np
from scipy.ndimage import map_coordinates
from common import ALIGN, SUB, NIRCAM_FILTERS

R_IN, R_OUT = 7.0, 78.0


def annulus(n, r_in=R_IN, r_out=R_OUT):
    c = (n - 1) / 2
    yy, xx = np.mgrid[:n, :n]
    r = np.hypot(xx - c, yy - c)
    return (r >= r_in) & (r <= r_out)


def klip(target, library, kmax):
    """Residuals of `target` (p,) after removing 1..kmax KL modes of `library` (n, p).
    Returns array (kmax, p)."""
    T = target - target.mean()
    R = library - library.mean(axis=1, keepdims=True)
    C = R @ R.T
    evals, evecs = np.linalg.eigh(C)
    order = np.argsort(evals)[::-1]
    evals, evecs = evals[order], evecs[:, order]
    good = evals > evals[0] * 1e-10
    evals, evecs = evals[good], evecs[:, good]
    Z = (evecs.T @ R) / np.sqrt(evals)[:, None]          # KL modes, orthonormal rows
    coef = Z @ T
    kmax = min(kmax, len(evals))
    model = np.cumsum(coef[:kmax, None] * Z[:kmax], axis=0)
    return T[None, :] - model, Z, evals


def north_matrix(meta):
    """2x2 matrix M with [east, north] (arcsec) = M @ [dx, dy] (pixels)."""
    return np.array([[meta['vx'][0], meta['vy'][0]], [meta['vx'][1], meta['vy'][1]]])


def to_north_up(img, meta, scale=None, order=3):
    """Resample an image centred on the star to north-up, east-left, same pixel scale."""
    n = img.shape[-1]
    c = (n - 1) / 2
    M = north_matrix(meta)
    if scale is None:
        scale = np.sqrt(abs(np.linalg.det(M)))
    v, u = np.mgrid[:n, :n]
    east = -(u - c) * scale
    north = (v - c) * scale
    d = np.linalg.solve(M, np.vstack([east.ravel(), north.ravel()]))
    coords = np.vstack([d[1] + c, d[0] + c])
    if img.ndim == 2:
        return map_coordinates(img, coords, order=order, mode='constant', cval=np.nan).reshape(n, n)
    return np.array([map_coordinates(i, coords, order=order, mode='constant', cval=np.nan).reshape(n, n)
                     for i in img])


def libraries(meta):
    sci = [i for i, m in enumerate(meta) if m['kind'] == 'sci']
    ref = [i for i, m in enumerate(meta) if m['kind'] == 'ref']
    out = {}
    for i in sci:
        other = [j for j in sci if meta[j]['roll'] != meta[i]['roll']]
        out[i] = dict(ADI=other, RDI=ref, ADIRDI=ref + other)
    return sci, ref, out


def run(filt, cube=None, kmax=None):
    z = np.load(ALIGN / f'{filt}.npz')
    meta = json.loads((ALIGN / f'{filt}.json').read_text())
    cube = z['cube'].astype(np.float64) if cube is None else cube
    n = cube.shape[-1]
    mask = annulus(n)
    sci, ref, libs = libraries(meta)
    res = {}
    # -- no subtraction (just rotated & averaged) and classical methods
    raw = np.nanmean([to_north_up(cube[i], meta[i]) for i in sci], axis=0)
    r1 = [i for i in sci if meta[i]['roll'] == 1]
    r2 = [i for i in sci if meta[i]['roll'] == 2]
    m1, m2 = cube[r1].mean(0), cube[r2].mean(0)
    adi_c = 0.5 * (to_north_up(m1 - m2, meta[r1[0]]) + to_north_up(m2 - m1, meta[r2[0]]))
    refmean = cube[ref].mean(0)
    w = annulus(n, 5, 40)
    rdi_frames = []
    for i in sci:
        a = np.vstack([refmean[w], np.ones(w.sum())]).T
        coef, *_ = np.linalg.lstsq(a, cube[i][w], rcond=None)
        rdi_frames.append(to_north_up(cube[i] - coef[0] * refmean - coef[1], meta[i]))
    rdi_c = np.nanmean(rdi_frames, axis=0)
    res['raw'], res['adi_classic'], res['rdi_classic'] = raw, adi_c, rdi_c
    res['roll1'], res['roll2'], res['refmean'] = m1, m2, refmean
    # -- KLIP for all three libraries and all K
    for method in ('ADI', 'RDI', 'ADIRDI'):
        K = max(len(libs[i][method]) for i in sci) if kmax is None else kmax
        stack = np.full((len(sci), K, n, n), np.nan)
        for s, i in enumerate(sci):
            lib = cube[libs[i][method]][:, mask]
            resid, _, _ = klip(cube[i][mask], lib, K)
            frame = np.zeros((K, n, n))
            frame[:, mask] = np.pad(resid, ((0, K - len(resid)), (0, 0)), mode='edge')
            stack[s] = to_north_up(frame, meta[i])
        res[method] = np.nanmean(stack, axis=0)   # (K, n, n)
    return res


if __name__ == '__main__':
    for f in (sys.argv[1:] or NIRCAM_FILTERS):
        out = run(f)
        np.savez_compressed(SUB / f'{f}.npz', **{k: v.astype(np.float32) for k, v in out.items()})
        print(f, {k: v.shape for k, v in out.items()})
