'use strict';
/* Guardrails: hard blocks checked at approval and again just before each platform publishes.
   1. Facts come from the listing row only. Slides are drawn from it (render-core's slideData), and any price, beds,
      baths, floor area or BER a caption mentions must match the row.
   2. BER: the rating must be set (Irish law requires it in property advertising). It is drawn on every cover by
      the renderer, with the motif untouched. The app's badge is a stand-in for SEAI's official motif, so live
      publishing stays blocked until the official artwork is installed (BER_ASSETS_OFFICIAL=1). Dry-run is allowed.
   3. AI images: every slide that shows an AI-flagged image carries the visible label (drawn by the renderer), and
      every caption carries AI_NOTE.
   4. Approval: the group must be approved, and the listing (facts, photos, profile, design) must not have
      changed since; previews must be current, within the format's slide count and exact pixel size.
   Each check returns plain-English reasons; any reason blocks. */
const FORMATS = require('../../../listing-studio/formats.js');
const { BER } = require('../listings');
const { captionProblems } = require('./captions');

const AI_NOTE = 'Includes AI-generated imagery.';
const NAMES = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok' };

const toNum = s => Number(String(s).replace(/[,\s]/g, ''));
const same = (a, b) => a != null && Math.abs(Number(a) - Number(b)) < 1e-9;
const fmtNum = v => String(Number(v));

/* Numbers in the caption that state a listing fact must equal the row. Returns reasons. */
function captionFactProblems(platform, caption, listing) {
  const t = String(caption || ''), out = [], who = `${NAMES[platform]} caption`;
  for (const m of t.matchAll(/€\s?(\d[\d,]*(?:\.\d+)?)\s*(k|m(?![²2]))?/gi)) {
    const v = toNum(m[1]) * (m[2] ? (m[2].toLowerCase() === 'k' ? 1e3 : 1e6) : 1);
    if (!same(listing.price, v)) out.push(`${who} says ${m[0].trim()}, but the listing price is ${listing.price == null ? 'not set' : '€' + listing.price.toLocaleString('en-IE')}.`);
  }
  const counted = (re, field, label) => {
    for (const m of t.matchAll(re)) if (!same(listing[field], toNum(m[1]))) out.push(`${who} says ${m[0].trim()}, but the listing has ${listing[field] == null ? 'no' : fmtNum(listing[field])} ${label}.`);
  };
  counted(/\b(\d+(?:\.\d+)?)[\s-]*(?:bed(?:room)?s?)\b/gi, 'bedrooms', 'bedrooms');
  counted(/\b(\d+(?:\.\d+)?)[\s-]*(?:bath(?:room)?s?)\b/gi, 'bathrooms', 'bathrooms');
  counted(/\b(\d[\d,]*(?:\.\d+)?)\s*(?:m²|m2\b|sq\.?\s?m\b|sqm\b|square met)/gi, 'area_sqm', 'm² of floor area');
  for (const m of t.matchAll(/\bBER\b\s*(?:rating\s*)?(?:of\s*|:\s*|-\s*)?(A[1-3]|B[1-3]|C[1-3]|D[12]|E[12]|F|G|exempt)\b/gi)) {
    const v = m[1].toLowerCase() === 'exempt' ? 'Exempt' : m[1].toUpperCase();
    if (v !== listing.ber) out.push(`${who} says BER ${v}, but the listing's BER is ${listing.ber || 'not set'}.`);
  }
  return out;
}

/* Which photo each slide shows as its main image (cover: the first; photo slide k: photo k). */
const slidePhoto = s => (s.kind === 'cover' ? 0 : s.kind === 'photo' ? s.index : null);

function createGuardrails({ berOfficial = false } = {}) {
  /* inputs: media.inputsFor(...) for the group's listing. job.media: the rendered set (manifest without facts). */
  function jobProblems(job, inputs, { live = false } = {}) {
    const out = [], name = NAMES[job.platform], fmt = FORMATS[job.platform];
    if (live && !berOfficial) out.push('Live publishing is blocked: the official SEAI BER motif is not installed yet (the app draws a stand-in badge).');
    for (const p of captionProblems(job.platform, job.caption)) out.push(`${name}: ${p}`);
    out.push(...captionFactProblems(job.platform, job.caption, inputs.listing));
    const ai = inputs.photos.map(p => !!p.ai_generated);
    if (ai.some(Boolean) && !String(job.caption || '').includes(AI_NOTE)) out.push(`${name} caption must say "${AI_NOTE}" because the post uses AI-generated images.`);
    const m = job.media;
    if (!m || !Array.isArray(m.slides) || !m.slides.length) { out.push(`${name}: the images have not been rendered yet. Show the previews first.`); return out; }
    if (m.input_hash !== inputs.inputHash) out.push(`${name}: the previews are out of date. Refresh them and approve again.`);
    if (m.slides.length < fmt.minSlides || m.slides.length > fmt.maxSlides) out.push(`${name} needs ${fmt.minSlides}–${fmt.maxSlides} slides; this post has ${m.slides.length}.`);
    if (m.slides.some(s => s.width !== fmt.w || s.height !== fmt.h)) out.push(`${name} images must be exactly ${fmt.w}×${fmt.h}.`);
    if (m.slides.some(s => s.mime && s.mime !== fmt.mime)) out.push(`${name} images must be ${fmt.mime}.`);
    if (!m.slides.some(s => s.kind === 'cover')) out.push(`${name}: the cover slide (with the BER badge) is missing.`);
    for (const s of m.slides) {
      const k = slidePhoto(s);
      if (k != null && ai[k] && !s.ai_label) out.push(`${name} slide ${s.index + 1} shows an AI-generated image without its label.`);
    }
    return out;
  }

  function listingProblems(inputs) {
    if (!inputs) return ['The listing no longer exists.'];
    const l = inputs.listing, out = [];
    if (!BER.includes(l.ber)) out.push('BER rating is missing. Property ads must show it: add it to the listing.');
    if (!String(l.address || '').trim()) out.push('The listing has no address.');
    if (!inputs.photos.length) out.push('The listing has no photos.');
    return out;
  }

  /* At approval: every platform in the group. */
  function checkGroup({ jobs, inputs, live = false }) {
    const reasons = listingProblems(inputs);
    if (inputs) for (const j of jobs) reasons.push(...jobProblems(j, inputs, { live }));
    return { ok: !reasons.length, reasons: [...new Set(reasons)] };
  }

  /* Just before publishing one job. */
  function checkJob({ job, group, inputs, live = false }) {
    const reasons = listingProblems(inputs);
    if (group.state !== 'approved') reasons.push('The post group is not approved.');
    if (inputs && group.snapshot_hash !== inputs.snapshotHash) reasons.push('The listing changed after approval (facts, photos, profile or design). Review the previews and approve again.');
    if (inputs) reasons.push(...jobProblems(job, inputs, { live }));
    return { ok: !reasons.length, reasons: [...new Set(reasons)] };
  }

  return { checkGroup, checkJob, berOfficial };
}

module.exports = { createGuardrails, captionFactProblems, AI_NOTE };
