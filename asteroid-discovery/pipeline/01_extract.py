"""Step 1-3: source extraction, astrometric (WCS) and photometric calibration
against Gaia DR3, for every ZTF science frame.

Output: work/cat/<frame>.fits  (one row per detected source)
        work/cat/calib.json    (per-frame astrometric / photometric summary)
"""
import os
import sys
import json
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from astropy.wcs.utils import fit_wcs_from_points
from astropy.table import Table
from astropy.time import Time
from astropy.coordinates import SkyCoord
from astropy.convolution import convolve
from astropy.stats import sigma_clipped_stats
import astropy.units as u
from scipy.spatial import cKDTree
from photutils.background import Background2D, MedianBackground
from photutils.segmentation import detect_sources, deblend_sources, SourceCatalog, make_2dgaussian_kernel
from photutils.aperture import CircularAperture, CircularAnnulus, aperture_photometry

from common import RAW, CAT, WORK, BAD_MASK, load_frames, frame_id, radec_offset


def load_gaia():
    g = Table.read(os.path.join(WORK, "gaia_dr3.csv"), format="csv")
    g = g[np.isfinite(g["pmra"]) & np.isfinite(g["pmdec"])]
    return g


def gaia_at_epoch(g, t):
    dt = t.jyear - 2016.0
    dec = g["dec"] + g["pmdec"] * dt / 3.6e6
    ra = g["ra"] + g["pmra"] * dt / 3.6e6 / np.cos(np.radians(g["dec"]))
    return np.asarray(ra), np.asarray(dec)


def windowed_centroid(img, x0, y0, sigma, half=6, niter=8):
    """SExtractor-style Gaussian-windowed centroid (XWIN/YWIN)."""
    ny, nx = img.shape
    xs, ys = np.array(x0, float), np.array(y0, float)
    for i in range(len(xs)):
        x, y = xs[i], ys[i]
        for _ in range(niter):
            ix, iy = int(round(x)), int(round(y))
            if ix - half < 0 or iy - half < 0 or ix + half >= nx or iy + half >= ny:
                break
            cut = img[iy - half:iy + half + 1, ix - half:ix + half + 1]
            yy, xx = np.mgrid[iy - half:iy + half + 1, ix - half:ix + half + 1]
            w = np.exp(-((xx - x) ** 2 + (yy - y) ** 2) / (2 * sigma ** 2)) * cut
            s = w.sum()
            if not np.isfinite(s) or s <= 0:
                break
            nxp = (w * xx).sum() / s
            nyp = (w * yy).sum() / s
            # SExtractor update rule: x += 2*(<x>_w - x)
            dx, dy = 2 * (nxp - x), 2 * (nyp - y)
            if abs(dx) > 2 or abs(dy) > 2:
                break
            x, y = x + dx, y + dy
            if abs(dx) < 1e-4 and abs(dy) < 1e-4:
                break
        xs[i], ys[i] = x, y
    return xs, ys


def process(fr, gaia):
    fid = frame_id(fr)
    return process_file(os.path.join(RAW, fid + "_sciimg.fits"), os.path.join(RAW, fid + "_mskimg.fits"),
                        gaia, os.path.join(CAT, fid + ".fits"), fid, fr["filt"])


