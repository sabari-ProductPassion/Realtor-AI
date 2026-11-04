'use strict';
/* Password hashing (scrypt), session tokens and a small in-memory rate limiter. */
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(key, expected);
}

/* Used when the email is unknown, so a failed login takes as long as a wrong password. */
let dummyHash = null;
async function burnTime(password) {
  if (!dummyHash) dummyHash = await hashPassword('not-a-real-password');
  await verifyPassword(password, dummyHash);
}

const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');

/* Fixed-window counter: allow `limit` hits per key per `windowMs`. */
function rateLimiter(limit, windowMs) {
  const hits = new Map();
  return {
    blocked(key) {
      const e = hits.get(key);
      if (!e || e.reset <= Date.now()) return false;
      return e.count >= limit;
    },
    hit(key) {
      const now = Date.now(), e = hits.get(key);
      if (!e || e.reset <= now) hits.set(key, { count: 1, reset: now + windowMs });
      else e.count++;
      if (hits.size > 10000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    },
    clear(key) { hits.delete(key); }
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function validateSignup({ name, email, password }) {
  const errors = {};
  name = typeof name === 'string' ? name.trim() : '';
  email = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!name) errors.name = 'Enter your name.';
  else if (name.length > 100) errors.name = 'Name must be 100 characters or fewer.';
  if (!EMAIL_RE.test(email) || email.length > 254) errors.email = 'Enter a valid email address.';
  if (typeof password !== 'string' || password.length < 8) errors.password = 'Password must be at least 8 characters.';
  else if (password.length > 200) errors.password = 'Password must be 200 characters or fewer.';
  return { errors, value: { name, email, password } };
}

module.exports = { hashPassword, verifyPassword, burnTime, newToken, hashToken, rateLimiter, validateSignup };
