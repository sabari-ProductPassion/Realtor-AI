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

module.exports = { haversine, normaliseName, dedupe, nearest, formatDistance, EARTH_RADIUS_M };
