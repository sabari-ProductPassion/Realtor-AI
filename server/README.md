# Realtor AI server

Accounts, login and hosting for the Realtor AI tools. It uses only Node's built-in modules (`node:http`, `node:crypto`, `node:sqlite`), so there is nothing to `npm install`.

Requires **Node 22.5 or newer**.

## Run

```bash
cd server
npm start
```

Open http://127.0.0.1:3000. Signed-out visitors are sent to `/login`. After signing up or logging in, you land on **Listings**.

## The app

- **Top bar:** your profile (photo or initials). The menu lets you upload or remove a profile photo and log out.
- **Side nav:** Listings.
- **Listings:** a spreadsheet-style table of the properties you're preparing to sell, with these columns: Property ID, Property address, Bedrooms, Bathrooms, Area (m²), List price, Key features, Images, Seller name, Seller contact number.
  - Click a cell to select it. Click again, double-click, press Enter or just start typing to edit. Changes save automatically.
  - Enter saves and moves down, Tab moves right, Esc cancels, Delete clears the cell, and the arrow keys move around.
  - Property IDs are assigned automatically (P-0001, P-0002, …). You can edit them, but each must be unique within your account.
  - Prices accept `575000`, `€575,000` or `575k`. Key features are comma-separated and shown as tags.
  - Images: click the Images cell to add, view or remove photos (JPEG/PNG/WebP, up to 20 per listing, resized to 1600 px in the browser).
  - Click a column header to sort it (ascending, descending, off). Search filters by ID, address, seller, features or price.
  - Each agent sees only their own listings.
  - **Make post** (on each row, or Ctrl/⌘+Enter on any cell in the row) opens Listing Studio at `/studio?listing=<id>`. It fills in the address, price, beds, baths and area, uses your name as the agent, loads the listing's photos (up to 8) and adds the key features to the caption. Your phone and company name aren't stored on your account yet, so add them in step 4 or pick a saved brand kit.
- Listing Studio is also at `/studio` on its own (sample data).

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Interface to bind (`0.0.0.0` to expose it) |
| `DB_PATH` | `server/data/realtor-ai.db` | SQLite file (git-ignored) |
| `COOKIE_SECURE` | off | Set `1` in production behind HTTPS so the session cookie is `Secure` |
| `TRUST_PROXY` | off | Set `1` behind a reverse proxy so rate limits use `X-Forwarded-For` |

## Test

```bash
cd server
npm test
```

## Routes

| Route | Purpose |
| --- | --- |
| `GET /login`, `GET /signup` | Auth pages (redirect to `/` if already signed in) |
| `GET /` | Redirects to `/listings` (or `/login`) |
| `GET /listings` | App shell with the listings table |
| `GET /studio` | Listing Studio (`?listing=<id>` fills it from that listing) |
| `GET /logout` | End the session, back to `/login` |
| `POST /api/signup` | `{name, email, password}`. Creates the account and signs in (201) |
| `POST /api/login` | `{email, password}`. Signs in (200) or 401 |
| `POST /api/logout` | Ends the session |
| `GET /api/me` | Current user, or 401 |
| `GET/POST/DELETE /api/me/avatar` | Profile photo. POST `{image: dataURL}` (≤400 KB) |
| `GET /api/listings` | The current agent's listings |
| `POST /api/listings` | Create (any fields; `property_id` auto-assigned if blank) |
| `GET/PATCH/DELETE /api/listings/:id` | Read, update some fields, delete |
| `POST /api/listings/:id/images` | `{image, thumb}` as data URLs. Image ≤5 MB, thumbnail JPEG ≤400 KB |
| `GET/DELETE /api/listings/:id/images/:imageId` | Fetch (`?size=thumb` for the thumbnail) or delete |

All listing and image routes require a session, and they only reach listings that belong to the signed-in agent. Anyone else's listing returns 404.

## Security notes

- Passwords: scrypt (N=16384, r=8, p=1) with a random 16-byte salt per user. Minimum 8 characters.
- Sessions: a random 32-byte token in an `HttpOnly`, `SameSite=Lax` cookie, valid for 7 days. Only its SHA-256 hash is stored, so a leaked database can't be used to sign in.
- Login failures return one generic message, and unknown emails take as long as wrong passwords.
- Rate limits (in memory): 5 failed logins per email and 20 per IP every 15 minutes, and 10 sign-ups per IP per hour.
- CSRF: POST APIs accept only `application/json` from the same origin.
- Pages send a strict Content-Security-Policy. Only files on a whitelist are served.
- Uploaded images are checked against their real file signature (JPEG/PNG/WebP only, never SVG), stored in SQLite, and served with a sandboxing CSP.

## Not yet built

Password reset and email verification (both need an email provider), "remember me" options, and account settings. Rate limits reset when the server restarts.
