"""Collect everything the web page shows into data/discovery.json."""
import os
import glob
import json
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from astropy.table import Table
from astropy.time import Time

from common import WORK, CAT, OUT, load_frames, frame_id, night_of
import orbit as ob
import importlib
fu = importlib.import_module("05_followup")

MAIN = 0   # the object told in detail


def r3(x, n=4):
    return float(np.round(x, n))


def hg_H(V, r, delta, alpha_deg, G=0.15):
    a = np.radians(alpha_deg)
    p1 = np.exp(-3.33 * np.tan(a / 2) ** 0.63)
    p2 = np.exp(-1.87 * np.tan(a / 2) ** 1.22)
    return V - 5 * np.log10(r * delta) + 2.5 * np.log10((1 - G) * p1 + G * p2)


def geometry(state, epoch, jd):
    """r, delta, phase angle (deg) of the fitted orbit at UTC jd."""
    tdb, R, _ = ob.observer_state(np.atleast_1d(jd))
    ra, dec, d = ob.predict_radec(state, epoch, tdb, R)
    rr, _ = ob.kepler_prop(state[:3], state[3:], tdb - epoch)
    r = np.linalg.norm(rr, axis=1)
    rho = rr - R
    cosa = np.sum(rr * rho, axis=1) / (r * np.linalg.norm(rho, axis=1))
    return r, d, np.degrees(np.arccos(np.clip(cosa, -1, 1)))


def element_sigmas(state, epoch, cov, n=400):
    if cov is None:
        return None
    S = np.random.default_rng(7).multivariate_normal(state, cov, size=n)
    E = [ob.state_to_elements(s, epoch) for s in S]
    out = {}
    for k in ["a", "e", "i", "Omega", "omega", "M", "q", "Q", "P_yr"]:
        v = np.array([x.get(k, np.nan) for x in E], float)
        if k in ("Omega", "omega", "M"):
            v = np.degrees(np.unwrap(np.radians(v)))
        out[k] = float(np.nanstd(v))
    return out


