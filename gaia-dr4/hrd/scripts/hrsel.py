"""Quality selection + empirical BP/RP flux-excess cleaning for the DR4 HRD sample."""
import pandas as pd, numpy as np
def select(d, verbose=True):
    n0=len(d)
    m = (~d.unreliable_astrometry)&(~d.unreliable_g_photometry)&(d.parallax_over_error>10)&(d.ruwe<1.4)\
        &(d.g_foe>50)&(d.bp_foe>20)&(d.rp_foe>20)&d.bp_rp.notna()
    s=d[m].copy()
    # empirical flux-excess locus: running median of C vs bp_rp
    bins=np.arange(-1,5.6,0.1); idx=np.digitize(s.bp_rp,bins)
    med=s.groupby(idx).C.median(); cen=(bins[:-1]+0.05)
    x=np.array([cen[i-1] for i in med.index if 0<i<len(bins)]); y=np.array([med[i] for i in med.index if 0<i<len(bins)])
    s['Cs']=s.C-np.interp(s.bp_rp,x,y)
    gb=np.arange(3,21.5,0.5); gi=np.digitize(s.phot_g_mean_mag,gb)
    mad=s.groupby(gi).Cs.apply(lambda v:1.4826*np.median(np.abs(v-np.median(v))))
    s['sigC']=pd.Series(gi,index=s.index).map(mad).fillna(mad.max())
    s['sigC']=np.maximum(s.sigC,0.005)
    good=np.abs(s.Cs)<3*s.sigC
    out=s[good]
    if verbose:
        print(f"downloaded {n0}; after quality {m.sum()}; after flux-excess {len(out)}")
    return out
