'use strict';
/* Place finder backed by the OpenStreetMap Overpass API (https://wiki.openstreetmap.org/wiki/Overpass_API).
   One combined query per listing. Data © OpenStreetMap contributors, ODbL. */
const { request } = require('./http');
const { categorise, groceryBrand } = require('../categories');

function buildQuery(lat, lon, radiusM) {
  const a = `(around:${Math.round(radiusM)},${lat.toFixed(6)},${lon.toFixed(6)})`;
  return `[out:json][timeout:25];
(
  nwr${a}["amenity"="school"];
  nwr${a}["shop"~"^(supermarket|convenience|grocery)$"];
);
out center tags;`;
}

/* Overpass JSON → [{ category, name, lat, lon, source, source_id, brand?, tags }]. Unnamed places are dropped. */
function parseElements(json) {
  const out = [];
  for (const el of (json && json.elements) || []) {
    const tags = el.tags || {};
    const lat = el.lat ?? (el.center && el.center.lat), lon = el.lon ?? (el.center && el.center.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const category = categorise(tags);
    if (!category) continue;
    const name = tags.name || tags['name:en'] || tags.brand;
    if (!name) continue;
    const p = { category, name, lat, lon, source: 'openstreetmap', source_id: `osm:${el.type}/${el.id}`, tags };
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
