"""Step 1b: fetch ZTF reference-image PSF catalogs (deep coadds) for every
field / readout quadrant / filter of the survey.  Sources in them are static
(pre-registration, revision 1).
"""
import os
import json
import time
import subprocess
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from astropy.io import fits

from common import WORK, IBE

REF = os.path.join(WORK, "ref")


def url_of(field, rcid, filt):
    ccd, q = rcid // 4 + 1, rcid % 4 + 1
    return (f"{IBE}/data/ztf/products/ref/{field // 1000:03d}/field{field:06d}/{filt}/ccd{ccd:02d}/q{q}/"
            f"ztf_{field:06d}_{filt}_c{ccd:02d}_q{q}_refpsfcat.fits")


def fetch(job):
    field, rcid, filt = job
    dst = os.path.join(REF, f"{field:06d}_{rcid:02d}_{filt}.npz")
    if os.path.exists(dst):
        return "cached"
    tmp = dst + ".fits"
    for k in range(8):
        p = subprocess.run(["curl", "-s", "--max-time", "180", "-o", tmp, "-w", "%{http_code}",
                            url_of(field, rcid, filt)], capture_output=True, text=True)
        code = p.stdout.strip()
        if p.returncode == 0 and code == "200":
            break
        if code == "404":
            return "missing"
        time.sleep(3 + 5 * k)
    else:
        return "failed"
    try:
        with fits.open(tmp) as h:
            d, zp = h[1].data, float(h[0].header.get("MAGZP", np.nan))
            np.savez(dst, ra=d["ra"].astype(np.float64), dec=d["dec"].astype(np.float64),
                     mag=(d["mag"] + zp).astype(np.float32), snr=d["snr"].astype(np.float32))
    finally:
        os.remove(tmp)
    return "ok"


def main():
    os.makedirs(REF, exist_ok=True)
    sel = json.load(open(os.path.join(WORK, "selection.json")))["chosen"]["selected"]
    jobs = [(q["field"], rcid, f) for q in sel for rcid in range(64) for f in ("zg", "zr")]
    stats, t0 = {}, time.time()
    with ThreadPoolExecutor(4) as ex:
        for k, s in enumerate(ex.map(fetch, jobs)):
            stats[s] = stats.get(s, 0) + 1
            if k % 500 == 0:
                print(k, stats, f"{time.time() - t0:.0f}s", flush=True)
    print("done", stats, f"{time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
