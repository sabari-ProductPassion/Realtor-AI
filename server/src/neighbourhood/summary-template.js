'use strict';
/* Phase 1 summary: plain sentences built from the data, no AI. Factual and neutral by construction. */
const { CATEGORIES } = require('./categories');
const { formatDistance } = require('./geo');

const ORDER = ['primary_school', 'secondary_school', 'other_school', 'grocery'];
const ALWAYS_MENTION = new Set(['primary_school', 'secondary_school', 'grocery']); // say "none found" for these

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
  for (const key of ORDER) {
    const c = data.categories[key];
    if (!c) continue;
    const label = CATEGORIES[key].label;
    if (!c.places.length) {
      if (ALWAYS_MENTION.has(key)) lines.push(`No ${label.toLowerCase()} were found within ${km} km in OpenStreetMap.`);
      continue;
    }
    lines.push(`${label}: ${c.places.slice(0, 3).map(placeText).join(', ')}.`);
  }
  const any = Object.values(data.categories).some(c => c.places.length);
  const walking = Object.values(data.categories).some(c => c.places.some(p => p.distance_type === 'walking'));
  lines.push(!any ? 'Source: OpenStreetMap.' : walking
    ? `Distances are walking distances along paths and roads. Places are within ${km} km in a straight line. Source: OpenStreetMap.`
    : `Distances are straight-line ("as the crow flies"). Places are within ${km} km. Source: OpenStreetMap.`);
  return lines.join('\n');
}

function shortMatch(s) { return String(s || '').split(',').slice(0, 3).map(x => x.trim()).join(', '); }

module.exports = { templateSummary, placeText };
