"""Step 8 (after the reveal): why were known distant bodies missed?

For every known Centaur / trans-Neptunian object that SkyBoT placed near the
survey fields (work/identify.json), follow it through the pipeline:

  on a chip   -- JPL Horizons position at each exposure falls inside the
                 extent of that quadrant's source catalogue (all 51,401
                 exposures, before the quality cut);
  image kept  -- the exposure survived the per-image quality cut;
  detected    -- a psfcat source within 2.5" of the prediction;
  stationary  -- that source was flagged static (another night within 2",
                 a reference-catalogue source within 2", or no reference
                 coverage), exactly as in 02_tracklets.py;
  tracklet    -- the detection belongs to a same-night tracklet;
  linked      -- that tracklet is part of a multi-night link.

Also re-examines candidate 6 (the single-season object) against the
main-belt asteroid SkyBoT put 5" away.
Writes work/missed.json.
"""
import os
import json
import time
import urllib.parse
import urllib.request
from collections import defaultdict

import numpy as np
from scipy.spatial import cKDTree

from common import WORK, MPC_CODE, night_of, radec_offset

CAT = os.path.join(WORK, "psf")
REF = os.path.join(WORK, "ref")
MATCH_R = 2.5
STAT_R = 2.0
COVER_R = 30.0
ARC = np.radians(1 / 3600)


def unit(ra, dec):
    ra, dec = np.radians(ra), np.radians(dec)
    return np.column_stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])


def name_of(r):
    return f"{r['filefracday']}_{r['field']:06d}_{r['filtercode']}_q{r['rcid']:02d}"


def get(url, tries=5):
    err = None
    for k in range(tries):
        try:
            return urllib.request.urlopen(url, timeout=180).read().decode()
        except Exception as e:  # noqa
            err = e
            time.sleep(3 + 5 * k)
    raise err


def horizons_track(cmd, jd0, jd1, step="30m"):
    q = urllib.parse.urlencode({"format": "json", "COMMAND": f"'{cmd}'", "OBJ_DATA": "NO", "MAKE_EPHEM": "YES",
                                "EPHEM_TYPE": "OBSERVER", "CENTER": f"'{MPC_CODE}@399'",
                                "START_TIME": f"'JD {jd0:.5f}'", "STOP_TIME": f"'JD {jd1:.5f}'",
                                "STEP_SIZE": f"'{step}'", "QUANTITIES": "'1,9,19,20'", "ANG_FORMAT": "DEG",
                                "EXTRA_PREC": "YES", "CSV_FORMAT": "YES", "TIME_TYPE": "UT", "CAL_FORMAT": "JD"})
    res = json.loads(get("https://ssd.jpl.nasa.gov/api/horizons.api?" + q))["result"]
    rows = []
    for line in res.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines():
        p = [x.strip() for x in line.split(",")]
        rows.append([float(p[0]), float(p[3]), float(p[4]), float(p[5]) if p[5] != "n.a." else np.nan,
                     float(p[7]), float(p[9])])
    return np.array(rows)   # jd, ra, dec, V, r, delta


def interp(track, jd):
    ra = np.degrees(np.unwrap(np.radians(track[:, 1])))
    return (np.interp(jd, track[:, 0], ra) % 360, np.interp(jd, track[:, 0], track[:, 2]),
            np.interp(jd, track[:, 0], track[:, 3]))


def catalog(r):
    p = os.path.join(CAT, name_of(r) + ".npz")
    if not os.path.exists(p):
        return None
    d = np.load(p)
    return {k: d[k] for k in ("ra", "dec", "mag", "snr")}


def footprint_centres(by_fp):
    """Median source position of one catalogue per footprint (field, quadrant)."""
    cen = {}
    for key, rs in by_fp.items():
        for r in rs:
            c = catalog(r)
            if c is not None and len(c["ra"]) >= 20:
                x = unit(c["ra"], c["dec"]).mean(0)
                cen[key] = x / np.linalg.norm(x)
                break
    return cen


def on_chip(c, ra, dec):
    """Inside the extent of the catalogue (tangent-plane box with a 20" margin)."""
    if c is None or len(c["ra"]) < 20:
        return False
    x, y = radec_offset(ra, dec, c["ra"], c["dec"])
    # offsets of every source relative to the prediction: the prediction is inside the
    # chip if sources exist on all four sides
    return (x.max() > 20) and (x.min() < -20) and (y.max() > 20) and (y.min() < -20)


def stationary_flags(key, exps_fp, ra, dec, night):
    """Same rules as 02_tracklets.footprint for one detection."""
    xyz0 = unit(np.array([ra]), np.array([dec]))
    flags = []
    for r in exps_fp:
        c = catalog(r)
        if c is None:
            continue
        if night_of(r["obsjd"] + 15 / 86400) == night:
            continue
        d = np.linalg.norm(unit(c["ra"], c["dec"]) - xyz0, axis=1) / ARC
        if (d < STAT_R).any():
            flags.append("other-night source")
            break
    field, rcid = (int(v) for v in key.split("_"))
    covered = False
    for filt in ("zg", "zr"):
        p = os.path.join(REF, f"{field:06d}_{rcid:02d}_{filt}.npz")
        if os.path.exists(p):
            d = np.load(p)
            dd = np.linalg.norm(unit(d["ra"], d["dec"]) - xyz0, axis=1) / ARC
            if dd.min() < STAT_R:
                flags.append(f"reference source ({filt}, {dd.min():.1f}\")")
            if dd.min() < COVER_R:
                covered = True
    if not covered:
        flags.append("outside reference footprint")
    return flags


