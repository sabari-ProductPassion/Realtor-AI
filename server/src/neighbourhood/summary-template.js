'use strict';
/* Phase 1 summary: plain sentences built from the data, no AI. Factual and neutral by construction. */
const { CATEGORIES } = require('./categories');
const { formatDistance } = require('./geo');

const ALWAYS_MENTION = new Set(['primary_school', 'secondary_school', 'grocery']); // own "none found" sentence

function placeText(p) {
  const d = formatDistance(p.distance_m);
  const mins = p.walking_time_s ? `, about ${Math.max(1, Math.round(p.walking_time_s / 60))} min` : '';
  return `${p.name} (${d}${p.distance_type === 'walking' ? ' walk' : ''}${mins})`;
}

function templateSummary(data) {
  const lines = [];
  const km = (data.radius_m / 1000).toString();
  if (data.location.confidence === 'low') {
    lines.push(`Location is approximate: the address was matched to "${shortMatch(data.location.matched)}" rather than an exact building, so distances are approximate.`);
  }
  const none = [];
  for (const key of Object.keys(CATEGORIES)) {
    const c = data.categories[key];
    if (!c) continue;
    const label = CATEGORIES[key].label;
    if (!c.places.length) {
      if (ALWAYS_MENTION.has(key)) lines.push(`No ${label.toLowerCase()} were found within ${km} km.`);
      else if (key !== 'other_school') none.push(label.toLowerCase());
      continue;
    }
    if (CATEGORIES[key].unnamed && c.places.every(p => p.unnamed)) {
      // Generic, unnamed places (most playgrounds): a count and the nearest is more useful than a list of "Playground".
      const n = c.count_within_radius || c.places.length, d = formatDistance(c.places[0].distance_m);
      lines.push(`${label}: ${n} within ${km} km, the nearest ${d}${c.places[0].distance_type === 'walking' ? ' walk' : ''}.`);
      continue;
    }
    lines.push(`${label}: ${c.places.slice(0, 3).map(placeText).join(', ')}.`);
  }
  if (none.length) lines.push(`None found within ${km} km: ${none.join(', ')}.`);
  const any = Object.values(data.categories).some(c => c.places.length);
  const walking = Object.values(data.categories).some(c => c.places.some(p => p.distance_type === 'walking'));
  const sources = data.schools_source === 'department_of_education' ? 'OpenStreetMap; schools from the Department of Education.' : 'OpenStreetMap.';
  lines.push(!any ? `Source: ${sources}` : walking
    ? `Distances are walking distances along paths and roads, to the nearest edge for parks and playgrounds. Places are within ${km} km in a straight line. Source: ${sources}`
    : `Distances are straight-line ("as the crow flies"). Places are within ${km} km. Source: ${sources}`);
  return lines.join('\n');
}

function shortMatch(s) { return String(s || '').split(',').slice(0, 3).map(x => x.trim()).join(', '); }

module.exports = { templateSummary, placeText };
