'use strict';
/* Pure geometry and list tidying for the neighbourhood pipeline. No network here. */

const EARTH_RADIUS_M = 6371008.8;
const rad = d => d * Math.PI / 180;

/* Great-circle (straight-line) distance in metres. */
function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* Lower case, no accents or punctuation, common Irish school abbreviations expanded. */
function normaliseName(name) {
  return String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\bn\.?\s?s\.?(?=\s|$)/g, ' national school ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/* Merge places in the same category with the same normalised name less than `mergeM` apart
   (OSM often has both a point and a building outline for one shop). Keeps the first seen,
   preferring entries that carry more tags. */
function dedupe(places, mergeM = 75) {
  const sorted = places.slice().sort((a, b) => Object.keys(b.tags || {}).length - Object.keys(a.tags || {}).length);
  const kept = [];
  for (const p of sorted) {
    const key = normaliseName(p.name);
    const dup = kept.find(k => k.category === p.category && normaliseName(k.name) === key && haversine(k.lat, k.lon, p.lat, p.lon) < mergeM);
    if (!dup) kept.push(p);
  }
  return kept;
}

/* Nearest first by `distanceKey` (falls back to straight line), ties by name; keep `limit`. */
function nearest(places, limit = 5, distanceKey = 'distance_m') {
  const d = p => (p[distanceKey] ?? p.straight_m ?? Infinity);
  return places.slice().sort((a, b) => d(a) - d(b) || String(a.name).localeCompare(String(b.name))).slice(0, limit);
}

/* "650 m", "1.2 km" */
function formatDistance(m) {
  if (m == null || !Number.isFinite(m)) return '';
  return m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
}

/* Nearest point of a bounding box to (lat, lon); the point itself when it's inside. Good enough for
   "distance to the edge of a park" at neighbourhood scale. */
function nearestInBounds(lat, lon, b) {
  return { lat: Math.min(Math.max(lat, b.minlat), b.maxlat), lon: Math.min(Math.max(lon, b.minlon), b.maxlon) };
}

/* Irish Transverse Mercator (EPSG:2157) easting/northing → WGS84 lat/lon. ITM is defined on ETRS89/GRS80,
   which matches WGS84 to well under a metre. Standard inverse transverse Mercator series. */
function itmToWgs84(easting, northing) {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.99982, lat0 = rad(53.5), lon0 = rad(-8), E0 = 600000, N0 = 750000;
  const b = a * (1 - f), e2 = 1 - (b * b) / (a * a), n = (a - b) / (a + b);
  const M = phi => b * k0 * ((1 + n + 5 / 4 * n ** 2 + 5 / 4 * n ** 3) * (phi - lat0)
    - (3 * n + 3 * n ** 2 + 21 / 8 * n ** 3) * Math.sin(phi - lat0) * Math.cos(phi + lat0)
    + (15 / 8 * n ** 2 + 15 / 8 * n ** 3) * Math.sin(2 * (phi - lat0)) * Math.cos(2 * (phi + lat0))
    - 35 / 24 * n ** 3 * Math.sin(3 * (phi - lat0)) * Math.cos(3 * (phi + lat0)));
  let phi = lat0 + (northing - N0) / (a * k0), m = M(phi);
  for (let i = 0; i < 20 && Math.abs(northing - N0 - m) >= 1e-5; i++) { phi += (northing - N0 - m) / (a * k0); m = M(phi); }
  const s = Math.sin(phi), c = Math.cos(phi), t = Math.tan(phi);
  const nu = a * k0 / Math.sqrt(1 - e2 * s * s), rho = a * k0 * (1 - e2) / (1 - e2 * s * s) ** 1.5, eta2 = nu / rho - 1;
  const VII = t / (2 * rho * nu), VIII = t / (24 * rho * nu ** 3) * (5 + 3 * t * t + eta2 - 9 * t * t * eta2);
  const IX = t / (720 * rho * nu ** 5) * (61 + 90 * t * t + 45 * t ** 4);
  const X = 1 / (c * nu), XI = 1 / (c * 6 * nu ** 3) * (nu / rho + 2 * t * t);
  const XII = 1 / (c * 120 * nu ** 5) * (5 + 28 * t * t + 24 * t ** 4), XIIA = 1 / (c * 5040 * nu ** 7) * (61 + 662 * t * t + 1320 * t ** 4 + 720 * t ** 6);
  const dE = easting - E0;
  const lat = phi - VII * dE ** 2 + VIII * dE ** 4 - IX * dE ** 6;
  const lon = lon0 + X * dE - XI * dE ** 3 + XII * dE ** 5 - XIIA * dE ** 7;
  return { lat: lat * 180 / Math.PI, lon: lon * 180 / Math.PI };
}

module.exports = { haversine, normaliseName, dedupe, nearest, formatDistance, nearestInBounds, itmToWgs84, EARTH_RADIUS_M };
