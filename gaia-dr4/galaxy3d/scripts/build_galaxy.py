"""Build the binary point layers for the Gaia DR4 3D galaxy page.

usage: python build_galaxy.py <workdir> <outdir>
workdir holds the downloaded CSV chunks (disk/, hot2/, rr/, cep/, gc/ + gc/counts.csv, mc_s.csv),
ext/gc_orbits.txt (Baumgardt & Vasiliev, https://people.smp.uq.edu.au/HolgerBaumgardt/globular/orbits_table.txt)
and ext/mwgc.dat (Harris 2010 edition, https://physics.mcmaster.ca/~harris/mwgc.dat; used for cluster reddening).

Every layer is written as shuffled chunks of 8-byte records:
    int16 x, y, z   position inside the layer's bounding box (quantised, kpc)
    uint8 c         intrinsic (dereddened) BP-RP, code_bprp()
    uint8 m         extinction-corrected absolute G magnitude, code_mag()
Layers are disjoint (no star appears twice), and each carries "weight" = real Gaia stars per point,
so that the viewer can show star counts (weight) or light (weight x luminosity) on one consistent scale.
Because rows are shuffled, any prefix of a layer is a uniform random subsample,
so the viewer can stream chunks progressively and stop at any point budget.
Galactocentric frame: astropy Galactocentric defaults (R0 = 8.122 kpc, z_sun = 20.8 pc).
Output axes are (X, Z, -Y) so that +y is the north Galactic pole in three.js.
"""
import sys, os, glob, json, numpy as np, pandas as pd
import astropy.units as u
from astropy.coordinates import SkyCoord, Galactocentric

W, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(20261202)
N_GAIA = 2_000_033_276                       # rows in gaiadr4.gaia_source
LAM = 1.90                                   # Wesenheit coefficient W = G - 1.90 (BP-RP)
MU_LMC, D_LMC, D_SMC = 18.477, 49.59, 62.44  # Pietrzynski+2019, Graczyk+2020 (kpc)
CHUNK = 200_000
AG_E = 1.90                                  # A_G / E(BP-RP), same coefficient as the Wesenheit index
E_BV_TO_BPRP = 1.339                         # E(BP-RP) / E(B-V) (Casagrande & VandenBerg 2018)
GSP_MAX = 4.0                                # kpc: beyond this GSP-Phot distances are biased short (checked against RR Lyrae)
summary = {}


def load(d):
    fs = sorted(glob.glob(f"{W}/{d}/part*.csv"))
    return pd.concat([pd.read_csv(f, low_memory=False) for f in fs], ignore_index=True)


def galcen(l, b, dist_kpc):
    c = SkyCoord(l=np.asarray(l) * u.deg, b=np.asarray(b) * u.deg, distance=np.asarray(dist_kpc) * u.kpc, frame="galactic")
    g = c.transform_to(Galactocentric())
    return np.stack([g.x.to_value(u.kpc), g.z.to_value(u.kpc), -g.y.to_value(u.kpc)], 1)


def code_bprp(x):  # BP-RP in [-0.6, 4.5] -> 0..255
    # bluer than the hottest stars ((BP-RP)0 ~ -0.4) means corrupted BP/RP photometry (crowding, blends):
    # treat as unknown and give it a neutral, roughly solar colour instead of the extreme blue end
    x = np.asarray(x, dtype=float)
    x = np.where(x < -0.5, np.nan, x)
    return np.clip(np.round((np.nan_to_num(x, nan=0.8) + 0.6) / 5.1 * 255), 0, 255).astype(np.uint8)


def code_mag(M):  # absolute mag in [-10, 16] -> 255..0 (brighter = larger)
    return np.clip(np.round((16 - np.nan_to_num(M, nan=8.0)) / 26 * 255), 0, 255).astype(np.uint8)


def write_layer(name, xyz, c, m, meta):
    xyz, c, m = np.asarray(xyz), np.asarray(c, np.uint8), np.asarray(m, np.uint8)
    n = len(xyz)
    p = rng.permutation(n); xyz, c, m = xyz[p], c[p], m[p]
    lo = xyz.min(0); hi = xyz.max(0); span = np.maximum(hi - lo, 1e-6)
    q = np.round((xyz - lo) / span * 65534 - 32767).astype(np.int16)
    rec = np.zeros(n, dtype=[("p", "<i2", 3), ("c", "u1"), ("m", "u1")])
    rec["p"] = q; rec["c"] = c; rec["m"] = m
    files = []
    for k in range(0, n, CHUNK):
        fn = f"{name}_{k // CHUNK:02d}.bin"
        rec[k:k + CHUNK].tofile(f"{OUT}/{fn}"); files.append([fn, int(min(CHUNK, n - k))])
    Mq = 16 - m.astype(float) / 255 * 26                       # decoded absolute magnitude
    meta["lmean"] = float(np.mean(10 ** (-0.4 * (Mq - 4.67))))  # mean luminosity per point (L_sun), for the viewer's exposure
    meta.update(dict(count=int(n), lo=lo.round(5).tolist(), hi=hi.round(5).tolist(), files=files))
    summary[name] = meta
    print(f"{name:5s} {n:>9,d} points  {len(files)} files  bbox {lo.round(1)} .. {hi.round(1)}", flush=True)


