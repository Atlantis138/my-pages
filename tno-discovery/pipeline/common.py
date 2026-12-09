"""Shared settings for the ZTF trans-Neptunian blind survey.

Bulky data live outside the repository; set TNO_WORK to the working
directory (default: ./work next to this file).
"""
import os
import io
import csv
import time
import json
import urllib.parse
import urllib.request

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.environ.get("TNO_WORK", os.path.join(HERE, "work"))
OUT = os.path.join(HERE, "..", "data")
IBE = "https://irsa.ipac.caltech.edu/ibe"
TAP = "https://irsa.ipac.caltech.edu/TAP/sync"

# ZTF observatory (Palomar, MPC code I41)
OBS_LAT = 33.3573
OBS_LON = -116.8598
OBS_ALT = 1668.0
MPC_CODE = "I41"


def night_of(jd):
    """Integer label of the Palomar night (02h-13h UT stays within one label)."""
    return np.floor(np.asarray(jd) - 0.2).astype(int)


def tap_csv(query, timeout=1500, tries=4):
    data = urllib.parse.urlencode({"QUERY": query, "FORMAT": "csv", "LANG": "ADQL",
                                   "REQUEST": "doQuery"}).encode()
    for k in range(tries):
        try:
            txt = urllib.request.urlopen(TAP, data=data, timeout=timeout).read().decode()
            return list(csv.DictReader(io.StringIO(txt)))
        except Exception as e:  # noqa
            print("TAP retry", k, e)
            time.sleep(10 + 20 * k)
    raise RuntimeError("TAP query failed")


def product_base(r):
    ffd = str(r["filefracday"])
    return (f"{IBE}/data/ztf/products/sci/{ffd[:4]}/{ffd[4:8]}/{ffd[8:]}/"
            f"ztf_{ffd}_{int(r['field']):06d}_{r['filtercode']}_c{int(r['ccdid']):02d}_o_q{r['qid']}")


def radec_offset(ra1, dec1, ra2, dec2):
    """Offset of (ra2,dec2) from (ra1,dec1) in arcsec (dRA cos dec, dDec)."""
    dra = (np.asarray(ra2) - np.asarray(ra1) + 180.0) % 360.0 - 180.0
    cd = np.cos(np.radians(0.5 * (np.asarray(dec1) + np.asarray(dec2))))
    return dra * cd * 3600.0, (np.asarray(dec2) - np.asarray(dec1)) * 3600.0


def load_json(name):
    with open(os.path.join(WORK, name)) as f:
        return json.load(f)


def save_json(obj, name, where=None):
    p = os.path.join(where or WORK, name)
    with open(p, "w") as f:
        json.dump(obj, f, indent=1)
    return p
