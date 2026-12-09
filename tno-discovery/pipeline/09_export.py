"""Step 9: collect everything the web page shows into ../data/tno.json.

Reads only files produced by steps 00-08 (plus the injection test in
work/inject/), and one JPL Horizons query for Neptune's position (for the
orbit diagram).
"""
import os
import json
import collections
import urllib.parse

import numpy as np
from astropy.coordinates import SkyCoord, GeocentricTrueEcliptic
import astropy.units as u

from common import WORK, OUT, radec_offset
import orbit

importlib = __import__("importlib")
ident_mod = importlib.import_module("07_identify")

ROT = np.array([[1, 0, 0], [0, np.cos(orbit.EPS), np.sin(orbit.EPS)], [0, -np.sin(orbit.EPS), np.cos(orbit.EPS)]])
JD_2019 = 2458849.5   # 2020-01-01


def L(name):
    return json.load(open(os.path.join(WORK, name)))


def r3(x, n=3):
    return None if x is None or (isinstance(x, float) and not np.isfinite(x)) else round(float(x), n)


def ecl(ra, dec):
    c = SkyCoord(ra=np.atleast_1d(ra) * u.deg, dec=np.atleast_1d(dec) * u.deg, frame="icrs").transform_to(
        GeocentricTrueEcliptic(equinox="J2000"))
    return c.lon.deg, c.lat.deg


def season_of(jd):
    return int(np.floor((jd - JD_2019 + 180) / 365.25)) + 2019


def selection():
    S = json.load(open(os.path.join(OUT, "selection.json")))
    ch = S["chosen"]
    fields = []
    for f in ch["selected"]:
        fields.append(dict(field=f["field"], ra=r3(f["ra"]), dec=r3(f["dec"]), dlon=r3(f["dlon"], 1),
                           beta=r3(f["beta"], 1), b=r3(f["b"], 1), n_exp=f["n_exp"], maglim=r3(f["maglim"], 2),
                           n_nights=len(f["nights"])))
    lon, lat = ecl([f["ra"] for f in fields], [f["dec"] for f in fields])
    for f, a, b in zip(fields, lon, lat):
        f["lon"], f["lat"] = r3(a, 2), r3(b, 2)
        # field outline (about 7 x 7 deg, aligned with RA/Dec) in ecliptic coordinates
        t = np.linspace(-1, 1, 7)
        dd = np.concatenate([np.full(7, -1), t, np.full(7, 1), t[::-1]]) * 3.5
        rr = np.concatenate([t, np.full(7, 1), t[::-1], np.full(7, -1)]) * 3.5
        pl, pb = ecl(f["ra"] + rr / np.cos(np.radians(f["dec"] + dd)), f["dec"] + dd)
        f["poly"] = [[r3(x, 2), r3(y, 2)] for x, y in zip(pl, pb)]
    rank = [dict(new_moon=w["new_moon"], lam0=r3(w["lam0"], 1), n_cand=w["n_cand"], n_qual=w["n_qual"])
            for w in S["ranking"][:12]]
    wins = [dict(new_moon=w["new_moon"], n_qual=w["n_qual"]) for w in S["windows"]]
    return dict(chosen=dict(new_moon=ch["new_moon"], lam0=r3(ch["lam0"], 2), n_qual=ch["n_qual"]),
                fields=fields, ranking=rank, windows=wins)


def funnel():
    st = L("tracklets_stats.json")
    tot = {c: int(sum(s.get(c, 0) for s in st.values())) for c in ("n", "n_cand0", "n_cand", "n_trk")}
    exps = L("exposures.json")
    good = L("exposures_good.json")
    links = L("links.json")["links"]
    groups = L("links_grouped.json")
    groups = groups["links"] if isinstance(groups, dict) else groups
    rg = L("ranging.json")
    nights = sorted({int(np.floor(x["obsjd"] - 0.5 + 0.5)) for x in exps})
    filt = collections.Counter(x["filtercode"] for x in good)
    return dict(n_exp=len(exps), n_exp_good=len(good), n_quads=len(st), filters=dict(filt),
                jd_first=min(x["obsjd"] for x in exps), jd_last=max(x["obsjd"] for x in exps),
                n_det=tot["n"], n_moving0=tot["n_cand0"], n_moving=tot["n_cand"], n_trk=tot["n_trk"],
                n_links=len(links), n_links_pass=sum(bool(l["pass_final"]) for l in links), n_groups=len(groups),
                n_accept=sum(bool(c["accept"]) for c in rg), n_nights=len(nights))