def plx_corr(d):
    tpb = d.tentative_parallax_bias if "tentative_parallax_bias" in d else -0.05
    return d.parallax - pd.Series(tpb, index=d.index).fillna(-0.05)


def num(d, cols):
    for c in cols: d[c] = pd.to_numeric(d[c], errors="coerce")
    return d


# Teff -> intrinsic BP-RP (dwarf sequence, Pecaut & Mamajek 2013 table, Gaia DR2/3 colours)
_T = np.array([2600, 3000, 3550, 3850, 4440, 5280, 5770, 5920, 6510, 7220, 8100, 9700, 15700, 20600, 31400, 45000])
_C = np.array([4.30, 3.20, 2.20, 1.84, 1.47, 0.98, 0.82, 0.76, 0.59, 0.38, 0.15, 0.00, -0.13, -0.21, -0.35, -0.40])


def teff_bprp(t):
    return np.interp(np.log10(t), np.log10(_T), _C)


def in_mc_field(l, b):
    """Sky areas of the LMC (12 deg) and SMC (6 deg), where GSP-Phot distances are meaningless."""
    dl = lambda l0: ((np.asarray(l) - l0 + 180) % 360 - 180) * np.cos(np.radians(np.asarray(b)))
    return (np.hypot(dl(280.47), np.asarray(b) + 32.89) < 12) | (np.hypot(dl(302.80), np.asarray(b) + 44.30) < 6)

# ---------- pulsating variables: period-Wesenheit distances ----------
def lmc_sel(d, ra0=81.28, de0=-69.78, pm=(1.85, 0.30), r=8, tol=0.6):
    rr_ = np.radians
    s = np.degrees(np.arccos(np.clip(np.sin(rr_(d.dec)) * np.sin(rr_(de0)) + np.cos(rr_(d.dec)) * np.cos(rr_(de0)) * np.cos(rr_(d.ra - ra0)), -1, 1)))
    return (s < r) & (np.hypot(d.pmra - pm[0], d.pmdec - pm[1]) < tol) & (d.parallax < 3 * d.parallax_error + 0.02)


def smc_sel(d):
    return lmc_sel(d, 13.19, -72.83, (0.72, -1.23), 4, 0.5)


def pw_distances(d, classes):
    """slope from LMC (geometric distance), zero point re-anchored on zero-point-corrected DR4 parallaxes of Galactic stars."""
    d = d.copy()
    d["W"] = d.int_average_g - LAM * (d.int_average_bp - d.int_average_rp)
    d["P"] = d.pf.fillna(d.p1_o)
    d = d[d.W.notna() & (d.P > 0) & d.cls.isin(classes)].copy()
    lmc = lmc_sel(d)
    mcs_ = lmc | smc_sel(d)
    fit = {}
    for c, g in d.groupby("cls"):
        gl = g[lmc[g.index]]
        x = np.log10(gl.P.values); y = gl.W.values - MU_LMC; m = np.ones(len(x), bool)
        for _ in range(6):
            a, b = np.polyfit(x[m], y[m], 1); r = y - (a * x + b); s = 1.4826 * np.median(np.abs(r[m])); m = np.abs(r) < 3 * s
        dist = 10 ** ((g.W - (a * np.log10(g.P) + b)) / 5 + 1) / 1000
        pc = g.parallax + 0.05
        near = (pc / g.parallax_error > 10) & (g.ruwe < 1.4) & ~mcs_[g.index]
        qv = (dist * pc)[near]
        dzp = 5 * np.log10(np.median(qv)) if near.sum() >= 30 else 0.0
        fit[c] = dict(slope=round(float(a), 3), zp_lmc=round(float(b), 3), dzp_mw=round(float(dzp), 3), sigma=round(float(s), 3),
                      n_lmc=int(m.sum()), n_mw=int(near.sum()))
        d.loc[g.index, "dist"] = dist * 10 ** (-dzp / 5)
        # LMC / SMC members keep the pure LMC calibration (metal-poor regime like the calibrators)
        d.loc[g.index[mcs_[g.index].values], "dist"] = dist[mcs_[g.index].values]
    d["mc"] = mcs_
    return d, fit


