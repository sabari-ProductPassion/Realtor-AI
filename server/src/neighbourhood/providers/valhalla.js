'use strict';
/* Walking distances from one origin to many places, using Valhalla's matrix API
   (https://valhalla.github.io/valhalla/api/matrix/api-reference/) with pedestrian costing.
   Default server: the FOSSGIS public instance (fair use, no key). */
const { request } = require('./http');

/* Valhalla response → [{ distance_m, time_s } | null] in target order. Accepts both the verbose
   (array of rows of objects) and the concise (distances/durations arrays) shapes. */
function parseMatrix(json, count) {
  const out = new Array(count).fill(null);
  const m = json && json.sources_to_targets;
  if (Array.isArray(m) && Array.isArray(m[0])) {
    for (const cell of m[0]) {
      const i = cell && Number.isInteger(cell.to_index) ? cell.to_index : null;
      if (i === null || i >= count || cell.distance == null) continue;
      out[i] = { distance_m: Math.round(cell.distance * 1000), time_s: cell.time == null ? null : Math.round(cell.time) };
    }
  } else if (m && Array.isArray(m.distances)) {
    m.distances[0].forEach((d, i) => { if (d != null && i < count) out[i] = { distance_m: Math.round(d * 1000), time_s: m.durations && m.durations[0][i] != null ? Math.round(m.durations[0][i]) : null }; });
  }
  return out;
}

function createValhalla({ url = 'https://valhalla1.openstreetmap.de', userAgent, fetchImpl, chunk = 50 } = {}) {
  return {
    name: 'valhalla',
    async walking(origin, targets) {
      const all = [];
      for (let i = 0; i < targets.length; i += chunk) {
        const part = targets.slice(i, i + chunk);
        const json = await request('Valhalla', `${url.replace(/\/$/, '')}/sources_to_targets`, {
          method: 'POST', userAgent, fetchImpl, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sources: [{ lat: origin.lat, lon: origin.lon }], targets: part.map(t => ({ lat: t.lat, lon: t.lon })), costing: 'pedestrian', units: 'kilometers' })
        });
        all.push(...parseMatrix(json, part.length));
      }
      return all;
    }
  };
}

module.exports = { createValhalla, parseMatrix };
