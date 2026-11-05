'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { hashPassword, verifyPassword } = require('../src/auth');

let server, base;
before(async () => {
  server = createApp({ dbPath: ':memory:', emailLimit: 3, ipLimit: 1000, signupLimit: 1000 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => server.close(r)));

const post = (path, body, headers = {}) => fetch(base + path, {
  method: 'POST', redirect: 'manual',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
const cookieOf = res => (res.headers.get('set-cookie') || '').split(';')[0];
const signup = (over = {}) => post('/api/signup', { name: 'Aoife Brennan', email: 'aoife@example.com', password: 'correct horse', ...over });

test('password hashes verify and are salted', async () => {
  const a = await hashPassword('secret-pass'), b = await hashPassword('secret-pass');
  assert.notEqual(a, b);
  assert.ok(a.startsWith('scrypt$'));
  assert.equal(await verifyPassword('secret-pass', a), true);
  assert.equal(await verifyPassword('wrong-pass', a), false);
});

test('signup creates an account and logs in', async () => {
  const res = await signup();
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.user.email, 'aoife@example.com');
  assert.equal(body.user.password_hash, undefined);
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /rai_session=[\w-]{40,}/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const me = await get('/api/me', cookieOf(res));
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.name, 'Aoife Brennan');
});

test('signup rejects a duplicate email, case-insensitively', async () => {
  const res = await signup({ email: '  AOIFE@Example.com ' });
  assert.equal(res.status, 409);
  assert.ok((await res.json()).fields.email);
});

test('signup validates fields', async () => {
  const res = await post('/api/signup', { name: '', email: 'not-an-email', password: 'short' });
  assert.equal(res.status, 400);
  const { fields } = await res.json();
  assert.deepEqual(Object.keys(fields).sort(), ['email', 'name', 'password']);
});

test('login works with the right password, any email case', async () => {
  const res = await post('/api/login', { email: 'Aoife@Example.com', password: 'correct horse' });
  assert.equal(res.status, 200);
  assert.equal((await (await get('/api/me', cookieOf(res))).json()).user.email, 'aoife@example.com');
});

test('login fails with the same message for wrong password and unknown email', async () => {
  const a = await post('/api/login', { email: 'aoife@example.com', password: 'wrong password' });
  const b = await post('/api/login', { email: 'nobody@example.com', password: 'whatever123' });
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.equal((await a.json()).error, (await b.json()).error);
  assert.equal(a.headers.get('set-cookie'), null);
});

test('logout ends the session', async () => {
  const c = cookieOf(await post('/api/login', { email: 'aoife@example.com', password: 'correct horse' }));
  assert.equal((await get('/api/me', c)).status, 200);
  const out = await post('/api/logout', {}, { Cookie: c });
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await get('/api/me', c)).status, 401);
});

test('app pages require a session; login page redirects once logged in', async () => {
  for (const path of ['/', '/listings', '/studio']) {
    const anon = await get(path);
    assert.equal(anon.status, 302, path);
    assert.equal(anon.headers.get('location'), '/login');
  }
  const c = cookieOf(await post('/api/login', { email: 'aoife@example.com', password: 'correct horse' }));
  const home = await get('/', c);
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/listings');
  const app = await get('/listings', c);
  assert.equal(app.status, 200);
  assert.match(await app.text(), /id="listingsGrid"/);
  assert.match(app.headers.get('content-security-policy'), /script-src|default-src 'self'/);
  assert.equal((await get('/studio?listing=42', c)).status, 200);
  const sf = await get('/studio?listing=1&preview=1', c);
  assert.equal(sf.headers.get('x-frame-options'), 'SAMEORIGIN', 'studio preview can be framed by the app only');
  assert.match(sf.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.equal((await get('/listings', c)).headers.get('x-frame-options'), 'DENY', 'other pages stay unframeable');
  const studio = await get('/studio', c);
  assert.equal(studio.status, 200);
  const html = await studio.text();
  assert.match(html, /<title>Listing Studio<\/title>/);
  for (const src of html.match(/<script src="(?!https?:)[^"]+"/g).map(m => m.slice(13, -1))) { // the studio's own scripts load from /studio
    const js = await get(new URL(src, 'http://x/studio').pathname, c);
    assert.equal(js.status, 200, src);
    assert.match(js.headers.get('content-type'), /^text\/javascript/, src);
  }
  const lp = await get('/login', c);
  assert.equal(lp.status, 302);
  assert.equal(lp.headers.get('location'), '/listings');
  assert.equal((await get('/login')).status, 200);
  assert.equal((await get('/signup')).status, 200);
});

test('a forged session cookie is rejected', async () => {
  assert.equal((await get('/api/me', 'rai_session=forged-token-value')).status, 401);
  assert.equal((await get('/', 'rai_session=forged-token-value')).status, 302);
});

test('POST APIs refuse non-JSON and cross-origin requests (CSRF)', async () => {
  const form = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
  assert.equal(form.status, 415);
  const cross = await post('/api/login', { email: 'aoife@example.com', password: 'correct horse' }, { Origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  const bad = await post('/api/login', '{not json');
  assert.equal(bad.status, 400);
  const big = await post('/api/signup', { name: 'x'.repeat(40000), email: 'a@b.co', password: 'longenough' });
  assert.equal(big.status, 413);
});

test('only whitelisted files are served', async () => {
  assert.equal((await get('/../src/app.js')).status, 404);
  assert.equal((await get('/data/realtor-ai.db')).status, 404);
  assert.equal((await get('/api/users')).status, 404);
});

test('repeated failed logins are rate limited', async () => {
  await signup({ email: 'conor@example.com', name: 'Conor Walsh' });
  for (let i = 0; i < 3; i++) assert.equal((await post('/api/login', { email: 'conor@example.com', password: 'bad-guess-' + i })).status, 401);
  const locked = await post('/api/login', { email: 'conor@example.com', password: 'correct horse' });
  assert.equal(locked.status, 429);
});
