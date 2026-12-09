"""Shared settings and helpers for the ZTF asteroid re-discovery pipeline.

Data (images, catalogs) live outside the repository; set ZTF_WORK to the
working directory (default: ./work next to this file).
"""
import os
import json
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.environ.get("ZTF_WORK", os.path.join(HERE, "work"))
RAW = os.path.join(WORK, "raw")
CAT = os.path.join(WORK, "cat")
OUT = os.path.join(HERE, "..", "data")

# ZTF observatory (Palomar, MPC code I41)
OBS_LAT = 33.3573      # deg
OBS_LON = -116.8598    # deg (east positive)
OBS_ALT = 1668.0       # m
MPC_CODE = "I41"

# ZTF mask bits treated as bad (everything except bit 1 "source" and bit 11)
BAD_MASK = 6141


def load_frames():
    with open(os.path.join(WORK, "frames.json")) as f:
        return json.load(f)


def frame_id(fr):
    return os.path.basename(fr["base"])


def night_of(jd):
    """Integer label for the observing night.  A Palomar night runs from about
    JD frac 0.58 (02h UT) to 1.04 (13h UT); shifting by 0.2 keeps it in one label."""
    return int(np.floor(jd - 0.2))


def radec_offset(ra1, dec1, ra2, dec2):
    """Offset of (ra2,dec2) from (ra1,dec1) in arcsec, tangent-plane approx (dRA*cos dec, dDec)."""
    dra = (np.asarray(ra2) - np.asarray(ra1) + 180.0) % 360.0 - 180.0
    cd = np.cos(np.radians(0.5 * (np.asarray(dec1) + np.asarray(dec2))))
    return dra * cd * 3600.0, (np.asarray(dec2) - np.asarray(dec1)) * 3600.0
