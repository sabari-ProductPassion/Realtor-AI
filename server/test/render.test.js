'use strict';
/* Server renderer (headless Chromium + the studio's drawing code): exact output sizes, determinism,
   storage under /media, reuse of unchanged sets. Skipped, with a note, when Chromium isn't installed. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { createRenderer, jpegSize } = require('../src/render/renderer');
const { createApp } = require('../src/app');
const FORMATS = require('../../listing-studio/formats.js');
const { slideData } = require('../../listing-studio/render-core.js');

/* A real (decodable) PNG: a vertical gradient, so photos look like photos to the browser. */
function png(w, h, [r1, g1, b1], [r2, g2, b2]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const t = y / (h - 1), o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { raw[o + 1 + x * 3] = r1 + (r2 - r1) * t; raw[o + 2 + x * 3] = g1 + (g2 - g1) * t; raw[o + 3 + x * 3] = b1 + (b2 - b1) * t; }
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PHOTOS = [png(320, 240, [246, 177, 132], [124, 154, 99]), png(320, 240, [127, 184, 230], [111, 174, 106]), png(320, 240, [232, 226, 216], [184, 148, 106])];
const listing = { address: '14 Maple Avenue, Stillorgan, Co. Dublin', price: 575000, bedrooms: 4, bathrooms: 3, area_sqm: 152, ber: 'B2', images: [] };
const agent = { name: 'Aoife Brennan', phone: '+353 87 555 0142', company: 'Harbour & Hill Estates' };
const input = (over = {}) => ({ d: { ...slideData(listing, agent, null), ...over }, photos: PHOTOS.map(buffer => ({ buffer, mime: 'image/png' })), agentPhoto: null, template: 0, formats: ['instagram', 'facebook', 'tiktok'] });

let renderer, skip = false;
before(async () => {
  renderer = createRenderer();
  try { await renderer.render({ ...input(), formats: ['facebook'] }); }
  catch (e) { skip = `Chromium not available (${e.message.split('.')[0]}); run \`npx playwright-core install chromium\``; }
});
after(() => renderer.close());

test('renders every format at its exact pixel size, as JPEG, with the right slides', async t => {
  if (skip) return t.skip(skip);
  const out = await renderer.render(input());
  for (const [id, fmt] of Object.entries(FORMATS)) {
    const slides = out[id];
    assert.deepEqual(slides.map(s => s.kind), ['cover', 'photo', 'photo', 'contact'], id);
    for (const s of slides) {
      assert.equal(s.mime, 'image/jpeg');
      assert.deepEqual(jpegSize(s.buffer), { width: fmt.w, height: fmt.h }, `${id} slide ${s.index + 1}`);
      assert.ok(s.buffer.length > 20000, 'a real image, not blank');
    }
  }
});

test('rendering is deterministic: same input, same bytes, even from a fresh browser', async t => {
  if (skip) return t.skip(skip);
  const a = await renderer.render(input());
  const b = await renderer.render(input());
  const other = createRenderer();
  try {
    const c = await other.render(input());
    for (const id of Object.keys(FORMATS)) {
      assert.deepEqual(b[id].map(s => s.sha256), a[id].map(s => s.sha256), `${id}: same renderer`);
      assert.deepEqual(c[id].map(s => s.sha256), a[id].map(s => s.sha256), `${id}: fresh browser`);
    }
  } finally { await other.close(); }
});

test('a change to a fact changes the affected slides only', async t => {
  if (skip) return t.skip(skip);
  const a = (await renderer.render({ ...input(), formats: ['instagram'] })).instagram;
  const b = (await renderer.render({ ...input({ price: '€560,000' }), formats: ['instagram'] })).instagram;
  assert.notEqual(a[0].sha256, b[0].sha256, 'cover shows the price');
  assert.equal(a[1].sha256, b[1].sha256, 'photo slides do not');
});

test('an AI-generated photo gets its label in the rendered image', async t => {
  if (skip) return t.skip(skip);
  const plain = (await renderer.render({ ...input(), formats: ['tiktok'] })).tiktok;
  const ai = (await renderer.render({ ...input(), photos: PHOTOS.map((buffer, k) => ({ buffer, mime: 'image/png', ai_generated: k === 1 })), formats: ['tiktok'] })).tiktok;
  assert.deepEqual(ai.map(s => s.ai_label), [false, true, false, false]);
  assert.deepEqual(plain.map(s => s.ai_label), [false, false, false, false]);
  assert.notEqual(ai[1].sha256, plain[1].sha256, 'the label is drawn');
  assert.equal(ai[0].sha256, plain[0].sha256, 'slides without the AI photo are unchanged');
});

test('media sets: stored per listing x platform, served at /media, reused when unchanged, new URLs when facts change', async t => {
  if (skip) return t.skip(skip);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  const server = createApp({ dbPath: ':memory:', signupLimit: 1000, renderer, mediaDir: dir, publicBaseUrl: '' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (m, p, ck, body) => fetch(base + p, { method: m, headers: { ...(ck ? { Cookie: ck } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  try {
    const ck = (await call('POST', '/api/signup', null, { name: 'Aoife Brennan', email: 'a@x.ie', password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    const l = (await (await call('POST', '/api/listings', ck, { address: listing.address, price: 575000, bedrooms: 4, bathrooms: 3, area_sqm: 152, ber: 'B2' })).json()).listing;
    const thumb = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 7)]).toString('base64');
    for (const p of PHOTOS) await call('POST', `/api/listings/${l.id}/images`, ck, { image: 'data:image/png;base64,' + p.toString('base64'), thumb });

    const r1 = await (await call('POST', `/api/listings/${l.id}/render`, ck, {})).json();
    assert.deepEqual(Object.keys(r1.sets), ['instagram', 'facebook', 'tiktok']);
    assert.equal(r1.public_urls, false, 'no PUBLIC_BASE_URL: not publishable yet');
    for (const [id, set] of Object.entries(r1.sets)) {
      assert.equal(set.reused, false);
      assert.match(set.slides[0].url, /^\/media\/[a-f0-9]{40}\/01\.jpg$/);
      const img = await fetch(base + set.slides[0].url);
      assert.equal(img.status, 200);
      assert.equal(img.headers.get('content-type'), 'image/jpeg');
      assert.deepEqual(jpegSize(Buffer.from(await img.arrayBuffer())), { width: FORMATS[id].w, height: FORMATS[id].h });
    }
    const ids = Object.values(r1.sets).map(s => s.set_id);
    assert.equal(new Set(ids).size, 3, 'one set per platform');

    const r2 = await (await call('POST', `/api/listings/${l.id}/render`, ck, { platforms: ['instagram'] })).json();
    assert.equal(r2.sets.instagram.reused, true);
    assert.equal(r2.sets.instagram.set_id, r1.sets.instagram.set_id);

    await call('PATCH', `/api/listings/${l.id}`, ck, { price: 560000 });
    const r3 = await (await call('POST', `/api/listings/${l.id}/render`, ck, { platforms: ['instagram'] })).json();
    assert.notEqual(r3.sets.instagram.set_id, r1.sets.instagram.set_id, 'new facts, new URLs');

    const set = r1.sets.instagram.set_id;
    assert.equal((await fetch(`${base}/media/${set}/manifest.json`)).status, 404, 'manifests are not public');
    assert.equal((await fetch(`${base}/media/../data/realtor-ai.db`)).status, 404);
    assert.equal((await fetch(`${base}/media/${set}/99.jpg`)).status, 404);
    assert.equal((await call('POST', `/api/listings/${l.id}/render`, null, {})).status, 401);
    const other = (await call('POST', '/api/signup', null, { name: 'Conor', email: 'c@x.ie', password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await call('POST', `/api/listings/${l.id}/render`, other, {})).status, 404);
  } finally {
    await new Promise(r => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
