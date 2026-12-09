"""Shared paths, file bookkeeping and small helpers for the HIP 65426 b pipeline."""
import os, glob, json, logging
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
WORK = Path(os.environ.get('HIP_WORK', HERE / 'work'))
RAW = Path(os.environ.get('HIP_RAW', WORK / 'raw'))      # uncal files from MAST
S1 = WORK / 'stage1'      # rateints
S2 = WORK / 'stage2'      # calints (+ cleaned)
DEMO = WORK / 'demo'      # intermediate arrays for the web page
ALIGN = WORK / 'aligned'
SUB = WORK / 'psfsub'
OUT = HERE.parent / 'data'  # what the web page loads
for d in (WORK, S1, S2, DEMO, ALIGN, SUB, OUT):
    d.mkdir(parents=True, exist_ok=True)

NIRCAM_FILTERS = ['F250M', 'F300M', 'F356W', 'F410M', 'F444W']
MIRI_FILTERS = ['F1140C', 'F1550C']

# Carter et al. 2023 (ApJL 951 L20), Table 3: the numbers we try to reproduce
PAPER = {
    'F250M': dict(sep=822, esep=7, pa=149.7, epa=0.5, mstar=6.783, dmag=10.132, edmag=0.057, mb=16.915, flux=4.29e-17, eflux=0.33e-17),
    'F300M': dict(sep=821, esep=6, pa=149.8, epa=0.4, mstar=6.766, dmag=9.829, edmag=0.056, mb=16.595, flux=2.89e-17, eflux=0.20e-17),
    'F356W': dict(sep=816, esep=6, pa=150.0, epa=0.4, mstar=6.767, dmag=8.980, edmag=0.055, mb=15.747, flux=3.36e-17, eflux=0.23e-17),
    'F410M': dict(sep=816, esep=6, pa=149.8, epa=0.4, mstar=6.765, dmag=8.734, edmag=0.055, mb=15.499, flux=2.49e-17, eflux=0.18e-17),
    'F444W': dict(sep=820, esep=6, pa=149.9, epa=0.4, mstar=6.764, dmag=8.703, edmag=0.055, mb=15.467, flux=1.97e-17, eflux=0.13e-17),
    'F1140C': dict(sep=823, esep=11, pa=149.0, epa=1.0, mstar=6.722, dmag=8.264, edmag=0.164, mb=14.986, flux=7.40e-19, eflux=1.16e-19),
    'F1550C': dict(sep=836, esep=15, pa=149.0, epa=1.0, mstar=6.766, dmag=8.029, edmag=0.167, mb=14.705, flux=2.74e-19, eflux=0.46e-19),
}


def load_opd(inst, date, tries=6):
    """inst.load_wss_opd_by_date(date) with retries: the MAST query behind it sometimes
    drops the connection."""
    import time
    for k in range(tries):
        try:
            return inst.load_wss_opd_by_date(date, choice='before', plot=False)
        except Exception as e:          # network errors from requests / astroquery
            if k == tries - 1:
                raise
            print(f'  OPD query failed ({type(e).__name__}), retry {k + 1}')
            time.sleep(10 * (k + 1))


def quiet():
    for name in ('stpipe', 'jwst', 'stcal', 'CRDS', 'crds', 'stpsf', 'poppy', 'webbpsf'):
        logging.getLogger(name).setLevel(logging.WARNING)


def header_table():
    """One row per coronagraphic uncal file: target, filter, roll, dither etc."""
    from astropy.io import fits
    cache = WORK / 'files.json'
    files = sorted(glob.glob(str(RAW / '*_uncal.fits')))
    known = {r['file']: r for r in json.loads(cache.read_text())} if cache.exists() else {}
    rows = []
    for f in files:
        if Path(f).name in known:
            if known[Path(f).name] is not None:
                rows.append(known[Path(f).name])
            continue
        try:
            h = fits.getheader(f)
            s = fits.getheader(f, 'SCI')
        except Exception:      # still downloading
            continue
        if not any(k in h['EXP_TYPE'] for k in ('CORON', '4QPM')):
            continue
        rows.append(dict(
            file=Path(f).name, root=Path(f).name.replace('_uncal.fits', ''),
            inst=h['INSTRUME'], target=h['TARGPROP'], filter=h['FILTER'],
            ngroups=h['NGROUPS'], nints=h['NINTS'], readpatt=h['READPATT'],
            dither=h.get('PATT_NUM', 1), roll=s.get('ROLL_REF'), date=h['DATE-BEG'],
            obs=h['OBSERVTN'], exptype=h['EXP_TYPE'],
            kind=('bg' if 'BACKGROUND' in h['TARGPROP'] else 'ref' if h['TARGPROP'] == 'HIP-68245' else 'sci'),
        ))
    cache.write_text(json.dumps(rows, indent=1))
    return sorted(rows, key=lambda r: r['root'])


def select(rows, **kw):
    return [r for r in rows if all(r[k] == v for k, v in kw.items())]
