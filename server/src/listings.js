'use strict';
/* Validation for listing fields and uploaded images. */

const LIMITS = { maxImages: 20, imageBytes: 5 * 1024 * 1024, thumbBytes: 400 * 1024, avatarBytes: 400 * 1024 };

const CONTROL = /[\u0000-\u001f\u007f]/;
function text(v, max, label, { required = false } = {}) {
  if (v === null || v === undefined) v = '';
  if (typeof v !== 'string') return { error: `${label} must be text.` };
  v = v.trim();
  if (required && !v) return { error: `${label} can't be empty.` };
  if (v.length > max) return { error: `${label} must be ${max} characters or fewer.` };
  if (CONTROL.test(v)) return { error: `${label} contains characters that aren't allowed.` };
  return { value: v };
}
function num(v, label, { min = 0, max, step, integer = false }) {
  if (v === null || v === undefined || v === '') return { value: null };
  if (typeof v === 'string') v = Number(v.replace(/[,\s€£$]/g, ''));
  if (typeof v !== 'number' || !Number.isFinite(v)) return { error: `${label} must be a number.` };
  if (integer && !Number.isInteger(v)) return { error: `${label} must be a whole number.` };
  if (v < min || v > max) return { error: `${label} must be between ${min} and ${max.toLocaleString('en-IE')}.` };
  if (step && Math.abs(Math.round(v / step) * step - v) > 1e-9) return { error: `${label} must be in steps of ${step}.` };
  return { value: step ? Number((Math.round(v / step) * step).toFixed(2)) : v };
}
function features(v) {
  if (v === null || v === undefined) v = [];
  if (typeof v === 'string') v = v.split(/[,\n]/);
  if (!Array.isArray(v)) return { error: 'Key features must be a list.' };
  const out = [], seen = new Set();
  for (let f of v) {
    if (typeof f !== 'string') return { error: 'Each key feature must be text.' };
    f = f.trim().replace(/\s+/g, ' ');
    if (!f) continue;
    if (f.length > 60) return { error: 'Each key feature must be 60 characters or fewer.' };
    if (CONTROL.test(f)) return { error: 'Key features contain characters that aren\'t allowed.' };
    if (!seen.has(f.toLowerCase())) { seen.add(f.toLowerCase()); out.push(f); }
  }
  if (out.length > 30) return { error: 'Add 30 key features or fewer.' };
  return { value: out };
}
function phone(v) {
  const r = text(v, 40, 'Seller phone');
  if (r.error) return r;
  if (r.value && !/^[0-9+()\-.\s]+$/.test(r.value)) return { error: 'Seller phone can only contain digits, spaces and + ( ) - .' };
  return r;
}

const STATUSES = ['Just Listed', 'Price Reduced', 'Sale Agreed', 'Sold'];
function status(v) {
  const hit = typeof v === 'string' && STATUSES.find(x => x.toLowerCase() === v.trim().toLowerCase());
  return hit ? { value: hit } : { error: 'Status must be Just Listed, Price Reduced, Sale Agreed or Sold.' };
}
const BER = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3', 'D1', 'D2', 'E1', 'E2', 'F', 'G', 'Exempt'];
function ber(v) {
  if (v === null || v === undefined || v === '') return { value: '' };
  if (typeof v !== 'string') return { error: 'BER rating must be text.' };
  const t = v.trim().toUpperCase().replace(/^BER\s*/, '');
  const hit = BER.find(b => b.toUpperCase() === t);
  return hit ? { value: hit } : { error: 'BER rating must be one of A1–A3, B1–B3, C1–C3, D1–D2, E1–E2, F, G or Exempt.' };
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function email(v, label) {
  const r = text(v, 254, label); if (r.error) return r;
  if (r.value && !EMAIL_RE.test(r.value)) return { error: `${label} must be a valid email address.` };
  return { value: r.value.toLowerCase() };
}
/* Like text() but keeps line breaks. */
function longText(v, max, label) {
  if (v === null || v === undefined) v = '';
  if (typeof v !== 'string') return { error: `${label} must be text.` };
  v = v.replace(/\r\n?/g, '\n').trim();
  if (v.length > max) return { error: `${label} must be ${max} characters or fewer.` };
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v)) return { error: `${label} contains characters that aren't allowed.` };
  return { value: v };
}

const RULES = {
  property_id: v => text(v, 30, 'Property ID', { required: true }),
  address: v => text(v, 300, 'Address'),
  bedrooms: v => num(v, 'Bedrooms', { max: 100, integer: true }),
  bathrooms: v => num(v, 'Bathrooms', { max: 100, step: 0.5 }),
  area_sqm: v => num(v, 'Area', { max: 100000, step: 0.1 }),
  price: v => num(v, 'List price', { max: 10000000000, integer: true }),
  features,
  seller_name: v => text(v, 120, 'Seller name'),
  seller_phone: phone,
  ber,
  seller_email: v => email(v, 'Seller email'),
  description: v => longText(v, 5000, 'Description'),
  status
};

/* Validates only the keys present in `body`. Unknown keys are ignored. */
function validateListing(body, { creating = false } = {}) {
  const value = {}, errors = {};
  for (const k of Object.keys(RULES)) {
    if (!(k in body)) continue;
    if (creating && k === 'property_id' && (body[k] === '' || body[k] == null)) continue; // auto-assigned
    const r = RULES[k](body[k]);
    if (r.error) errors[k] = r.error; else value[k] = r.value;
  }
  return { value, errors };
}

/* Accepts a data: URL for a JPEG, PNG or WebP image and checks the file's real signature. */
function decodeImage(dataUrl, maxBytes) {
  if (typeof dataUrl !== 'string') return { error: 'Image is missing.' };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) return { error: 'Images must be JPEG, PNG or WebP.' };
  if (m[2].length * 0.75 > maxBytes + 3) return { error: `Image is too large (max ${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB).`, status: 413 };
  const buf = Buffer.from(m[2], 'base64');
  const sig = {
    'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/png': b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image/webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'
  };
  if (buf.length < 12 || !sig[m[1]](buf)) return { error: 'That file is not a valid image.' };
  return { mime: m[1], data: buf };
}

/* Agent profile: name, phone and company (shown on the carousel's contact slide). */
function validateProfile(body) {
  const value = {}, errors = {};
  const rules = { name: v => text(v, 100, 'Name', { required: true }), phone: v => { const r = phone(v); return r.error ? { error: r.error.replace('Seller phone', 'Phone') } : r; }, company: v => text(v, 120, 'Company') };
  for (const k of Object.keys(rules)) {
    if (!(k in body)) continue;
    const r = rules[k](body[k]);
    if (r.error) errors[k] = r.error; else value[k] = r.value;
  }
  return { value, errors };
}

module.exports = { validateListing, validateProfile, decodeImage, LIMITS, BER, STATUSES, text, longText, email, phone };
