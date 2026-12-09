"""Download the public JWST ERS-1386 coronagraphy of HIP 65426 from MAST.

NIRCam  : obs 001 (reference HIP 68245, 9-point dithers), obs 002/003 (HIP 65426, two rolls)
MIRI    : obs 004/005 (HIP 65426 rolls), 006 (reference), 028-031 (dedicated backgrounds)
Only *_uncal.fits (stage 0: raw ramps) are used; the STScI stage-3 i2d products are
fetched only for comparison.  About 17 GB in total, most of it MIRI F1550C.

    python 00_fetch.py [--nircam-only]
"""
import sys, time
import numpy as np
import requests
from astroquery.mast import Observations
from common import RAW

URL = 'https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:JWST/product/'


def listing(nircam_only):
    inst = ['NIRCAM/CORON'] if nircam_only else ['NIRCAM/CORON', 'MIRI/CORON']
    obs = Observations.query_criteria(obs_collection='JWST', proposal_id='1386', instrument_name=inst,
                                      target_name=['HIP-65426', 'HIP-65426-BACKGROUND'])
    p = Observations.get_product_list(obs)
    keep = np.isin(p['productSubGroupDescription'], ['UNCAL', 'I2D'])
    p = p[keep]
    _, i = np.unique(p['productFilename'], return_index=True)
    return [(r['productFilename'], int(r['size'])) for r in p[i]]


def fetch(name, size):
    out = RAW / name
    for attempt in range(6):
        have = out.stat().st_size if out.exists() else 0
        if have == size:
            return
        try:
            hdr = {'Range': f'bytes={have}-'} if have else {}
            with requests.get(URL + name, headers=hdr, stream=True, timeout=120) as r:
                r.raise_for_status()
                with open(out, 'ab' if have and r.status_code == 206 else 'wb') as f:
                    for chunk in r.iter_content(1 << 20):
                        f.write(chunk)
        except Exception as e:  # connection resets happen; resume
            print('  retry', name, e)
            time.sleep(3 * (attempt + 1))
    raise RuntimeError(f'could not download {name}')


if __name__ == '__main__':
    files = listing('--nircam-only' in sys.argv)
    print(len(files), 'files,', sum(s for _, s in files) / 1e9, 'GB')
    for k, (name, size) in enumerate(sorted(files, key=lambda x: x[1])):
        fetch(name, size)
        print(f'[{k + 1}/{len(files)}] {name}')
