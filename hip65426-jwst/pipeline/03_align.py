"""Stage 3a: find the occulted star behind the coronagraph and register all frames.

The star itself is hidden by the MASK335R occulter, but the light that leaks
around it has a characteristic shape.  For each filter:
  1. a model of the occulted-star image is computed with `stpsf`, using the
     telescope wavefront (OPD) measured by wavefront sensing on 2022-07-29;
  2. the first science integration is fitted with that model shifted by a
     sub-pixel (dx, dy) (Fourier shift) plus scale and offset -> absolute star position;
  3. every other integration (both rolls and the 9 reference dithers) is fitted
     against the first science integration the same way -> relative offsets;
  4. all frames are shifted (cubic-spline interpolation) so that the star sits
     exactly at the centre of a 161x161 cut-out.  A Fourier shift would be exact for
     a band-limited image, but the sharp leak of starlight at the mask centre makes it
     ring along the rows and columns through the star.
F250M is undersampled; as in Carter et al. it is smoothed with a Gaussian of
sigma = 1.3 pixel before registration.

    python 03_align.py [filter ...]
"""
import sys, glob, json
import numpy as np
from scipy.ndimage import fourier_shift, gaussian_filter, shift as spline_shift
from scipy.optimize import least_squares
from common import S2, ALIGN, WORK, NIRCAM_FILTERS, quiet

HALF = 80                      # cut-out half size -> 161 x 161
MASK_CENTRE = (149.9, 174.4)   # MASK335R centre (F335M), only a starting guess


def fshift(img, dx, dy):
    """Shift an image by (dx, dy) pixels using the Fourier shift theorem."""
    return np.fft.ifftn(fourier_shift(np.fft.fftn(img), (dy, dx))).real


def fit_shift(img, tmpl, weight, p0=(0, 0)):
    """Find (dx, dy, a, b) minimising |w (img - a*shift(tmpl) - b)|^2; a, b solved linearly."""
    sel = weight > 0
    w = weight[sel]

    def resid(p):
        m = fshift(tmpl, p[0], p[1])[sel]
        A = np.vstack([m, np.ones_like(m)]).T * w[:, None]
        coef, *_ = np.linalg.lstsq(A, img[sel] * w, rcond=None)
        return img[sel] * w - A @ coef

    r = least_squares(resid, p0, x_scale=0.1, diff_step=1e-3)
    m = fshift(tmpl, *r.x)[sel]
    A = np.vstack([m, np.ones_like(m)]).T
    coef, *_ = np.linalg.lstsq(A * w[:, None], img[sel] * w, rcond=None)
    return r.x, coef


def star_model(filt, size):
    """stpsf image of the star centred behind MASK335R, detector sampling, size x size."""
    import stpsf
    cache = WORK / f'model_star_{filt}.npy'
    if cache.exists():
        return np.load(cache)
    nc = stpsf.NIRCam()
    nc.filter = filt
    nc.image_mask = 'MASK335R'
    nc.pupil_mask = 'MASKRND'
    nc.set_position_from_aperture_name('NRCA5_MASK335R')
    nc.load_wss_opd_by_date('2022-07-29T23:00:00', choice='before', plot=False)
    psf = nc.calc_psf(fov_pixels=size, oversample=4, nlambda=9)
    img = psf['DET_SAMP'].data.astype(np.float64)
    np.save(cache, img)
    return img


def load(filt):
    frames = []
    for f in sorted(glob.glob(str(S2 / '*nrcalong_clean.npz'))):
        z = np.load(f)
        if str(z['filter']) != filt:
            continue
        kind = str(z['kind'])
        root = f.split('/')[-1].replace('_clean.npz', '')
        roll = 1 if root.startswith('jw01386002') else 2 if root.startswith('jw01386003') else 0
        for i in range(z['data'].shape[0]):
            frames.append(dict(root=root, int=i, kind=kind, roll=roll, dither=int(z['dither']),
                               data=z['data'][i].astype(np.float64), err=z['err'][i].astype(np.float64),
                               roll_ref=float(z['roll']), vx=z['vx'], vy=z['vy'], pixar=float(z['pixar_sr'])))
    order = {'sci': 0, 'ref': 1}
    frames.sort(key=lambda d: (order[d['kind']], d['roll'], d['root'], d['int']))
    return frames


