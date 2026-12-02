'use strict';
/* HTTP app: auth API, listings API, the app shell (/listings) and Listing Studio (/studio), all behind a session. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./db');
const A = require('./auth');
const L = require('./listings');
const P = require('./posts');
const E = require('./enquiries');
const crypto = require('node:crypto');
const { createMailer } = require('./mail');
const D = require('./digest');
const { createNeighbourhoodService } = require('./neighbourhood/jobs');
const { createPublishStore } = require('./publish/store');
const { createPublishingService } = require('./publish/service');
const { createPublishWorker } = require('./publish/worker');
const { createDryRunAdapter } = require('./publish/adapters/dry-run');
const { createGuardrails } = require('./publish/guardrails');
const { createDoeSchools } = require('./neighbourhood/providers/doe-schools');
const { createRenderer } = require('./render/renderer');
const { createLocalStorage, isKey: isMediaKey } = require('./render/storage');
const { createMediaService } = require('./render/media');

const COOKIE = 'rai_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY = 32 * 1024;
const MAX_IMAGE_BODY = 8 * 1024 * 1024; // base64 full image + thumbnail
const MAX_POST_BODY = 1024 * 1024;      // caption + small JPEG
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const PAGE_CSP = "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/* Files served from server/public, by URL path. Nothing else on disk is reachable. `auth` = needs a session. */
const PUBLIC_FILES = {
  '/login': { file: 'login.html', type: 'text/html; charset=utf-8', guestOnly: true },
  '/signup': { file: 'signup.html', type: 'text/html; charset=utf-8', guestOnly: true },
  '/listings': { file: 'app.html', type: 'text/html; charset=utf-8', auth: true },
  '/calendar': { file: 'app.html', type: 'text/html; charset=utf-8', auth: true },
  '/auth.css': { file: 'auth.css', type: 'text/css; charset=utf-8' },
  '/auth.js': { file: 'auth.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/enquire.css': { file: 'enquire.css', type: 'text/css; charset=utf-8' },
  '/enquire.js': { file: 'enquire.js', type: 'text/javascript; charset=utf-8' }
};
const HOME = '/listings';

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

function createApp(opts = {}) {
  const db = openDb(opts.dbPath || ':memory:');
  const studioPath = opts.studioPath || path.join(__dirname, '..', '..', 'listing-studio', 'index.html');
  const secure = !!opts.secureCookies;
  const trustProxy = !!opts.trustProxy;
  const loginByIp = A.rateLimiter(opts.ipLimit || 20, 15 * 60 * 1000);
  const loginByEmail = A.rateLimiter(opts.emailLimit || 5, 15 * 60 * 1000);
  const signupByIp = A.rateLimiter(opts.signupLimit || 10, 60 * 60 * 1000);
  const enquiryByIp = A.rateLimiter(opts.enquiryLimit || 5, 10 * 60 * 1000);
  const mailer = opts.mailer || createMailer({ apiKey: opts.resendKey, from: opts.mailFrom });
  const digestAI = opts.digestAI !== undefined ? opts.digestAI : D.createDigestAI({ apiKey: opts.anthropicKey });
  const aiByUser = A.rateLimiter(opts.digestLimit || 12, 60 * 60 * 1000);
  const digestCache = new Map(); // user id -> { key, ai, at }
  // Neighbourhood profiles: off unless providers are passed in (server.js builds them from env vars).
  const nb = opts.neighbourhood ? createNeighbourhoodService({ db,
    schools: opts.neighbourhood.schools !== undefined ? opts.neighbourhood.schools : createDoeSchools({ db }), ...opts.neighbourhood }) : null;
  if (nb && opts.neighbourhood.autoStart !== false) nb.start();
  // Rendered images: Chromium starts only when something is rendered. Files are served publicly at /media/<unguessable key>.
  const renderer = opts.renderer || createRenderer();
  const storage = opts.storage || createLocalStorage({ dir: opts.mediaDir || path.join(__dirname, '..', 'data', 'media'), publicBaseUrl: opts.publicBaseUrl || '' });
  const media = createMediaService({ db, renderer, storage });
  // Publishing: post groups and per-platform jobs. Adapters default to dry-run (writes the pack to data/outbox).
  const pubOpts = opts.publishing || {};
  const pubStore = createPublishStore(db.raw);
  const outboxDir = opts.outboxDir || path.join(__dirname, '..', 'data', 'outbox');
  const adapters = { ...Object.fromEntries(['instagram', 'facebook', 'tiktok'].map(p => [p, createDryRunAdapter(p, { outboxDir, storage })])), ...(pubOpts.adapters || {}) };
  // Guardrails block approval and publishing; live posting also needs the official SEAI BER motif (BER_ASSETS_OFFICIAL=1).
  const guardrails = pubOpts.guardrails || createGuardrails({ berOfficial: !!opts.berAssetsOfficial });
  const publishing = createPublishingService({ store: pubStore, media, now: pubOpts.now, guardrails });
  const guard = async (job, group, adapter) => guardrails.checkJob({ job, group, inputs: media.inputsFor(job.user_id, group.listing_id, { template: group.template }), live: !!(adapter && adapter.live) });
  const worker = createPublishWorker({ store: pubStore, adapters, now: pubOpts.now, guard, backoff: pubOpts.backoff, log: pubOpts.log });
  /* Listing changes: revoke approvals made on old content; a status change drafts a post group. Never fails the request. */
  const afterListingChange = (userId, listingId, status) => {
    try {
      if (status) publishing.statusEvent(userId, listingId, status);
      publishing.revalidate(userId, listingId);
    } catch (e) { console.error('publishing: after listing change', listingId, e.message); }
  };
  if (pubOpts.autoStart !== false) worker.start();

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
  const publicUser = u => ({ id: u.id, email: u.email, name: u.name, phone: u.phone || '', company: u.company || '', has_avatar: !!u.has_avatar });

  function readJson(req, maxBytes = MAX_BODY) {
    return new Promise((resolve, reject) => {
      const tooBig = () => httpError(413, 'Request body too large', { close: true });
      if (Number(req.headers['content-length']) > maxBytes) return reject(tooBig());
      let size = 0, done = false; const chunks = [];
      req.on('data', c => {
        if (done) return;
        size += c.length;
        if (size > maxBytes) { done = true; chunks.length = 0; reject(tooBig()); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (done) return;
        try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); }
        catch { reject(httpError(400, 'Invalid JSON')); }
      });
      req.on('error', reject);
    });
  }

  /* State-changing requests must come from this origin; POST bodies must be JSON. Blocks cross-site forms (CSRF). */
  function checkUnsafe(req, res) {
    if (req.method === 'POST' && !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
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
  function sendImage(res, mime, buf) {
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; sandbox" });
    res.end(buf);
  }

  /* ---------- auth handlers ---------- */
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

  function endSession(req) {
    const t = readCookie(req, COOKIE);
    if (t) db.deleteSession(A.hashToken(t));
  }

  /* ---------- signed-in API: profile, listings, images ---------- */
  async function avatarRoute(req, res, user) {
    if (req.method === 'GET') {
      const a = db.getAvatar(user.id);
      return a ? sendImage(res, a.mime, a.data) : json(res, 404, { error: 'No profile photo.' });
    }
    if (req.method === 'DELETE') { db.setAvatar(user.id, null, null); afterListingChange(user.id, null); return json(res, 200, { ok: true }); }
    const body = await readJson(req, MAX_IMAGE_BODY);
    const img = L.decodeImage(body.image, L.LIMITS.avatarBytes);
    if (img.error) return json(res, img.status || 400, { error: img.error });
    db.setAvatar(user.id, img.data, img.mime);
    afterListingChange(user.id, null);
    json(res, 200, { ok: true });
  }

  async function listingsRoute(req, res, user, listingId) {
    const m = req.method;
    if (listingId === null) {
      if (m === 'GET') return json(res, 200, { listings: db.listListings(user.id) });
      const { value, errors } = L.validateListing(await readJson(req), { creating: true });
      if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
      try {
        const created = db.createListing(user.id, value);
        if (created.address.trim()) queueNeighbourhood(created.id, user.id);
        afterListingChange(user.id, created.id, created.status); // "Just Listed" draft
        return json(res, 201, { listing: db.getListing(created.id, user.id) });
      }
      catch (e) { if (e.code === 'DUPLICATE') return json(res, 409, { error: e.message, fields: { property_id: e.message } }); throw e; }
    }
    const before = db.getListing(listingId, user.id);
    if (!before) return json(res, 404, { error: 'Listing not found.' });
    if (m === 'GET') return json(res, 200, { listing: before });
    if (m === 'DELETE') { db.deleteListing(listingId, user.id); return json(res, 200, { ok: true }); }
    const { value, errors } = L.validateListing(await readJson(req));
    if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
    try {
      db.updateListing(listingId, user.id, value);
      // A new or changed address (Eircode is read from it) refreshes the neighbourhood after a short pause.
      if (value.address !== undefined && value.address.trim() !== before.address.trim()) queueNeighbourhood(listingId, user.id, { clear: true });
      afterListingChange(user.id, listingId, value.status && value.status !== before.status ? value.status : null);
      json(res, 200, { listing: db.getListing(listingId, user.id) });
    }
    catch (e) { if (e.code === 'DUPLICATE') return json(res, 409, { error: e.message, fields: { property_id: e.message } }); throw e; }
  }

  /* Queues a neighbourhood refresh. Any problem here is logged, never passed on to the listing request. */
  function queueNeighbourhood(listingId, userId, o) {
    if (!nb) return;
    try { nb.enqueue(listingId, userId, o); } catch (e) { console.error('neighbourhood: could not queue listing', listingId, e.message); }
  }
  function neighbourhoodRoute(req, res, user, listingId) {
    const l = db.getListing(listingId, user.id);
    if (!l) return json(res, 404, { error: 'Listing not found.' });
    if (req.method === 'POST') {
      if (!nb) return json(res, 503, { error: 'Neighbourhood profiles are turned off on this server.' });
      if (!l.address.trim()) return json(res, 400, { error: 'Add an address (and ideally an Eircode) first.' });
      nb.enqueue(listingId, user.id, { delayMs: 0, force: true });
    }
    const job = nb ? nb.status(listingId) : null;
    json(res, req.method === 'POST' ? 202 : 200, {
      enabled: !!nb,
      job: job ? { status: job.status, attempts: job.attempts, next_attempt_at: job.next_attempt_at, last_error: job.last_error, updated_at: job.updated_at } : null,
      summary: l.neighbourhood_summary, generated_at: l.neighbourhood_generated_at, data: db.nbGetData(listingId, user.id)
    });
  }

  async function imagesRoute(req, res, user, listingId, imageId, url) {
    if (!db.getListing(listingId, user.id)) return json(res, 404, { error: 'Listing not found.' });
    if (imageId === null) { // POST: upload
      if (db.countImages(listingId) >= L.LIMITS.maxImages) return json(res, 400, { error: `A listing can have up to ${L.LIMITS.maxImages} images.` });
      const body = await readJson(req, MAX_IMAGE_BODY);
      const full = L.decodeImage(body.image, L.LIMITS.imageBytes);
      if (full.error) return json(res, full.status || 400, { error: full.error });
      const thumb = L.decodeImage(body.thumb, L.LIMITS.thumbBytes);
      if (thumb.error) return json(res, thumb.status || 400, { error: 'Thumbnail: ' + thumb.error });
      if (thumb.mime !== 'image/jpeg') return json(res, 400, { error: 'Thumbnail must be a JPEG.' });
      const id = db.addImage(listingId, full.mime, full.data, thumb.data, body.ai_generated === true);
      afterListingChange(user.id, listingId);
      return json(res, 201, { id, listing: db.getListing(listingId, user.id) });
    }
    if (req.method === 'PATCH') { // mark an image as AI-generated (or not): labelled on slides and in captions
      const body = await readJson(req);
      if (typeof body.ai_generated !== 'boolean') return json(res, 400, { error: 'Send ai_generated: true or false.' });
      if (!db.setImageAI(imageId, listingId, user.id, body.ai_generated)) return json(res, 404, { error: 'Image not found.' });
      afterListingChange(user.id, listingId);
      return json(res, 200, { listing: db.getListing(listingId, user.id) });
    }
    if (req.method === 'DELETE') {
      if (!db.deleteImage(imageId, listingId, user.id)) return json(res, 404, { error: 'Image not found.' });
      afterListingChange(user.id, listingId);
      return json(res, 200, { listing: db.getListing(listingId, user.id) });
    }
    const img = db.getImage(imageId, listingId, user.id);
    if (!img) return json(res, 404, { error: 'Image not found.' });
    const thumb = url.searchParams.get('size') === 'thumb';
    sendImage(res, thumb ? 'image/jpeg' : img.mime, thumb ? img.thumb : img.data);
  }

  async function postsRoute(req, res, user, postId, url) {
    const m = req.method;
    if (postId === null) {
      if (m === 'GET') {
        const num = k => { const v = Number(url.searchParams.get(k)); return url.searchParams.has(k) && Number.isFinite(v) ? v : undefined; };
        const lid = num('listing_id');
        return json(res, 200, { posts: db.listPosts(user.id, num('from'), num('to'), lid === undefined ? null : lid) });
      }
      const { value, errors } = P.validatePost(await readJson(req, MAX_POST_BODY), { creating: true });
      if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
      if (value.listing_id !== null && value.listing_id !== undefined) {
        const l = db.getListing(value.listing_id, user.id);
        if (!l) return json(res, 404, { error: 'Listing not found.' });
        if (!value.property_id) value.property_id = l.property_id;
        if (!value.address) value.address = l.address;
      }
      return json(res, 201, { post: db.createPost(user.id, value) });
    }
    if (!db.getPost(postId, user.id)) return json(res, 404, { error: 'Post not found.' });
    if (m === 'GET') return json(res, 200, { post: db.getPost(postId, user.id) });
    if (m === 'DELETE') { db.deletePost(postId, user.id); return json(res, 200, { ok: true }); }
    const { value, errors } = P.validatePost(await readJson(req));
    if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
    json(res, 200, { post: db.updatePost(postId, user.id, value) });
  }

  /* ---------- enquiries ---------- */
  async function enquiriesRoute(req, res, user, listingId) {
    if (!db.getListing(listingId, user.id)) return json(res, 404, { error: 'Listing not found.' });
    if (req.method === 'GET') return json(res, 200, { enquiries: db.listEnquiries(user.id, listingId) });
    const { value, errors } = E.validateEnquiry(await readJson(req), 'create');
    if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
    json(res, 201, { enquiry: db.createEnquiry(user.id, listingId, value) });
  }
  async function enquiryRoute(req, res, user, id) {
    if (!db.getEnquiry(id, user.id)) return json(res, 404, { error: 'Enquiry not found.' });
    if (req.method === 'DELETE') { db.deleteEnquiry(id, user.id); return json(res, 200, { ok: true }); }
    const { value, errors } = E.validateEnquiry(await readJson(req), 'update');
    if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
    json(res, 200, { enquiry: db.updateEnquiry(id, user.id, value) });
  }
  /* Sends one personalised email per selected enquiry (or records it in the outbox when email isn't set up). */
  async function emailEnquiries(req, res, user, listingId) {
    const listing = db.getListing(listingId, user.id);
    if (!listing) return json(res, 404, { error: 'Listing not found.' });
    const { value, errors } = E.validateEmailRequest(await readJson(req, 64 * 1024));
    if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
    const results = [];
    for (const id of value.ids) {
      const enq = db.getEnquiry(id, user.id);
      if (!enq || enq.listing_id !== listingId) { results.push({ id, status: 'skipped', error: 'Enquiry not found for this property.' }); continue; }
      if (!enq.email) { results.push({ id, status: 'skipped', error: 'No email address.' }); continue; }
      const vars = { name: enq.name, first_name: enq.name.split(/\s+/)[0], address: listing.address, property_id: listing.property_id,
        agent_name: user.name, agent_email: user.email };
      const subject = E.fillTemplate(value.subject, vars).replace(/[\r\n]+/g, ' ');
      const body = E.fillTemplate(value.body, vars);
      const r = await mailer.send({ to: enq.email, subject, text: body, replyTo: user.email });
      db.logEmail(user.id, listingId, enq.id, enq.email, subject, body, r.status, r.error);
      if (r.status === 'sent' && enq.status === 'new') db.updateEnquiry(enq.id, user.id, { status: 'contacted' });
      results.push({ id, status: r.status, ...(r.error ? { error: r.error } : {}) });
    }
    json(res, 200, { results, mail_configured: mailer.configured, enquiries: db.listEnquiries(user.id, listingId) });
  }
  function enquiryLinkRoute(req, res, user, listingId) {
    const l = db.getListing(listingId, user.id);
    if (!l) return json(res, 404, { error: 'Listing not found.' });
    if (req.method === 'DELETE') { db.setEnquiryToken(listingId, user.id, null); return json(res, 200, { enquiry_token: null }); }
    let token = l.enquiry_token;
    if (!token) { token = crypto.randomBytes(12).toString('base64url'); db.setEnquiryToken(listingId, user.id, token); }
    json(res, 200, { enquiry_token: token });
  }

  /* ---------- public enquiry form (no login) ---------- */
  function publicListing(token) {
    const l = db.listingByToken(token); if (!l) return null;
    const agent = db.agentName(l.user_id);
    return { l, view: { address: l.address, price: l.price, bedrooms: l.bedrooms, bathrooms: l.bathrooms, area_sqm: l.area_sqm,
      ber: l.ber, features: l.features, description: l.description, has_photo: l.images.length > 0, agent_name: agent } };
  }
  async function publicRoute(req, res, token, what) {
    const pl = publicListing(token);
    if (!pl) return json(res, 404, { error: 'This enquiry link is no longer active.' });
    if (what === 'info') return json(res, 200, { listing: pl.view });
    if (what === 'photo') {
      const img = pl.l.images.length ? db.getImage(pl.l.images[0], pl.l.id, pl.l.user_id) : null;
      return img ? sendImage(res, img.mime, img.data) : json(res, 404, { error: 'No photo.' });
    }
    const ip = clientIp(req);
    if (enquiryByIp.blocked(ip)) return json(res, 429, { error: 'Too many enquiries from this network. Please try again later.' });
    const body = await readJson(req);
    if (body.website) { enquiryByIp.hit(ip); return json(res, 201, { ok: true }); } // honeypot: bots fill hidden fields
    const { value, errors } = E.validateEnquiry(body, 'public');
    if (Object.keys(errors).length) return json(res, 400, { error: 'Check the highlighted fields.', fields: errors });
    enquiryByIp.hit(ip);
    db.createEnquiry(pl.l.user_id, pl.l.id, value);
    json(res, 201, { ok: true });
  }
  const PUBLIC_API = [
    [['GET'], /^\/api\/public\/listings\/([\w-]{16})$/, (req, res, p) => publicRoute(req, res, p[1], 'info')],
    [['GET'], /^\/api\/public\/listings\/([\w-]{16})\/photo$/, (req, res, p) => publicRoute(req, res, p[1], 'photo')],
    [['POST'], /^\/api\/public\/listings\/([\w-]{16})\/enquiries$/, (req, res, p) => publicRoute(req, res, p[1], 'enquire')]
  ];

  /* ---------- daily digest ---------- */
  async function digestRoute(req, res, user) {
    const v = D.validateRequest(await readJson(req));
    if (v.error) return json(res, 400, { error: v.error });
    const { facts, tasks } = D.buildFacts(db, user, v.value);
    const out = { generated_at: Date.now(), facts, tasks, ai: { configured: !!digestAI, model: digestAI ? D.MODEL : null } };
    if (!digestAI || v.value.skipAI) return json(res, 200, out); // ai:false = facts only, returned instantly
    // Reuse the last summary while nothing has changed (saves cost on repeat clicks); "Regenerate" forces a new one.
    const key = D.hashOf({ facts, tasks, day: v.value.bounds[0] });
    const cached = digestCache.get(user.id);
    if (cached && cached.key === key && !v.value.refresh) return json(res, 200, { ...out, ai: { ...out.ai, ...cached.ai, cached: true }, generated_at: cached.at });
    if (aiByUser.blocked(user.id)) {
      return json(res, 200, { ...out, ai: { ...out.ai, error: 'AI summary limit reached for this hour. The list below is up to date.', ...(cached ? { summary: cached.ai.summary, stale: true } : {}) } });
    }
    aiByUser.hit(user.id);
    try {
      const summary = D.cleanSummary(await digestAI(facts, tasks), facts);
      digestCache.set(user.id, { key, ai: { summary }, at: out.generated_at });
      return json(res, 200, { ...out, ai: { ...out.ai, summary } });
    } catch (err) {
      if (!err || err.code !== 'refusal') console.error('digest AI:', err && err.message);
      return json(res, 200, { ...out, ai: { ...out.ai, error: D.describeAIError(err) } });
    }
  }

  /* Renders (or reuses) the image sets for a listing, one per platform. */
  async function renderRoute(req, res, user, listingId) {
    if (!db.getListing(listingId, user.id)) return json(res, 404, { error: 'Listing not found.' });
    const body = await readJson(req);
    const platforms = Array.isArray(body.platforms) && body.platforms.length ? body.platforms : ['instagram', 'facebook', 'tiktok'];
    if (!platforms.every(p => ['instagram', 'facebook', 'tiktok'].includes(p))) return json(res, 400, { error: 'Unknown platform.' });
    const template = Number.isInteger(body.template) && body.template >= 0 && body.template <= 4 ? body.template : 0;
    try {
      const sets = {};
      for (const p of platforms) {
        const m = await media.prepare(user.id, listingId, p, { template });
        sets[p] = { set_id: m.set_id, reused: m.reused, slides: m.slides.map(({ index, kind, width, height, url }) => ({ index, kind, width, height, url })) };
      }
      json(res, 200, { sets, public_urls: storage.isPublic });
    } catch (e) {
      if (e.status) throw e;
      console.error('render:', e.message);
      json(res, 503, { error: e.message });
    }
  }

  /* Post groups ("Schedule listing"): create, edit, preview, approve, cancel; per-platform job retry. */
  async function pub(res, fn) {
    try { json(res, 200, await fn()); }
    catch (e) {
      if (!e.status) { console.error('publishing:', e); return json(res, 503, { error: e.message || 'Could not prepare the posts.' }); }
      json(res, e.status, { error: e.message, ...(e.reasons ? { reasons: e.reasons } : {}), ...(e.fields ? { fields: e.fields } : {}) });
    }
  }
  const PUB_ROUTES = [
    [['GET', 'POST'], /^\/api\/listings\/(\d{1,12})\/post-groups$/, async (req, res, u, p) => {
      if (!db.getListing(+p[1], u.id)) return json(res, 404, { error: 'Listing not found.' });
      if (req.method === 'GET') return json(res, 200, { groups: publishing.forListing(u.id, +p[1]) });
      const body = await readJson(req);
      return pub(res, async () => ({ group: publishing.create(u.id, +p[1], body) }));
    }],
    [['GET'], /^\/api\/post-groups$/, (req, res, u, p, url) => {
      const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'));
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 100 * 86400e3) return json(res, 400, { error: 'Give a from/to range of up to 100 days.' });
      json(res, 200, { groups: publishing.inRange(u.id, from, to) });
    }],
    [['GET', 'PATCH'], /^\/api\/post-groups\/(\d{1,12})$/, async (req, res, u, p) => {
      if (req.method === 'GET') return pub(res, async () => ({ group: publishing.get(u.id, +p[1]) }));
      const body = await readJson(req);
      return pub(res, async () => ({ group: publishing.update(u.id, +p[1], body) }));
    }],
    [['GET'], /^\/api\/post-groups\/(\d{1,12})\/audit$/, (req, res, u, p) => pub(res, async () => ({ audit: publishing.audit(u.id, +p[1]) }))],
    [['POST'], /^\/api\/post-groups\/(\d{1,12})\/(preview|approve|cancel)$/, async (req, res, u, p) => {
      await readJson(req);
      return pub(res, async () => ({ group: await publishing[p[2]](u.id, +p[1]) }));
    }],
    [['POST'], /^\/api\/post-jobs\/(\d{1,12})\/(retry|mark-published)$/, async (req, res, u, p) => {
      const body = await readJson(req);
      return pub(res, async () => ({ job: p[2] === 'retry' ? publishing.retry(u.id, +p[1], { confirmNotPosted: body.confirm_not_posted === true })
        : publishing.markPublished(u.id, +p[1], { externalId: typeof body.external_id === 'string' ? body.external_id.slice(0, 200) : null }) }));
    }]
  ];

  /* [method list, pattern, handler(req, res, user, params, url)] for signed-in routes. */
  const AUTHED = [
    [['GET', 'PATCH'], /^\/api\/me$/, async (req, res, u) => {
      if (req.method === 'PATCH') {
        const { value, errors } = L.validateProfile(await readJson(req));
        if (Object.keys(errors).length) return json(res, 400, { error: Object.values(errors)[0], fields: errors });
        db.updateProfile(u.id, value);
        afterListingChange(u.id, null);
        u = { ...u, ...value };
      }
      json(res, 200, { user: publicUser(u) });
    }],
    [['GET', 'POST', 'DELETE'], /^\/api\/me\/avatar$/, avatarRoute],
    [['GET', 'POST'], /^\/api\/listings$/, (req, res, u) => listingsRoute(req, res, u, null)],
    [['GET', 'PATCH', 'DELETE'], /^\/api\/listings\/(\d{1,12})$/, (req, res, u, p) => listingsRoute(req, res, u, +p[1])],
    [['POST'], /^\/api\/listings\/(\d{1,12})\/images$/, (req, res, u, p, url) => imagesRoute(req, res, u, +p[1], null, url)],
    [['GET', 'PATCH', 'DELETE'], /^\/api\/listings\/(\d{1,12})\/images\/(\d{1,12})$/, (req, res, u, p, url) => imagesRoute(req, res, u, +p[1], +p[2], url)],
    [['GET', 'POST'], /^\/api\/listings\/(\d{1,12})\/enquiries$/, (req, res, u, p) => enquiriesRoute(req, res, u, +p[1])],
    [['POST'], /^\/api\/listings\/(\d{1,12})\/enquiries\/email$/, (req, res, u, p) => emailEnquiries(req, res, u, +p[1])],
    [['POST'], /^\/api\/listings\/(\d{1,12})\/render$/, (req, res, u, p) => renderRoute(req, res, u, +p[1])],
    ...PUB_ROUTES,
    [['GET', 'POST'], /^\/api\/listings\/(\d{1,12})\/neighbourhood$/, (req, res, u, p) => neighbourhoodRoute(req, res, u, +p[1])],
    [['POST', 'DELETE'], /^\/api\/listings\/(\d{1,12})\/enquiry-link$/, (req, res, u, p) => enquiryLinkRoute(req, res, u, +p[1])],
    [['PATCH', 'DELETE'], /^\/api\/enquiries\/(\d{1,12})$/, (req, res, u, p) => enquiryRoute(req, res, u, +p[1])],
    [['POST'], /^\/api\/digest$/, (req, res, u) => digestRoute(req, res, u)],
    [['GET'], /^\/api\/mail$/, (req, res) => json(res, 200, { configured: mailer.configured, from: mailer.from })],
    [['GET', 'POST'], /^\/api\/posts$/, (req, res, u, p, url) => postsRoute(req, res, u, null, url)],
    [['GET', 'PATCH', 'DELETE'], /^\/api\/posts\/(\d{1,12})$/, (req, res, u, p, url) => postsRoute(req, res, u, +p[1], url)],
    [['GET'], /^\/api\/posts\/(\d{1,12})\/image$/, (req, res, u, p) => {
      const img = db.postImage(+p[1], u.id);
      return img ? sendImage(res, 'image/jpeg', img) : json(res, 404, { error: 'No picture for this post.' });
    }]
  ];

  /* ---------- router ---------- */
  async function handle(req, res) {
    baseHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname, m = req.method;

    if (p.startsWith('/api/')) {
      const open = { '/api/signup': signup, '/api/login': login };
      if (open[p] || p === '/api/logout') {
        if (m !== 'POST') return json(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
        if (!checkUnsafe(req, res)) return;
        if (p === '/api/logout') { endSession(req); return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) }); }
        return open[p](req, res);
      }
      for (const [methods, re, fn] of PUBLIC_API) {
        const match = re.exec(p);
        if (!match) continue;
        if (!methods.includes(m)) return json(res, 405, { error: 'Method not allowed.' }, { Allow: methods.join(', ') });
        if (m !== 'GET' && !checkUnsafe(req, res)) return;
        return fn(req, res, match);
      }
      for (const [methods, re, fn] of AUTHED) {
        const match = re.exec(p);
        if (!match) continue;
        if (!methods.includes(m)) return json(res, 405, { error: 'Method not allowed.' }, { Allow: methods.join(', ') });
        if (m !== 'GET' && !checkUnsafe(req, res)) return;
        const user = currentUser(req);
        if (!user) return json(res, 401, { error: 'Not logged in.' });
        return fn(req, res, user, match, url);
      }
      return json(res, 404, { error: 'Not found.' });
    }

    if (m !== 'GET' && m !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }

    if (p === '/' || p === '/index.html') return redirect(res, currentUser(req) ? HOME : '/login');
    if (/^\/listings\/\d{1,12}$/.test(p)) {
      if (!currentUser(req)) return redirect(res, '/login');
      return sendFile(res, path.join(PUBLIC_DIR, 'app.html'), 'text/html; charset=utf-8', { 'Content-Security-Policy': PAGE_CSP, 'Cache-Control': 'no-store' });
    }
    if (/^\/enquire\/[\w-]{16}$/.test(p)) {
      return sendFile(res, path.join(PUBLIC_DIR, 'enquire.html'), 'text/html; charset=utf-8', { 'Content-Security-Policy': PAGE_CSP });
    }
    // Rendered slide images: public (Instagram and TikTok fetch them), unguessable paths, JPEGs only.
    if (p.startsWith('/media/')) {
      const key = p.slice('/media/'.length);
      const buf = isMediaKey(key) && key.endsWith('.jpg') ? storage.read(key) : null;
      if (!buf) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'; sandbox" });
      return res.end(m === 'HEAD' ? undefined : buf);
    }
    // The studio's shared drawing code (index.html loads them relative to /studio).
    if (p === '/formats.js' || p === '/render-core.js') {
      return sendFile(res, path.join(path.dirname(studioPath), p.slice(1)), 'text/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    }
    if (p === '/studio') {
      if (!currentUser(req)) return redirect(res, '/login');
      // The property page embeds the studio's slide preview, so allow framing by this site only.
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      return sendFile(res, studioPath, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors 'self'" });
    }
    if (p === '/logout') {
      endSession(req);
      res.writeHead(302, { Location: '/login', 'Set-Cookie': sessionCookie('', 0), 'Cache-Control': 'no-store' });
      return res.end();
    }
    const f = PUBLIC_FILES[p];
    if (f) {
      if (f.guestOnly && currentUser(req)) return redirect(res, HOME);
      if (f.auth && !currentUser(req)) return redirect(res, '/login');
      return sendFile(res, path.join(PUBLIC_DIR, f.file), f.type,
        { 'Content-Security-Policy': PAGE_CSP, ...(f.auth ? { 'Cache-Control': 'no-store' } : {}) });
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
  server.on('close', () => { clearInterval(purgeTimer); if (nb) nb.stop(); worker.stop(); renderer.close().catch(() => {}); db.close(); });
  server.media = media; server.storage = storage; // exposed for tests and the publishing worker
  server.publishing = { service: publishing, worker, store: pubStore, adapters, outboxDir };
  server.neighbourhood = nb; // exposed for tests (tick, recoverAndBackfill)
  return server;
}

module.exports = { createApp };