def injection():
    pop = {p["id"]: p for p in json.load(open(os.path.join(WORK, "inject", "synthetic.json")))}
    trk = json.load(open(os.path.join(WORK, "inject", "test400s.json")))
    links = json.load(open(os.path.join(WORK, "inject", "links400s_v2.json")))["links"]
    rg = json.load(open(os.path.join(WORK, "inject", "rg400s.json")))
    nights = collections.defaultdict(set)
    for t in trk:
        for v in t["syn"]:
            if v >= 0:
                nights[v].add(t["night"])
    found, false = set(), 0
    for l in links:
        s = {v for m in l["tracklets"] for v in trk[m]["syn"]}
        if s == {-1}:
            false += 1
        elif len(s) == 1 and l["pass_final"]:
            found.add(next(iter(s)))
    rng = {}
    for c in rg:
        if len(c["syn"]) == 1 and c["syn"][0] >= 0:
            rng[c["syn"][0]] = dict(lo=r3(c["rho_range"][0], 2) if c["rho_range"] else None,
                                    hi=r3(c["rho_range"][1], 2) if c["rho_range"] else None,
                                    best=r3(c["rho_best"], 2), accept=bool(c["accept"]))
    objs = []
    for k, p in sorted(pop.items()):
        objs.append(dict(id=k, D=r3(p["D"], 2), mag=r3(p["mag"], 2), field=p["field"],
                         n_trk_nights=len(nights[k]), linkable=len(nights[k]) >= 3, found=k in found,
                         rng=rng.get(k)))
    fields = sorted({p["field"] for p in pop.values()})
    return dict(n=len(objs), fields=fields, n_linkable=sum(o["linkable"] for o in objs),
                n_found=sum(o["found"] for o in objs), n_false=false, objects=objs)


def candidates(ident):
    rg = L("ranging.json")
    idm = {c["link"]: c for c in ident["candidates"]}
    out = []
    for c in rg:
        prof = [dict(rho=r3(row["rho"], 2), chi2=r3(row["chi2"] / c["dof"], 3)) for row in c["rows"]]
        m = idm[c["link"]].get("match")
        out.append(dict(link=c["link"], nights=c["nights"], mag=r3(c["mag"], 2), dof=c["dof"],
                        chi2=r3(c["chi2_min"] / c["dof"], 2), rho_best=r3(c["rho_best"], 2),
                        r_best=r3(c["r_best"], 2),
                        rho_range=[r3(x, 2) for x in c["rho_range"]] if c["rho_range"] else None,
                        accept=bool(c["accept"]), ra=r3(c["obs"]["ra"][0], 4), dec=r3(c["obs"]["dec"][0], 4),
                        n_det=len(c["obs"]["jd"]), profile=prof,
                        skybot=(dict(num=m.get("Num"), name=m.get("Name"), cls=m.get("Class"), V=m.get("Mv"),
                                     d=m.get("d(arcsec)")) if m else None)))
    return out


def orbit_track(state, epoch, P_days, n=360):
    dt = np.linspace(0, P_days, n)
    r, _ = orbit.kepler_prop(np.array(state[:3]), np.array(state[3:]), dt)
    e = (ROT @ r.T).T
    return [[r3(x, 2), r3(y, 2), r3(z, 2)] for x, y, z in e]


def neptune(epoch_tdb):
    q = urllib.parse.urlencode({"format": "json", "COMMAND": "'899'", "OBJ_DATA": "NO", "MAKE_EPHEM": "YES",
                                "EPHEM_TYPE": "VECTORS", "CENTER": "'500@0'", "REF_PLANE": "ECLIPTIC",
                                "TLIST": f"'{epoch_tdb:.5f}'", "TLIST_TYPE": "JD", "VEC_TABLE": "1",
                                "CSV_FORMAT": "YES", "OUT_UNITS": "AU-D"})
    res = json.loads(ident_mod.get("https://ssd.jpl.nasa.gov/api/horizons.api?" + q))["result"]
    p = [x.strip() for x in res.split("$$SOE")[1].split("$$EOE")[0].strip().split(",")]
    return [float(p[2]), float(p[3]), float(p[4])]


