"""Step 7 (the reveal): only now compare with catalogues of known objects.

For every object (and every unlinked tracklet) ask IMCCE SkyBoT which known
small bodies were at that place at that time, as seen from Palomar (I41).
For the identified ones, fetch the JPL orbit (SBDB) with its discovery
circumstances, JPL Horizons astrometric positions at each of our
observation times (-> O-C residuals of our own astrometry) and JPL
osculating elements at our fit epoch (-> comparison with our orbit).

Output: work/identify.json
"""
import os
import glob
import json
import time
import urllib.parse
import urllib.request
import numpy as np
from astropy.table import Table

from common import WORK, MPC_CODE


def get(url, tries=4):
    for k in range(tries):
        try:
            return urllib.request.urlopen(url, timeout=120).read().decode()
        except Exception as e:  # noqa
            err = e
            time.sleep(2 + 3 * k)
    raise err


def skybot(jd, ra, dec, rad_arcsec=30):
    q = urllib.parse.urlencode({"-ep": f"{jd:.6f}", "-ra": f"{ra:.6f}", "-dec": f"{dec:.6f}",
                                "-rd": f"{rad_arcsec / 3600:.5f}", "-mime": "text", "-output": "object",
                                "-loc": MPC_CODE, "-filter": "0", "-objFilter": "111", "-from": "ztf-rediscovery-demo"})
    txt = get("https://ssp.imcce.fr/webservices/skybot/api/conesearch.php?" + q)
    rows = []
    hdr = None
    for line in txt.splitlines():
        if line.startswith("#"):
            if "Num" in line and "Name" in line:
                hdr = [h.strip() for h in line.lstrip("# ").split("|")]
            continue
        if not line.strip() or hdr is None:
            continue
        parts = [p.strip() for p in line.split("|")]
        rows.append(dict(zip(hdr, parts)))
    return rows


def sep_of(s):
    """SkyBoT 'd(arcsec)': distance from the search centre."""
    try:
        return float(s.get("d(arcsec)", "nan"))
    except ValueError:
        return float("nan")


def mv_of(s):
    try:
        return float(s.get("Mv", "99"))
    except ValueError:
        return 99.0


def sbdb(designation):
    q = urllib.parse.urlencode({"sstr": designation, "phys-par": 1, "discovery": 1, "full-prec": 1})
    return json.loads(get("https://ssd-api.jpl.nasa.gov/sbdb.api?" + q))


def horizons_radec(cmd, jds_utc):
    """Ephemeris at each time in jds_utc (returned in the same order; Horizons sorts its TLIST)."""
    order = np.argsort(jds_utc)
    srt = _horizons_radec_sorted(cmd, [jds_utc[i] for i in order])
    out = [None] * len(jds_utc)
    for k, i in enumerate(order):
        out[i] = srt[k]
    return out


def _horizons_radec_sorted(cmd, jds_utc):
    out = []
    for k in range(0, len(jds_utc), 40):
        chunk = jds_utc[k:k + 40]
        tl = " ".join(f"'{j:.8f}'" for j in chunk)
        q = urllib.parse.urlencode({"format": "json", "COMMAND": f"'{cmd}'", "OBJ_DATA": "NO",
                                    "MAKE_EPHEM": "YES", "EPHEM_TYPE": "OBSERVER", "CENTER": f"'{MPC_CODE}@399'",
                                    "TLIST": tl, "TLIST_TYPE": "JD", "TIME_TYPE": "UT", "QUANTITIES": "'1,19,20,24'",
                                    "ANG_FORMAT": "DEG", "EXTRA_PREC": "YES", "CSV_FORMAT": "YES"})
        res = json.loads(get("https://ssd.jpl.nasa.gov/api/horizons.api?" + q))["result"]
        body = res.split("$$SOE")[1].split("$$EOE")[0]
        for line in body.strip().splitlines():
            p = [x.strip() for x in line.split(",")]
            # date, sol-marker, lun-marker, RA, DEC, r, rdot, delta, deldot, STO
            out.append(dict(ra=float(p[3]), dec=float(p[4]), r=float(p[5]), delta=float(p[7]), phase=float(p[9])))
    return out


