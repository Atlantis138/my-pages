"""Minimal orbit-determination toolkit (two-body, ICRF equatorial axes).

For distant bodies the Sun is not a good fixed centre: it wobbles around the
solar-system barycentre by ~0.01 AU (mostly Jupiter).  A body at 40 AU "sees"
the Sun plus the planets as one mass at the barycentre, so here the default
frame is barycentric with GM of the Sun plus all planets.

- observer heliocentric position/velocity for Palomar (topocentric)
- universal-variable Kepler propagation
- light-time-corrected astrometric RA/Dec prediction
- attributable parametrisation (alpha, delta, alpha_dot, delta_dot, rho, rho_dot)
- state <-> osculating ecliptic elements
"""
import numpy as np
from astropy.time import Time
from astropy.coordinates import EarthLocation, get_body_barycentric_posvel
import astropy.units as u

from common import OBS_LAT, OBS_LON, OBS_ALT

GM_SUN = 0.01720209895 ** 2        # AU^3 / day^2  (Gaussian gravitational constant)
GM = GM_SUN * 1.00134120           # Sun + planets (barycentric two-body)
C_AU = 173.1446326846693           # AU / day
EPS = np.radians(84381.448 / 3600)  # J2000 obliquity
AU_KM = 149597870.7

LOC = EarthLocation.from_geodetic(OBS_LON * u.deg, OBS_LAT * u.deg, OBS_ALT * u.m)


def observer_state(jd_utc):
    """Barycentric position (AU) and velocity (AU/day) of the observatory, ICRS axes.
    Returns tdb julian dates as well."""
    t = Time(np.atleast_1d(jd_utc), format="jd", scale="utc")
    pe, ve = get_body_barycentric_posvel("earth", t)
    gp, gv = LOC.get_gcrs_posvel(t)
    R = (pe + gp).xyz.to(u.AU).value.T
    V = (ve + gv).xyz.to(u.AU / u.day).value.T
    return t.tdb.jd, R, V


def sun_position(jd_tdb):
    """Barycentric position of the Sun (AU), for heliocentric distances."""
    t = Time(np.atleast_1d(jd_tdb), format="jd", scale="tdb")
    ps, _ = get_body_barycentric_posvel("sun", t)
    return ps.xyz.to(u.AU).value.T


def stumpff(z):
    c = np.empty_like(z); s = np.empty_like(z)
    p = z > 1e-8; n = z < -1e-8; o = ~(p | n)
    sz = np.sqrt(z[p]); c[p] = (1 - np.cos(sz)) / z[p]; s[p] = (sz - np.sin(sz)) / sz ** 3
    sz = np.sqrt(-z[n]); c[n] = (np.cosh(sz) - 1) / (-z[n]); s[n] = (np.sinh(sz) - sz) / sz ** 3
    c[o] = 0.5 - z[o] / 24; s[o] = 1 / 6 - z[o] / 120
    return c, s


def kepler_prop(r0, v0, dt):
    """Propagate one state (r0, v0) by an array of dt (days). Returns r (N,3), v (N,3)."""
    dt = np.atleast_1d(np.asarray(dt, float))
    r0n = np.linalg.norm(r0)
    vr0 = np.dot(r0, v0) / r0n
    alpha = 2 / r0n - np.dot(v0, v0) / GM
    sq = np.sqrt(GM)
    x = sq * abs(alpha) * dt if alpha > 0 else sq * dt / r0n
    for _ in range(50):
        z = alpha * x ** 2
        c, s = stumpff(z)
        F = r0n * vr0 / sq * x ** 2 * c + (1 - alpha * r0n) * x ** 3 * s + r0n * x - sq * dt
        dF = r0n * vr0 / sq * x * (1 - alpha * x ** 2 * s) + (1 - alpha * r0n) * x ** 2 * c + r0n
        dx = F / dF
        x = x - dx
        if np.all(np.abs(dx) < 1e-13):
            break
    z = alpha * x ** 2
    c, s = stumpff(z)
    f = 1 - x ** 2 / r0n * c
    g = dt - x ** 3 / sq * s
    r = f[:, None] * r0 + g[:, None] * v0
    rn = np.linalg.norm(r, axis=1)
    fd = sq / (rn * r0n) * (alpha * x ** 3 * s - x)
    gd = 1 - x ** 2 / rn * c
    v = fd[:, None] * r0 + gd[:, None] * v0
    return r, v


