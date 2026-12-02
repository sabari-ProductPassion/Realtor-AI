'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

let server, base, aoife, conor;
const req = (method, path, cookie, body) => fetch(base + path, {
  method, redirect: 'manual',
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const jpeg = (extra = 32) => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(extra, 7)]).toString('base64');
const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]).toString('base64');

async function account(name, email) {
  const r = await req('POST', '/api/signup', null, { name, email, password: 'correct horse' });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

before(async () => {
  server = createApp({ dbPath: ':memory:', signupLimit: 1000 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  aoife = await account('Aoife Brennan', 'aoife@example.com');
  conor = await account('Conor Walsh', 'conor@example.com');
});
after(() => new Promise(r => server.close(r)));

test('listings API requires a session', async () => {
  assert.equal((await req('GET', '/api/listings')).status, 401);
  assert.equal((await req('POST', '/api/listings', null, {})).status, 401);
});

test('create, read, update and delete a listing', async () => {
  const empty = await (await req('GET', '/api/listings', aoife)).json();
  assert.deepEqual(empty.listings, []);

  const c = await req('POST', '/api/listings', aoife, {
    address: '14 Maple Avenue, Stillorgan, Co. Dublin', bedrooms: 4, bathrooms: 2.5, area_sqm: 152,
    price: 575000, features: 'South-facing garden, Garage, garage , A2 BER', seller_name: 'Mary Byrne', seller_phone: '+353 87 555 0101'
  });
  assert.equal(c.status, 201);
  const { listing } = await c.json();
  assert.equal(listing.property_id, 'P-0001');
  assert.equal(listing.bathrooms, 2.5);
  assert.deepEqual(listing.features, ['South-facing garden', 'Garage', 'A2 BER']);
  assert.deepEqual(listing.images, []);

  const second = await (await req('POST', '/api/listings', aoife, {})).json();
  assert.equal(second.listing.property_id, 'P-0002');

  const u = await req('PATCH', `/api/listings/${listing.id}`, aoife, { price: '€560,000', bedrooms: '' });
  assert.equal(u.status, 200);
  const updated = (await u.json()).listing;
  assert.equal(updated.price, 560000);
  assert.equal(updated.bedrooms, null);
  assert.equal(updated.address, '14 Maple Avenue, Stillorgan, Co. Dublin');

  const all = (await (await req('GET', '/api/listings', aoife)).json()).listings;
  assert.deepEqual(all.map(l => l.property_id), ['P-0001', 'P-0002']);

  assert.equal((await req('DELETE', `/api/listings/${second.listing.id}`, aoife)).status, 200);
  assert.equal((await req('GET', `/api/listings/${second.listing.id}`, aoife)).status, 404);
});

test('listing fields are validated', async () => {
  const bad = await req('POST', '/api/listings', aoife, {
    bedrooms: 2.5, bathrooms: 1.3, price: -5, area_sqm: 'big', seller_phone: 'call me', address: 'x'.repeat(301)
  });
  assert.equal(bad.status, 400);
  const { fields } = await bad.json();
  assert.deepEqual(Object.keys(fields).sort(), ['address', 'area_sqm', 'bathrooms', 'bedrooms', 'price', 'seller_phone']);

  const id = (await (await req('GET', '/api/listings', aoife)).json()).listings[0].id;
  const blank = await req('PATCH', `/api/listings/${id}`, aoife, { property_id: '  ' });
  assert.equal(blank.status, 400);
});

test('property IDs are unique per agent but can repeat across agents', async () => {
  const dup = await req('POST', '/api/listings', aoife, { property_id: 'P-0001' });
  assert.equal(dup.status, 409);
  const other = await req('POST', '/api/listings', conor, { property_id: 'P-0001' });
  assert.equal(other.status, 201);
});

test("agents can't see or change each other's listings", async () => {
  const mine = (await (await req('GET', '/api/listings', aoife)).json()).listings[0];
  const theirs = (await (await req('GET', '/api/listings', conor)).json()).listings;
  assert.ok(theirs.every(l => l.id !== mine.id));
  assert.equal((await req('GET', `/api/listings/${mine.id}`, conor)).status, 404);
  assert.equal((await req('PATCH', `/api/listings/${mine.id}`, conor, { price: 1 })).status, 404);
  assert.equal((await req('DELETE', `/api/listings/${mine.id}`, conor)).status, 404);
  assert.equal((await req('POST', `/api/listings/${mine.id}/images`, conor, { image: jpeg(), thumb: jpeg() })).status, 404);
  const still = (await (await req('GET', `/api/listings/${mine.id}`, aoife)).json()).listing;
  assert.equal(still.price, 560000);
});

test('upload, fetch and delete listing images', async () => {
  const l = (await (await req('POST', '/api/listings', aoife, { address: 'Image test' })).json()).listing;
  const up = await req('POST', `/api/listings/${l.id}/images`, aoife, { image: png, thumb: jpeg(8) });
  assert.equal(up.status, 201);
  const { id, listing } = await up.json();
  assert.deepEqual(listing.images, [id]);

  const full = await req('GET', `/api/listings/${l.id}/images/${id}`, aoife);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'image/png');
  const thumb = await req('GET', `/api/listings/${l.id}/images/${id}?size=thumb`, aoife);
  assert.equal(thumb.headers.get('content-type'), 'image/jpeg');
  assert.equal((await thumb.arrayBuffer()).byteLength, 12);

  assert.equal((await req('GET', `/api/listings/${l.id}/images/${id}`, conor)).status, 404);
  assert.equal((await req('GET', `/api/listings/${l.id}/images/${id}`)).status, 401);
  assert.equal((await req('DELETE', `/api/listings/${l.id}/images/${id}`, conor)).status, 404);

  const del = await req('DELETE', `/api/listings/${l.id}/images/${id}`, aoife);
  assert.equal(del.status, 200);
  assert.deepEqual((await del.json()).listing.images, []);
});

test('image uploads are checked', async () => {
  const l = (await (await req('POST', '/api/listings', aoife, {})).json()).listing;
  const up = body => req('POST', `/api/listings/${l.id}/images`, aoife, body);
  assert.equal((await up({ image: 'data:image/svg+xml;base64,PHN2Zz4=', thumb: jpeg() })).status, 400);
  const fake = 'data:image/jpeg;base64,' + Buffer.from('<html>not an image</html>').toString('base64');
  assert.equal((await up({ image: fake, thumb: jpeg() })).status, 400);
  assert.equal((await up({ image: jpeg(), thumb: png })).status, 400);
  assert.equal((await up({ image: jpeg(6 * 1024 * 1024), thumb: jpeg() })).status, 413);
});

test('deleting a listing removes its images', async () => {
  const l = (await (await req('POST', '/api/listings', aoife, {})).json()).listing;
  const { id } = await (await req('POST', `/api/listings/${l.id}/images`, aoife, { image: jpeg(), thumb: jpeg() })).json();
  await req('DELETE', `/api/listings/${l.id}`, aoife);
  assert.equal((await req('GET', `/api/listings/${l.id}/images/${id}`, aoife)).status, 404);
});

test('profile photo can be set, read and removed', async () => {
  assert.equal((await (await req('GET', '/api/me', aoife)).json()).user.has_avatar, false);
  assert.equal((await req('GET', '/api/me/avatar', aoife)).status, 404);
  assert.equal((await req('POST', '/api/me/avatar', aoife, { image: jpeg() })).status, 200);
  assert.equal((await (await req('GET', '/api/me', aoife)).json()).user.has_avatar, true);
  const a = await req('GET', '/api/me/avatar', aoife);
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('content-type'), 'image/jpeg');
  assert.equal((await req('GET', '/api/me/avatar', conor)).status, 404);
  assert.equal((await req('DELETE', '/api/me/avatar', aoife)).status, 200);
  assert.equal((await (await req('GET', '/api/me', aoife)).json()).user.has_avatar, false);
});

test('cross-origin writes to listings are refused', async () => {
  const r = await fetch(base + '/api/listings', {
    method: 'POST', headers: { Cookie: aoife, 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}'
  });
  assert.equal(r.status, 403);
  const id = (await (await req('GET', '/api/listings', aoife)).json()).listings[0].id;
  const d = await fetch(base + `/api/listings/${id}`, { method: 'DELETE', headers: { Cookie: aoife, Origin: 'https://evil.example' } });
  assert.equal(d.status, 403);
});

test('agent profile: phone and company can be saved and are validated', async () => {
  const me0 = (await (await req('GET', '/api/me', aoife)).json()).user;
  assert.equal(me0.phone, '');
  assert.equal(me0.company, '');
  const r = await req('PATCH', '/api/me', aoife, { phone: '+353 87 555 0142', company: 'Harbour & Hill Estates' });
  assert.equal(r.status, 200);
  assert.deepEqual((({ name, phone, company }) => ({ name, phone, company }))((await r.json()).user), { name: 'Aoife Brennan', phone: '+353 87 555 0142', company: 'Harbour & Hill Estates' });
  assert.equal((await (await req('GET', '/api/me', aoife)).json()).user.company, 'Harbour & Hill Estates');
  const bad = await req('PATCH', '/api/me', aoife, { phone: 'call me', name: '' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).fields).sort(), ['name', 'phone']);
  assert.equal((await (await req('GET', '/api/me', conor)).json()).user.company, '', 'other agents unaffected');
  assert.equal((await req('PATCH', '/api/me', null, { company: 'x' })).status, 401);
});