def main():
    frames = load_frames()
    calib = json.load(open(os.path.join(CAT, "calib.json")))
    D = Table.read(os.path.join(WORK, "all_detections.fits"))
    T = json.load(open(os.path.join(WORK, "tracklets.json")))
    L = json.load(open(os.path.join(WORK, "links.json")))
    RG = json.load(open(os.path.join(WORK, "ranging.json")))
    ident = None
    if os.path.exists(os.path.join(WORK, "identify.json")):
        ident = json.load(open(os.path.join(WORK, "identify.json")))
    out = {}

    out["frames"] = [dict(t=c["tmid"][:19], filt=c["filt"][1], seeing=r3(c["seeing"], 2),
                          lim5=r3(c["lim5"], 2) if c["lim5"] else None, n_src=c["n_src"],
                          n_ref=c["n_ast_ref"], rms=r3(c["ast_rms_arcsec"], 3)) for c in calib]

    # funnel (same cuts as 02_tracklets)
    O = Table.read(os.path.join(WORK, "orphans.fits"))
    trk = T["tracklets"]
    out["funnel"] = dict(detections=len(D), orphans=len(O), tracklets=len(trk),
                         tracklet_dets=int(sum(t["n"] for t in trk)), links=len(L["links"]))

    # field image overlay (coordinates in the downsampled field.jpg)
    fm = json.load(open(os.path.join(OUT, "img", "field.json")))
    h0 = fits.getheader(os.path.join(CAT, frame_id(frames[0]) + ".fits"), 1)
    w0 = WCS(h0, relax=True)

    def to_img(ra, dec):
        x, y = w0.all_world2pix(ra, dec, 0)
        X = x / fm["f"]; Y = y / fm["f"]
        if fm["flip_x"]:
            X = fm["nx"] - 1 - X
        if not fm["flip_y"]:
            Y = fm["ny"] - 1 - Y
        return X, Y
    link_of = {}
    for j, l in enumerate(L["links"]):
        for k in l["tracklets"]:
            link_of[k] = j
    ftr = []
    for k, t in enumerate(trk):
        ids = np.array(t["ids"])
        X, Y = to_img(np.array(D["ra"][ids]), np.array(D["dec"][ids]))
        pa = float(np.degrees(np.arctan2(t["vxi"], t["veta"])) % 360)
        ftr.append(dict(night=Time(t["jd"], format="jd").iso[:10], pts=[[r3(a, 1), r3(b, 1)] for a, b in zip(X, Y)],
                        rate=r3(t["rate"], 3), pa=r3(pa, 1), mag=r3(t["mag"], 2), n=t["n"],
                        obj=link_of.get(k)))
    out["field"] = dict(img="data/img/field.jpg", w=fm["nx"], h=fm["ny"], px_arcsec=r3(fm["f"] * 1.012, 3),
                        tracklets=ftr)

    # blink stamps: object position in each stamp
    bj = json.load(open(os.path.join(OUT, "img", "blink_n1.json")))
    g = WCS(naxis=2)
    g.wcs.ctype = ["RA---TAN", "DEC--TAN"]; g.wcs.crval = [bj["ra"], bj["dec"]]
    g.wcs.crpix = [(bj["size"] + 1) / 2] * 2; g.wcs.cdelt = [-bj["scale"] / 3600, bj["scale"] / 3600]
    R0 = json.load(open(os.path.join(WORK, "followup", f"obj{MAIN:02d}.json")))
    disc = [o for o in R0["obs"] if o["stage"] == "discovery"]
    marks = []
    for k, fr in enumerate(frames[:4]):
        o = [o for o in disc if o["source"] == frame_id(fr)]
        if o:
            x, y = g.world_to_pixel_values(o[0]["ra"], o[0]["dec"])
            marks.append([r3(x, 1), r3(bj["size"] - 1 - y, 1)])
        else:
            marks.append(None)
    out["blink"] = dict(size=bj["size"], scale=bj["scale"],
                        frames=[dict(file="data/img/" + f["file"], t=f["t"][11:19], filt=f["filt"][1]) for f in bj["frames"]],
                        target=marks)

    # objects
    objs = []
    for rg in RG:
        n = rg["obj"]
        fn = os.path.join(WORK, "followup", f"obj{n:02d}.json")
        R = json.load(open(fn)) if os.path.exists(fn) else None
        rows = rg["rows"]
        o = dict(id=n, mag=r3(rg["mag"], 2), disc_nights=[Time(x + 0.83, format="jd").iso[:10] for x in rg["nights"]],
                 ranging=dict(rho=[r3(r["rho"], 3) for r in rows], dchi2=[r3(r["chi2"] - rg["chi2_min"], 2) for r in rows],
                              a=[r3(r["a"], 3) for r in rows], ok=rg["ok"]))
        if R:
            st = np.array(R["state"]); ep = R["epoch"]
            cov = np.array(R["cov"]) if R["cov"] else None
            el = R["elements"]
            jds = np.array([x["jd"] for x in R["obs"]])
            r, d, al = geometry(st, ep, jds)
            V = np.array([x["mag"] for x in R["obs"]]) + 0.15   # Gaia-G (solar colour) -> V
            H = hg_H(V, r, d, al)
            o.update(n_obs=len(R["obs"]), n_nights=len(set(x["night"] for x in R["obs"])),
                     arc=r3(jds.max() - jds.min(), 2), first=Time(jds.min(), format="jd").iso[:10],
                     last=Time(jds.max(), format="jd").iso[:10],
                     epoch=r3(ep, 2), epoch_iso=Time(ep, format="jd", scale="tdb").iso[:10],
                     el={k: r3(v, 5) for k, v in el.items() if k in ("a", "e", "i", "Omega", "omega", "M", "q", "Q", "P_yr")},
                     sig=element_sigmas(st, ep, cov), H=r3(np.median(H), 2), H_sd=r3(np.std(H), 2),
                     rms=r3(np.sqrt(R["chi2"] / (2 * len(R["obs"]))), 3))
            res = fu.rng_mod.residuals_state(st, ep, fu.obs_from_list(R["obs"]))
            m = len(R["obs"])
            sig = np.array([x["sig"] for x in R["obs"]])
            o["res_arcsec_rms"] = r3(np.sqrt(np.mean((res[:m] * sig) ** 2 + (res[m:] * sig) ** 2) / 2), 3)
        if ident:
            e = next((x for x in ident["objects"] if x["obj"] == n), None)
            if e and e.get("match") and e.get("sbdb"):
                sb = e["sbdb"]
                obj = sb.get("object", {})
                disc_ = sb.get("discovery", {})
                phys = {p["name"]: p.get("value") for p in sb.get("phys_par", [])}
                oc = e.get("oc", [])
                dra = np.array([x["dra"] for x in oc]); dde = np.array([x["ddec"] for x in oc])
                o["ident"] = dict(fullname=obj.get("fullname"), des=obj.get("des"), name=obj.get("shortname"),
                                  orbit_class=obj.get("orbit_class", {}).get("name"),
                                  disc_date=disc_.get("date"), disc_site=disc_.get("location"),
                                  disc_by=disc_.get("who"), disc_ref=disc_.get("ref"), disc_cit=disc_.get("citation"),
                                  H=phys.get("H"), diameter=phys.get("diameter"), albedo=phys.get("albedo"),
                                  jpl=e.get("jpl_el_at_our_epoch"), sep=e["match"].get("_d"),
                                  oc_mean=[r3(dra.mean(), 3), r3(dde.mean(), 3)] if len(oc) else None,
                                  oc_rms=[r3(dra.std(), 3), r3(dde.std(), 3)] if len(oc) else None)
                if n == MAIN:
                    o["oc"] = [[r3(a, 3), r3(b, 3)] for a, b in zip(dra, dde)]
        objs.append(o)
    out["objects"] = objs

    # unlinked tracklets and what SkyBoT says they were
    out["unlinked"] = []
    if ident:
        for e in ident.get("tracklets", []):
            t = trk[e["k"]]
            sb = [x for x in e["skybot"] if x.get("_d") is not None and x["_d"] == x["_d"]]
            best = min(sb, key=lambda x: x["_d"]) if sb else None
            out["unlinked"].append(dict(night=Time(t["jd"], format="jd").iso[:10], rate=r3(t["rate"], 3),
                                        mag=r3(t["mag"], 2), n=t["n"],
                                        name=(f"({best['Num']}) {best['Name']}" if best and best.get("Num", "-") not in ("", "-")
                                              else (best["Name"] if best else None)),
                                        cls=best.get("Class") if best else None,
                                        sep=r3(best["_d"], 1) if best else None))

    # the main object in detail
    R = R0
    obs = R["obs"]
    st = np.array(R["state"]); ep = R["epoch"]
    def tms(jd):
        t = Time(jd, format="jd", scale="utc"); t.precision = 3
        return t.isot
    out["main"] = dict(obs=[dict(t=Time(x["jd"], format="jd").iso[:19], tms=tms(x["jd"]), jd=r3(x["jd"], 6), ra=r3(x["ra"], 6),
                                 dec=r3(x["dec"], 6), mag=r3(x["mag"], 2), filt=x["filt"][1], stage=x["stage"],
                                 field=x.get("field", 520), snr=r3(x["snr"], 0), sig=r3(x["sig"], 3),
                                 off=[r3(v, 2) for v in x["pred_off"]] if "pred_off" in x else None,
                                 spread=r3(x["spread"], 1) if "spread" in x else None) for x in obs])
    # convergence: refit with the observations in the order they were gathered
    order = []
    for x in obs:
        if x["night"] not in order:
            order.append(x["night"])
    steps = []
    rows = [r for r, ok in zip(RG[MAIN]["rows"], RG[MAIN]["ok"]) if ok]
    aa = [r["a"] for r in rows]
    steps.append(dict(nights=2, n=len([x for x in obs if x["night"] in order[:2]]), arc=r3(
        max(x["jd"] for x in obs if x["night"] in order[:2]) - min(x["jd"] for x in obs if x["night"] in order[:2]), 2),
        a=r3(np.mean([min(aa), max(aa)]), 4), a_lo=r3(min(aa), 4), a_hi=r3(max(aa), 4), method="ranging"))
    best = min(rows, key=lambda r: r["chi2"])
    s0, e0 = np.array(best["state"]), best["epoch"]
    for k in range(3, len(order) + 1):
        sub = [x for x in obs if x["night"] in order[:k]]
        so = fu.obs_from_list(sub)
        s, e, cov, _, _ = fu.fit_orbit(so, s0, e0)
        el = ob.state_to_elements(s, e)
        sg = element_sigmas(s, e, cov, n=300)
        jd = [x["jd"] for x in sub]
        steps.append(dict(nights=k, n=len(sub), arc=r3(max(jd) - min(jd), 2), a=r3(el["a"], 5),
                          a_lo=r3(el["a"] - sg["a"], 5), a_hi=r3(el["a"] + sg["a"], 5), sa=r3(sg["a"], 5),
                          e=r3(el["e"], 5), se=r3(sg["e"], 5), i=r3(el["i"], 4), si=r3(sg["i"], 4), method="lsq"))
        s0, e0 = s, e
    out["main"]["steps"] = steps

    # night-by-night status of the search (found / off the chip / not detected / not observed)
    found_src = {x["source"] for x in obs}
    status = {}
    for c in glob.glob(os.path.join(WORK, "cutouts", "*_catd.fits")):
        name = os.path.basename(c)[:-len("_catd.fits")]
        h = fits.getheader(c, 1)
        jd = h["JDMID"]
        tdb, Rr, _ = ob.observer_state([jd])
        ra, dec, _ = ob.predict_radec(st, ep, tdb, Rr)
        parts = name.split("_")
        cra, cdec = float(parts[-3]), float(parts[-2])
        if abs((cra - ra[0] + 180) % 360 - 180) * np.cos(np.radians(dec[0])) * 3600 > 60 or abs(cdec - dec[0]) * 3600 > 60:
            continue    # a cutout made for another object
        nt = night_of(jd)
        if name in found_src:
            s_ = "found"
        else:
            w = WCS(h, relax=True)
            x, y = w.all_world2pix(ra[0], dec[0], 0)
            shp = fits.getdata(c.replace("_catd.fits", "_sci.fits")).shape
            s_ = "edge" if (x < 8 or y < 8 or x > shp[1] - 9 or y > shp[0] - 9) else "missed"
        status.setdefault(nt, []).append(dict(t=Time(jd, format="jd").iso[11:16], s=s_, filt=parts[3][1]))
    for x in obs:
        if x["stage"] == "discovery":
            status.setdefault(x["night"], []).append(dict(t=Time(x["jd"], format="jd").iso[11:16], s="discovery",
                                                          filt=x["filt"][1]))
    nights = sorted(status)
    out["main"]["nights"] = [dict(date=Time(n + 0.83, format="jd").iso[:10], exps=sorted(status[n], key=lambda z: z["t"]))
                             for n in nights]
    span = (min(nights), max(nights))
    out["main"]["night_span"] = [Time(span[0] + 0.83, format="jd").iso[:10], Time(span[1] + 0.83, format="jd").iso[:10]]

    # sky track + orbit geometry for the figures
    jj = np.linspace(min(x["jd"] for x in obs) - 3, max(x["jd"] for x in obs) + 3, 160)
    tdb, Rr, _ = ob.observer_state(jj)
    ra, dec, dd = ob.predict_radec(st, ep, tdb, Rr)
    out["main"]["track"] = [[r3(a, 4), r3(b, 4)] for a, b in zip(ra, dec)]
    out["main"]["state"] = [float(v) for v in st]
    out["main"]["epoch"] = ep
    out["main"]["earth"] = [[r3(v, 5) for v in Rr[k]] for k in range(0, len(jj), 8)]

    json.dump(out, open(os.path.join(OUT, "discovery.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    print("wrote", os.path.join(OUT, "discovery.json"), os.path.getsize(os.path.join(OUT, "discovery.json")))


if __name__ == "__main__":
    main()
