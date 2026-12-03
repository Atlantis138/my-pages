SELECT source_id, parallax, parallax_over_error, phot_g_mean_mag, phot_bp_mean_mag, phot_rp_mean_mag, bp_rp,
phot_g_mean_flux_over_error AS g_foe, phot_bp_mean_flux_over_error AS bp_foe, phot_rp_mean_flux_over_error AS rp_foe,
ruwe, unreliable_astrometry, unreliable_g_photometry, colour_origin, phot_proc_flag, l, b
FROM gaiadr4.gaia_source
WHERE parallax > 5 AND parallax_over_error > 10 AND ruwe < 1.4
AND phot_g_mean_flux_over_error > 50 AND phot_bp_mean_flux_over_error > 10 AND phot_rp_mean_flux_over_error > 10
