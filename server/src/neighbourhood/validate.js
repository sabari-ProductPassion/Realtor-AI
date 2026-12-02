'use strict';
/* Summary checks. Phase 1 runs them on the template text as a guard; Phase 3 will run them on Claude's
   output and regenerate or fall back to the template when they fail.
   - tone: no subjective or loaded wording
   - places: every {{p:<id>}} token must exist in the data, and no place from the wider search that
     isn't in the saved data may be named in the text */
const { normaliseName } = require('./geo');

const BANNED = ['safe', 'safety', 'unsafe', 'crime', 'dangerous', 'rough', 'family friendly', 'family-friendly', 'kid friendly',
  'best', 'worst', 'excellent', 'outstanding', 'top rated', 'top-rated', 'highly rated', 'well regarded', 'reputable',
  'sought after', 'sought-after', 'vibrant', 'perfect', 'ideal', 'prestigious', 'exclusive', 'desirable', 'popular',
  'quiet', 'peaceful', 'lovely', 'nice', 'great', 'amazing', 'stunning', 'charming', 'bustling', 'thriving', 'upmarket', 'leafy'];

function bannedWords(text) {
  const t = ` ${String(text).toLowerCase().replace(/[^a-z\- ]+/g, ' ').replace(/\s+/g, ' ')} `;
  return BANNED.filter(w => t.includes(` ${w} `));
}

const TOKEN = /\{\{p:([^}]+)\}\}/g;
function listedPlaces(data) { return Object.values(data.categories || {}).flatMap(c => c.places || []); }

/* Returns { ok, errors: [...] }. `otherNames`: names found in the wider search but not kept (e.g. 6th-nearest). */
function validateSummary(text, data, { otherNames = [] } = {}) {
  const errors = [];
  const ids = new Set(listedPlaces(data).map(p => p.id));
  for (const m of String(text).matchAll(TOKEN)) if (!ids.has(m[1])) errors.push(`unknown place id ${m[1]}`);
  const bad = bannedWords(String(text).replace(TOKEN, ' '));
  if (bad.length) errors.push(`subjective wording: ${bad.join(', ')}`);
  const plain = ` ${normaliseName(String(text).replace(TOKEN, ' '))} `;
  const listed = new Set(listedPlaces(data).map(p => normaliseName(p.name)));
  for (const n of new Set(otherNames.map(normaliseName))) {
    if (n && !listed.has(n) && plain.includes(` ${n} `)) errors.push(`mentions a place not in the data: ${n}`);
  }
  return { ok: errors.length === 0, errors };
}

/* Replaces {{p:id}} tokens with the place's name (used for AI output in Phase 3). */
function renderTokens(text, data) {
  const byId = new Map(listedPlaces(data).map(p => [p.id, p]));
  return String(text).replace(TOKEN, (_, id) => (byId.get(id) || {}).name || '');
}

module.exports = { validateSummary, bannedWords, renderTokens, BANNED };
