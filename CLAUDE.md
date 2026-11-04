# Realtor AI

Monorepo of tools for estate agents.

- `listing-studio/`: single-file Instagram carousel builder for listings. Read `listing-studio/CLAUDE.md` before changing it.
- `server/`: Node 22.5+ backend with no dependencies (built-in `node:http`, `node:sqlite`, `node:crypto`). It handles accounts, login and sessions, the Listings table (`/listings`), the Calendar of scheduled posts (`/calendar`), and Listing Studio (`/studio`), all behind login. Run `npm test` in `server/` after changing it. Code: `src/app.js` (routes), `src/auth.js` (hashing, tokens, rate limits), `src/listings.js` (field/image validation), `src/posts.js` (scheduled post validation), `src/enquiries.js` (enquiry/email validation, templates), `src/mail.js` (Resend email, or outbox when unset), `src/db.js` (schema). Pages in `public/`: `app.html/.css/.js` is the shell (client-side routing between `/listings`, `/listings/:id` property pages and `/calendar`) plus the grid (plain JS; columns are defined in `COLS` in `app.js`) and the calendar, `login`/`signup` are the auth pages, and `enquire.html/.css/.js` is the public enquiry form (no login: never expose seller fields there). Every listing, post and enquiry query must be scoped by `user_id`.

Keep each tool runnable by opening its `index.html` directly (no build step) unless a change deliberately adds one.