def process_file(sci_path, msk_path, gaia, out_path, fid, filt, bkg_box=128, deblend=False, verbose=True):
    with fits.open(sci_path) as hd:
        img = hd[0].data.astype(np.float64)
        hdr = hd[0].header
    msk = fits.getdata(msk_path).astype(np.int64)
    bad = ((msk & BAD_MASK) != 0) | ~np.isfinite(img)
    sat = float(hdr["SATURATE"])
    gain = float(hdr["GAIN"])

    t0 = Time(hdr["SHUTOPEN"], scale="utc")
    t1 = Time(hdr["SHUTCLSD"], scale="utc")
    tmid = t0 + (t1 - t0) / 2

    # --- background and noise
    bkg = Background2D(img, (bkg_box, bkg_box), filter_size=(3, 3), mask=bad,
                       bkg_estimator=MedianBackground())
    data = img - bkg.background
    rms = bkg.background_rms
    data[bad] = 0.0

    # --- detection on matched-filtered image
    fwhm_pix = hdr["SEEING"] / 1.012  # ZTF plate scale ~1.012"/px
    kernel = make_2dgaussian_kernel(fwhm_pix, size=int(2 * round(1.5 * fwhm_pix) + 1))
    conv = convolve(data, kernel, mask=bad, normalize_kernel=True)
    # threshold on S/N of the matched filter: conv / (rms * ||k||) > 5
    knorm = np.sqrt((kernel.array ** 2).sum()) / kernel.array.sum()
    snr_map = conv / (rms * knorm)
    seg = detect_sources(snr_map, 5.0, npixels=4, mask=bad)
    if deblend and seg is not None:
        # split blends (e.g. an asteroid passing a faint galaxy)
        seg = deblend_sources(snr_map, seg, npixels=4, nlevels=32, contrast=0.005, progress_bar=False)
    cat = SourceCatalog(data, seg, convolved_data=conv, error=None, mask=bad)
    tab = cat.to_table(columns=["label", "xcentroid", "ycentroid", "max_value", "area",
                                "ellipticity", "fwhm", "segment_flux"])
    # mask flags: any bad pixel within the segment bounding box neighbourhood
    x0, y0 = np.asarray(tab["xcentroid"]), np.asarray(tab["ycentroid"])
    ok = np.isfinite(x0) & np.isfinite(y0)
    tab = tab[ok]
    x0, y0 = x0[ok], y0[ok]
    peak_snr = snr_map[np.clip(np.round(y0).astype(int), 0, img.shape[0] - 1),
                       np.clip(np.round(x0).astype(int), 0, img.shape[1] - 1)]

    # --- refined centroids
    sig = fwhm_pix / 2.3548
    xw, yw = windowed_centroid(data, x0, y0, sig)

    # --- aperture photometry (r = 1.0 FWHM), local annulus background
    pos = np.column_stack([xw, yw])
    r_ap = max(1.0 * fwhm_pix, 2.0)
    ap = CircularAperture(pos, r=r_ap)
    an = CircularAnnulus(pos, r_in=3 * fwhm_pix, r_out=4.5 * fwhm_pix)
    ph = aperture_photometry(data, [ap, an], mask=bad)
    ann_mean = ph["aperture_sum_1"] / an.area
    flux = np.asarray(ph["aperture_sum_0"] - ann_mean * ap.area)
    rms_here = rms[np.clip(np.round(yw).astype(int), 0, img.shape[0] - 1),
                   np.clip(np.round(xw).astype(int), 0, img.shape[1] - 1)]
    flux_err = np.sqrt(ap.area * rms_here ** 2 + np.clip(flux, 0, None) / gain)
    # any bad pixel inside 2*r_ap -> flag
    badfrac = np.asarray(aperture_photometry(bad.astype(float),
                                             CircularAperture(pos, r=2 * r_ap))["aperture_sum"])
    edge = (xw < 10) | (yw < 10) | (xw > img.shape[1] - 11) | (yw > img.shape[0] - 11)
    raw_peak = img[np.clip(np.round(yw).astype(int), 0, img.shape[0] - 1),
                   np.clip(np.round(xw).astype(int), 0, img.shape[1] - 1)]
    saturated = np.asarray(tab["max_value"]) + bkg.background_median > 0.8 * sat

    # --- astrometric calibration: refit WCS (TAN + SIP3) against Gaia DR3 at epoch
    w0 = WCS(hdr)
    gra, gdec = gaia_at_epoch(gaia, tmid)
    ra0, dec0 = w0.pixel_to_world_values(xw, yw)
    good_ast = (flux / flux_err > 20) & ~saturated & (badfrac == 0) & ~edge & \
               (np.asarray(tab["ellipticity"]) < 0.3)
    w = w0
    for it in range(3):
        ra_d, dec_d = w.pixel_to_world_values(xw, yw)
        tree = cKDTree(np.column_stack([gra * np.cos(np.radians(gdec)), gdec]))
        d, j = tree.query(np.column_stack([ra_d * np.cos(np.radians(dec_d)), dec_d]))
        d *= 3600
        tol = [3.0, 1.5, 1.0][it]
        sel = good_ast & (d < tol)
        # exclude Gaia stars with bad astrometry or doubles
        gsel = np.asarray(gaia["ruwe"])[j] < 1.4
        sel &= gsel
        xy = np.vstack([xw[sel], yw[sel]])
        world = SkyCoord(gra[j[sel]] * u.deg, gdec[j[sel]] * u.deg)
        w = fit_wcs_from_points(xy, world, projection="TAN",
                                sip_degree=3 if sel.sum() > 150 else (2 if sel.sum() > 40 else None))
    ra_d, dec_d = w.pixel_to_world_values(xw, yw)
    dx, dy = radec_offset(gra[j[sel]], gdec[j[sel]], ra_d[sel], dec_d[sel])
    ast_rms = float(np.sqrt(np.mean(dx ** 2 + dy ** 2) / 2))
    # robust (sigma-clipped) per-axis rms
    _, _, sx = sigma_clipped_stats(dx)
    _, _, sy = sigma_clipped_stats(dy)

    # final Gaia cross-match for all sources (for star/non-star classification)
    tree = cKDTree(np.column_stack([gra * np.cos(np.radians(gdec)), gdec]))
    dd, jj = tree.query(np.column_stack([ra_d * np.cos(np.radians(dec_d)), dec_d]))
    dd *= 3600

    # --- photometric calibration: inst mag vs Gaia G (+ colour term)
    minst = -2.5 * np.log10(np.where(flux > 0, flux, np.nan))
    gG = np.asarray(gaia["phot_g_mean_mag"])[jj]
    gBR = np.asarray(gaia["phot_bp_mean_mag"])[jj] - np.asarray(gaia["phot_rp_mean_mag"])[jj]
    psel = (dd < 1.0) & good_ast & np.isfinite(minst) & np.isfinite(gBR) & (gG > 14) & (gG < 18.5) \
           & (gBR > 0.5) & (gBR < 1.5)
    A = np.column_stack([np.ones(psel.sum()), gBR[psel]])
    coef = None
    resid_ok = np.ones(psel.sum(), bool)
    for _ in range(4):
        coef, *_ = np.linalg.lstsq(A[resid_ok], (gG[psel] - minst[psel])[resid_ok], rcond=None)
        r = gG[psel] - minst[psel] - A @ coef
        s = 1.4826 * np.median(np.abs(r[resid_ok] - np.median(r[resid_ok])))
        resid_ok = np.abs(r) < 3 * s
    zp = coef[0] + coef[1] * 1.0     # zero point for a solar-like colour BP-RP~0.82 approx 1.0
    zp_sun = coef[0] + coef[1] * 0.82
    mag = minst + zp_sun              # asteroid-like (solar) colour, in Gaia G-equivalent
    magerr = 1.0857 * flux_err / np.abs(flux)

    out = Table()
    out["x"] = xw
    out["y"] = yw
    out["ra"] = ra_d
    out["dec"] = dec_d
    out["flux"] = flux
    out["flux_err"] = flux_err
    out["snr"] = flux / flux_err
    out["peak_snr"] = peak_snr
    out["mag"] = mag
    out["magerr"] = magerr
    out["fwhm"] = np.asarray(tab["fwhm"].value if hasattr(tab["fwhm"], "value") else tab["fwhm"])
    out["ellip"] = np.asarray(tab["ellipticity"])
    out["area"] = np.asarray(tab["area"].value if hasattr(tab["area"], "value") else tab["area"])
    out["badpix"] = badfrac
    out["edge"] = edge
    out["saturated"] = saturated
    out["gaia_sep"] = dd
    out["gaia_G"] = gG
    hdr_out = fits.Header()
    hdr_out["FRAME"] = fid
    hdr_out["TMID_UTC"] = tmid.isot
    hdr_out["JDMID"] = tmid.utc.jd
    hdr_out["FILTER"] = filt
    hdr_out["SEEING"] = float(hdr["SEEING"])
    hdr_out["NAST"] = int(sel.sum())
    hdr_out["ASTRMS"] = ast_rms
    hdr_out.update(w.to_header(relax=True))
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    fits.BinTableHDU(out, header=hdr_out).writeto(out_path, overwrite=True)

    # astrometric uncertainty at ZTF resolution: centroid noise + calibration floor
    summary = dict(frame=fid, filt=filt, tmid=tmid.isot, jd=tmid.utc.jd, n_src=len(out),
                   n_ast_ref=int(sel.sum()), ast_rms_arcsec=ast_rms,
                   ast_sig_ra=float(sx), ast_sig_dec=float(sy),
                   zp=float(zp_sun), color_term=float(coef[1]), n_phot_ref=int(resid_ok.sum()),
                   phot_scatter=float(s), seeing=float(hdr["SEEING"]),
                   lim5=float(np.nanpercentile(mag[(out["snr"] > 4.5) & (out["snr"] < 5.5)], 50))
                   if np.any((out["snr"] > 4.5) & (out["snr"] < 5.5)) else None)
    if verbose:
        print(json.dumps(summary), flush=True)
    return summary


if __name__ == "__main__":
    frames = load_frames()
    gaia = load_gaia()
    only = sys.argv[1:]
    res = []
    for fr in frames:
        if only and not any(o in frame_id(fr) for o in only):
            continue
        res.append(process(fr, gaia))
    if not only:
        with open(os.path.join(CAT, "calib.json"), "w") as f:
            json.dump(res, f, indent=1)
