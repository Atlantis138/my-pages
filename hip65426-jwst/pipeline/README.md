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
- 光度定标：日冕仪的 PHOTMJSR 系数 2022 年以来更新过（NIRCam −4% 到 +21%，MIRI 约 +60%）。主结果用当前参考文件（CRDS `jwst_1584`）；`05_analysis.photcal()` 另外把结果换算到论文用的 `jwst_1041`，并在流量密度上与论文比较，以消除织女星零点约定的差别。`python 05_analysis.py --recal [滤光片…]` 只重做这一步。
- F250M 的数据在配准时做了高斯平滑（σ=1.3 像素），行星模型同样平滑，否则流量会低估约一半。
- MIRI 的行星模型在拟合位置上重建（四象限掩模的衰减随位置变化很大）；拟合先在初始位置只拟合流量，再把位置限制在 2 像素以内，避免在宽 PSF、强自减的 F1550C 中跑到恒星残余上。
