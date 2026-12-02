'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

const sent = [];
let failNext = false;
const mailer = {
  configured: true, from: 'Realtor AI <noreply@example.com>',
  async send(m) { if (failNext) { failNext = false; return { status: 'failed', error: 'Mailbox unavailable' }; } sent.push(m); return { status: 'sent' }; }
};

let server, base, aoife, conor, listing, token;
const req = (method, path, cookie, body, extra = {}) => fetch(base + path, {
  method, redirect: 'manual',
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extra },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const jpeg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(30, 7)]).toString('base64');
async function account(name, email) {
  const r = await req('POST', '/api/signup', null, { name, email, password: 'correct horse' });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

before(async () => {
  server = createApp({ dbPath: ':memory:', signupLimit: 1000, enquiryLimit: 4, mailer });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  aoife = await account('Aoife Brennan', 'aoife@example.com');
  conor = await account('Conor Walsh', 'conor@example.com');
  listing = (await (await req('POST', '/api/listings', aoife, {
    address: '14 Maple Avenue, Stillorgan', price: 575000, bedrooms: 4, seller_name: 'Mary Byrne', seller_phone: '+353 87 555 0101'
  })).json()).listing;
});
after(() => new Promise(r => server.close(r)));

test('property page route needs a session and serves the app', async () => {
  assert.equal((await req('GET', `/listings/${listing.id}`)).status, 302);
  const r = await req('GET', `/listings/${listing.id}`, aoife);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /id="viewProperty"/);
});

