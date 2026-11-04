# Realtor AI server

Accounts, login and hosting for the Realtor AI tools. It uses only Node's built-in modules (`node:http`, `node:crypto`, `node:sqlite`), so there is nothing to `npm install`.

Requires **Node 22.5 or newer**.

## Run

```bash
cd server
npm start
```

Open http://127.0.0.1:3000. Signed-out visitors are sent to `/login`. After signing up or logging in, `/` serves Listing Studio.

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
| `GET /` | Listing Studio (redirects to `/login` without a session) |
| `GET /logout` | End the session, back to `/login` |
| `POST /api/signup` | `{name, email, password}`. Creates the account and signs in (201) |
| `POST /api/login` | `{email, password}`. Signs in (200) or 401 |
| `POST /api/logout` | Ends the session |
| `GET /api/me` | Current user, or 401 |

## Security notes

- Passwords: scrypt (N=16384, r=8, p=1) with a random 16-byte salt per user. Minimum 8 characters.
- Sessions: a random 32-byte token in an `HttpOnly`, `SameSite=Lax` cookie, valid for 7 days. Only its SHA-256 hash is stored, so a leaked database can't be used to sign in.
- Login failures return one generic message, and unknown emails take as long as wrong passwords.
- Rate limits (in memory): 5 failed logins per email and 20 per IP every 15 minutes, and 10 sign-ups per IP per hour.
- CSRF: POST APIs accept only `application/json` from the same origin.
- Auth pages send a strict Content-Security-Policy. Only files on a whitelist are served.

## Not yet built

Password reset and email verification (both need an email provider), "remember me" options, and account settings. Rate limits reset when the server restarts.