def colour0(d, fit):
    """Intrinsic BP-RP from an empirical period-colour relation per class.
    RR Lyrae, anomalous and type II Cepheids: Galactic stars at |b| > 45 deg, E(BP-RP) = 0.03 assumed.
    Classical Cepheids: LMC members, E(BP-RP) = 0.12 assumed (too few unreddened Galactic ones)."""
    c = d.int_average_bp - d.int_average_rp; x = np.log10(d.P); out = pd.Series(np.nan, index=d.index)
    for k, g in d.groupby("cls"):
        dc = k.startswith("DCEP")
        s = g[g.mc & lmc_sel(g)] if dc else g[(g.b.abs() > 45) & ~g.mc]
        E = 0.12 if dc else 0.03
        s = s[c[s.index].notna()]
        if len(s) < 20: s = d[d.cls.str.startswith("DCEP_FU") & d.mc]; E = 0.12   # rare modes: fall back to fundamental-mode DCEP
        xs, ys = x[s.index].values, c[s.index].values; m = np.ones(len(xs), bool)
        for _ in range(5):
            a, b = np.polyfit(xs[m], ys[m], 1); r = ys - (a * xs + b); m = np.abs(r) < 3 * 1.4826 * np.median(np.abs(r[m]))
        out[g.index] = np.clip(a * x[g.index] + b - E, 0.15, 1.6)
        fit.setdefault(k, {}).update(c0_slope=round(float(a), 3), c0_zp=round(float(b - E), 3))
    return out


rr = load("rr"); cep = load("cep")
rr["cls"] = rr.best_classification.replace({"aRRd59": "RRd", "aRRd68": "RRd"})
cep["cls"] = cep.type_best_classification + "_" + cep.mode_best_classification.str[:2]
rrd, fit_rr = pw_distances(rr, ["RRab", "RRc", "RRd"])
cpd, fit_cp = pw_distances(cep, ["DCEP_FU", "DCEP_FI", "DCEP_MU", "T2CEP_NO", "ACEP_FU", "ACEP_FI"])
rrd["c0"] = colour0(rrd, fit_rr); cpd["c0"] = colour0(cpd, fit_cp)
for v in (rrd, cpd):  # absolute G from the Wesenheit absolute magnitude and the intrinsic colour
    v["MG0"] = v.W - 5 * np.log10(v.dist * 100) + LAM * v.c0
old = pd.concat([rrd, cpd[cpd.cls.str.startswith(("T2CEP", "ACEP"))]])
old = old[(old.dist > 0.05) & (old.dist < 150)]
dc = cpd[cpd.cls.str.startswith("DCEP") & (cpd.dist > 0.05) & (cpd.dist < 100)]
var_ids = set(rr.source_id) | set(cep.source_id)
write_layer("rr", galcen(old.l, old.b, old.dist), code_bprp(old.c0), code_mag(old.MG0),
            dict(weight=1.0, tracer=True, n_mc=int(old.mc.sum()), fits={**fit_rr, **{k: v for k, v in fit_cp.items() if not k.startswith("DCEP")}}))
write_layer("cep", galcen(dc.l, dc.b, dc.dist), code_bprp(dc.c0), code_mag(dc.MG0),
            dict(weight=1.0, tracer=True, n_mc=int(dc.mc.sum()), fits={k: v for k, v in fit_cp.items() if k.startswith("DCEP")}))

# ---------- globular clusters: DR4 proper-motion members placed at the catalogue distance ----------
cat = pd.read_csv(f"{W}/ext/gc_orbits.txt", sep=r"\s+", comment="#", header=None, usecols=range(13))
cat.columns = ["name", "ra", "dec", "l", "b", "R", "dR", "RGC", "RV", "eRV", "pmra", "dpm", "pmdec"]
norm = lambda s: "".join(ch for ch in str(s).upper() if ch.isalnum())
ebv = {}
lines = open(f"{W}/ext/mwgc.dat", encoding="latin-1").read().splitlines()
i2 = next(i for i, t in enumerate(lines) if "[Fe/H] wt  E(B-V)" in t)
for t in lines[i2 + 1:]:
    if "Part III" in t: break
    if len(t) > 30 and t[:12].strip():
        try: ebv[norm(t[:12])] = float(t[22:28])
        except ValueError: pass
