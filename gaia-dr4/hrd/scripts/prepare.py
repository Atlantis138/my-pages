"""Merge the downloaded chunks, compute M_G and the BP/RP flux excess, apply the selection.
Usage: python prepare.py <dir with part*.csv> <out.pkl>
"""
import sys, glob, os, numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hrsel import select
d = pd.concat([pd.read_csv(f, low_memory=False) for f in sorted(glob.glob(f"{sys.argv[1]}/part*.csv"))], ignore_index=True)
d = d[pd.to_numeric(d.parallax, errors="coerce").notna()].copy()
for c in d.columns:
    if c in ("unreliable_astrometry", "unreliable_g_photometry"): d[c] = d[c].astype(str) == "True"
    elif c != "colour_origin": d[c] = pd.to_numeric(d[c], errors="coerce")
d = d.drop_duplicates("source_id")
d["MG"] = d.phot_g_mean_mag + 5 * np.log10(d.parallax / 100)
# BP+RP flux excess from magnitudes (DR3 zero points; only the shape of the locus is used)
fG = 10 ** (-0.4 * (d.phot_g_mean_mag - 25.6874)); fB = 10 ** (-0.4 * (d.phot_bp_mean_mag - 25.3385)); fR = 10 ** (-0.4 * (d.phot_rp_mean_mag - 24.7479))
d["C"] = (fB + fR) / fG
select(d).to_pickle(sys.argv[2])
