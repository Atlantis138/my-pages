# HIP 65426 b 复现流程

These are the processing scripts behind `hip65426-jwst/index.html`. They reproduce Carter et al. 2023 (ApJL 951, L20; JWST ERS-1386) from the raw `*_uncal.fits` files.
The raw data (about 17 GB) and the intermediate products (about 40 GB) are not committed to the repository. They go in the directory set by `HIP_WORK` (default `pipeline/work/`).
The page only loads the three files written by `06_export.py`: `../data/arrays.bin`, `arrays.json` and `summary.json`.

## Dependencies

- Python 3.11+.
- Versions used for this page: `jwst==3.0.0` (CRDS context `jwst_1584.pmap`), `stpsf==2.3.1`, `astropy scipy numpy astroquery`.
- The `stpsf` data package: set the `STPSF_PATH` environment variable.
- Telescope wavefront measurements (OPD) are downloaded from MAST automatically on first use.

## Environment variables

| Variable | Purpose |
|---|---|
| `CRDS_PATH`, `CRDS_SERVER_URL=https://jwst-crds.stsci.edu` | Cache and server for the jwst pipeline reference files |
| `STPSF_PATH` | Location of the stpsf data package |
| `HIP_WORK` | Root of the intermediate products (`stage1/ stage2/ aligned/ psfsub/ demo/`) |
| `HIP_RAW` | Location of the uncal files (default `$HIP_WORK/raw`) |
| `HIP_VEGA` | CALSPEC Vega spectrum `alpha_lyr_stis_011.fits`; downloaded automatically if missing |

## Run order

1. `python 00_fetch.py`: lists and downloads the NIRCam (obs 001–003) and MIRI (obs 004–009, 028–031) coronagraphic uncal files.
2. `python 01_detector1.py nircam` and `python 01_detector1.py miri`: stage 1, from ramps to count rates, written as `stage1/*_rateints.fits`.
   - NIRCam runs step by step and saves the intermediate ramps of one integration to `demo/stage1_demo.npz` for the page.
   - For MIRI, the large ramps are processed in segments of a few integrations at a time.
3. `python 02_image2.py nircam`: stage 2 calibration (`calwebb_image2`), followed by our own bad-pixel cleaning. Writes `stage2/*_clean.npz`, then the cross-filter hot-pixel map.
4. `python 03_align.py`: fits the star position with an stpsf model, registers every frame and cuts it out, writing `aligned/`.
5. `python 04_psfsub.py`: classical ADI/RDI and KLIP (ADI, RDI, ADI+RDI), rotation to north-up, writing `psfsub/`.
6. `python 05_analysis.py`:
   - Negative-planet fit for position and flux.
   - Injection–recovery errors.
   - SNR.
   - 5σ contrast curve.
   - Writes `psfsub/*_analysis.json`.
7. `python 07_miri.py`: everything after stage 2 for MIRI (background subtraction, KLIP, fit).
8. `python 06_export.py`: packs the real intermediate and final products for the page.

Steps 3–5 take a filter list as arguments (for example `python 05_analysis.py F444W`). With no arguments, they run all 5 NIRCam filters.
The full pipeline takes several hours on an 8-core machine. Most of the time goes into MIRI stage 1 and the stpsf PSF models.

## Modules

- `common.py`: shared paths, the header table and the paper values.
- `photometry.py`: filter bandpasses and Vega zero points.

## Differences from the paper (see also section ⑩ of the page)

- **Row-wise 1/f noise.** The paper's pseudo-reference-pixel row correction made the stripes worse in our data. We use the official pipeline's `clean_flicker_noise` instead.
- **Static outliers.** These must also be isolated (the 8 neighbours are not bright as well), otherwise the planet's own peak pixels get "cleaned" away.
- **Planet model and fit.** The paper uses a pyKLIP forward model with MCMC. We use the stpsf model with a negative-planet fit and Nelder–Mead.
- **Flux calibration.** The coronagraphic PHOTMJSR coefficients have been updated since 2022 (NIRCam −4% to +21%, MIRI about +60%). The main results use the current reference files (CRDS `jwst_1584`). `05_analysis.photcal()` also converts them to the paper's context, `jwst_1041`, and compares with the paper in flux density, so the Vega zero-point convention drops out. `python 05_analysis.py --recal [filter ...]` redoes only this step.
- **F250M.** The frames are Gaussian-smoothed (σ = 1.3 px) for registration, so the planet model is smoothed the same way. Otherwise the flux comes out about a factor of 2 too low.
- **MIRI fit.** The planet model is rebuilt at the fitted position, because the four-quadrant mask's attenuation depends strongly on position. The fit first solves for the flux at the starting position, then keeps the position within 2 px. Without this, the fit in F1550C (broad PSF, strong self-subtraction) runs off onto the stellar residual.
