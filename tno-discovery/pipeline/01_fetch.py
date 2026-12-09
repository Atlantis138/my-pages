"""Step 1: list every 30 s exposure of the chosen fields in the window and fetch
ZTF's PSF-fit source catalogs (psfcat), one per readout quadrant.

Each catalog is reduced right away to the sources the pre-registered rule
uses (flags == 0, S/N >= 5) and stored compactly; the original file is discarded.
"""
import os
import sys
import json
import time
import subprocess
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from astropy.io import fits

from common import WORK, tap_csv, product_base

CAT = os.path.join(WORK, "psf")
SNR_MIN = 5.0


def exposures(sel):
    fields = ",".join(str(q["field"]) for q in sel["selected"])
    n0 = int(np.floor(sel["jd"] - 0.2))
    j1, j2 = n0 - 7 + 0.2, n0 + 8 + 0.2
    rows = tap_csv("SELECT field, rcid, ccdid, qid, filtercode, obsjd, filefracday, exptime, seeing, "
                   "maglimit, infobits, expid, airmass FROM ztf.ztf_current_meta_sci "
                   f"WHERE field IN ({fields}) AND obsjd BETWEEN {j1} AND {j2}")
    out = []
    for r in rows:
        if abs(float(r["exptime"]) - 30.0) > 0.5:
            continue
        if int(r["infobits"]) & (2 ** 25 - 1):
            continue
        out.append(dict(field=int(r["field"]), rcid=int(r["rcid"]), ccdid=int(r["ccdid"]), qid=int(r["qid"]),
                        filtercode=r["filtercode"], obsjd=float(r["obsjd"]), filefracday=r["filefracday"],
                        seeing=float(r["seeing"]), maglimit=float(r["maglimit"]), expid=int(r["expid"]),
                        airmass=float(r["airmass"])))
    out.sort(key=lambda r: (r["obsjd"], r["field"], r["rcid"]))
    return out


def name_of(r):
    return f"{r['filefracday']}_{r['field']:06d}_{r['filtercode']}_q{r['rcid']:02d}"


def fetch(r):
    dst = os.path.join(CAT, name_of(r) + ".npz")
    if os.path.exists(dst):
        return "cached"
    tmp = dst + ".fits"
    url = product_base(r) + "_psfcat.fits"
    for k in range(8):
        p = subprocess.run(["curl", "-s", "--max-time", "120", "-o", tmp, "-w", "%{http_code}", url],
                           capture_output=True, text=True)
        code = p.stdout.strip()
        if p.returncode == 0 and code == "200":
            break
        if code == "404":               # no catalog for this quadrant
            return "missing"
        time.sleep(3 + 5 * k)           # 5xx: server busy, back off
    else:
        return "failed"
    try:
        with fits.open(tmp) as h:
            hd, d = h[0].header, h[1].data
            zp = float(hd.get("MAGZP", np.nan))
            m = (d["flags"] == 0) & (d["snr"] >= SNR_MIN)
            np.savez(dst, ra=d["ra"][m].astype(np.float64), dec=d["dec"][m].astype(np.float64),
                     mag=(d["mag"][m] + zp).astype(np.float32), sigmag=d["sigmag"][m].astype(np.float32),
                     snr=d["snr"][m].astype(np.float32), chi=d["chi"][m].astype(np.float32),
                     sharp=d["sharp"][m].astype(np.float32), x=d["xpos"][m].astype(np.float32),
                     y=d["ypos"][m].astype(np.float32), zp=zp, clr=float(hd.get("CLRCOEFF", np.nan)))
    except Exception as e:  # noqa
        return f"bad {e}"
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return "ok"


def main():
    os.makedirs(CAT, exist_ok=True)
    sel = json.load(open(os.path.join(WORK, "selection.json")))["chosen"]
    path = os.path.join(WORK, "exposures.json")
    if os.path.exists(path):
        exps = json.load(open(path))
    else:
        exps = exposures(sel)
        json.dump(exps, open(path, "w"))
    print(len(exps), "quadrant exposures", flush=True)
    t0, stats = time.time(), {}
    with ThreadPoolExecutor(int(sys.argv[1]) if len(sys.argv) > 1 else 12) as ex:
        for k, s in enumerate(ex.map(fetch, exps)):
            key = s.split()[0]
            stats[key] = stats.get(key, 0) + 1
            if k % 2000 == 0:
                print(k, stats, f"{time.time() - t0:.0f}s", flush=True)
    print("done", stats, f"{time.time() - t0:.0f}s", flush=True)
    ok = [r for r in exps if os.path.exists(os.path.join(CAT, name_of(r) + ".npz"))]
    json.dump(ok, open(os.path.join(WORK, "exposures_ok.json"), "w"))


if __name__ == "__main__":
    main()
