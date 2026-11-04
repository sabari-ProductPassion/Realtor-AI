# Realtor AI

Monorepo of tools for estate agents.

- `listing-studio/`: single-file Instagram carousel builder for listings. Read `listing-studio/CLAUDE.md` before changing it.
- `server/`: Node 22.5+ backend with no dependencies (built-in `node:http`, `node:sqlite`, `node:crypto`). It handles accounts, login and sessions, and serves Listing Studio at `/` behind login. Run `npm test` in `server/` after changing it. Code: `src/app.js` (routes), `src/auth.js` (hashing, tokens, rate limits), `src/db.js` (schema). Pages in `public/`.

Keep each tool runnable by opening its `index.html` directly (no build step) unless a change deliberately adds one.
