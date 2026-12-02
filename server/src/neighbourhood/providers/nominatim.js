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

/* Splits an address into tidy parts: Eircode removed, "Co." → "County", apartment/unit lines and "Ireland" dropped. */
const UNIT = /^(apt|apartment|flat|unit|suite|no\.?|number|block|floor)\b/i;
function addressParts(address) {
  const { eircode, addressWithout } = extractEircode(address);
  const parts = addressWithout.split(/[,\n]+/).map(p => p.trim().replace(/\s+/g, ' ')
    .replace(/^co\.?\s+/i, 'County ').replace(/^(\d+[a-z]?)\s*,?$/i, '$1'))
    .filter(p => p && !UNIT.test(p) && !/^(ireland|eire|éire|republic of ireland)$/i.test(p));
  // A house number on its own line belongs to the street after it ("12" + "Main Street" → "12 Main Street").
  for (let i = 0; i < parts.length - 1; i++) if (/^\d+[a-z]?$/i.test(parts[i])) { parts.splice(i, 2, `${parts[i]} ${parts[i + 1]}`); }
  return { eircode, parts };
}

/* The searches to try, most precise first. Nominatim's free-text search needs every word to match, so
   lines OpenStreetMap doesn't know (a townland, a building name) make it return nothing; dropping lines from
   the front gradually trades precision for a match (street → area → town). County-only matches are rejected later. */
function queriesFor(address) {
  const { eircode, parts } = addressParts(address);
  const qs = [], seen = new Set();
  const add = (kind, q) => { const k = q.toLowerCase(); if (q && !seen.has(k)) { seen.add(k); qs.push({ kind, params: { q } }); } };
  if (eircode) qs.push({ kind: 'eircode', eircode, params: { postalcode: eircode.replace(' ', '') } });
  if (parts.length) add('address', parts.join(', '));
  // Same address without the house number ("14 Maple Avenue" → "Maple Avenue"; a line that is only a number is dropped).
  const noNumber = parts.map(p => p.replace(/^\d+[a-z]?\s+(?=\D)/i, '')).filter(p => !/^\d+[a-z]?$/i.test(p));
  if (noNumber.length) add('street', noNumber.join(', '));
  for (let i = 1; i < noNumber.length; i++) add('area', noNumber.slice(i).join(', '));
  return { eircode, queries: qs.slice(0, 8) };
}

function createNominatim({ url = 'https://nominatim.openstreetmap.org', userAgent, fetchImpl, minGapMs = 1100 } = {}) {
  const wait = spacer(minGapMs);
  return {
    name: 'nominatim',
    /* Returns { lat, lon, confidence: high|medium|low, matched, source, query, eircode } or null when nothing usable
       matched. `onAttempt({ kind, text, result, location })` is called after each search (diagnostics, error messages). */
    async geocode(address, { onAttempt } = {}) {
      const { eircode, queries } = queriesFor(address);
      let best = null;
      for (const q of queries) {
        await wait();
        const params = new URLSearchParams({ format: 'jsonv2', countrycodes: 'ie', addressdetails: '1', limit: '1', ...q.params });
        const results = await request('Nominatim', `${url.replace(/\/$/, '')}/search?${params}`, { userAgent, fetchImpl });
        const first = Array.isArray(results) ? results[0] : null;
        const loc = toLocation(first, q);
        if (onAttempt) onAttempt({ kind: q.kind, text: q.params.q || q.params.postalcode, result: first || null, location: loc });
        if (loc && (!best || ORDER[loc.confidence] > ORDER[best.confidence])) best = loc;
        if (best && best.confidence !== 'low') break;
      }
      return best ? { ...best, eircode } : null;
    }
  };
}

module.exports = { createNominatim, confidenceFor, toLocation, queriesFor, addressParts };
