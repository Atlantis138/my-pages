"""Step 7 (the reveal): only now compare with catalogues of known bodies.

1. Every candidate (accepted or not) is checked with IMCCE SkyBoT at the
   time and place of its first discovery detection, as seen from Palomar.
2. For identified bodies: JPL SBDB (discovery circumstances, physical data),
   JPL Horizons astrometric positions at each of our measured times (O-C of
   our own astrometry) and barycentric osculating elements at our epoch.
3. Completeness: SkyBoT cone searches over every survey field at the middle
   of the window list the known distant bodies (Centaurs, trans-Neptunian
   objects) that were there -- which of them did the blind search find,
   and why were the others missed?
"""
import os
import json
import time
import urllib.parse
import urllib.request

import numpy as np

from common import WORK, MPC_CODE, radec_offset

V_LIMIT = 21.0


def get(url, tries=5):
    err = None
    for k in range(tries):
        try:
            return urllib.request.urlopen(url, timeout=180).read().decode()
        except Exception as e:  # noqa
            err = e
            time.sleep(3 + 5 * k)
    raise err


def skybot(jd, ra, dec, rad_deg):
    q = urllib.parse.urlencode({"-ep": f"{jd:.6f}", "-ra": f"{ra:.6f}", "-dec": f"{dec:.6f}",
                                "-rd": f"{rad_deg:.5f}", "-mime": "text", "-output": "object",
                                "-loc": MPC_CODE, "-filter": "0", "-objFilter": "111", "-from": "ztf-rediscovery-demo"})
    txt = get("https://ssp.imcce.fr/webservices/skybot/api/conesearch.php?" + q)
    rows, hdr = [], None
    for line in txt.splitlines():
        if line.startswith("#"):
            if "Num" in line and "Name" in line:
                hdr = [h.strip() for h in line.lstrip("# ").split("|")]
            continue
        if line.strip() and hdr:
            rows.append(dict(zip(hdr, [p.strip() for p in line.split("|")])))
    return rows


def fnum(s, key, default=np.nan):
    try:
        return float(s.get(key, default))
    except (TypeError, ValueError):
        return default


def sbdb(des):
    q = urllib.parse.urlencode({"sstr": des, "phys-par": 1, "discovery": 1, "full-prec": 1})
    return json.loads(get("https://ssd-api.jpl.nasa.gov/sbdb.api?" + q))


def horizons_radec(cmd, jds):
    order = np.argsort(jds)
    srt = []
    js = [jds[i] for i in order]
    for k in range(0, len(js), 40):
        tl = " ".join(f"'{j:.8f}'" for j in js[k:k + 40])
        q = urllib.parse.urlencode({"format": "json", "COMMAND": f"'{cmd}'", "OBJ_DATA": "NO",
                                    "MAKE_EPHEM": "YES", "EPHEM_TYPE": "OBSERVER", "CENTER": f"'{MPC_CODE}@399'",
                                    "TLIST": tl, "TLIST_TYPE": "JD", "TIME_TYPE": "UT", "QUANTITIES": "'1,19,20,24'",
                                    "ANG_FORMAT": "DEG", "EXTRA_PREC": "YES", "CSV_FORMAT": "YES"})
        res = json.loads(get("https://ssd.jpl.nasa.gov/api/horizons.api?" + q))["result"]
        for line in res.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines():
            p = [x.strip() for x in line.split(",")]
            srt.append(dict(ra=float(p[3]), dec=float(p[4]), r=float(p[5]), delta=float(p[7]), phase=float(p[9])))
    out = [None] * len(jds)
    for k, i in enumerate(order):
        out[i] = srt[k]
    return out


def horizons_elements(cmd, epoch_tdb, center="500@0"):
    q = urllib.parse.urlencode({"format": "json", "COMMAND": f"'{cmd}'", "OBJ_DATA": "NO", "MAKE_EPHEM": "YES",
                                "EPHEM_TYPE": "ELEMENTS", "CENTER": f"'{center}'", "REF_PLANE": "ECLIPTIC",
                                "REF_SYSTEM": "ICRF", "TLIST": f"'{epoch_tdb:.6f}'", "TLIST_TYPE": "JD",
                                "TIME_TYPE": "TDB", "CSV_FORMAT": "YES", "OUT_UNITS": "AU-D"})
    res = json.loads(get("https://ssd.jpl.nasa.gov/api/horizons.api?" + q))["result"]
    p = [x.strip() for x in res.split("$$SOE")[1].split("$$EOE")[0].strip().split(",")]
    return dict(e=float(p[2]), q=float(p[3]), i=float(p[4]), Omega=float(p[5]), omega=float(p[6]),
                M=float(p[9]), a=float(p[11]), Q=float(p[12]))


