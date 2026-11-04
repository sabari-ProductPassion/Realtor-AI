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
  `);

  const q = {
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)'),
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    sessionUser: db.prepare(`SELECT u.id, u.email, u.name, u.created_at FROM sessions s
                             JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
  };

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
    close: () => db.close()
  };
}

module.exports = { openDb };
