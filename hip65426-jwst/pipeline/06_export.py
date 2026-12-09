"""Pack the real intermediate and final products for the web page.

data/arrays.bin + data/arrays.json : images and cubes.  Encodings:
    f32   little-endian float32
    u8    uint8 (bit masks / counts)
    u16a  uint16, asinh-quantised: x = s * sinh(a0 + q / 65535 * (a1 - a0))
          (keeps the full dynamic range of coronagraphic images in 2 bytes/pixel,
           so the page can apply any stretch itself)
data/summary.json : numbers, tables and curves.

    python 06_export.py
"""
import json, glob
import numpy as np
from common import (DEMO, S2, ALIGN, SUB, OUT, PAPER, NIRCAM_FILTERS, MIRI_FILTERS, header_table)
from photometry import filter_info
import importlib

align = importlib.import_module('03_align')
psfsub = importlib.import_module('04_psfsub')


class Pack:
    def __init__(self):
        self.buf = bytearray()
        self.index = {}

    def _add(self, name, raw, shape, enc, **kw):
        while len(self.buf) % 4:
            self.buf.append(0)
        self.index[name] = dict(off=len(self.buf), shape=list(shape), enc=enc, **kw)
        self.buf += raw

    def f32(self, name, a):
        a = np.nan_to_num(np.asarray(a, np.float32), nan=np.nan)
        self._add(name, a.astype('<f4').tobytes(), a.shape, 'f32')

    def u8(self, name, a):
        a = np.asarray(a).astype(np.uint8)
        self._add(name, a.tobytes(), a.shape, 'u8')

    def u16a(self, name, a, s=None):
        a = np.asarray(a, np.float64)
        fin = np.isfinite(a)
        if s is None:
            s = max(1.4826 * np.median(np.abs(a[fin] - np.median(a[fin]))), 1e-12) * 0.2
        t = np.arcsinh(np.where(fin, a, 0) / s)
        a0, a1 = float(t[fin].min()), float(t[fin].max())
        q = np.round((t - a0) / (a1 - a0) * 65534).astype(np.uint16)
        q[~fin] = 65535                     # NaN marker
        self._add(name, q.astype('<u2').tobytes(), a.shape, 'u16a', s=float(s), a0=a0, a1=a1)

    def save(self):
        (OUT / 'arrays.bin').write_bytes(bytes(self.buf))
        (OUT / 'arrays.json').write_text(json.dumps(self.index, indent=0))
        print(f'arrays.bin: {len(self.buf) / 1e6:.2f} MB, {len(self.index)} arrays')


def crop(a, half, c=None):
    n = a.shape[-1]
    c = (n - 1) // 2 if c is None else c
    return a[..., c - half:c + half + 1, c - half:c + half + 1]


def snr_map(img, rin=3):
    """Pixel SNR: value / robust std of its 2-pixel-wide annulus (planet region included,
    robust estimator)."""
    n = img.shape[-1]
    c = (n - 1) / 2
    yy, xx = np.mgrid[:n, :n]
    r = np.hypot(xx - c, yy - c)
    out = np.full_like(img, np.nan)
    for r0 in np.arange(rin, r.max(), 1.0):
        ring = (r >= r0 - 1) & (r < r0 + 2) & np.isfinite(img)
        sel = (r >= r0) & (r < r0 + 1)
        if ring.sum() < 20:
            continue
        v = img[ring]
        sd = 1.4826 * np.median(np.abs(v - np.median(v)))
        out[sel] = (img[sel] - np.median(v)) / sd
    return out