def designation(s):
    num, name = s.get("Num", "").strip(), s.get("Name", "").strip()
    return (num if num and num != "-" else name), (f"{num};" if num and num != "-" else f"DES={name};")


def main():
    rg = json.load(open(os.path.join(WORK, "ranging.json")))
    final = {f["link"]: f for f in json.load(open(os.path.join(WORK, "final.json")))}
    out = dict(candidates=[], known_in_area=[])
    for c in rg:
        j, ra, dec = c["obs"]["jd"][0], c["obs"]["ra"][0], c["obs"]["dec"][0]
        sb = skybot(j, ra, dec, 30 / 3600)
        best = min(sb, key=lambda s: fnum(s, "d(arcsec)", 1e9), default=None)
        e = dict(link=c["link"], accept=c["accept"], skybot=sb, match=best)
        print(f"candidate {c['link']}: accepted={c['accept']}  SkyBoT: "
              f"{[(s.get('Num'), s.get('Name'), s.get('Class'), s.get('Mv'), s.get('d(arcsec)')) for s in sb]}",
              flush=True)
        F = final.get(c["link"])
        if best is not None and fnum(best, "d(arcsec)") < 10 and F and F.get("confirmed"):
            des, cmd = designation(best)
            e["designation"] = des
            e["sbdb"] = sbdb(des)
            eph = horizons_radec(cmd, [o["jd"] for o in F["obs"]])
            oc = []
            for o, h in zip(F["obs"], eph):
                dx, dy = radec_offset(h["ra"], h["dec"], o["ra"], o["dec"])
                oc.append(dict(jd=o["jd"], dra=float(dx), ddec=float(dy), sig=o["sig"], r=h["r"], delta=h["delta"],
                               phase=h["phase"]))
            e["oc"] = oc
            e["jpl_el_bary"] = horizons_elements(cmd, F["epoch"], "500@0")
            dra = np.array([x["dra"] for x in oc])
            dde = np.array([x["ddec"] for x in oc])
            print(f"   = {des}: O-C mean ({dra.mean():+.3f}, {dde.mean():+.3f})\"  rms ({dra.std():.3f}, "
                  f"{dde.std():.3f})\"   JPL a={e['jpl_el_bary']['a']:.4f} e={e['jpl_el_bary']['e']:.4f} "
                  f"i={e['jpl_el_bary']['i']:.4f}   ours a={F['elements']['a']:.4f} e={F['elements']['e']:.4f} "
                  f"i={F['elements']['i']:.4f}", flush=True)
        out["candidates"].append(e)

    # completeness: known distant bodies in the survey area
    sel = json.load(open(os.path.join(WORK, "selection.json")))["chosen"]
    exps = json.load(open(os.path.join(WORK, "exposures.json")))
    t_mid = 0.5 * (min(x["obsjd"] for x in exps) + max(x["obsjd"] for x in exps))
    seen = {}
    for f in sel["selected"]:
        for s in skybot(t_mid, f["ra"], f["dec"], 4.2):
            cl = s.get("Class", "")
            if not any(k in cl for k in ("KBO", "Centaur", "TNO", "SDO", "Detached", "Plutino", "Resonant")):
                continue
            if fnum(s, "Mv", 99) > V_LIMIT:
                continue
            des, _ = designation(s)
            seen.setdefault(des, dict(s, fields=[]))["fields"].append(f["field"])
    for des, s in sorted(seen.items(), key=lambda x: fnum(x[1], "Mv", 99)):
        print(f"known in area: {des:28s} {s.get('Class'):22s} V={s.get('Mv')}  fields {s['fields']}", flush=True)
    out["known_in_area"] = list(seen.values())
    json.dump(out, open(os.path.join(WORK, "identify.json"), "w"), indent=1, default=str)


if __name__ == "__main__":
    main()
