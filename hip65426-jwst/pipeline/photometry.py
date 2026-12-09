"""Filter bandpasses and Vega zero points (CALSPEC alpha_lyr_stis_011 x stpsf filter curves)."""
import os
from pathlib import Path
import numpy as np
from astropy.io import fits

VEGA = Path(os.environ.get('HIP_VEGA', Path(__file__).parent / 'work' / 'alpha_lyr_stis_011.fits'))
VEGA_URL = 'https://archive.stsci.edu/hlsps/reference-atlases/cdbs/calspec/alpha_lyr_stis_011.fits'
C = 2.99792458e14  # micron / s


def bandpass(filt):
    import stpsf
    inst = 'MIRI' if filt.endswith('C') else 'NIRCam'
    f = Path(stpsf.utils.get_stpsf_data_path()) / inst / 'filters' / f'{filt}_throughput.fits'
    d = fits.getdata(f, 1)
    wl = np.asarray(d['WAVELENGTH'], float) / 1e4   # Angstrom -> micron
    t = np.asarray(d['THROUGHPUT'], float)
    return wl, t


def vega():
    if not VEGA.exists():
        import urllib.request
        VEGA.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(VEGA_URL, VEGA)
    d = fits.getdata(VEGA, 1)
    wl = np.asarray(d['WAVELENGTH'], float) / 1e4          # micron
    fl = np.asarray(d['FLUX'], float) * 1e-7 * 1e4 * 1e4   # erg/s/cm2/A -> W/m2/um
    return wl, fl


def filter_info(filt):
    """Pivot wavelength (um) and Vega zero point in W/m2/um and in Jy (photon-weighted mean)."""
    wl, t = bandpass(filt)
    vw, vf = vega()
    f = np.interp(wl, vw, vf)
    flam = np.trapezoid(f * t * wl, wl) / np.trapezoid(t * wl, wl)
    pivot = np.sqrt(np.trapezoid(t * wl, wl) / np.trapezoid(t / wl, wl))
    fnu_jy = flam * pivot ** 2 / C * 1e26  # W/m2/Hz -> Jy
    return dict(pivot=pivot, zp_flam=flam, zp_jy=fnu_jy)


def jy_to_flam(jy, pivot):
    return jy * 1e-26 * C / pivot ** 2


if __name__ == '__main__':
    for f in ['F250M', 'F300M', 'F356W', 'F410M', 'F444W', 'F1140C', 'F1550C']:
        i = filter_info(f)
        print(f, {k: round(v, 4) if v > 1e-3 else v for k, v in i.items()})



PAPER_CONTEXT = 'jwst_1041.pmap'   # CRDS context of Carter et al. 2023 (pipeline 1.9.4)


def _photmjsr(path, filt, pupil, subarray):
    from astropy.io import fits
    d = fits.getdata(path, 1)
    cols = d.columns.names
    best = None
    for r in d:
        if r['filter'].strip() != filt or ('pupil' in cols and r['pupil'].strip() != pupil):
            continue
        sub = r['subarray'].strip() if 'subarray' in cols else 'GENERIC'
        if sub == subarray:
            return float(r['photmjsr'])
        if sub in ('GENERIC', 'FULL') and best is None:
            best = float(r['photmjsr'])
    return best


def calibration_change(calfile):
    """PHOTMJSR used for this exposure now, and the one the paper's CRDS context
    (jwst_1041, end of 2022) would have used.  Both are in-flight absolute calibrations;
    the coefficients changed by -4 % ... +59 % between the two, depending on the filter.
    Returns (old, new, old_ref, new_ref); flux_2022 = flux_now * old / new."""
    import os, crds
    from crds import api
    from astropy.io import fits
    h0, h1 = fits.getheader(calfile), fits.getheader(calfile, 1)
    params = {k: v for k, v in {**dict(h1), **dict(h0)}.items() if isinstance(v, (str, int, float))}
    old_ref = crds.getrecommendations(params, reftypes=['photom'], context=PAPER_CONTEXT, observatory='jwst')['photom']
    new_ref = h0['R_PHOTOM'].replace('crds://', '')
    inst = h0['INSTRUME'].lower()
    root = Path(os.environ['CRDS_PATH']) / 'references' / 'jwst' / inst
    if not (root / old_ref).exists():
        api.dump_files(PAPER_CONTEXT, [old_ref])
    filt, pupil, sub = h0['FILTER'], h0.get('PUPIL', 'CLEAR'), h0['SUBARRAY']
    return (_photmjsr(root / old_ref, filt, pupil, sub), _photmjsr(root / new_ref, filt, pupil, sub), old_ref, new_ref)
