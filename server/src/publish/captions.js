'use strict';
/* Per-platform captions, built only from the listing's own facts (no AI), plus each platform's limits.
   Limits are from general knowledge and still need checking against current platform docs. */
const LIMITS = {
  instagram: { maxChars: 2200, maxHashtags: 30, maxMentions: 20 },
  facebook: { maxChars: 63206, maxHashtags: null, maxMentions: null },
  tiktok: { maxChars: 4000, maxHashtags: null, maxMentions: null, maxTitle: 90 } // photo posts: title ≤ 90, description ≤ 4,000
};
const PLATFORMS = Object.keys(LIMITS);

const hashtagsIn = t => (String(t).match(/(^|\s)#[\p{L}\p{N}_]+/gu) || []).length;
const mentionsIn = t => (String(t).match(/(^|\s)@[\w.]+/g) || []).length;
const townTag = address => {
  const parts = String(address || '').split(',').map(s => s.trim()).filter(Boolean);
  const town = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  const tag = (town || '').replace(/^co\.?\s+/i, '').replace(/[^\p{L}\p{N}]+/gu, '');
  return tag && !/^\d/.test(tag) ? '#' + tag.toLowerCase() : '';
};

/* d = slide data from render-core's slideData (facts from the listing row). */
function defaultCaption(platform, d) {
  const facts = [d.beds && `${d.beds} bed`, d.baths && `${d.baths} bath`, d.area].filter(Boolean).join(' · ');
  const head = `${d.status || 'Just Listed'}: ${d.address || ''}`.trim();
  const priceLine = [d.price, facts].filter(Boolean).join(' · ');
  const ber = d.ber ? `BER ${d.ber}` : '';
  const contact = [d.agent, d.phone].filter(Boolean).join(', ') + (d.brand ? ` at ${d.brand}` : '');
  const features = (d.features || []).slice(0, 5).join(' · ');
  const tags = ['#realestate', '#ireland', '#propertyforsale', townTag(d.address)].filter(Boolean);
  if (platform === 'facebook') {
    return [head, priceLine, ber, features && `Features: ${features}`, '', contact && `To arrange a viewing, contact ${contact}.`].filter(x => x !== null && x !== undefined && x !== false).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  if (platform === 'tiktok') {
    return [head, [priceLine, ber].filter(Boolean).join(' · '), contact && `Viewings: ${contact}`, '', [...tags, '#housetour'].join(' ')].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  return [head, [priceLine, ber].filter(Boolean).join(' · '), features && `✓ ${features}`, '', contact && `Book a viewing: ${contact}`, '', tags.join(' ')].join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* Returns an array of problems (empty when the caption is within the platform's limits). */
function captionProblems(platform, text) {
  const l = LIMITS[platform], t = String(text || ''), out = [];
  if (!t.trim()) out.push('Caption is empty.');
  if ([...t].length > l.maxChars) out.push(`Caption is ${[...t].length} characters; ${platform} allows ${l.maxChars}.`);
  if (l.maxHashtags != null && hashtagsIn(t) > l.maxHashtags) out.push(`${hashtagsIn(t)} hashtags; ${platform} allows ${l.maxHashtags}.`);
  if (l.maxMentions != null && mentionsIn(t) > l.maxMentions) out.push(`${mentionsIn(t)} mentions; ${platform} allows ${l.maxMentions}.`);
  return out;
}
/* TikTok photo posts take a short title as well as the description: the first line, trimmed to the limit. */
const tiktokTitle = t => { const first = String(t || '').split('\n')[0].trim(); return [...first].length <= LIMITS.tiktok.maxTitle ? first : [...first].slice(0, LIMITS.tiktok.maxTitle - 1).join('') + '…'; };

module.exports = { LIMITS, PLATFORMS, defaultCaption, captionProblems, tiktokTitle, hashtagsIn };