alias = lambda n: norm(n.replace("Ter_", "Terzan").replace("Djor_", "Djorg").replace("2MASS-", "2MS-").replace("ESO_280-SC06", "ESO-SC06"))
counts = pd.read_csv(f"{W}/gc/counts.csv").set_index("name").n_members.to_dict() if os.path.exists(f"{W}/gc/counts.csv") else {}
parts, n_true, no_ebv, dropped = [], 0, [], []
for _, g in cat.iterrows():
    f = f"{W}/gc/{g['name']}.csv"
    if not os.path.exists(f): continue
    x = pd.read_csv(f)
    if not len(x): continue
    e = ebv.get(alias(g["name"]))
    if e is None:  # not in Harris (2010): low-latitude clusters from the blue edge of the members' colours (intrinsic ~0.6)
        e = max(0.0, float(np.nanpercentile(x.bp_rp, 5)) - 0.6) / E_BV_TO_BPRP if abs(g.b) < 15 else 0.03
        no_ebv.append([g["name"], round(e, 2)])
    if e > 1.5:   # behind > 4.5 mag of dust (A_G): Gaia's "members" there are mostly foreground stars -- leave the cluster out
        dropped.append([g["name"], round(e, 2)]); continue
    nt = max(len(x), int(counts.get(g["name"], len(x))))
    x["R"] = g.R; x["E"] = e * E_BV_TO_BPRP; x["w"] = nt / len(x); n_true += nt
    parts.append(x)
gc = pd.concat(parts, ignore_index=True)
gc = gc[~gc.source_id.isin(var_ids)]
MG = gc.phot_g_mean_mag - AG_E * gc.E - 5 * np.log10(gc.R * 100)
gc = gc[MG > -4.0]; MG = MG[gc.index]   # brighter than the red-giant tip: foreground stars or blends
gc_ids = set(gc.source_id)
# a capped cluster's points stand for more stars: fold that factor into the light (brightness code).
# Check: summed light per cluster vs Harris (2010) M_V,t -- median 0.4 mag fainter (Gaia misses the faintest members).
MG = MG - 2.5 * np.log10(gc.w)
write_layer("gc", galcen(gc.l, gc.b, gc.R), code_bprp(gc.bp_rp - gc.E), code_mag(MG),
            dict(weight=1.0, n_clusters=len(parts), n_members=int(n_true), reddening_estimated=no_ebv, dropped_reddened=dropped))

# ---------- young massive O/B stars (Teff > 15 000 K, parallax S/N > 10): all of them ----------
d = num(load("hot2"), ["l", "b", "parallax", "parallax_error", "tentative_parallax_bias", "phot_g_mean_mag", "teff", "ebpminrp", "ruwe"])
pc = plx_corr(d); d = d[(pc / d.parallax_error > 10) & (pc > 0) & (d.teff > 15000) & (d.ruwe < 1.4) & ~d.source_id.isin(var_ids | gc_ids)]; pc = pc[d.index]
E = d.ebpminrp.fillna(0).clip(lower=0)
M = d.phot_g_mean_mag - AG_E * E + 5 * np.log10(pc / 100)
write_layer("hot", galcen(d.l, d.b, 1 / pc), code_bprp(teff_bprp(d.teff)), code_mag(M), dict(weight=1.0, n_source=int(len(d))))
hot_ids = set(d.source_id)

# ---------- random samples of all of gaia_source ----------
d = num(load("disk"), ["random_index", "l", "b", "parallax", "parallax_error", "tentative_parallax_bias", "ruwe",
                       "phot_g_mean_mag", "bp_rp", "teff", "ebpminrp", "distance_gspphot"])
d = d[d.parallax.notna() | d.distance_gspphot.notna()]
d = d[~d.source_id.isin(var_ids | gc_ids | hot_ids)]
pc = plx_corr(d); poe = pc / d.parallax_error
E = d.ebpminrp.fillna(0).clip(lower=0)
good = (poe > 10) & (d.ruwe < 1.4) & (pc > 0)
# (a) solar neighbourhood: 1.5 % sample (random_index < 3e7), parallax S/N > 10 -> 1/parallax
a = d[good & (d.random_index < 30_000_000)]
dist = 1 / pc[a.index]
write_layer("nb", galcen(a.l, a.b, dist), code_bprp(a.bp_rp - E[a.index]),
            code_mag(a.phot_g_mean_mag - AG_E * E[a.index] - 5 * np.log10(dist * 100)),
            dict(weight=N_GAIA / 30_000_000, n_source=int(len(a))))
