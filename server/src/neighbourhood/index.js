'use strict';
/* Neighbourhood pipeline: geocode → find places → distances → dedupe → nearest 5 → JSON + summary.
   Plain code end to end; providers are passed in so they can be swapped or faked. */
const { haversine, dedupe, nearest, nearestInBounds, normaliseName } = require('./geo');
const { CATEGORIES, ALL } = require('./categories');
const { templateSummary } = require('./summary-template');
const { validateSummary } = require('./validate');

const VERSION = 3; // bump when the output changes, so unchanged addresses are rebuilt once
const PRESELECT = 15; // per category, by straight line, before asking for walking distances

class NotFoundError extends Error { constructor(m) { super(m); this.permanent = true; } }

const SCHOOL_CATS = ['primary_school', 'secondary_school', 'other_school'];

async function buildProfile({ address, geocoder, places, router, schools, radiusM = 2000, limit = 5, now = Date.now }) {
  const tried = [];
  const location = await geocoder.geocode(address, { onAttempt: a => tried.push(a.text) });
  if (!location) {
    const list = tried.slice(0, 4).map(t => `"${t}"`).join(', ');
    throw new NotFoundError(`OpenStreetMap couldn't find this address${list ? ` (searched for ${list})` : ''}. ` +
      'Check the spelling, or make sure the street and town are on separate lines separated by commas. Adding the Eircode can help.');
  }
  const warnings = [];
  if (location.confidence === 'low') warnings.push('low_confidence_geocode');

  let found = await places.findNearby({ lat: location.lat, lon: location.lon, radiusM, categories: ALL });
  // Official school lists replace OpenStreetMap's best-effort schools level by level. OpenStreetMap schools are
  // kept for levels without an official list, unless the same school is already in the official data.
  let officialLevels = [];
  if (schools && schools.available()) {
    officialLevels = schools.levels();
    const official = (await schools.findNearby({ lat: location.lat, lon: location.lon, radiusM })).filter(p => officialLevels.includes(p.category));
    const officialNames = new Set(official.map(p => normaliseName(p.name)));
    found = found.filter(p => !SCHOOL_CATS.includes(p.category) || (!officialLevels.includes(p.category) && !officialNames.has(normaliseName(p.name))))
      .concat(official);
  }
  const officialSchools = officialLevels.length > 0;
  // Areas (parks, playgrounds) are measured to the nearest edge of their outline; everything else to its position.
  const withDist = found.map(p => {
    const target = CATEGORIES[p.category] && CATEGORIES[p.category].area && p.bounds ? nearestInBounds(location.lat, location.lon, p.bounds) : { lat: p.lat, lon: p.lon };
    return { ...p, target, straight_m: Math.round(haversine(location.lat, location.lon, target.lat, target.lon)) };
  }).filter(p => p.straight_m <= radiusM && ALL.includes(p.category));
  const unique = dedupe(withDist);

  // Walking distances for the closest candidates in each category.
  const candidates = ALL.flatMap(k => nearest(unique.filter(p => p.category === k), PRESELECT, 'straight_m'));
  let walkingOk = false;
  if (router && candidates.length) {
    try {
      const res = await router.walking(location, candidates.map(p => p.target));
      candidates.forEach((p, i) => { if (res[i]) { p.walking_m = res[i].distance_m; p.walking_time_s = res[i].time_s; } });
      walkingOk = res.some(Boolean);
      if (!walkingOk) warnings.push('walking_distance_unavailable');
    } catch (e) {
      warnings.push('walking_distance_unavailable');
    }
  }

  const categories = {};
  for (const key of ALL) {
    const mine = candidates.filter(p => p.category === key).map(p => {
      const walking = p.walking_m != null;
      return {
        id: p.source_id, name: p.name, ...(p.brand ? { brand: p.brand } : {}),
        distance_m: walking ? p.walking_m : p.straight_m, distance_type: walking ? 'walking' : 'straight_line',
        ...(walking && p.walking_time_s != null ? { walking_time_s: p.walking_time_s } : {}),
        straight_m: p.straight_m, lat: p.lat, lon: p.lon, source: p.source,
        ...(p.unnamed ? { unnamed: true } : {}), ...(CATEGORIES[key].area && p.bounds ? { measured_to: 'edge' } : {})
      };
    });
    const top = nearest(mine, limit);
    categories[key] = { label: CATEGORIES[key].label, group: CATEGORIES[key].group, status: top.length ? 'ok' : 'empty', places: top,
      count_within_radius: unique.filter(p => p.category === key).length };
  }

  const data = {
    version: VERSION,
    location: { lat: location.lat, lon: location.lon, confidence: location.confidence, matched: location.matched,
      source: location.source, query: location.query, eircode: location.eircode || null },
    radius_m: radiusM,
    distance_type: walkingOk ? 'walking' : 'straight_line',
    categories,
    sources: [{ name: 'OpenStreetMap', attribution: '© OpenStreetMap contributors', licence: 'ODbL', fetched_at: now() },
      ...(officialSchools ? [schools.sourceInfo()] : [])],
    schools_source: officialLevels.length >= 2 ? 'department_of_education' : officialSchools ? 'mixed' : 'openstreetmap',
    ...(officialSchools ? { schools_official_levels: officialLevels } : {}),
    ...(officialSchools ? { schools_version: schools.version() } : {}),
    warnings
  };
  const summary = templateSummary(data);
  const kept = new Set(Object.values(categories).flatMap(c => c.places.map(p => p.id)));
  const check = validateSummary(summary, data, { otherNames: unique.filter(p => !kept.has(p.source_id)).map(p => p.name) });
  if (!check.ok) data.warnings.push('summary_check_failed'); // template text should always pass; flag if it ever doesn't
  return { data, summary };
}

module.exports = { buildProfile, NotFoundError, VERSION };
