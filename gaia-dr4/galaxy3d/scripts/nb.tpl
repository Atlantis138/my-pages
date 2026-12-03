SELECT source_id, l, b, parallax, parallax_error, tentative_parallax_bias, phot_g_mean_mag, bp_rp, pmra, pmdec, radial_velocity, teff
FROM gaiadr4.gaia_source
WHERE random_index < 30000000 AND parallax_over_error > 10 AND ruwe < 1.4
AND source_id >= {lo} AND source_id < {hi}
