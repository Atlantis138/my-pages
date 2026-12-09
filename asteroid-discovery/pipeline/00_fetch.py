"""Step 0: choose the exposures and download them (images, masks, Gaia DR3 stars).

Field 520, readout channel 3 (CCD 1, quadrant 4), nights of 2020-02-19/20/24/25:
near opposition (anti-Sun point RA~156 deg, Dec~+10 deg) and new Moon (2020-02-23).
"""
import os
import io
import csv
import json
import subprocess
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from common import WORK, RAW

IBE = "https://irsa.ipac.caltech.edu/ibe"
FIELD, RCID = 520, 3
NIGHTS = [2458898, 2458899, 2458903, 2458904]    # floor(JD) of the four nights
POS = (153.668, 8.416)


def main():
    os.makedirs(RAW, exist_ok=True)
    q = urllib.parse.urlencode({"POS": f"{POS[0]},{POS[1]}", "ct": "csv",
                                "WHERE": f"obsjd>{NIGHTS[0]} AND obsjd<{NIGHTS[-1] + 1}"})
    rows = list(csv.DictReader(io.StringIO(urllib.request.urlopen(f"{IBE}/search/ztf/products/sci?{q}").read().decode())))
    sel = [r for r in rows if int(r["field"]) == FIELD and int(r["rcid"]) == RCID
           and int(float(r["obsjd"])) in NIGHTS]
    sel.sort(key=lambda r: float(r["obsjd"]))
    frames = []
    for r in sel:
        ffd = r["filefracday"]
        base = (f"{IBE}/data/ztf/products/sci/{ffd[:4]}/{ffd[4:8]}/{ffd[8:]}/"
                f"ztf_{ffd}_{int(r['field']):06d}_{r['filtercode']}_c{int(r['ccdid']):02d}_o_q{r['qid']}")
        frames.append(dict(obsjd=float(r["obsjd"]), obsdate=r["obsdate"], filt=r["filtercode"],
                           seeing=float(r["seeing"]), maglim=float(r["maglimit"]), base=base,
                           exptime=float(r["exptime"])))
    json.dump(frames, open(os.path.join(WORK, "frames.json"), "w"), indent=1)
    print(len(frames), "frames")

    def get(fr_suf):
        fr, suf = fr_suf
        url = fr["base"] + "_" + suf
        dst = os.path.join(RAW, os.path.basename(url))
        if not os.path.exists(dst):
            subprocess.run(["curl", "-sf", "--retry", "4", "-o", dst, url], check=True)
        return dst
    with ThreadPoolExecutor(6) as ex:
        list(ex.map(get, [(f, s) for f in frames for s in ("sciimg.fits", "mskimg.fits")]))

    adql = ("SELECT source_id, ra, dec, ra_error, dec_error, pmra, pmdec, parallax, ref_epoch, phot_g_mean_mag, "
            "phot_bp_mean_mag, phot_rp_mean_mag, ruwe FROM gaiadr3.gaia_source WHERE "
            f"1=CONTAINS(POINT('ICRS',ra,dec), BOX('ICRS',{POS[0]},{POS[1]},1.05,1.0)) "
            "AND phot_g_mean_mag BETWEEN 11 AND 20.5")
    data = urllib.parse.urlencode({"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "csv", "QUERY": adql}).encode()
    txt = urllib.request.urlopen("https://gea.esac.esa.int/tap-server/tap/sync", data=data, timeout=300).read()
    open(os.path.join(WORK, "gaia_dr3.csv"), "wb").write(txt)
    print("Gaia DR3 stars:", txt.count(b"\n") - 1)


if __name__ == "__main__":
    main()