def horizons_elements(cmd, epoch_tdb):
    q = urllib.parse.urlencode({"format": "json", "COMMAND": f"'{cmd}'", "OBJ_DATA": "NO", "MAKE_EPHEM": "YES",
                                "EPHEM_TYPE": "ELEMENTS", "CENTER": "'500@10'", "REF_PLANE": "ECLIPTIC",
                                "REF_SYSTEM": "ICRF", "TLIST": f"'{epoch_tdb:.6f}'", "TLIST_TYPE": "JD",
                                "TIME_TYPE": "TDB", "CSV_FORMAT": "YES", "OUT_UNITS": "AU-D"})
    res = json.loads(get("https://ssd.jpl.nasa.gov/api/horizons.api?" + q))["result"]
    body = res.split("$$SOE")[1].split("$$EOE")[0].strip()
    p = [x.strip() for x in body.split(",")]
    # JDTDB, Cal, EC, QR, IN, OM, W, Tp, N, MA, TA, A, AD, PR
    return dict(e=float(p[2]), q=float(p[3]), i=float(p[4]), Omega=float(p[5]), omega=float(p[6]),
                M=float(p[9]), a=float(p[11]), Q=float(p[12]))


def main():
    out = {"objects": [], "tracklets": []}
    for fn in sorted(glob.glob(os.path.join(WORK, "followup", "obj*.json"))):
        R = json.load(open(fn))
        disc = [o for o in R["obs"] if o["stage"] == "discovery"]
        o0 = disc[0]
        sb = skybot(o0["jd"], o0["ra"], o0["dec"])
        best = None
        for s in sb:
            s["_d"] = sep_of(s)
            if not s["_d"] == s["_d"] or mv_of(s) > 22:
                continue
            if best is None or s["_d"] < best["_d"]:
                best = s
        entry = dict(obj=R["obj"], skybot=sb, match=best)
        print(f"obj{R['obj']:02d}: SkyBoT -> {[(s.get('Num'), s.get('Name'), s.get('_d')) for s in sb]}", flush=True)
        if best is not None and best["_d"] < 10:
            num = best.get("Num", "").strip()
            name = best.get("Name", "").strip()
            des = num if num and num != "-" else name
            sb_ = sbdb(des)
            entry["sbdb"] = sb_
            cmd = f"{des};" if num and num != "-" else f"DES={name};"
            jds = [o["jd"] for o in R["obs"]]
            eph = horizons_radec(cmd, jds)
            oc = []
            for o, e in zip(R["obs"], eph):
                dra = ((o["ra"] - e["ra"] + 180) % 360 - 180) * np.cos(np.radians(o["dec"])) * 3600
                ddec = (o["dec"] - e["dec"]) * 3600
                oc.append(dict(dra=dra, ddec=ddec, r=e["r"], delta=e["delta"], phase=e["phase"]))
            entry["oc"] = oc
            entry["jpl_el_at_our_epoch"] = horizons_elements(cmd, R["epoch"])
            ra_ = np.array([x["dra"] for x in oc]); de_ = np.array([x["ddec"] for x in oc])
            print(f"      = {des} {name}; O-C mean ({ra_.mean():+.3f}, {de_.mean():+.3f})\" "
                  f"rms ({ra_.std():.3f}, {de_.std():.3f})\"  JPL a={entry['jpl_el_at_our_epoch']['a']:.4f} "
                  f"ours a={R['elements']['a']:.4f}", flush=True)
        out["objects"].append(entry)

    # unlinked tracklets
    T = json.load(open(os.path.join(WORK, "tracklets.json")))
    L = json.load(open(os.path.join(WORK, "links.json")))
    D = Table.read(os.path.join(WORK, "all_detections.fits"))
    for k in L["unlinked"]:
        t = T["tracklets"][k]
        i = t["ids"][0]
        sb = skybot(float(D["jd"][i]), float(D["ra"][i]), float(D["dec"][i]))
        for s in sb:
            s["_d"] = sep_of(s) if mv_of(s) <= 22 else float("nan")
        print(f"tracklet {k} night {t['night']} rate {t['rate']:.3f} mag {t['mag']:.2f}: "
              f"{[(s.get('Num'), s.get('Name'), s.get('_d'), s.get('Class')) for s in sb]}", flush=True)
        out["tracklets"].append(dict(k=k, skybot=sb))
    json.dump(out, open(os.path.join(WORK, "identify.json"), "w"), indent=1, default=str)


if __name__ == "__main__":
    main()
