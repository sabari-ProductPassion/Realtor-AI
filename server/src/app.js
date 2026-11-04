'use strict';
/* HTTP app: auth API, login/signup pages, and Listing Studio behind a session. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./db');
const A = require('./auth');

const COOKIE = 'rai_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY = 10 * 1024;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const PAGE_CSP = "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/* Files served from server/public, by URL path. Nothing else on disk is reachable. */
const PUBLIC_FILES = {
  '/login': ['login.html', 'text/html; charset=utf-8'],
  '/signup': ['signup.html', 'text/html; charset=utf-8'],
  '/auth.css': ['auth.css', 'text/css; charset=utf-8'],
  '/auth.js': ['auth.js', 'text/javascript; charset=utf-8']
};

function createApp(opts = {}) {
  const db = openDb(opts.dbPath || ':memory:');
  const studioPath = opts.studioPath || path.join(__dirname, '..', '..', 'listing-studio', 'index.html');
  const secure = !!opts.secureCookies;
  const trustProxy = !!opts.trustProxy;
  const loginByIp = A.rateLimiter(opts.ipLimit || 20, 15 * 60 * 1000);
  const loginByEmail = A.rateLimiter(opts.emailLimit || 5, 15 * 60 * 1000);
  const signupByIp = A.rateLimiter(opts.signupLimit || 10, 60 * 60 * 1000);

  db.purgeExpired();
  const purgeTimer = setInterval(() => db.purgeExpired(), 60 * 60 * 1000);
  purgeTimer.unref();

  /* ---------- helpers ---------- */
  const clientIp = req => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';

  function baseHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
  }
  function json(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  }
  function redirect(res, to) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); }

  function readCookie(req, name) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return null;
  }
  function sessionCookie(token, maxAgeSec) {
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
  }
  function currentUser(req) {
    const t = readCookie(req, COOKIE);
    return t ? db.userForSession(A.hashToken(t)) : null;
  }
  function startSession(userId) {
    const token = A.newToken();
    db.createSession(A.hashToken(token), userId, SESSION_TTL_MS);
    return sessionCookie(token, SESSION_TTL_MS / 1000);
  }
  const publicUser = u => ({ id: u.id, email: u.email, name: u.name });

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const tooBig = () => Object.assign(new Error('Request body too large'), { status: 413, close: true });
      if (Number(req.headers['content-length']) > MAX_BODY) return reject(tooBig());
      let size = 0, done = false; const chunks = [];
      req.on('data', c => {
        if (done) return;
        size += c.length;
        if (size > MAX_BODY) { done = true; chunks.length = 0; reject(tooBig()); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' ? v : {}); }
        catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  /* POST APIs only accept JSON from this origin, which blocks cross-site form posts (CSRF). */
  function checkPost(req, res) {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      json(res, 415, { error: 'Send JSON (Content-Type: application/json).' }); return false;
    }
    const origin = req.headers.origin;
    if (origin) {
      let host = null; try { host = new URL(origin).host; } catch {}
      if (host !== req.headers.host) { json(res, 403, { error: 'Cross-origin request refused.' }); return false; }
    }
    return true;
  }

  function sendFile(res, file, type, extra = {}) {
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Server error'); return; }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...extra });
      res.end(buf);
    });
  }

  /* ---------- API handlers ---------- */
  async function signup(req, res) {
    const ip = clientIp(req);
    if (signupByIp.blocked(ip)) return json(res, 429, { error: 'Too many sign-ups from this network. Try again later.' });
    const { errors, value } = A.validateSignup(await readJson(req));
    if (Object.keys(errors).length) return json(res, 400, { error: 'Check the highlighted fields.', fields: errors });
    signupByIp.hit(ip);
    if (db.findUserByEmail(value.email)) {
      return json(res, 409, { error: 'An account with this email already exists.', fields: { email: 'This email is already registered. Log in instead.' } });
    }
    let user;
    try { user = db.createUser(value.email, value.name, await A.hashPassword(value.password)); }
    catch (e) {
      if (String(e.message).includes('UNIQUE')) return json(res, 409, { error: 'An account with this email already exists.' });
      throw e;
    }
    json(res, 201, { user: publicUser(user) }, { 'Set-Cookie': startSession(user.id) });
  }

  async function login(req, res) {
    const ip = clientIp(req);
    const body = await readJson(req);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return json(res, 400, { error: 'Enter your email and password.' });
    if (loginByIp.blocked(ip) || loginByEmail.blocked(email)) {
      return json(res, 429, { error: 'Too many failed attempts. Wait 15 minutes and try again.' });
    }
    const user = db.findUserByEmail(email);
    const ok = user ? await A.verifyPassword(password, user.password_hash) : (await A.burnTime(password), false);
    if (!ok) {
      loginByIp.hit(ip); loginByEmail.hit(email);
      return json(res, 401, { error: 'Email or password is incorrect.' });
    }
    loginByEmail.clear(email);
    json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': startSession(user.id) });
  }

  function logout(req, res) {
    const t = readCookie(req, COOKIE);
    if (t) db.deleteSession(A.hashToken(t));
    json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  function me(req, res) {
    const u = currentUser(req);
    if (!u) return json(res, 401, { error: 'Not logged in.' });
    json(res, 200, { user: publicUser(u) });
  }

  /* ---------- router ---------- */
  async function handle(req, res) {
    baseHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname, m = req.method;

    if (p.startsWith('/api/')) {
      if (p === '/api/me' && m === 'GET') return me(req, res);
      const routes = { '/api/signup': signup, '/api/login': login, '/api/logout': logout };
      if (!routes[p]) return json(res, 404, { error: 'Not found.' });
      if (m !== 'POST') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
      if (!checkPost(req, res)) return;
      return routes[p](req, res);
    }

    if (m !== 'GET' && m !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }

    if (p === '/' || p === '/index.html') {
      if (!currentUser(req)) return redirect(res, '/login');
      return sendFile(res, studioPath, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
    }
    if (p === '/logout') {
      const t = readCookie(req, COOKIE);
      if (t) db.deleteSession(A.hashToken(t));
      res.writeHead(302, { Location: '/login', 'Set-Cookie': sessionCookie('', 0), 'Cache-Control': 'no-store' });
      return res.end();
    }
    const f = PUBLIC_FILES[p];
    if (f) {
      if ((p === '/login' || p === '/signup') && currentUser(req)) return redirect(res, '/');
      return sendFile(res, path.join(PUBLIC_DIR, f[0]), f[1], { 'Content-Security-Policy': PAGE_CSP });
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      if (res.headersSent) return res.end();
      const status = err.status || 500;
      if (status === 500) console.error(err);
      json(res, status, { error: status === 500 ? 'Something went wrong. Try again.' : err.message }, err.close ? { Connection: 'close' } : {});
    });
  });
  server.on('close', () => { clearInterval(purgeTimer); db.close(); });
  return server;
}

module.exports = { createApp };