def objects(ident):
    final = {f["link"]: f for f in L("final.json") if "obs" in f}
    idm = {c["link"]: c for c in ident["candidates"]}
    rg = {c["link"]: c for c in L("ranging.json")}
    out = []
    for lk, F in sorted(final.items()):
        I = idm[lk]
        fu = json.load(open(os.path.join(WORK, "followup", f"link{lk:03d}.json")))
        obs = F["obs"]
        jd = np.array([o["jd"] for o in obs])
        lon, lat = ecl([o["ra"] for o in obs], [o["dec"] for o in obs])
        seasons = collections.Counter(season_of(j) for j in jd)
        fu_seasons = collections.Counter(season_of(o["jd"]) for o in fu["obs"])
        stage = collections.Counter(o.get("stage", "?") for o in fu["obs"])
        el = F["elements"]
        sig = F["sigma"]
        sb = I.get("sbdb", {})
        disc = sb.get("discovery", {})
        phys = {p["name"]: p["value"] for p in sb.get("phys_par", [])}
        oc = I.get("oc", [])
        ph = F["phot"]
        P_days = el["P_yr"] * 365.25
        rec = dict(
            link=lk, designation=I.get("designation"), fullname=sb.get("object", {}).get("fullname"),
            cls=I["match"].get("Class"), skybot_d=I["match"].get("d(arcsec)"),
            discovery=dict(date=disc.get("date"), who=disc.get("who"), location=disc.get("location")),
            sbdb_H=phys.get("H"), mag_disc=r3(rg[lk]["mag"], 2),
            rho_disc=r3(rg[lk]["rho_best"], 2), rho_range=[r3(x, 2) for x in rg[lk]["rho_range"]],
            n=len(obs), n_fu=len(fu["obs"]), stages=dict(stage), n_rejected=F.get("n_rejected"),
            n_failed=F.get("n_failed"), seasons=dict(sorted(seasons.items())),
            fu_seasons=dict(sorted(fu_seasons.items())),
            arc=r3(jd.max() - jd.min(), 1), jd_first=r3(jd.min(), 4), jd_last=r3(jd.max(), 4),
            chi2=r3(F["chi2"] / F["dof"], 2), rms_ra=r3(np.std(F["res_ra"]), 3), rms_dec=r3(np.std(F["res_dec"]), 3),
            epoch=r3(F["epoch"], 4),
            el={k: r3(el[k], 5) for k in ("a", "e", "i", "Omega", "omega", "q", "Q", "P_yr", "r", "M")},
            sig={k: (float(f"{sig[k]:.2g}") if k in sig else None) for k in ("a", "e", "i", "Omega", "omega", "q", "Q", "P_yr")},
            jpl={k: r3(v, 5) for k, v in I.get("jpl_el_bary", {}).items()},
            phot=dict(H_r=r3(ph["zr"]["H"], 2), H_r_sd=r3(ph["zr"]["sd"], 2), n_r=ph["zr"]["n"],
                      H_g=r3(ph["zg"]["H"], 2) if "zg" in ph else None,
                      H_i=r3(ph["zi"]["H"], 2) if "zi" in ph else None,
                      g_r=r3(ph["g_r"]["value"], 2), g_r_sd=r3(ph["g_r"]["sd"], 2), n_gr=ph["g_r"]["n"],
                      r=[r3(x, 2) for x in ph["geometry"]["r"]], phase_max=r3(ph["geometry"]["phase_max"], 2)),
            track=[dict(jd=r3(j, 4), lon=r3(a, 4), lat=r3(b, 4), f=o["filt"][1:]) for j, a, b, o
                   in zip(jd, lon, lat, obs)],
            res=[dict(jd=r3(j, 3), dra=r3(a, 3), ddec=r3(b, 3)) for j, a, b in zip(jd, F["res_ra"], F["res_dec"])],
            oc=[dict(jd=r3(x["jd"], 3), dra=r3(x["dra"], 3), ddec=r3(x["ddec"], 3), sig=r3(x["sig"], 3)) for x in oc],
            orbit=orbit_track(F["state"], F["epoch"], P_days),
            pos=[r3(x, 3) for x in ROT @ np.array(F["state"][:3])])
        if oc:
            rec["oc_mean"] = [r3(np.mean([x["dra"] for x in oc]), 3), r3(np.mean([x["ddec"] for x in oc]), 3)]
            rec["oc_rms"] = [r3(np.std([x["dra"] for x in oc]), 3), r3(np.std([x["ddec"] for x in oc]), 3)]
        out.append(rec)
    return out


def missed():
    M = L("missed.json")
    out = []
    for k in M["known"]:
        s = k["summary"]
        rows = k["rows"]
        nights_pair = collections.Counter()
        for r in rows:
            if r["det"] and r["kept"] and not r["stationary"]:
                nights_pair[r["night"]] += 1
        rec = {kk: (r3(v, 3) if isinstance(v, float) else v) for kk, v in s.items()}
        rec["nights_usable_pairs"] = sum(v >= 2 for v in nights_pair.values())
        dets = [r for r in rows if r["det"]]
        if dets:
            a, b = ecl([dets[0]["ra"]], [dets[0]["dec"]])
            rec["lon"], rec["lat"] = r3(a[0], 3), r3(b[0], 3)
        rec["track"] = [dict(jd=r3(r["jd"], 4), det=r["det"], ra=r3(r.get("ra"), 5), dec=r3(r.get("dec"), 5),
                             field=r["field"], rcid=r["rcid"], stat=r.get("stationary"), trk=r.get("tracklet"))
                        for r in rows]
        out.append(rec)
    c6 = M.get("cand6")
    return out, c6


def main():
    ident = L("identify.json")
    objs = objects(ident)
    ep = float(np.mean([o["epoch"] for o in objs]))
    nep = neptune(ep)
    miss, c6 = missed()
    data = dict(selection=selection(), funnel=funnel(), quality=dict(
        n_removed=len(L("exposures.json")) - len(L("exposures_good.json"))),
        injection=injection(), candidates=candidates(ident), objects=objs,
        neptune=dict(pos=[r3(x, 3) for x in nep], epoch=r3(ep, 3)), missed=miss, cand6=c6)
    os.makedirs(OUT, exist_ok=True)
    p = os.path.join(OUT, "tno.json")
    json.dump(data, open(p, "w"), separators=(",", ":"), ensure_ascii=False)
    print(p, os.path.getsize(p) // 1024, "kB")
    print(json.dumps(data["funnel"]))
    print(json.dumps({k: v for k, v in data["injection"].items() if k != "objects"}))


if __name__ == "__main__":
    main()
