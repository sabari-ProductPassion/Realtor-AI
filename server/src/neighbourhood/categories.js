'use strict';
/* Category definitions and OSM tag classification.
   `unnamed`: generic label used when OSM has no name (common for playgrounds and parks); other
   categories drop unnamed places. `area`: distance is measured to the nearest edge of the outline. */

const CATEGORIES = {
  primary_school: { label: 'Primary schools', group: 'Education' },
  secondary_school: { label: 'Secondary schools', group: 'Education' },
  other_school: { label: 'Other schools (level not recorded)', group: 'Education' },
  college: { label: 'Colleges and universities', group: 'Education' },
  grocery: { label: 'Grocery stores', group: 'Shops and food' },
  cafe: { label: 'Coffee shops', group: 'Shops and food' },
  restaurant: { label: 'Restaurants', group: 'Shops and food' },
  gym: { label: 'Gyms', group: 'Activity and community' },
  playground: { label: 'Playgrounds', group: 'Activity and community', unnamed: 'Unnamed playground', area: true },
  park: { label: 'Parks', group: 'Activity and community', unnamed: 'Unnamed park', area: true },
  community_centre: { label: 'Community centres', group: 'Activity and community' }
};
const ALL = Object.keys(CATEGORIES);
const PHASE1 = ALL; // kept for older imports; every category is now searched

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

/* Which category an OSM element belongs to, or null. Order matters: the first match wins. */
function categorise(tags = {}) {
  if (tags.amenity === 'school') return schoolLevel(tags);
  if (tags.amenity === 'university' || tags.amenity === 'college') return 'college';
  if (tags.shop === 'supermarket' || tags.shop === 'convenience' || tags.shop === 'grocery') return 'grocery';
  if (tags.amenity === 'cafe') return 'cafe';
  if (tags.amenity === 'restaurant' || tags.amenity === 'fast_food') return 'restaurant';
  if (tags.leisure === 'fitness_centre' || tags.amenity === 'gym') return 'gym';
  if (tags.leisure === 'playground') return 'playground';
  if (tags.leisure === 'park') return 'park';
  if (tags.amenity === 'community_centre') return 'community_centre';
  return null;
}

module.exports = { CATEGORIES, ALL, PHASE1, CHAINS, groceryBrand, schoolLevel, categorise };