def run(filt):
    frames = load(filt)
    if filt == 'F250M':
        for fr in frames:
            fr['data'] = gaussian_filter(fr['data'], 1.3)
    ny, nx = frames[0]['data'].shape
    yy, xx = np.mgrid[:ny, :nx]

    # 1. absolute star position in the first science integration
    S = 65                     # odd: stpsf puts the star on the central pixel (index 32)
    model = star_model(filt, S)
    first = frames[0]['data']
    cx, cy = MASK_CENTRE
    ix, iy = int(round(cx)), int(round(cy))
    h = S // 2
    cut = first[iy - h:iy + h + 1, ix - h:ix + h + 1]
    r = np.hypot(*np.mgrid[-h:h + 1, -h:h + 1])
    weight = ((r < 22)).astype(float)
    (dx, dy), (a, b) = fit_shift(cut, model, weight)
    star0 = (ix + dx, iy + dy)
    print(f'  star in first science frame: x={star0[0]:.3f} y={star0[1]:.3f}  (model scale {a:.3g})')

    # 2. relative offsets of every frame w.r.t. the first one
    rr = np.hypot(xx - star0[0], yy - star0[1])
    w = (rr < 14).astype(float)
    offsets = []
    for fr in frames:
        (ddx, ddy), coef = fit_shift(fr['data'], first, w)
        # the frame equals `first` shifted by (ddx, ddy): its star is at star0 + (ddx, ddy)
        offsets.append((ddx, ddy))
    offsets = np.array(offsets)

    # 3. cut-outs with the star at the exact centre
    cube, ecube = [], []
    for fr, (ddx, ddy) in zip(frames, offsets):
        sx, sy = star0[0] + ddx, star0[1] + ddy
        jx, jy = int(round(sx)), int(round(sy))
        big = np.zeros((2 * HALF + 41, 2 * HALF + 41))
        ebig = np.zeros_like(big)
        ys = slice(jy - HALF - 20, jy + HALF + 21)
        xs = slice(jx - HALF - 20, jx + HALF + 21)
        # pad when the cut-out reaches outside the 320x320 subarray
        src = np.pad(fr['data'], 120)[ys.start + 120:ys.stop + 120, xs.start + 120:xs.stop + 120]
        esrc = np.pad(fr['err'], 120, constant_values=np.inf)[ys.start + 120:ys.stop + 120, xs.start + 120:xs.stop + 120]
        big[:] = src
        sh = spline_shift(big, (-(sy - jy), -(sx - jx)), order=3, mode='nearest')
        cube.append(sh[20:-20, 20:-20])
        ecube.append(esrc[20:-20, 20:-20])
        fr['star'] = (sx, sy)
    cube = np.array(cube, np.float32)
    ecube = np.array(ecube, np.float32)
    meta = [dict(root=f['root'], int=f['int'], kind=f['kind'], roll=f['roll'], dither=f['dither'],
                 roll_ref=f['roll_ref'], star_x=f['star'][0], star_y=f['star'][1],
                 vx=list(map(float, f['vx'])), vy=list(map(float, f['vy'])), pixar=f['pixar'])
            for f in frames]
    np.savez_compressed(ALIGN / f'{filt}.npz', cube=cube, err=ecube, offsets=offsets, star0=star0,
                        model=model, first_cut=cut)
    (ALIGN / f'{filt}.json').write_text(json.dumps(meta, indent=1))
    ref = offsets[[m['kind'] == 'ref' for m in meta]]
    print(f'  {len(frames)} frames; roll-2 offset {offsets[[m["roll"] == 2 for m in meta]].mean(0).round(3)} px;'
          f' reference dithers span {np.ptp(ref[:, 0]):.2f} x {np.ptp(ref[:, 1]):.2f} px')


if __name__ == '__main__':
    quiet()
    for f in (sys.argv[1:] or NIRCAM_FILTERS):
        print(f)
        run(f)
