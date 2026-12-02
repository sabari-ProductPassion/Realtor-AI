'use strict';
/* Validation for scheduled posts (created from Listing Studio, shown in the Calendar). */
const { decodeImage } = require('./listings');

const IMAGE_BYTES = 400 * 1024;
const STATUSES = ['scheduled', 'posted'];
const MIN_TIME = Date.UTC(2000, 0, 1), MAX_TIME = Date.UTC(2100, 0, 1);

function str(v, max, label, { multiline = false } = {}) {
  if (v === null || v === undefined) return { value: '' };
  if (typeof v !== 'string') return { error: `${label} must be text.` };
  v = multiline ? v.replace(/\r\n?/g, '\n').trim() : v.trim();
  if (v.length > max) return { error: `${label} must be ${max} characters or fewer.` };
  if ((multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(v)) return { error: `${label} contains characters that aren't allowed.` };
  return { value: v };
}

const RULES = {
  scheduled_at(v) {
    const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(t) || t < MIN_TIME || t > MAX_TIME) return { error: 'Choose a valid date and time.' };
    return { value: Math.round(t) };
  },
  caption: v => str(v, 2200, 'Caption', { multiline: true }), // Instagram's caption limit
  handle(v) {
    const r = str(v, 31, 'Instagram account'); if (r.error) return r;
    if (r.value && !/^@?[A-Za-z0-9._]{1,30}$/.test(r.value)) return { error: 'Instagram account can only use letters, numbers, . and _' };
    return { value: r.value && !r.value.startsWith('@') ? '@' + r.value : r.value };
  },
  status: v => STATUSES.includes(v) ? { value: v } : { error: 'Status must be scheduled or posted.' },
  property_id: v => str(v, 30, 'Property ID'),
  address: v => str(v, 300, 'Address'),
  listing_id(v) {
    if (v === null || v === undefined || v === '') return { value: null };
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? { value: n } : { error: 'Listing ID is not valid.' };
  },
  ...Object.fromEntries(['views', 'likes', 'comments', 'saves', 'shares'].map(k => [k, v => {
    if (v === null || v === '') return { value: null };
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 1e9 ? { value: n } : { error: `${k[0].toUpperCase() + k.slice(1)} must be a whole number of 0 or more.` };
  }])),
  image(v) {
    if (v === null || v === undefined || v === '') return { value: null };
    const img = decodeImage(v, IMAGE_BYTES);
    if (img.error) return img;
    if (img.mime !== 'image/jpeg') return { error: 'Post picture must be a JPEG.' };
    return { value: img.data };
  }
};

/* creating: scheduled_at is required; listing_id and image only apply on create. */
function validatePost(body, { creating = false } = {}) {
  const value = {}, errors = {};
  const STATS = ['views', 'likes', 'comments', 'saves', 'shares'];
  const keys = creating ? Object.keys(RULES).filter(k => !STATS.includes(k))
    : ['scheduled_at', 'caption', 'handle', 'status', 'address', 'property_id', ...STATS];
  for (const k of keys) {
    if (!(k in body)) continue;
    const r = RULES[k](body[k]);
    if (r.error) errors[k] = r.error; else value[k] = r.value;
  }
  if (creating && value.scheduled_at === undefined && !errors.scheduled_at) errors.scheduled_at = 'Choose a date and time.';
  return { value, errors };
}

module.exports = { validatePost };
