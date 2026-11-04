'use strict';
/* SQLite storage for users and sessions, using Node's built-in node:sqlite (Node 22.5+). */
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS listings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      property_id  TEXT NOT NULL,
      address      TEXT NOT NULL DEFAULT '',
      bedrooms     INTEGER,
      bathrooms    REAL,
      area_sqm     REAL,
      price        INTEGER,
      features     TEXT NOT NULL DEFAULT '[]',
      seller_name  TEXT NOT NULL DEFAULT '',
      seller_phone TEXT NOT NULL DEFAULT '',
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL,
      UNIQUE (user_id, property_id)
    );
    CREATE TABLE IF NOT EXISTS listing_images (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      mime       TEXT NOT NULL,
      data       BLOB NOT NULL,
      thumb      BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listing_images_listing ON listing_images(listing_id);
  `);
  /* Columns added after the first release. */
  const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!userCols.includes('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar BLOB');
  if (!userCols.includes('avatar_mime')) db.exec('ALTER TABLE users ADD COLUMN avatar_mime TEXT');

  const q = {
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)'),
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    sessionUser: db.prepare(`SELECT u.id, u.email, u.name, u.created_at, u.avatar IS NOT NULL AS has_avatar FROM sessions s
                             JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

    setAvatar: db.prepare('UPDATE users SET avatar = ?, avatar_mime = ? WHERE id = ?'),
    getAvatar: db.prepare('SELECT avatar AS data, avatar_mime AS mime FROM users WHERE id = ? AND avatar IS NOT NULL'),

    listListings: db.prepare('SELECT * FROM listings WHERE user_id = ? ORDER BY id'),
    getListing: db.prepare('SELECT * FROM listings WHERE id = ? AND user_id = ?'),
    propertyIds: db.prepare('SELECT property_id FROM listings WHERE user_id = ?'),
    deleteListing: db.prepare('DELETE FROM listings WHERE id = ? AND user_id = ?'),
    imagesForUser: db.prepare(`SELECT i.id, i.listing_id FROM listing_images i JOIN listings l ON l.id = i.listing_id
                               WHERE l.user_id = ? ORDER BY i.id`),
    imagesForListing: db.prepare('SELECT id FROM listing_images WHERE listing_id = ? ORDER BY id'),
    countImages: db.prepare('SELECT COUNT(*) AS n FROM listing_images WHERE listing_id = ?'),
    insertImage: db.prepare('INSERT INTO listing_images (listing_id, mime, data, thumb, created_at) VALUES (?, ?, ?, ?, ?)'),
    getImage: db.prepare(`SELECT i.mime, i.data, i.thumb FROM listing_images i JOIN listings l ON l.id = i.listing_id
                          WHERE i.id = ? AND i.listing_id = ? AND l.user_id = ?`),
    deleteImage: db.prepare(`DELETE FROM listing_images WHERE id = ? AND listing_id IN
                             (SELECT id FROM listings WHERE id = ? AND user_id = ?)`)
  };

  /* Editable listing columns. Names are fixed here, never taken from the request. */
  const LISTING_COLS = ['property_id', 'address', 'bedrooms', 'bathrooms', 'area_sqm', 'price', 'features', 'seller_name', 'seller_phone'];

  function rowToListing(r, imageIds) {
    let features = [];
    try { features = JSON.parse(r.features); } catch {}
    return {
      id: r.id, property_id: r.property_id, address: r.address, bedrooms: r.bedrooms, bathrooms: r.bathrooms,
      area_sqm: r.area_sqm, price: r.price, features, seller_name: r.seller_name, seller_phone: r.seller_phone,
      images: imageIds || [], created_at: r.created_at, updated_at: r.updated_at
    };
  }
  const toDb = (k, v) => k === 'features' ? JSON.stringify(v) : v;

  function nextPropertyId(userId) {
    let max = 0;
    for (const { property_id } of q.propertyIds.all(userId)) {
      const m = /^P-(\d+)$/.exec(property_id); if (m) max = Math.max(max, +m[1]);
    }
    return 'P-' + String(max + 1).padStart(4, '0');
  }

  function getListing(id, userId) {
    const r = q.getListing.get(id, userId);
    return r ? rowToListing(r, q.imagesForListing.all(id).map(i => i.id)) : null;
  }

  return {
    createUser(email, name, passwordHash) {
      const r = q.insertUser.run(email, name, passwordHash, Date.now());
      return { id: Number(r.lastInsertRowid), email, name };
    },
    findUserByEmail: email => q.userByEmail.get(email) || null,
    createSession: (tokenHash, userId, ttlMs) => { const now = Date.now(); q.insertSession.run(tokenHash, userId, now, now + ttlMs); },
    userForSession: tokenHash => q.sessionUser.get(tokenHash, Date.now()) || null,
    deleteSession: tokenHash => { q.deleteSession.run(tokenHash); },
    purgeExpired: () => { q.purgeSessions.run(Date.now()); },

    setAvatar: (userId, data, mime) => { q.setAvatar.run(data, mime, userId); },
    getAvatar: userId => q.getAvatar.get(userId) || null,

    listListings(userId) {
      const imgs = new Map();
      for (const { id, listing_id } of q.imagesForUser.all(userId)) {
        if (!imgs.has(listing_id)) imgs.set(listing_id, []);
        imgs.get(listing_id).push(id);
      }
      return q.listListings.all(userId).map(r => rowToListing(r, imgs.get(r.id)));
    },
    getListing,
    /* Throws an error with code 'DUPLICATE' when property_id is already used by this user. */
    createListing(userId, fields) {
      const now = Date.now(), f = { ...fields };
      if (!f.property_id) f.property_id = nextPropertyId(userId);
      const cols = LISTING_COLS.filter(c => f[c] !== undefined);
      const sql = `INSERT INTO listings (user_id, ${cols.join(', ')}, created_at, updated_at)
                   VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?)`;
      try {
        const r = db.prepare(sql).run(userId, ...cols.map(c => toDb(c, f[c])), now, now);
        return getListing(Number(r.lastInsertRowid), userId);
      } catch (e) { throw dupError(e); }
    },
    updateListing(id, userId, fields) {
      const cols = LISTING_COLS.filter(c => fields[c] !== undefined);
      if (cols.length) {
        const sql = `UPDATE listings SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`;
        try { db.prepare(sql).run(...cols.map(c => toDb(c, fields[c])), Date.now(), id, userId); }
        catch (e) { throw dupError(e); }
      }
      return getListing(id, userId);
    },
    deleteListing: (id, userId) => q.deleteListing.run(id, userId).changes > 0,

    countImages: listingId => q.countImages.get(listingId).n,
    addImage(listingId, mime, data, thumb) {
      return Number(q.insertImage.run(listingId, mime, data, thumb, Date.now()).lastInsertRowid);
    },
    getImage: (imageId, listingId, userId) => q.getImage.get(imageId, listingId, userId) || null,
    deleteImage: (imageId, listingId, userId) => q.deleteImage.run(imageId, listingId, userId).changes > 0,
    close: () => db.close()
  };
}

function dupError(e) {
  if (String(e.message).includes('UNIQUE')) return Object.assign(new Error('Property ID is already used by another listing.'), { code: 'DUPLICATE' });
  return e;
}

module.exports = { openDb };
