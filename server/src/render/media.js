'use strict';
/* Builds the rendered image set for one listing × platform: gathers the listing row, photos, agent profile and
   neighbourhood data, maps them to slide data with render-core's slideData (facts come only from the row),
   renders, and stores the files. One set per listing × platform × input; an unchanged input reuses its files.

   The set id is a salted hash of every input that affects the pixels, so URLs are unguessable and a change
   (new price, new photo, new template, new drawing code) always produces new URLs. */
const crypto = require('node:crypto');
const { slideData } = require('../../../listing-studio/render-core.js');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function createMediaService({ db, renderer, storage }) {
  const salt = () => db.getSetting('media_salt') || db.setSetting('media_salt', crypto.randomBytes(32).toString('hex'));

  /* The exact facts and images a set is made from. Also used as the approval snapshot. */
  function inputsFor(userId, listingId, { template = 0 } = {}) {
    const listing = db.getListing(listingId, userId);
    if (!listing) return null;
    const user = db.getUserById(userId) || {};
    const d = slideData(listing, user, db.nbGetData(listingId, userId));
    const photos = listing.images.map(iid => db.getImage(iid, listingId, userId)).filter(Boolean)
      .map(i => ({ buffer: Buffer.from(i.data), mime: i.mime, ai_generated: !!i.ai_generated }));
    const avatar = db.getAvatar(userId);
    const agentPhoto = avatar ? { buffer: Buffer.from(avatar.data), mime: avatar.mime } : null;
    const fingerprint = {
      d, template, photos: photos.map(p => sha(p.buffer)), ai_photos: photos.map(p => p.ai_generated), agentPhoto: agentPhoto ? sha(agentPhoto.buffer) : null,
      renderer: renderer.version()
    };
    const { renderer: _r, ...content } = fingerprint;
    // inputHash: exactly what was rendered (matches a set's manifest). snapshotHash: what the agent approved,
    // independent of the drawing code's version, so a server update doesn't revoke approvals.
    return { listing, d, photos, agentPhoto, template, fingerprint, inputHash: sha(JSON.stringify(fingerprint)), snapshotHash: sha(JSON.stringify(content)) };
  }

  async function prepare(userId, listingId, platform, opts = {}) {
    const input = inputsFor(userId, listingId, opts);
    if (!input) throw Object.assign(new Error('Listing not found.'), { status: 404 });
    const setId = sha(JSON.stringify([salt(), listingId, platform, input.fingerprint])).slice(0, 40);
    const manifestKey = `${setId}/manifest.json`;
    if (storage.exists(manifestKey)) return { ...JSON.parse(storage.read(manifestKey)), reused: true };
    const out = await renderer.render({ d: input.d, photos: input.photos, agentPhoto: input.agentPhoto, template: input.template, formats: [platform] });
    const slides = [];
    for (const s of out[platform]) {
      const key = `${setId}/${String(s.index + 1).padStart(2, '0')}.jpg`;
      const url = await storage.put(key, s.buffer);
      slides.push({ index: s.index, kind: s.kind, ai_label: !!s.ai_label, width: s.width, height: s.height, mime: s.mime, bytes: s.buffer.length, sha256: s.sha256, key, url });
    }
    const manifest = { set_id: setId, platform, listing_id: listingId, template: input.template, renderer: input.fingerprint.renderer,
      input_hash: sha(JSON.stringify(input.fingerprint)), facts: input.d, slides };
    await storage.put(manifestKey, Buffer.from(JSON.stringify(manifest, null, 2)));
    return { ...manifest, reused: false };
  }

  return { prepare, inputsFor };
}

module.exports = { createMediaService };
