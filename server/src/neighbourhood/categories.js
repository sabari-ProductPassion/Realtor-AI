'use strict';
/* Category definitions and OSM tag classification. Phase 1: schools + grocery. */

const CATEGORIES = {
  primary_school: { label: 'Primary schools', singular: 'primary school' },
  secondary_school: { label: 'Secondary schools', singular: 'secondary school' },
  other_school: { label: 'Other schools (level not recorded)', singular: 'school' },
  grocery: { label: 'Grocery stores', singular: 'grocery store' }
};
const PHASE1 = Object.keys(CATEGORIES);

const CHAINS = ['Tesco', 'Lidl', 'Aldi', 'SuperValu', 'Centra', 'Dunnes Stores', 'Spar', 'Londis', 'Mace', 'Applegreen', 'Costcutter', 'Gala', 'Daybreak', 'Eurospar', 'Marks & Spencer'];
const CHAIN_ALIASES = { dunnes: 'Dunnes Stores', 'm&s': 'Marks & Spencer', 'marks and spencer': 'Marks & Spencer', 'super valu': 'SuperValu', eurospar: 'Eurospar' };

/* Best-effort brand for a grocery place from OSM brand/name tags. */
function groceryBrand(tags = {}) {
  const hay = `${tags.brand || ''} ${tags.name || ''}`.toLowerCase();
  for (const [alias, chain] of Object.entries(CHAIN_ALIASES)) if (hay.includes(alias)) return chain;
  const hit = CHAINS.slice().sort((a, b) => b.length - a.length).find(c => hay.includes(c.toLowerCase()));
  return hit || null;
}

/* Best-effort school level from OSM tags, then the name. Secondary patterns are checked first
   because many secondary names also contain "Scoil" or "Educate Together". */
const SECONDARY_NAME = /\b(secondary|post[- ]primary|community school|community college|comprehensive|vocational|colaiste|coláiste|gaelcholaiste|gaelcholáiste|pobalscoil|meanscoil|meánscoil|high school|grammar school)\b/i;
const PRIMARY_NAME = /\b(national school|primary|junior school|infant|infants|gaelscoil|scoil|n\.?\s?s\.?)(\b|$)/i;
function schoolLevel(tags = {}) {
  const isced = String(tags['isced:level'] || tags['school:level'] || '').toLowerCase();
  if (/(^|[;,\s])1([;,\s]|$)/.test(isced) && !/[23]/.test(isced)) return 'primary_school';
  if (/[23]/.test(isced) && !/(^|[;,\s])[01]([;,\s]|$)/.test(isced)) return 'secondary_school';
  const t = String(tags.school || tags['school:type'] || '').toLowerCase();
  if (/primary|elementary|junior/.test(t)) return 'primary_school';
  if (/secondary|post_primary|post-primary|high/.test(t)) return 'secondary_school';
  const name = `${tags.name || ''} ${tags['name:en'] || ''} ${tags['name:ga'] || ''}`;
  if (SECONDARY_NAME.test(name)) return 'secondary_school';
  if (PRIMARY_NAME.test(name)) return 'primary_school';
  return 'other_school';
}

/* Which Phase 1 category an OSM element belongs to, or null. */
function categorise(tags = {}) {
  if (tags.amenity === 'school') return schoolLevel(tags);
  if (tags.shop === 'supermarket' || tags.shop === 'convenience' || tags.shop === 'grocery') return 'grocery';
  return null;
}

module.exports = { CATEGORIES, PHASE1, CHAINS, groceryBrand, schoolLevel, categorise };