test('BER, seller email and description are saved and validated', async () => {
  const ok = await req('PATCH', `/api/listings/${listing.id}`, aoife, { ber: 'b2', seller_email: 'Mary@Example.com', description: 'Bright family home.\nWalk to the village.' });
  assert.equal(ok.status, 200);
  const l = (await ok.json()).listing;
  assert.equal(l.ber, 'B2');
  assert.equal(l.seller_email, 'mary@example.com');
  assert.equal(l.description, 'Bright family home.\nWalk to the village.');
  const bad = await req('PATCH', `/api/listings/${listing.id}`, aoife, { ber: 'H9', seller_email: 'nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).fields).sort(), ['ber', 'seller_email']);
  assert.equal((await (await req('PATCH', `/api/listings/${listing.id}`, aoife, { ber: 'exempt' })).json()).listing.ber, 'Exempt');
  await req('PATCH', `/api/listings/${listing.id}`, aoife, { ber: 'B2' });
});

test('agents add, update and delete enquiries', async () => {
  const c = await req('POST', `/api/listings/${listing.id}/enquiries`, aoife, { name: 'Seán Murphy', email: 'sean@example.com', message: 'Is it still available?', source: 'instagram' });
  assert.equal(c.status, 201);
  const e = (await c.json()).enquiry;
  assert.equal(e.status, 'new');
  assert.equal(e.source, 'instagram');
  assert.equal((await req('POST', `/api/listings/${listing.id}/enquiries`, aoife, { name: 'No contact' })).status, 400);
  assert.equal((await req('POST', `/api/listings/${listing.id}/enquiries`, aoife, { name: 'X', email: 'bad', source: 'pigeon' })).status, 400);
  const u = await req('PATCH', `/api/enquiries/${e.id}`, aoife, { status: 'viewing_booked' });
  assert.equal((await u.json()).enquiry.status, 'viewing_booked');
  assert.equal((await req('PATCH', `/api/enquiries/${e.id}`, aoife, { status: 'sold' })).status, 400);
  const tmp = (await (await req('POST', `/api/listings/${listing.id}/enquiries`, aoife, { name: 'Temp', phone: '087 555 0000' })).json()).enquiry;
  assert.equal((await req('DELETE', `/api/enquiries/${tmp.id}`, aoife)).status, 200);
  const list = (await (await req('GET', `/api/listings/${listing.id}/enquiries`, aoife)).json()).enquiries;
  assert.deepEqual(list.map(x => x.name), ['Seán Murphy']);
});

test('public enquiry link: create, view, submit, disable', async () => {
  token = (await (await req('POST', `/api/listings/${listing.id}/enquiry-link`, aoife, {})).json()).enquiry_token;
  assert.match(token, /^[\w-]{16}$/);
  const again = (await (await req('POST', `/api/listings/${listing.id}/enquiry-link`, aoife, {})).json()).enquiry_token;
  assert.equal(again, token);

  assert.equal((await req('GET', `/enquire/${token}`)).status, 200);
  const info = (await (await req('GET', `/api/public/listings/${token}`)).json()).listing;
  assert.equal(info.address, '14 Maple Avenue, Stillorgan');
  assert.equal(info.agent_name, 'Aoife Brennan');
  assert.equal(info.seller_name, undefined, 'seller details stay private');
  assert.equal(info.seller_phone, undefined);
  assert.equal(info.seller_email, undefined);

  const sub = await req('POST', `/api/public/listings/${token}/enquiries`, null, { name: 'Niamh Doyle', email: 'niamh@example.com', message: 'Can I view Saturday?' });
  assert.equal(sub.status, 201);
  const bot = await req('POST', `/api/public/listings/${token}/enquiries`, null, { name: 'Spam', email: 'spam@example.com', website: 'http://spam' });
  assert.equal(bot.status, 201);
  const bad = await req('POST', `/api/public/listings/${token}/enquiries`, null, { name: '', email: 'x' });
  assert.equal(bad.status, 400);
  const cross = await req('POST', `/api/public/listings/${token}/enquiries`, null, { name: 'A', email: 'a@b.co' }, { Origin: 'https://evil.example' });
  assert.equal(cross.status, 403);

  const list = (await (await req('GET', `/api/listings/${listing.id}/enquiries`, aoife)).json()).enquiries;
  const niamh = list.find(x => x.name === 'Niamh Doyle');
  assert.equal(niamh.source, 'enquiry_form');
  assert.ok(!list.some(x => x.name === 'Spam'), 'honeypot submissions are dropped');

  assert.equal((await req('DELETE', `/api/listings/${listing.id}/enquiry-link`, aoife)).status, 200);
  assert.equal((await req('GET', `/api/public/listings/${token}`)).status, 404);
  assert.equal((await req('POST', `/api/public/listings/${token}/enquiries`, null, { name: 'Late', email: 'l@x.co' })).status, 404);
});

test('public enquiry form is rate limited', async () => {
  const t = (await (await req('POST', `/api/listings/${listing.id}/enquiry-link`, aoife, {})).json()).enquiry_token;
  let last;
  for (let i = 0; i < 6; i++) last = await req('POST', `/api/public/listings/${t}/enquiries`, null, { name: 'Buyer ' + i, phone: '087 555 010' + i });
  assert.equal(last.status, 429);
});

test('email selected enquiries: personalised, logged, skips missing emails', async () => {
  const add = async b => (await (await req('POST', `/api/listings/${listing.id}/enquiries`, aoife, b)).json()).enquiry;
  const a = await add({ name: 'Ciara Ryan', email: 'ciara@example.com' });
  const b = await add({ name: 'Phone Only', phone: '087 111 2222' });
  const c = await add({ name: 'Bounce Person', email: 'bounce@example.com' });
  sent.length = 0;
  const order = [a.id, b.id, c.id];
  failNext = false;
  // the third send fails
  const realSend = mailer.send; let n = 0;
  mailer.send = async m => (++n === 2 ? { status: 'failed', error: 'Mailbox unavailable' } : realSend(m));
  const r = await req('POST', `/api/listings/${listing.id}/enquiries/email`, aoife, {
    enquiry_ids: order, subject: 'Viewing at {address}', body: 'Hi {first_name},\nViewings Saturday.\n{agent_name}'
  });
  mailer.send = realSend;
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.results.map(x => x.status), ['sent', 'skipped', 'failed']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ciara@example.com');
  assert.equal(sent[0].subject, 'Viewing at 14 Maple Avenue, Stillorgan');
  assert.equal(sent[0].text, 'Hi Ciara,\nViewings Saturday.\nAoife Brennan');
  assert.equal(sent[0].replyTo, 'aoife@example.com');
  const ciara = j.enquiries.find(x => x.id === a.id);
  assert.equal(ciara.status, 'contacted');
  assert.equal(ciara.last_email_status, 'sent');
  assert.equal(j.enquiries.find(x => x.id === c.id).last_email_status, 'failed');
  assert.equal(j.enquiries.find(x => x.id === c.id).status, 'new');
});

test('email request is validated', async () => {
  const bad = await req('POST', `/api/listings/${listing.id}/enquiries/email`, aoife, { enquiry_ids: [], subject: '', body: '' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).fields).sort(), ['body', 'enquiry_ids', 'subject']);
});

test('without an email provider, messages go to the outbox and are not marked contacted', async () => {
  const outbox = createApp({ dbPath: ':memory:', resendKey: '', mailFrom: '' });
  await new Promise(r => outbox.listen(0, '127.0.0.1', r));
  const ob = `http://127.0.0.1:${outbox.address().port}`;
  const call = (method, path, cookie, body) => fetch(ob + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const sr = await call('POST', '/api/signup', null, { name: 'Dev Agent', email: 'dev@example.com', password: 'correct horse' });
  const ck = sr.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await call('GET', '/api/mail', ck)).json()).configured, false);
  const l = (await (await call('POST', '/api/listings', ck, { address: 'Outbox Road' })).json()).listing;
  const e = (await (await call('POST', `/api/listings/${l.id}/enquiries`, ck, { name: 'Buyer', email: 'b@example.com' })).json()).enquiry;
  const orig = console.log; console.log = () => {};
  const j = await (await call('POST', `/api/listings/${l.id}/enquiries/email`, ck, { enquiry_ids: [e.id], subject: 'Hi', body: 'Hello' })).json();
  console.log = orig;
  assert.equal(j.mail_configured, false);
  assert.equal(j.results[0].status, 'outbox');
  assert.equal(j.enquiries[0].status, 'new');
  assert.equal(j.enquiries[0].last_email_status, 'outbox');
  await new Promise(r => outbox.close(r));
});