def main():
    ident = json.load(open(os.path.join(WORK, "identify.json")))
    exps = json.load(open(os.path.join(WORK, "exposures.json")))
    good = {name_of(r) for r in json.load(open(os.path.join(WORK, "exposures_good.json")))}
    by_fp = defaultdict(list)
    for r in exps:
        by_fp[f"{r['field']}_{r['rcid']:02d}"].append(r)
    jd0 = min(r["obsjd"] for r in exps) - 0.1
    jd1 = max(r["obsjd"] for r in exps) + 0.1
    trk = json.load(open(os.path.join(WORK, "tracklets.json")))
    trk_index = {}
    for k, t in enumerate(trk):
        for e, ra in zip(t["expid"], t["ra"]):
            trk_index[(e, round(ra, 6))] = k
    links = json.load(open(os.path.join(WORK, "links.json")))["links"]
    linked = defaultdict(list)
    for k, l in enumerate(links):
        for m in l["tracklets"]:
            linked[m].append(k)
    cen = footprint_centres(by_fp)
    print(len(cen), "footprint centres", flush=True)
    ex_t = np.array([r["obsjd"] + 15 / 86400 for r in exps])

    found = {c.get("designation") for c in ident["candidates"] if c.get("designation")}
    out = []
    for s in ident["known_in_area"]:
        num, name = s.get("Num", "-").strip(), s.get("Name", "").strip()
        des = num if num and num != "-" else name
        cmd = f"{num};" if num and num != "-" else f"DES={name};"
        track = horizons_track(cmd, jd0, jd1)
        ra, dec, vmag = interp(track, ex_t)
        rows = []
        pxyz = unit(ra, dec)
        for k, r in enumerate(exps):
            cv = cen.get(f"{r['field']}_{r['rcid']:02d}")
            if cv is None or np.degrees(np.arccos(np.clip(pxyz[k] @ cv, -1, 1))) > 0.75:
                continue
            c = catalog(r)
            if not on_chip(c, ra[k], dec[k]):
                continue
            x, y = radec_offset(ra[k], dec[k], c["ra"], c["dec"])
            d = np.hypot(x, y)
            j = int(np.argmin(d))
            row = dict(name=name_of(r), field=r["field"], rcid=r["rcid"], filt=r["filtercode"], jd=float(ex_t[k]),
                       night=int(night_of(ex_t[k])), maglim=r["maglimit"], V=float(vmag[k]),
                       kept=name_of(r) in good, det=bool(d[j] < MATCH_R))
            if row["det"]:
                row.update(sep=float(d[j]), mag=float(c["mag"][j]), snr=float(c["snr"][j]),
                           ra=float(c["ra"][j]), dec=float(c["dec"][j]))
                key = f"{r['field']}_{r['rcid']:02d}"
                row["stationary"] = stationary_flags(key, by_fp[key], c["ra"][j], c["dec"][j], row["night"])
                tk = trk_index.get((r["expid"], round(float(c["ra"][j]), 6)))
                row["tracklet"] = tk
                row["links"] = linked.get(tk, []) if tk is not None else []
            rows.append(row)
        nights = sorted({x["night"] for x in rows})
        summ = dict(designation=des, name=name, num=num, cls=s.get("Class"), V=s.get("Mv"),
                    found=des in found, n_exp_on_chip=len(rows),
                    n_kept=sum(x["kept"] for x in rows), n_det=sum(x["det"] for x in rows),
                    n_det_kept=sum(x["det"] and x["kept"] for x in rows),
                    n_nonstat=sum(x["det"] and x["kept"] and not x["stationary"] for x in rows),
                    n_in_trk=sum(x.get("tracklet") is not None for x in rows),
                    n_linked=sum(bool(x.get("links")) for x in rows),
                    nights_on_chip=len(nights), r=float(track[0, 4]), delta=float(track[0, 5]),
                    rate=float(np.hypot(*radec_offset(track[0, 1], track[0, 2], track[-1, 1], track[-1, 2]))
                               / ((track[-1, 0] - track[0, 0]) * 24)))
        flagcount = defaultdict(int)
        for x in rows:
            for f in x.get("stationary", []) or []:
                flagcount[f.split(" (")[0]] += 1
        summ["stationary_reasons"] = dict(flagcount)
        print(f"{des:12s} {summ['cls']:22s} V={summ['V']}  found={summ['found']}  rate={summ['rate']:.2f}\"/h  "
              f"on-chip {summ['n_exp_on_chip']} (nights {summ['nights_on_chip']}), kept {summ['n_kept']}, "
              f"det {summ['n_det']}/{summ['n_det_kept']}, non-static {summ['n_nonstat']}, "
              f"in tracklets {summ['n_in_trk']}, linked {summ['n_linked']}  {dict(flagcount)}", flush=True)
        out.append(dict(summary=summ, rows=rows))

    # candidate 6 versus the main-belt asteroid SkyBoT suggested
    c6 = next(c for c in ident["candidates"] if c["link"] == 6)
    extra = None
    if c6.get("match"):
        m = c6["match"]
        fu = json.load(open(os.path.join(WORK, "followup", "link006.json")))
        cmd = f"{m['Num']};" if m.get("Num", "-") != "-" else f"DES={m['Name']};"
        jds = [o["jd"] for o in fu["obs"]]
        tr = horizons_track(cmd, min(jds) - 0.2, max(jds) + 0.2, "10m")
        ra, dec, v = interp(tr, np.array(jds))
        sep = [float(np.hypot(*radec_offset(a, b, o["ra"], o["dec"]))) for a, b, o in zip(ra, dec, fu["obs"])]
        extra = dict(match=m, jd=jds, sep=sep, V=list(map(float, v)), mag=[o["mag"] for o in fu["obs"]])
        print("candidate 6 vs", m.get("Num"), m.get("Name"), "separations:", np.round(sep, 2), flush=True)
    json.dump(dict(known=out, cand6=extra), open(os.path.join(WORK, "missed.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
