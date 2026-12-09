# tno-discovery pipeline

Blind trans-Neptunian survey in public ZTF catalogues. Rules: `../PREREGISTRATION.md`.
Intermediate files go to `work/` (set `TNO_WORK` to move it; not in git).

| step | script | what it does |
|---|---|---|
| 0 | `00_select.py` | apply the pre-registered rule to ZTF coverage 2019–2024 → `selection.json` |
| 1 | `01_fetch.py`, `01b_refcat.py` | PSF source tables of every quadrant image; deep reference catalogues |
| 2 | `02a_quality.py`, `02_tracklets.py` | per-image quality cut; stationary rejection and same-night pairs |
| 3 | `03_link.py`, `03b_group.py` | parallax-corrected multi-night linking over a 1/D grid; merge variants |
| 4 | `04_ranging.py` | systematic ranging (χ² versus distance) and the confirmation gate |
| 5 | `05_followup.py` | predict, search and refit: same season, then other years |
| 6 | `06_astrometry.py` | cutouts re-measured against Gaia DR3; final barycentric orbit, photometry |
| 7 | `07_identify.py` | the reveal: SkyBoT, JPL Horizons and SBDB; known bodies in the area |
| 8 | `08_missed.py` | follow each known body through the pipeline: why was it missed? |
| 9 | `09_export.py`, `10_images.py` | data and image stamps for the page |

`synth.py` makes the synthetic population for the injection test
(`INJECT=work/synthetic.json TRK=... python3 02_tracklets.py`, then `03_link.py` and `04_ranging.py`
with `TRK`/`LINKS`/`RANGING` pointing at the test files).
