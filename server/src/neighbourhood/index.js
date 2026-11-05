'use strict';
/* Neighbourhood pipeline: geocode → find places → distances → dedupe → nearest 5 → JSON + summary.
   Plain code end to end; providers are passed in so they can be swapped or faked. */
const { haversine, dedupe, nearest } = require('./geo');
const { CATEGORIES, PHASE1 } = require('./categories');
const { templateSummary } = require('./summary-template');
const { validateSummary } = require('./validate');

const VERSION = 1;
const PRESELECT = 15; // per category, by straight line, before asking for walking distances

class NotFoundError extends Error { constructor(m) { super(m); this.permanent = true; } }

async function buildProfile({ address, geocoder, places, router, radiusM = 2000, limit = 5, now = Date.now }) {
  const location = await geocoder.geocode(address);
  if (!location) throw new NotFoundError('The address could not be found on the map. Add more detail or an Eircode.');
  const warnings = [];
  if (location.confidence === 'low') warnings.push('low_confidence_geocode');

  const found = await places.findNearby({ lat: location.lat, lon: location.lon, radiusM, categories: PHASE1 });
  const withDist = found
    .map(p => ({ ...p, straight_m: Math.round(haversine(location.lat, location.lon, p.lat, p.lon)) }))
    .filter(p => p.straight_m <= radiusM && PHASE1.includes(p.category));
  const unique = dedupe(withDist);

  // Walking distances for the closest candidates in each category.
  const candidates = PHASE1.flatMap(k => nearest(unique.filter(p => p.category === k), PRESELECT, 'straight_m'));
  let walkingOk = false;
  if (router && candidates.length) {
    try {
      const res = await router.walking(location, candidates);
      candidates.forEach((p, i) => { if (res[i]) { p.walking_m = res[i].distance_m; p.walking_time_s = res[i].time_s; } });
      walkingOk = res.some(Boolean);
      if (!walkingOk) warnings.push('walking_distance_unavailable');
    } catch (e) {
      warnings.push('walking_distance_unavailable');
    }
  }

  const categories = {};
  for (const key of PHASE1) {
    const mine = candidates.filter(p => p.category === key).map(p => {
      const walking = p.walking_m != null;
      return {
        id: p.source_id, name: p.name, ...(p.brand ? { brand: p.brand } : {}),
        distance_m: walking ? p.walking_m : p.straight_m, distance_type: walking ? 'walking' : 'straight_line',
        ...(walking && p.walking_time_s != null ? { walking_time_s: p.walking_time_s } : {}),
        straight_m: p.straight_m, lat: p.lat, lon: p.lon, source: p.source
      };
    });
    const top = nearest(mine, limit);
    categories[key] = { label: CATEGORIES[key].label, status: top.length ? 'ok' : 'empty', places: top };
  }

  const data = {
    version: VERSION,
    location: { lat: location.lat, lon: location.lon, confidence: location.confidence, matched: location.matched,
      source: location.source, query: location.query, eircode: location.eircode || null },
    radius_m: radiusM,
    distance_type: walkingOk ? 'walking' : 'straight_line',
    categories,
    sources: [{ name: 'OpenStreetMap', attribution: '© OpenStreetMap contributors', licence: 'ODbL', fetched_at: now() }],
    warnings
  };
  const summary = templateSummary(data);
  const kept = new Set(Object.values(categories).flatMap(c => c.places.map(p => p.id)));
  const check = validateSummary(summary, data, { otherNames: unique.filter(p => !kept.has(p.source_id)).map(p => p.name) });
  if (!check.ok) data.warnings.push('summary_check_failed'); // template text should always pass; flag if it ever doesn't
  return { data, summary };
}

module.exports = { buildProfile, NotFoundError, VERSION };
