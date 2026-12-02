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
    CREATE TABLE IF NOT EXISTS scheduled_posts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      listing_id   INTEGER REFERENCES listings(id) ON DELETE SET NULL,
      property_id  TEXT NOT NULL DEFAULT '',
      address      TEXT NOT NULL DEFAULT '',
      scheduled_at INTEGER NOT NULL,
      caption      TEXT NOT NULL DEFAULT '',
      handle       TEXT NOT NULL DEFAULT '',
      status       TEXT NOT NULL DEFAULT 'scheduled',
      image        BLOB,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scheduled_posts_user_time ON scheduled_posts(user_id, scheduled_at);
    CREATE TABLE IF NOT EXISTS enquiries (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      listing_id        INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      name              TEXT NOT NULL,
      email             TEXT NOT NULL DEFAULT '',
      phone             TEXT NOT NULL DEFAULT '',
      message           TEXT NOT NULL DEFAULT '',
      source            TEXT NOT NULL DEFAULT 'other',
      status            TEXT NOT NULL DEFAULT 'new',
      last_emailed_at   INTEGER,
      last_email_status TEXT,
      created_at        INTEGER NOT NULL,
      updated_at        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS enquiries_listing ON enquiries(user_id, listing_id, created_at);
    CREATE TABLE IF NOT EXISTS email_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
      enquiry_id INTEGER REFERENCES enquiries(id) ON DELETE SET NULL,
      to_email   TEXT NOT NULL,
      subject    TEXT NOT NULL,
      body       TEXT NOT NULL,
      status     TEXT NOT NULL,
      error      TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  /* Columns added after the first release. */
  const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!userCols.includes('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar BLOB');
  if (!userCols.includes('avatar_mime')) db.exec('ALTER TABLE users ADD COLUMN avatar_mime TEXT');
  if (!userCols.includes('phone')) db.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");     // agent contact, used on the carousel's last slide
  if (!userCols.includes('company')) db.exec("ALTER TABLE users ADD COLUMN company TEXT NOT NULL DEFAULT ''");
  const addCols = (table, defs) => {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    for (const [name, def] of defs) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  addCols('listings', [['ber', "TEXT NOT NULL DEFAULT ''"], ['seller_email', "TEXT NOT NULL DEFAULT ''"],
    ['description', "TEXT NOT NULL DEFAULT ''"], ['enquiry_token', 'TEXT'],
    ['status', "TEXT NOT NULL DEFAULT 'Just Listed'"]]);                    // Just Listed | Price Reduced | Sale Agreed | Sold
  addCols('listing_images', [['ai_generated', 'INTEGER NOT NULL DEFAULT 0']]); // AI-made or AI-edited: labelled on slides and in captions
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS listings_enquiry_token ON listings(enquiry_token)');
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'); // server-wide values (e.g. media salt)
  /* Schedule once, publish everywhere: a post group (one "Schedule listing") with one job per platform. */
  db.exec(`CREATE TABLE IF NOT EXISTS post_groups (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      listing_id    INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      trigger       TEXT NOT NULL DEFAULT 'manual',          -- manual | status_change
      listing_status TEXT,
      template      INTEGER NOT NULL DEFAULT 0,
      scheduled_at  INTEGER,
      state         TEXT NOT NULL DEFAULT 'awaiting_approval', -- awaiting_approval | approved | cancelled
      snapshot      TEXT,                                     -- facts as approved (JSON)
      snapshot_hash TEXT,
      approved_by   INTEGER,
      approved_at   INTEGER,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS post_groups_listing ON post_groups(user_id, listing_id);
    CREATE TABLE IF NOT EXISTS post_jobs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id        INTEGER NOT NULL REFERENCES post_groups(id) ON DELETE CASCADE,
      user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform        TEXT NOT NULL,                          -- instagram | facebook | tiktok
      offset_min      INTEGER NOT NULL DEFAULT 0,
      scheduled_at    INTEGER,
      caption         TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'draft',          -- draft | scheduled | publishing | scheduled_on_platform | published | failed | needs_check | blocked | cancelled
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      external_id     TEXT,
      external_state  TEXT NOT NULL DEFAULT '{}',             -- adapter progress (e.g. Instagram container ids)
      media           TEXT,                                   -- rendered set (JSON)
      error           TEXT,
      published_at    INTEGER,
      updated_at      INTEGER NOT NULL,
      UNIQUE (group_id, platform)
    );
    CREATE INDEX IF NOT EXISTS post_jobs_due ON post_jobs(status, next_attempt_at);
    CREATE TABLE IF NOT EXISTS audit_log (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id   INTEGER,
      entity    TEXT NOT NULL,
      entity_id INTEGER,
      action    TEXT NOT NULL,
      details   TEXT NOT NULL DEFAULT '{}',
      at        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_entity ON audit_log(entity, entity_id);`);
  addCols('post_jobs', [['caption_auto', 'INTEGER NOT NULL DEFAULT 0']]); // 1 = default caption, rewritten from the listing at each preview
  /* Neighbourhood profile (generated, never user-editable) and its job state. */
  addCols('listings', [['neighbourhood_data', 'TEXT'], ['neighbourhood_summary', 'TEXT'], ['neighbourhood_generated_at', 'INTEGER']]);
  db.exec(`CREATE TABLE IF NOT EXISTS neighbourhood_jobs (
      listing_id      INTEGER PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
      user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status          TEXT NOT NULL,            -- pending | running | done | failed | not_found | skipped_no_address
      force           INTEGER NOT NULL DEFAULT 0,
      attempts        INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      input_hash      TEXT,
      last_error      TEXT,
      updated_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS neighbourhood_jobs_due ON neighbourhood_jobs(status, next_attempt_at);
    CREATE TABLE IF NOT EXISTS schools (
      roll_number TEXT PRIMARY KEY,
      level       TEXT NOT NULL,     -- primary_school | secondary_school
      name        TEXT NOT NULL,
      address     TEXT NOT NULL DEFAULT '',
      eircode     TEXT NOT NULL DEFAULT '',
      lat         REAL NOT NULL,
      lon         REAL NOT NULL,
      details     TEXT NOT NULL DEFAULT '{}',
      source_file TEXT NOT NULL DEFAULT '',
      imported_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS schools_pos ON schools(lat, lon);`);
  addCols('scheduled_posts', [['views', 'INTEGER'], ['likes', 'INTEGER'], ['comments', 'INTEGER'], ['saves', 'INTEGER'],
    ['shares', 'INTEGER'], ['stats_updated_at', 'INTEGER']]);

  const q = {
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)'),
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    sessionUser: db.prepare(`SELECT u.id, u.email, u.name, u.phone, u.company, u.created_at, u.avatar IS NOT NULL AS has_avatar FROM sessions s
                             JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

    setAvatar: db.prepare('UPDATE users SET avatar = ?, avatar_mime = ? WHERE id = ?'),
    getAvatar: db.prepare('SELECT avatar AS data, avatar_mime AS mime FROM users WHERE id = ? AND avatar IS NOT NULL'),

    listListings: db.prepare('SELECT * FROM listings WHERE user_id = ? ORDER BY id'),
    getListing: db.prepare('SELECT * FROM listings WHERE id = ? AND user_id = ?'),
    propertyIds: db.prepare('SELECT property_id FROM listings WHERE user_id = ?'),
    deleteListing: db.prepare('DELETE FROM listings WHERE id = ? AND user_id = ?'),
    imagesForUser: db.prepare(`SELECT i.id, i.listing_id, i.ai_generated FROM listing_images i JOIN listings l ON l.id = i.listing_id
                               WHERE l.user_id = ? ORDER BY i.id`),
    imagesForListing: db.prepare('SELECT id, ai_generated FROM listing_images WHERE listing_id = ? ORDER BY id'),
    countImages: db.prepare('SELECT COUNT(*) AS n FROM listing_images WHERE listing_id = ?'),
    insertImage: db.prepare('INSERT INTO listing_images (listing_id, mime, data, thumb, ai_generated, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    getImage: db.prepare(`SELECT i.mime, i.data, i.thumb, i.ai_generated FROM listing_images i JOIN listings l ON l.id = i.listing_id
                          WHERE i.id = ? AND i.listing_id = ? AND l.user_id = ?`),
    /* Scheduled posts show the linked listing's current Property ID; address is what the post was made with. */
    listPosts: db.prepare(`SELECT p.id, l.id AS listing_id, COALESCE(l.property_id, p.property_id) AS property_id,
        CASE WHEN p.address = '' THEN COALESCE(l.address, '') ELSE p.address END AS address,
        p.scheduled_at, p.caption, p.handle, p.status, p.views, p.likes, p.comments, p.saves, p.shares, p.stats_updated_at,
        (p.image IS NOT NULL OR EXISTS (SELECT 1 FROM listing_images i WHERE i.listing_id = l.id)) AS has_image
      FROM scheduled_posts p LEFT JOIN listings l ON l.id = p.listing_id AND l.user_id = p.user_id
      WHERE p.user_id = ? AND p.scheduled_at >= ? AND p.scheduled_at < ? AND (? IS NULL OR p.listing_id = ?)
      ORDER BY p.scheduled_at, p.id`),
    getPostRow: db.prepare('SELECT id, scheduled_at FROM scheduled_posts WHERE id = ? AND user_id = ?'),
    insertPost: db.prepare(`INSERT INTO scheduled_posts (user_id, listing_id, property_id, address, scheduled_at, caption, handle, status, image, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    deletePost: db.prepare('DELETE FROM scheduled_posts WHERE id = ? AND user_id = ?'),
    postImage: db.prepare('SELECT image FROM scheduled_posts WHERE id = ? AND user_id = ? AND image IS NOT NULL'),
    postListingCover: db.prepare(`SELECT i.thumb FROM scheduled_posts p JOIN listings l ON l.id = p.listing_id AND l.user_id = p.user_id
                                  JOIN listing_images i ON i.listing_id = l.id WHERE p.id = ? AND p.user_id = ? ORDER BY i.id LIMIT 1`),
    deleteImage: db.prepare(`DELETE FROM listing_images WHERE id = ? AND listing_id IN
                             (SELECT id FROM listings WHERE id = ? AND user_id = ?)`),

    setToken: db.prepare('UPDATE listings SET enquiry_token = ? WHERE id = ? AND user_id = ?'),
    byToken: db.prepare('SELECT * FROM listings WHERE enquiry_token = ?'),
    listEnquiries: db.prepare('SELECT * FROM enquiries WHERE user_id = ? AND listing_id = ? ORDER BY created_at DESC, id DESC'),
    getEnquiry: db.prepare('SELECT * FROM enquiries WHERE id = ? AND user_id = ?'),
    insertEnquiry: db.prepare(`INSERT INTO enquiries (user_id, listing_id, name, email, phone, message, source, status, created_at, updated_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`),
    deleteEnquiry: db.prepare('DELETE FROM enquiries WHERE id = ? AND user_id = ?'),
    markEmailed: db.prepare('UPDATE enquiries SET last_emailed_at = ?, last_email_status = ?, updated_at = ? WHERE id = ? AND user_id = ?'),
    insertEmail: db.prepare(`INSERT INTO email_log (user_id, listing_id, enquiry_id, to_email, subject, body, status, error, created_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  };

  /* Editable listing columns. Names are fixed here, never taken from the request. */
  const LISTING_COLS = ['property_id', 'address', 'bedrooms', 'bathrooms', 'area_sqm', 'price', 'features', 'seller_name', 'seller_phone',
    'ber', 'seller_email', 'description', 'status'];

  function rowToListing(r, imageRows) {
    const rows = imageRows || [];
    let features = [];
    try { features = JSON.parse(r.features); } catch {}
    return {
      id: r.id, property_id: r.property_id, address: r.address, bedrooms: r.bedrooms, bathrooms: r.bathrooms,
      area_sqm: r.area_sqm, price: r.price, features, seller_name: r.seller_name, seller_phone: r.seller_phone,
      ber: r.ber, status: r.status || 'Just Listed', seller_email: r.seller_email, description: r.description, enquiry_token: r.enquiry_token || null,
      neighbourhood_summary: r.neighbourhood_summary || null, neighbourhood_generated_at: r.neighbourhood_generated_at || null,
      images: rows.map(i => i.id), ai_images: rows.filter(i => i.ai_generated).map(i => i.id), created_at: r.created_at, updated_at: r.updated_at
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
    return r ? rowToListing(r, q.imagesForListing.all(id)) : null;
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
    getUserById: id => db.prepare('SELECT id, email, name, phone, company FROM users WHERE id = ?').get(id) || null,
    getSetting: key => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) || {}).value || null,
    setSetting(key, value) { db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value); return value; },
    updateProfile(userId, f) {
      const cols = ['name', 'phone', 'company'].filter(c => f[c] !== undefined);
      if (cols.length) db.prepare(`UPDATE users SET ${cols.map(c => c + ' = ?').join(', ')} WHERE id = ?`).run(...cols.map(c => f[c]), userId);
    },
    getAvatar: userId => q.getAvatar.get(userId) || null,

    listListings(userId) {
      const imgs = new Map();
      for (const i of q.imagesForUser.all(userId)) {
        if (!imgs.has(i.listing_id)) imgs.set(i.listing_id, []);
        imgs.get(i.listing_id).push(i);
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
    addImage(listingId, mime, data, thumb, aiGenerated = false) {
      return Number(q.insertImage.run(listingId, mime, data, thumb, aiGenerated ? 1 : 0, Date.now()).lastInsertRowid);
    },
    getImage: (imageId, listingId, userId) => q.getImage.get(imageId, listingId, userId) || null,
    deleteImage: (imageId, listingId, userId) => q.deleteImage.run(imageId, listingId, userId).changes > 0,
    setImageAI: (imageId, listingId, userId, on) => db.prepare(`UPDATE listing_images SET ai_generated = ? WHERE id = ? AND listing_id IN
      (SELECT id FROM listings WHERE id = ? AND user_id = ?)`).run(on ? 1 : 0, imageId, listingId, listingId, userId).changes > 0,

    listPosts(userId, from = 0, to = 8.64e15, listingId = null) {
      return q.listPosts.all(userId, from, to, listingId, listingId).map(p => ({ ...p, has_image: !!p.has_image }));
    },
    getPost(id, userId) {
      const r = q.getPostRow.get(id, userId); if (!r) return null;
      return this.listPosts(userId, r.scheduled_at, r.scheduled_at + 1).find(p => p.id === id) || null;
    },
    createPost(userId, f) {
      const now = Date.now();
      const r = q.insertPost.run(userId, f.listing_id ?? null, f.property_id || '', f.address || '', f.scheduled_at,
        f.caption || '', f.handle || '', f.status || 'scheduled', f.image || null, now, now);
      return this.getPost(Number(r.lastInsertRowid), userId);
    },
    updatePost(id, userId, f) {
      const cols = ['scheduled_at', 'caption', 'handle', 'status', 'address', 'property_id',
        'views', 'likes', 'comments', 'saves', 'shares'].filter(c => f[c] !== undefined);
      if (['views', 'likes', 'comments', 'saves', 'shares'].some(c => f[c] !== undefined)) { cols.push('stats_updated_at'); f = { ...f, stats_updated_at: Date.now() }; }
      if (cols.length) {
        db.prepare(`UPDATE scheduled_posts SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`)
          .run(...cols.map(c => f[c]), Date.now(), id, userId);
      }
      return this.getPost(id, userId);
    },
    deletePost: (id, userId) => q.deletePost.run(id, userId).changes > 0,
    /* The post's own picture, else the linked listing's cover thumbnail. */
    postImage(id, userId) {
      const own = q.postImage.get(id, userId); if (own) return own.image;
      const cover = q.postListingCover.get(id, userId); return cover ? cover.thumb : null;
    },

    /* ---------- public enquiry link ---------- */
    setEnquiryToken: (listingId, userId, token) => q.setToken.run(token, listingId, userId).changes > 0,
    listingByToken(token) { const r = q.byToken.get(token); return r ? { ...getListing(r.id, r.user_id), user_id: r.user_id } : null; },

    agentName: userId => (db.prepare('SELECT name FROM users WHERE id = ?').get(userId) || {}).name || '',

    /* ---------- enquiries ---------- */
    listEnquiries: (userId, listingId) => q.listEnquiries.all(userId, listingId),
    allEnquiries: userId => db.prepare('SELECT * FROM enquiries WHERE user_id = ? ORDER BY created_at DESC').all(userId),
    getEnquiry: (id, userId) => q.getEnquiry.get(id, userId) || null,
    createEnquiry(userId, listingId, f) {
      const now = Date.now();
      const r = q.insertEnquiry.run(userId, listingId, f.name, f.email || '', f.phone || '', f.message || '', f.source || 'other', now, now);
      return q.getEnquiry.get(Number(r.lastInsertRowid), userId);
    },
    updateEnquiry(id, userId, f) {
      const cols = ['name', 'email', 'phone', 'message', 'source', 'status'].filter(c => f[c] !== undefined);
      if (cols.length) {
        db.prepare(`UPDATE enquiries SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`)
          .run(...cols.map(c => f[c]), Date.now(), id, userId);
      }
      return q.getEnquiry.get(id, userId) || null;
    },
    deleteEnquiry: (id, userId) => q.deleteEnquiry.run(id, userId).changes > 0,
    logEmail(userId, listingId, enquiryId, to, subject, body, status, error) {
      const now = Date.now();
      q.insertEmail.run(userId, listingId, enquiryId, to, subject, body, status, error || null, now);
      if (enquiryId) q.markEmailed.run(now, status, now, enquiryId, userId);
    },

    /* ---------- neighbourhood ---------- */
    nbGetJob: listingId => db.prepare('SELECT * FROM neighbourhood_jobs WHERE listing_id = ?').get(listingId) || null,
    nbGetData(listingId, userId) {
      const r = db.prepare('SELECT neighbourhood_data AS d FROM listings WHERE id = ? AND user_id = ?').get(listingId, userId);
      if (!r || !r.d) return null;
      try { return JSON.parse(r.d); } catch { return null; }
    },
    /* Insert or re-queue. A new trigger resets attempts; `force` sticks until the job runs. */
    nbUpsertJob(listingId, userId, at, force) {
      db.prepare(`INSERT INTO neighbourhood_jobs (listing_id, user_id, status, force, attempts, next_attempt_at, updated_at)
                  VALUES (?, ?, 'pending', ?, 0, ?, ?)
                  ON CONFLICT(listing_id) DO UPDATE SET status = 'pending', force = MAX(force, excluded.force), attempts = 0,
                    next_attempt_at = excluded.next_attempt_at, last_error = NULL, updated_at = excluded.updated_at`)
        .run(listingId, userId, force ? 1 : 0, at, Date.now());
    },
    /* Atomically take the next due job (single process, but keep it a guarded update anyway). */
    nbClaimDue(now) {
      const j = db.prepare(`SELECT * FROM neighbourhood_jobs WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 1`).get(now);
      if (!j) return null;
      const r = db.prepare(`UPDATE neighbourhood_jobs SET status = 'running', force = 0, updated_at = ? WHERE listing_id = ? AND status = 'pending'`).run(now, j.listing_id);
      return r.changes ? { ...j, force: !!j.force } : null;
    },
    nbStillRunning: listingId => !!db.prepare(`SELECT 1 FROM neighbourhood_jobs WHERE listing_id = ? AND status = 'running'`).get(listingId),
    nbFinish(listingId, status, hash, error) {
      db.prepare(`UPDATE neighbourhood_jobs SET status = ?, input_hash = ?, last_error = ?, updated_at = ? WHERE listing_id = ? AND status = 'running'`)
        .run(status, hash, error, Date.now(), listingId);
    },
    nbRetry(listingId, attempts, at, error) {
      db.prepare(`UPDATE neighbourhood_jobs SET status = 'pending', attempts = ?, next_attempt_at = ?, last_error = ?, updated_at = ? WHERE listing_id = ? AND status = 'running'`)
        .run(attempts, at, error, Date.now(), listingId);
    },
    nbDeleteJob: listingId => { db.prepare('DELETE FROM neighbourhood_jobs WHERE listing_id = ?').run(listingId); },
    nbResetRunning: now => { db.prepare(`UPDATE neighbourhood_jobs SET status = 'pending', next_attempt_at = ? WHERE status = 'running'`).run(now); },
    /* Listings with an address and either no profile, or one built by an older pipeline version, that
       aren't already queued or running. */
    /* schoolsVersion: the current official school import, or null when none is loaded. Profiles built from
       OpenStreetMap schools or an older import are rebuilt. */
    nbListingsNeedingProfile: (version = 0, schoolsVersion = null) => db.prepare(`SELECT l.id, l.user_id FROM listings l LEFT JOIN neighbourhood_jobs j ON j.listing_id = l.id
      WHERE TRIM(l.address) != ''
        AND (l.neighbourhood_generated_at IS NULL OR COALESCE(json_extract(l.neighbourhood_data, '$.version'), 0) < ?
             OR (? IS NOT NULL AND COALESCE(json_extract(l.neighbourhood_data, '$.schools_version'), '') != ?))
        AND (j.listing_id IS NULL OR j.status NOT IN ('pending', 'running'))
      ORDER BY l.id`).all(version, schoolsVersion, schoolsVersion),

    /* ---------- official school lists (shared reference data, not per agent) ---------- */
    schoolsCount: () => db.prepare('SELECT COUNT(*) AS n FROM schools').get().n,
    schoolsMeta: () => db.prepare('SELECT level, COUNT(*) AS n, MAX(imported_at) AS imported_at, MAX(source_file) AS source_file FROM schools GROUP BY level').all(),
    schoolsInBox: (minLat, maxLat, minLon, maxLon) => db.prepare('SELECT * FROM schools WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?').all(minLat, maxLat, minLon, maxLon),
    /* Replaces every school of one level in a single transaction. */
    replaceSchools(level, rows, sourceFile, at) {
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM schools WHERE level = ?').run(level);
        const ins = db.prepare(`INSERT OR REPLACE INTO schools (roll_number, level, name, address, eircode, lat, lon, details, source_file, imported_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of rows) ins.run(r.roll_number, level, r.name, r.address || '', r.eircode || '', r.lat, r.lon, JSON.stringify(r.details || {}), sourceFile, at);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    /* Saving a profile doesn't touch updated_at: it isn't an edit by the agent. */
    nbSaveProfile(listingId, userId, data, summary, at) {
      db.prepare('UPDATE listings SET neighbourhood_data = ?, neighbourhood_summary = ?, neighbourhood_generated_at = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(data), summary, at, listingId, userId);
    },
    nbClearProfile(listingId, userId) {
      db.prepare('UPDATE listings SET neighbourhood_data = NULL, neighbourhood_summary = NULL, neighbourhood_generated_at = NULL WHERE id = ? AND user_id = ?').run(listingId, userId);
    },

    /* ---------- post groups, jobs, audit ---------- */
    raw: db, // for the publishing module's queries (see src/publish/store.js)
    close: () => db.close()
  };
}

function dupError(e) {
  if (String(e.message).includes('UNIQUE')) return Object.assign(new Error('Property ID is already used by another listing.'), { code: 'DUPLICATE' });
  return e;
}

module.exports = { openDb };
