'use strict';
/* Place finder backed by the OpenStreetMap Overpass API (https://wiki.openstreetmap.org/wiki/Overpass_API).
   One combined query per listing. Data © OpenStreetMap contributors, ODbL. */
const { request } = require('./http');
const { categorise, groceryBrand, CATEGORIES } = require('../categories');

function buildQuery(lat, lon, radiusM) {
  const a = `(around:${Math.round(radiusM)},${lat.toFixed(6)},${lon.toFixed(6)})`;
  return `[out:json][timeout:40];
(
  nwr${a}["amenity"~"^(school|college|university|cafe|restaurant|fast_food|community_centre|gym)$"];
  nwr${a}["shop"~"^(supermarket|convenience|grocery)$"];
  nwr${a}["leisure"~"^(fitness_centre|playground|park)$"];
);
out tags bb;`;
}

/* Overpass JSON → [{ category, name, lat, lon, bounds?, unnamed?, source, source_id, brand?, tags }].
   Ways and relations come with a bounding box ("bb"); their position is its centre. */
function parseElements(json) {
  const out = [];
  for (const el of (json && json.elements) || []) {
    const tags = el.tags || {};
    let lat = el.lat, lon = el.lon, bounds = null;
    if (el.bounds) {
      const b = el.bounds;
      bounds = { minlat: b.minlat, minlon: b.minlon, maxlat: b.maxlat, maxlon: b.maxlon };
      lat = (b.minlat + b.maxlat) / 2; lon = (b.minlon + b.maxlon) / 2;
    } else if (el.center) { lat = el.center.lat; lon = el.center.lon; }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const category = categorise(tags);
    if (!category) continue;
    let name = tags.name || tags['name:en'] || tags.brand, unnamed = false;
    if (!name) { if (!CATEGORIES[category].unnamed) continue; name = CATEGORIES[category].unnamed; unnamed = true; }
    const p = { category, name, lat, lon, source: 'openstreetmap', source_id: `osm:${el.type}/${el.id}`, tags };
    if (bounds) p.bounds = bounds;
    if (unnamed) p.unnamed = true;
    if (category === 'grocery') p.brand = groceryBrand(tags) || 'Other';
    out.push(p);
  }
  return out;
}

function createOverpass({ url = 'https://overpass-api.de/api/interpreter', userAgent, fetchImpl } = {}) {
  return {
    name: 'overpass',
    async findNearby({ lat, lon, radiusM }) {
      const json = await request('Overpass', url, {
        method: 'POST', userAgent, fetchImpl, timeoutMs: 40000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: buildQuery(lat, lon, radiusM) }).toString()
      });
      return parseElements(json);
    }
  };
}

module.exports = { createOverpass, buildQuery, parseElements };