test("agents can't reach each other's enquiries, links or email", async () => {
  const mine = (await (await req('GET', `/api/listings/${listing.id}/enquiries`, aoife)).json()).enquiries[0];
  assert.equal((await req('GET', `/api/listings/${listing.id}/enquiries`, conor)).status, 404);
  assert.equal((await req('POST', `/api/listings/${listing.id}/enquiries`, conor, { name: 'X', email: 'x@x.co' })).status, 404);
  assert.equal((await req('PATCH', `/api/enquiries/${mine.id}`, conor, { status: 'closed' })).status, 404);
  assert.equal((await req('DELETE', `/api/enquiries/${mine.id}`, conor)).status, 404);
  assert.equal((await req('POST', `/api/listings/${listing.id}/enquiry-link`, conor, {})).status, 404);
  assert.equal((await req('POST', `/api/listings/${listing.id}/enquiries/email`, conor, { enquiry_ids: [mine.id], subject: 'a', body: 'b' })).status, 404);
  // Conor's own listing can't email Aoife's enquiry
  const cl = (await (await req('POST', '/api/listings', conor, {})).json()).listing;
  const j = await (await req('POST', `/api/listings/${cl.id}/enquiries/email`, conor, { enquiry_ids: [mine.id], subject: 'a', body: 'b' })).json();
  assert.equal(j.results[0].status, 'skipped');
});

test('post stats can be entered and filtered by listing', async () => {
  const p = (await (await req('POST', '/api/posts', aoife, { listing_id: listing.id, scheduled_at: Date.UTC(2026, 10, 1, 10), image: jpeg })).json()).post;
  await req('POST', '/api/posts', aoife, { address: 'Other', scheduled_at: Date.UTC(2026, 10, 2, 10) });
  const u = await req('PATCH', `/api/posts/${p.id}`, aoife, { views: 1520, likes: 88, comments: '7', saves: 12, shares: null });
  assert.equal(u.status, 200);
  const post = (await u.json()).post;
  assert.equal(post.views, 1520);
  assert.equal(post.comments, 7);
  assert.equal(post.shares, null);
  assert.ok(post.stats_updated_at > 0);
  assert.equal((await req('PATCH', `/api/posts/${p.id}`, aoife, { views: -1 })).status, 400);
  const only = (await (await req('GET', `/api/posts?listing_id=${listing.id}`, aoife)).json()).posts;
  assert.deepEqual(only.map(x => x.id), [p.id]);
});

test('deleting a listing removes its enquiries', async () => {
  const l = (await (await req('POST', '/api/listings', aoife, {})).json()).listing;
  const e = (await (await req('POST', `/api/listings/${l.id}/enquiries`, aoife, { name: 'Gone', email: 'g@x.co' })).json()).enquiry;
  await req('DELETE', `/api/listings/${l.id}`, aoife);
  assert.equal((await req('PATCH', `/api/enquiries/${e.id}`, aoife, { status: 'closed' })).status, 404);
});