# (b) the rest of a 0.3 % sample (random_index < 6e6): GSP-Phot distance (<= 4 kpc), else parallax if S/N > 5
b = d[~good & (d.random_index < 6_000_000)].copy()
gsp = b.distance_gspphot / 1000
use_gsp = gsp.notna() & (gsp <= GSP_MAX) & ~in_mc_field(b.l, b.b)
use_plx = ~use_gsp & (poe[b.index] > 5) & (pc[b.index] > 0)
b["dist"] = np.where(use_gsp, gsp, np.where(use_plx, 1 / pc[b.index], np.nan))
b = b[b.dist.notna()]
Eb = E[b.index]
write_layer("disk", galcen(b.l, b.b, b.dist), code_bprp(b.bp_rp - Eb),
            code_mag(b.phot_g_mean_mag - AG_E * Eb - 5 * np.log10(b.dist * 100)),
            dict(weight=N_GAIA / 6_000_000, n_source=int(len(b)), n_gspphot=int(use_gsp[b.index].sum()), gsp_max_kpc=GSP_MAX))

# ---------- Magellanic Clouds: DR4 membership, geometric distances ----------
m = pd.read_csv(f"{W}/mc_s.csv")
m = m[~m.source_id.isin(var_ids)]
L = m[m.probability_lmc > 0.9].copy(); S = m[m.probability_smc > 0.9].copy()
# LMC as an inclined disc (van der Marel & Cioni 2001: i = 34.7 deg, line-of-nodes PA = 122.5 deg)
ra0, de0, inc, th = np.radians(81.28), np.radians(-69.78), np.radians(34.7), np.radians(122.5)
ra, de = np.radians(L.ra.values), np.radians(L.dec.values)
cosr = np.cos(de) * np.cos(de0) * np.cos(ra - ra0) + np.sin(de) * np.sin(de0)
rho = np.arccos(np.clip(cosr, -1, 1))
phi = np.arctan2(np.cos(de) * np.sin(ra - ra0), np.sin(de) * np.cos(de0) - np.cos(de) * np.sin(de0) * np.cos(ra - ra0))
L["dist"] = D_LMC * np.cos(inc) / (np.cos(inc) * np.cos(rho) - np.sin(inc) * np.sin(rho) * np.sin(phi - th))
S["dist"] = D_SMC
L["E"] = 0.12; S["E"] = 0.06          # mean reddening E(BP-RP) of the LMC / SMC (E(B-V) ~ 0.09 / 0.045)
mc = pd.concat([L, S])
mcs = SkyCoord(ra=mc.ra.values * u.deg, dec=mc.dec.values * u.deg).galactic
M = mc.phot_g_mean_mag - AG_E * mc.E - 5 * np.log10(mc.dist * 100)
write_layer("mc", galcen(mcs.l.deg, mcs.b.deg, mc.dist), code_bprp(mc.bp_rp - mc.E), code_mag(M),
            dict(weight=N_GAIA / 40_000_000, n_lmc=int(len(L)), n_smc=int(len(S))))

gxyz = galcen(cat.l, cat.b, cat.R)
summary["gc_catalogue"] = [[n, *map(lambda v: round(float(v), 3), p)] for n, p in zip(cat.name, gxyz)]
summary["sun"] = galcen([0], [0], [1e-6])[0].round(4).tolist()
# label anchors (galactic l, b in deg, distance in kpc)
_pl = {"lmc": SkyCoord(ra=81.28 * u.deg, dec=-69.78 * u.deg).galactic, "smc": SkyCoord(ra=13.19 * u.deg, dec=-72.83 * u.deg).galactic}
places = {"lmc": (_pl["lmc"].l.deg, _pl["lmc"].b.deg, D_LMC), "smc": (_pl["smc"].l.deg, _pl["smc"].b.deg, D_SMC),
          "orion": (206.0, -17.0, 0.40), "carina": (287.6, -0.6, 2.35), "cygnus": (80.2, 0.8, 1.70), "scocen": (330.0, 15.0, 0.13)}
summary["places"] = {k: galcen([v[0]], [v[1]], [v[2]])[0].round(3).tolist() for k, v in places.items()}

json.dump(summary, open(f"{OUT}/manifest.json", "w"), ensure_ascii=False, separators=(",", ":"))
print(json.dumps({k: v.get("fits") for k, v in summary.items() if isinstance(v, dict) and "fits" in v}, indent=1))
print("GC reddening estimated from member colours (E(B-V)):", no_ebv)
print("GC left out (E(B-V) > 1.5):", dropped)
