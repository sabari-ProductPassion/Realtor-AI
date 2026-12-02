'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

let server, base, aoife, conor, listing;
const req = (method, path, cookie, body) => fetch(base + path, {
  method, redirect: 'manual',
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const jpeg = (n = 16, fill = 7) => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill)]).toString('base64');
const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]).toString('base64');
const T = Date.UTC(2026, 10, 12, 10, 0); // 12 Nov 2026 10:00 UTC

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
  listing = (await (await req('POST', '/api/listings', aoife, { address: '14 Maple Avenue, Stillorgan' })).json()).listing;
});
after(() => new Promise(r => server.close(r)));

test('calendar page and posts API need a session', async () => {
  assert.equal((await req('GET', '/calendar')).status, 302);
  assert.equal((await req('GET', '/calendar', aoife)).status, 200);
  assert.equal((await req('GET', '/api/posts')).status, 401);
  assert.equal((await req('POST', '/api/posts', null, { scheduled_at: T })).status, 401);
});

test('a post linked to a listing takes its Property ID and address', async () => {
  const r = await req('POST', '/api/posts', aoife, {
    listing_id: listing.id, scheduled_at: new Date(T).toISOString(), caption: 'Just listed!\nCall today.', handle: 'harbourhill'
  });
  assert.equal(r.status, 201);
  const { post } = await r.json();
  assert.equal(post.property_id, 'P-0001');
  assert.equal(post.address, '14 Maple Avenue, Stillorgan');
  assert.equal(post.scheduled_at, T);
  assert.equal(post.handle, '@harbourhill');
  assert.equal(post.caption, 'Just listed!\nCall today.');
  assert.equal(post.status, 'scheduled');
  assert.equal(post.has_image, false);
});

test('the Property ID follows later edits to the listing', async () => {
  await req('PATCH', `/api/listings/${listing.id}`, aoife, { property_id: 'MAPLE-14' });
  const { posts } = await (await req('GET', '/api/posts', aoife)).json();
  assert.equal(posts[0].property_id, 'MAPLE-14');
});

test('a post without a listing keeps its own ID and address, with its own picture', async () => {
  const r = await req('POST', '/api/posts', aoife, { property_id: 'X-1', address: '3 Orchard Lane', scheduled_at: T + 86400000, image: jpeg(20) });
  assert.equal(r.status, 201);
  const { post } = await r.json();
  assert.equal(post.listing_id, null);
  assert.equal(post.has_image, true);
  const img = await req('GET', `/api/posts/${post.id}/image`, aoife);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await img.arrayBuffer()).byteLength, 24);
});

test('posts fall back to the listing cover photo', async () => {
  const l = (await (await req('POST', '/api/listings', aoife, { address: 'Cover test' })).json()).listing;
  await req('POST', `/api/listings/${l.id}/images`, aoife, { image: jpeg(40), thumb: jpeg(10, 9) });
  const { post } = await (await req('POST', '/api/posts', aoife, { listing_id: l.id, scheduled_at: T })).json();
  assert.equal(post.has_image, true);
  const img = await req('GET', `/api/posts/${post.id}/image`, aoife);
  assert.equal((await img.arrayBuffer()).byteLength, 14); // the listing's thumbnail
});

test('posts can be listed by date range', async () => {
  const all = (await (await req('GET', '/api/posts', aoife)).json()).posts;
  assert.equal(all.length, 3);
  const day = (await (await req('GET', `/api/posts?from=${T}&to=${T + 3600000}`, aoife)).json()).posts;
  assert.equal(day.length, 2);
  assert.ok(day.every(p => p.scheduled_at === T));
});

test('posts can be marked as posted, moved and deleted', async () => {
  const { post } = await (await req('POST', '/api/posts', aoife, { address: 'Move me', scheduled_at: T })).json();
  const u = await req('PATCH', `/api/posts/${post.id}`, aoife, { status: 'posted', scheduled_at: T + 7200000, listing_id: 999 });
  assert.equal(u.status, 200);
  const moved = (await u.json()).post;
  assert.equal(moved.status, 'posted');
  assert.equal(moved.scheduled_at, T + 7200000);
  assert.equal(moved.listing_id, null); // listing_id can't be changed after creation
  assert.equal((await req('DELETE', `/api/posts/${post.id}`, aoife)).status, 200);
  assert.equal((await req('GET', `/api/posts/${post.id}`, aoife)).status, 404);
});

test('post fields are validated', async () => {
  const bad = await req('POST', '/api/posts', aoife, { scheduled_at: 'next tuesday-ish', handle: 'not a handle!', status: 'live', image: png });
  assert.equal(bad.status, 400);
  const { fields } = await bad.json();
  assert.deepEqual(Object.keys(fields).sort(), ['handle', 'image', 'scheduled_at', 'status']);
  assert.equal((await req('POST', '/api/posts', aoife, { address: 'no time' })).status, 400);
  assert.equal((await req('POST', '/api/posts', aoife, { scheduled_at: T, caption: 'x'.repeat(2201) })).status, 400);
});

test("agents can't see, change or link to each other's posts and listings", async () => {
  const mine = (await (await req('GET', '/api/posts', aoife)).json()).posts[0];
  assert.deepEqual((await (await req('GET', '/api/posts', conor)).json()).posts, []);
  assert.equal((await req('GET', `/api/posts/${mine.id}`, conor)).status, 404);
  assert.equal((await req('PATCH', `/api/posts/${mine.id}`, conor, { status: 'posted' })).status, 404);
  assert.equal((await req('DELETE', `/api/posts/${mine.id}`, conor)).status, 404);
  assert.equal((await req('GET', `/api/posts/${mine.id}/image`, conor)).status, 404);
  assert.equal((await req('POST', '/api/posts', conor, { listing_id: listing.id, scheduled_at: T })).status, 404);
});

test('deleting a listing keeps its posts, with their saved ID and address', async () => {
  const l = (await (await req('POST', '/api/listings', aoife, { address: '9 Gone Road' })).json()).listing;
  const { post } = await (await req('POST', '/api/posts', aoife, { listing_id: l.id, scheduled_at: T })).json();
  await req('DELETE', `/api/listings/${l.id}`, aoife);
  const after = (await (await req('GET', `/api/posts/${post.id}`, aoife)).json()).post;
  assert.equal(after.listing_id, null);
  assert.equal(after.property_id, l.property_id);
  assert.equal(after.address, '9 Gone Road');
});