def main():
    P = Pack()
    S = dict(filters={}, paper=PAPER)

    # ---------- observation log
    rows = header_table()
    S['observations'] = [dict(root=r['root'], inst=r['inst'], target=r['target'], filter=r['filter'], kind=r['kind'],
                              ngroups=r['ngroups'], nints=r['nints'], readpatt=r['readpatt'], dither=r['dither'],
                              roll=round(r['roll'] or 0.0, 2), date=r['date'][:19], exptype=r['exptype']) for r in rows]

    # ---------- stage 1 demo (F444W, roll 1, integration 1)
    d = np.load(DEMO / 'stage1_demo.npz')
    S['stage1'] = dict(group_time=float(d['group_time']), ngroups=int(d['raw'].shape[0]),
                       jump_pixels=int(d['jump'].any(0).sum()), jump_events=int(d['jump'].sum()),
                       sat_pixels=int(d['sat'].any(0).sum()))
    raw = d['raw']
    P.u16a('s1_raw0', raw[0], s=50.0)
    P.u16a('s1_rawlast', raw[-1] - raw[0], s=5.0)
    for key, name in (('superbias', 's1_d_sb'), ('border_rows', 's1_d_border'), ('flicker', 's1_d_flicker')):
        P.f32(name, (d[key][2] - d[key][1]))
    def rowscatter(a):
        dd = a[2] - a[1]
        return float(np.std(np.median(dd[:, :100], axis=1)))
    S['stage1'].update(row_sd_superbias=rowscatter(d['superbias']), row_sd_border=rowscatter(d['border_rows']),
                       row_sd_flicker=rowscatter(d['flicker']))
    P.u8('s1_flags', (d['jump'].any(0) * 1) | (d['sat'].any(0) * 2))
    P.u8('s1_jumpgroup', np.where(d['jump'].any(0), d['jump'].argmax(0), 255))
    P.u16a('s1_rate', d['rate'], s=0.02)
    # ramp viewer: 64x64 around the star
    x0, y0 = 149 - 32, 174 - 32
    sl = (slice(None), slice(y0, y0 + 64), slice(x0, x0 + 64))
    P.f32('ramp_raw', raw[sl])
    P.f32('ramp_cor', d['flicker'][sl])
    P.u8('ramp_jump', d['jump'][sl])
    P.f32('ramp_rate', d['rate'][y0:y0 + 64, x0:x0 + 64])
    S['stage1']['ramp_origin'] = [x0, y0]

    # ---------- stage 2 (same exposure)
    z = np.load(S2 / 'jw01386002001_0310a_00001_nrcalong_clean.npz')
    P.u16a('s2_cal', z['raw'][0], s=0.01)
    P.u16a('s2_clean', z['data'][0], s=0.01)
    hot = z['hot'] if 'hot' in z else np.zeros(z['raw'].shape[1:], bool)
    P.u8('s2_masks', (z['flagged'][0] * 1) | (z['temporal'][0] * 2) | (z['static'] * 4) | (hot * 8))
    S['stage2'] = dict(flagged=int(z['flagged'][0].sum()), temporal=int(z['temporal'][0].sum()),
                       static=int(z['static'].sum()), hot=int(hot.sum()),
                       pixar_sr=float(z['pixar_sr']), scale_x=float(np.hypot(*z['vx'])), scale_y=float(np.hypot(*z['vy'])))

    # ---------- per NIRCam filter
    for f in NIRCAM_FILTERS + MIRI_FILTERS:
        if not (SUB / f'{f}_analysis.json').exists():
            print('skip', f)
            continue
        res = json.loads((SUB / f'{f}_analysis.json').read_text())
        meta = json.loads((ALIGN / f'{f}.json').read_text())
        za = np.load(ALIGN / f'{f}.npz')
        sub = np.load(SUB / f'{f}.npz')
        an = np.load(SUB / f'{f}_analysis.npz')
        half = 40 if f in NIRCAM_FILTERS else 20
        for k in ('raw', 'adi_classic', 'rdi_classic'):
            P.f32(f'{f}_{k}', crop(sub[k], half))
        P.f32(f'{f}_ADI', crop(sub['ADI'][-1], half))
        P.f32(f'{f}_RDI', crop(sub['RDI'][min(5, sub['RDI'].shape[0] - 1)], half))
        P.f32(f'{f}_ADIRDI', crop(sub['ADIRDI'][5], half))
        P.f32(f'{f}_clean', crop(an['clean'], half))
        P.f32(f'{f}_snr', crop(snr_map(sub['ADIRDI'][5]), half))
        info = filter_info(f)
        res['pivot'] = info['pivot']
        res['zp_jy'] = info['zp_jy']
        res['rolls'] = sorted({round(m['roll_ref'], 2) for m in meta if m['kind'] == 'sci'})
        res['nframes'] = dict(sci=sum(m['kind'] == 'sci' for m in meta), ref=sum(m['kind'] == 'ref' for m in meta))
        res['offsets'] = [[round(float(a), 4), round(float(b), 4)] for a, b in za['offsets']]
        res['frame_kind'] = [m['kind'] + (str(m['roll']) if m['kind'] == 'sci' else '') for m in meta]
        res['frame_dither'] = [m['dither'] for m in meta]
        S['filters'][f] = res

    # ---------- F444W: everything for the live KLIP and the alignment figure
    f = 'F444W'
    za = np.load(ALIGN / f'{f}.npz')
    meta = json.loads((ALIGN / f'{f}.json').read_text())
    cube = za['cube']
    P.f32('klip_cube', crop(cube, 40))
    S['klip'] = dict(n=81, frames=[dict(kind=m['kind'], roll=m['roll'], dither=m['dither'], int=m['int'],
                                        M=psfsub.north_matrix(m).tolist()) for m in meta])
    # Python reference values for checking the in-browser KLIP
    sci, ref, libs = psfsub.libraries(meta)
    P.u16a('align_first', za['first_cut'], s=0.05)
    P.u16a('align_model', za['model'] / za['model'].max() * za['first_cut'].max(), s=0.05)
    (dx, dy), (a, b) = align.fit_shift(za['first_cut'], za['model'],
                                       (np.hypot(*np.mgrid[-32:33, -32:33]) < 22).astype(float))
    best = a * align.fshift(za['model'], dx, dy) + b
    P.f32('align_resid', za['first_cut'] - best)
    S['align'] = dict(star0=list(map(float, za['star0'])), fit_dx=float(dx), fit_dy=float(dy),
                      mask_centre_f444w=[149.9 + 0.157, 174.4 - 0.224])
    # KL modes (RDI library, roll-1 integration 1) for display
    n = 161
    mask = psfsub.annulus(n)
    lib = cube[libs[sci[0]]['RDI']][:, mask].astype(np.float64)
    _, Z, ev = psfsub.klip(cube[sci[0]][mask].astype(np.float64), lib, 6)
    modes = np.zeros((6, n, n))
    modes[:, mask] = Z[:6]
    P.f32('klip_modes', crop(modes, 40))
    S['klip']['eigenvalues'] = (ev / ev.sum()).tolist()
    sub = np.load(SUB / f'{f}.npz')
    P.f32('F444W_roll1', crop(sub['roll1'], 40))
    P.f32('F444W_roll2', crop(sub['roll2'], 40))
    P.f32('F444W_refmean', crop(sub['refmean'], 40))
    for meth in ('ADI', 'RDI', 'ADIRDI'):
        P.f32(f'F444W_{meth}_all', crop(sub[meth], 40))

    # ---------- MIRI glow stick illustration
    if (ALIGN / 'F1140C.npz').exists():
        zm = np.load(ALIGN / 'F1140C.npz')
        if 'demo_before' in zm:
            P.u16a('miri_before', zm['demo_before'], s=0.5)
            P.u16a('miri_bg', zm['demo_bg'], s=0.5)
            P.u16a('miri_after', zm['demo_after'], s=0.05)

    P.save()
    (OUT / 'summary.json').write_text(json.dumps(S, default=float))
    print('summary.json written:', list(S['filters']))


if __name__ == '__main__':
    main()
