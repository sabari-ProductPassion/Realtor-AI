'use strict';
/* Geocoder backed by OpenStreetMap Nominatim (https://nominatim.org/release-docs/latest/api/Search/).
   Public server policy: max 1 request/second and an identifying User-Agent. */
const { request, spacer } = require('./http');
const { extractEircode } = require('../eircode');

/* Nominatim place_rank: 30 house/POI, 26-27 street, ~16-25 village/suburb/town, below that county/region. */
function confidenceFor(r) {
  const rank = Number(r.place_rank);
  if (!Number.isFinite(rank)) return null;
  if (rank >= 28) return 'high';
  if (rank >= 26) return 'medium';
  if (rank >= 16) return 'low';
  return null; // county or wider: too coarse to use
}
const ORDER = { high: 3, medium: 2, low: 1 };

/* Turns one Nominatim jsonv2 result into our location shape, or null if unusable. */
function toLocation(r, query) {
  if (!r) return null;
  const lat = Number(r.lat), lon = Number(r.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let confidence = confidenceFor(r);
  if (query.kind === 'eircode') {
    const pc = String((r.address && r.address.postcode) || '').replace(/\s+/g, '').toUpperCase();
    if (pc && pc === query.eircode.replace(/\s+/g, '')) confidence = 'high';
    else if (confidence) confidence = 'low'; // matched something, but not this exact Eircode
  }
  if (!confidence) return null;
  return { lat, lon, confidence, matched: r.display_name || '', source: 'nominatim', query: query.kind, osm_id: r.osm_type && r.osm_id ? `osm:${r.osm_type}/${r.osm_id}` : null };
}

/* The queries to try, best first: exact Eircode, full address, address without its first part (e.g. "Apt 7"). */
function queriesFor(address) {
  const { eircode, addressWithout } = extractEircode(address);
  const qs = [];
  if (eircode) qs.push({ kind: 'eircode', eircode, params: { postalcode: eircode.replace(' ', '') } });
  if (addressWithout) qs.push({ kind: 'address', params: { q: addressWithout } });
  const parts = addressWithout.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length > 2) qs.push({ kind: 'address_partial', params: { q: parts.slice(1).join(', ') } });
  return { eircode, queries: qs };
}

function createNominatim({ url = 'https://nominatim.openstreetmap.org', userAgent, fetchImpl, minGapMs = 1100 } = {}) {
  const wait = spacer(minGapMs);
  return {
    name: 'nominatim',
    /* Returns { lat, lon, confidence: high|medium|low, matched, source, query, eircode } or null when nothing usable matched. */
    async geocode(address) {
      const { eircode, queries } = queriesFor(address);
      let best = null;
      for (const q of queries) {
        await wait();
        const params = new URLSearchParams({ format: 'jsonv2', countrycodes: 'ie', addressdetails: '1', limit: '1', ...q.params });
        const results = await request('Nominatim', `${url.replace(/\/$/, '')}/search?${params}`, { userAgent, fetchImpl });
        const loc = toLocation(Array.isArray(results) ? results[0] : null, q);
        if (loc && (!best || ORDER[loc.confidence] > ORDER[best.confidence])) best = loc;
        if (best && best.confidence !== 'low') break;
      }
      return best ? { ...best, eircode } : null;
    }
  };
}

module.exports = { createNominatim, confidenceFor, toLocation, queriesFor };
