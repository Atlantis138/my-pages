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


def coron_photom_ratio(filt, calfile):
    """PHOTMJSR(CLEAR) / PHOTMJSR(MASKRND) from the photom reference file the pipeline used.

    The pipeline converts coronagraphic DN/s to MJy/sr with the MASKRND coefficient, i.e. the
    CLEAR (unocculted, no Lyot stop) calibration divided by this ratio.  The ratio is meant to
    be the Lyot-stop throughput, but it differs from the optical model (stpsf) by 10-30 %
    depending on the filter, so the choice of normalisation matters at the 0.1 mag level."""
    import os
    from astropy.io import fits
    ref = fits.getheader(calfile)['R_PHOTOM'].replace('crds://', '')
    path = Path(os.environ['CRDS_PATH']) / 'references' / 'jwst' / 'nircam' / ref
    d = fits.getdata(path, 1)
    v = {r['pupil']: float(r['photmjsr']) for r in d if r['filter'] == filt}
    return v['CLEAR'] / v['MASKRND'], ref