def predict_radec(state, t0, tdb, R):
    """Astrometric (light-time corrected) topocentric RA/Dec in degrees.
    state = heliocentric (r, v) at TDB epoch t0; tdb, R = observation times / observer positions."""
    r0, v0 = state[:3], state[3:]
    tau = np.zeros(len(tdb))
    for _ in range(3):
        r, _v = kepler_prop(r0, v0, tdb - tau - t0)
        rho = r - R
        tau = np.linalg.norm(rho, axis=1) / C_AU
    d = np.linalg.norm(rho, axis=1)
    ra = np.degrees(np.arctan2(rho[:, 1], rho[:, 0])) % 360
    dec = np.degrees(np.arcsin(rho[:, 2] / d))
    return ra, dec, d


def attributable_to_state(att, R0, V0):
    """att = (ra, dec [rad], ra_dot, dec_dot [rad/day], rho [AU], rho_dot [AU/day]) as seen from
    observer at (R0, V0).  Returns heliocentric state at the *emission* time and the light time."""
    a, d, ad, dd, rho, rhod = att
    u_ = np.array([np.cos(d) * np.cos(a), np.cos(d) * np.sin(a), np.sin(d)])
    ua = np.array([-np.cos(d) * np.sin(a), np.cos(d) * np.cos(a), 0.0])
    ud = np.array([-np.sin(d) * np.cos(a), -np.sin(d) * np.sin(a), np.cos(d)])
    r = R0 + rho * u_
    v = V0 + rhod * u_ + rho * (ad * ua + dd * ud)
    return np.concatenate([r, v]), rho / C_AU


def state_to_elements(state, epoch_tdb):
    """Heliocentric ICRS-equatorial state -> ecliptic J2000 osculating elements."""
    rot = np.array([[1, 0, 0], [0, np.cos(EPS), np.sin(EPS)], [0, -np.sin(EPS), np.cos(EPS)]])
    r = rot @ state[:3]; v = rot @ state[3:]
    rn = np.linalg.norm(r)
    h = np.cross(r, v); hn = np.linalg.norm(h)
    inc = np.arccos(h[2] / hn)
    nvec = np.cross([0, 0, 1], h); nn = np.linalg.norm(nvec)
    evec = np.cross(v, h) / GM - r / rn
    e = np.linalg.norm(evec)
    energy = np.dot(v, v) / 2 - GM / rn
    a = -GM / (2 * energy)
    Om = np.arctan2(nvec[1], nvec[0]) % (2 * np.pi)
    w = np.arccos(np.clip(np.dot(nvec, evec) / (nn * e), -1, 1))
    if evec[2] < 0:
        w = 2 * np.pi - w
    nu = np.arccos(np.clip(np.dot(evec, r) / (e * rn), -1, 1))
    if np.dot(r, v) < 0:
        nu = 2 * np.pi - nu
    out = dict(a=a, e=e, i=np.degrees(inc), Omega=np.degrees(Om), omega=np.degrees(w),
               nu=np.degrees(nu), q=a * (1 - e), r=rn, epoch_tdb=epoch_tdb)
    if e < 1:
        E = 2 * np.arctan2(np.sqrt(1 - e) * np.sin(nu / 2), np.sqrt(1 + e) * np.cos(nu / 2))
        M = (E - e * np.sin(E)) % (2 * np.pi)
        out.update(M=np.degrees(M), Q=a * (1 + e), P_yr=2 * np.pi * np.sqrt(a ** 3 / GM) / 365.25)
    return out


def elements_to_state(el):
    """Ecliptic J2000 elements (a,e,i,Omega,omega,M in deg) -> heliocentric ICRS-equatorial state."""
    a, e = el["a"], el["e"]
    i, Om, w, M = (np.radians(el[k]) for k in ("i", "Omega", "omega", "M"))
    E = M
    for _ in range(50):
        E = E - (E - e * np.sin(E) - M) / (1 - e * np.cos(E))
    nu = 2 * np.arctan2(np.sqrt(1 + e) * np.sin(E / 2), np.sqrt(1 - e) * np.cos(E / 2))
    p = a * (1 - e ** 2)
    rn = p / (1 + e * np.cos(nu))
    rp = rn * np.array([np.cos(nu), np.sin(nu), 0])
    vp = np.sqrt(GM / p) * np.array([-np.sin(nu), e + np.cos(nu), 0])
    cO, sO, ci, si, cw, sw = np.cos(Om), np.sin(Om), np.cos(i), np.sin(i), np.cos(w), np.sin(w)
    Q = np.array([[cO * cw - sO * sw * ci, -cO * sw - sO * cw * ci, sO * si],
                  [sO * cw + cO * sw * ci, -sO * sw + cO * cw * ci, -cO * si],
                  [sw * si, cw * si, ci]])
    rot = np.array([[1, 0, 0], [0, np.cos(EPS), -np.sin(EPS)], [0, np.sin(EPS), np.cos(EPS)]])
    return np.concatenate([rot @ (Q @ rp), rot @ (Q @ vp)])
