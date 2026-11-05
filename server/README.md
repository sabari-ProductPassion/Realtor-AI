# Realtor AI server

Accounts, login and hosting for the Realtor AI tools. It uses Node's built-in modules (`node:http`, `node:crypto`, `node:sqlite`). The one npm dependency is the official Anthropic SDK (`@anthropic-ai/sdk`), used only for the AI daily digest.

Requires **Node 22.5 or newer**.

## Run

```bash
cd server
npm install
npm start
```

`npm install` is only needed for the AI summary. Without it, and without `ANTHROPIC_API_KEY`, everything else still runs.

Open http://127.0.0.1:3000. Signed-out visitors are sent to `/login`. After signing up or logging in, you land on **Listings**.

## The app

- **Top bar:** your profile (photo or initials). The menu lets you upload or remove a profile photo and log out.
- **Side nav:** Listings and Calendar.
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
- **Property page** (`/listings/<id>`): click a Property ID in the table, or press Shift+Enter on a row.
  - **Photos** at the top. Click one to view it, or "Show all" to manage them.
  - **Header:** address, **BER** badge (click it to change), guide price, beds, baths and area, key features, and an editable description that saves when you click away.
  - **Social post insights:** totals for views, likes, comments, saves and shares, plus a table of this property's posts. Instagram isn't connected, so you type each post's numbers from Instagram Insights.
  - **Enquiries:** everyone interested in the property, with source, received time, a status you can change (New, Contacted, Viewing booked, Closed) and the last email sent. Filter by status, add one by hand, or delete. Tick people and choose **Email … about a viewing** to send each a personalised email (`{first_name}`, `{address}`, `{agent_name}`). People without an email address are skipped, and a successful send moves them from New to Contacted.
  - **Sidebar:**
    - **Seller:** name, phone and email, with Call/Email links and Edit.
    - **Buyer enquiry form:** creates a public link (`/enquire/<code>`) showing the photo, address, price, BER, features and description, plus a viewing request form. Submissions arrive as enquiries. Seller details are never shown. You can turn the link off at any time.
    - **Listing facts.**
- **Daily digest** (button next to your profile picture): a side panel with:
  - An **AI summary** (headline, a few sentences, and up to 5 priorities linking to the property) written by Claude (`claude-opus-5-5`, low effort, structured output, server-side refusal fallback).
  - Exact counts and lists worked out from your data: **Overdue** (posts past their time, enquiries waiting over 24 h), **Today** (posts to publish, new enquiries to answer, failed or undelivered emails), **Tomorrow** (scheduled posts), **Enquiries by property** (new, last 24 h, viewings booked, open) and **Listing gaps** (missing photos, price, BER or seller contact).
  - The lists show straight away and the AI summary fills in after. The summary is reused while nothing has changed; **Regenerate** forces a new one (max 12 AI calls per agent per hour).
  - Without `ANTHROPIC_API_KEY`, the panel says the AI summary is off and still shows the lists.
  - Only property IDs, addresses, times, counts and buyers' first names are sent to Claude. No emails, phone numbers, surnames, messages or seller details.
- **Neighbourhood** (property page): built in the background when a listing's address is set or changed (after a 10-second pause). When the server starts, it also queues every listing whose profile is missing, from an older version, or built before the current school lists were imported.
  - The address is located with OpenStreetMap Nominatim, recording how confident the match is (high/medium/low). Search order:
    1. An Eircode written in the address.
    2. The full address ("Co." read as "County"; apartment/unit lines and "Ireland" dropped).
    3. The address without the house number.
    4. Coarser versions, dropping lines from the front (e.g. an unknown townland) down to the town.

    County-only matches aren't used. When nothing matches, the page lists the searches tried. To see exactly what Nominatim returns for an address:
    ```bash
    npm run geocode -- "14 Maple Avenue, Stillorgan, Co. Dublin, A94 X2Y7"
    ```
  - Within 2 km it finds, in three groups:
    - **Education:** primary and secondary schools, plus colleges and universities. Schools come from the Department of Education lists when imported (see below); otherwise from OpenStreetMap, split by level as well as tags and names allow, with an "Other schools" group.
    - **Shops and food:** grocery stores (Tesco, Lidl, Aldi, SuperValu, Centra, Dunnes and others, recognised by brand), coffee shops, and restaurants (including fast food).
    - **Activity and community:** gyms, playgrounds, parks and community centres. Unnamed playgrounds and parks, common in OpenStreetMap, are kept as "Unnamed playground" or "Unnamed park"; playgrounds are summarised as a count plus the nearest. Parks and playgrounds are measured to the nearest edge of their outline.
  - Duplicates are merged, **walking distances** come from Valhalla (straight-line if unavailable), and the nearest 5 per category are kept.
  - Saved on the listing as `neighbourhood_data` (JSON), `neighbourhood_summary` (template text, no AI yet) and `neighbourhood_generated_at`. The page shows the summary, each category with links to OpenStreetMap, and a Regenerate button.
  - Jobs live in the `neighbourhood_jobs` table and run one at a time. Unchanged addresses are skipped, failures retry after 1, 5 and 30 minutes, a not-found address isn't retried, and listing saves never wait for or fail because of a job.
  - Places can be up to 2 km away in a straight line, so a few walking distances come out slightly over 2 km.

### Official school lists (Department of Education)

Download the primary and post-primary school lists (data.gov.ie / gov.ie, "Data on individual schools"), save each as CSV, then import:

```bash
cd server
npm run import-schools -- --level primary primary.csv --level post-primary post-primary.csv
```

- Columns are matched by name, not position, and title rows above the table are skipped. It needs a roll number, a school name, and coordinates, either latitude/longitude or ITM easting/northing (converted automatically). Address, county and Eircode are kept when present. Nothing else is stored (no ethos, gender, DEIS or pupil numbers).
- If a needed column is missing, the import stops and prints the headers it found. A file with Eircodes but no coordinates can't be imported without a geocoder that resolves Eircodes.
- Each level switches to official data on its own. The 2025/26 post-primary list has `School Latitude`/`School Longitude` and imports directly; the 2025/26 primary list has only Eircodes, so primary schools stay on OpenStreetMap for now. OpenStreetMap schools that match an official school by name are dropped as duplicates.
- Special schools are skipped (by the type column, or by name); `--include-special` keeps them. `--dry-run` checks a file without writing. Each `--level` replaces that level's schools.
- Restart the server afterwards: profiles are rebuilt with the official lists, and again whenever a newer list is imported. The page doesn't show a separate credit for the school lists.
- **Instagram carousel** (property page): prepared automatically from the listing's current data.
  - A checklist shows what's in place: address, at least one photo, the neighbourhood profile, and your phone and company. The section shows **Ready** once the listing has an address and a photo and the neighbourhood profile has finished (or isn't available for the address).
  - When ready, a preview of the slides is shown: cover, extra photos (up to 8 in total), the **neighbourhood slide** (nearest primary school, nearest secondary school and up to 3 grocery stores with walking times, credited to OpenStreetMap), then the **contact slide**.
  - Clicking a slide opens it in Listing Studio, where the template can be changed and slides exported or scheduled. Nothing is stored as images; the slides are drawn from the latest data each time.
  - Your name, phone, company and profile photo for the contact slide come from **Edit profile** (top-right menu).
- **Calendar** (`/calendar`): posts you schedule in Listing Studio (step 5, **Add to schedule**) are saved to your account and appear here.
  - Month, week and day views, with Today and previous/next buttons. The view you pick is remembered.
  - Each post shows its time, Property ID and address. Posts that are past their time and not marked as posted are flagged in red.
  - Clicking a post opens a pop-up with the house picture, Property ID, address, date and time, status and Instagram account. From there you can mark it as posted, open its listing in the studio, or delete it.
  - Clicking a date (month view) or a day header (week view) opens that day.
  - The picture is the cover photo as it was when you scheduled the post, or else the listing's first photo.
  - Removing a post or marking it as posted in the studio's queue updates the Calendar too.
  - Deleting a listing keeps its scheduled posts, along with the Property ID and address they were made with.

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Interface to bind (`0.0.0.0` to expose it) |
| `DB_PATH` | `server/data/realtor-ai.db` | SQLite file (git-ignored) |
| `COOKIE_SECURE` | off | Set `1` in production behind HTTPS so the session cookie is `Secure` |
| `TRUST_PROXY` | off | Set `1` behind a reverse proxy so rate limits use `X-Forwarded-For` |
| `ANTHROPIC_API_KEY` | unset | Claude API key ([console.anthropic.com](https://console.anthropic.com)). Turns on the AI summary in the daily digest |
| `NEIGHBOURHOOD_ENABLED` | on | Set `0` to turn neighbourhood profiles off |
| `NEIGHBOURHOOD_CONTACT` | unset (warns) | Your email or site URL, sent in the User-Agent. The public OpenStreetMap services ask for this |
| `NOMINATIM_URL` | `https://nominatim.openstreetmap.org` | Geocoder (address → coordinates) |
| `OVERPASS_URL` | `https://overpass-api.de/api/interpreter` | Places search |
| `VALHALLA_URL` | `https://valhalla1.openstreetmap.de` | Walking distances. Set to an empty string to use straight-line distances |
| `RESEND_API_KEY` | unset | API key from [Resend](https://resend.com). Turns on real email sending |
| `MAIL_FROM` | unset | Sender address on a domain verified in Resend, e.g. `Harbour & Hill <viewings@harbourhill.ie>` |

Without `RESEND_API_KEY` and `MAIL_FROM`, viewing emails aren't delivered. They're saved to an outbox (and printed in the server log), and the app says so. The "Open in my email app" button always works.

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
| `GET /calendar` | App shell, Calendar view |
| `GET /listings/:id` | App shell, property page |
| `GET /enquire/:code` | Public enquiry form (no login) |
| `GET /logout` | End the session, back to `/login` |
| `POST /api/signup` | `{name, email, password}`. Creates the account and signs in (201) |
| `POST /api/login` | `{email, password}`. Signs in (200) or 401 |
| `POST /api/logout` | Ends the session |
| `GET /api/me` | Current user (name, email, phone, company, has_avatar), or 401 |
| `PATCH /api/me` | Update `name`, `phone`, `company` |
| `GET/POST/DELETE /api/me/avatar` | Profile photo. POST `{image: dataURL}` (≤400 KB) |
| `GET /api/listings` | The current agent's listings |
| `POST /api/listings` | Create (any fields; `property_id` auto-assigned if blank) |
| `GET/PATCH/DELETE /api/listings/:id` | Read, update some fields, delete |
| `POST /api/listings/:id/images` | `{image, thumb}` as data URLs. Image ≤5 MB, thumbnail JPEG ≤400 KB |
| `GET/DELETE /api/listings/:id/images/:imageId` | Fetch (`?size=thumb` for the thumbnail) or delete |
| `GET /api/posts?from=&to=` | Scheduled posts (times in ms since epoch; range optional) |
| `POST /api/posts` | `{scheduled_at, listing_id?, property_id?, address?, caption?, handle?, image?}`. With `listing_id`, the ID and address default to the listing's |
| `GET/PATCH/DELETE /api/posts/:id` | Read, update (`status` scheduled/posted, `scheduled_at`, caption, handle), delete |
| `GET /api/posts/:id/image` | The post's picture, or the listing's cover thumbnail |
| `GET /api/posts?listing_id=` | Posts for one listing. PATCH a post with `views`, `likes`, `comments`, `saves`, `shares` to record stats |
| `GET/POST /api/listings/:id/enquiries` | List, or add one by hand (`name` + `email` or `phone`, `message`, `source`) |
| `PATCH/DELETE /api/enquiries/:id` | Update (e.g. `status`) or delete |
| `POST /api/listings/:id/enquiries/email` | `{enquiry_ids, subject, body}`. Sends one email per enquiry; returns each result (`sent`/`outbox`/`failed`/`skipped`) |
| `POST/DELETE /api/listings/:id/enquiry-link` | Create (or return) / turn off the public enquiry link |
| `GET /api/mail` | Whether email sending is configured |
| `GET/POST /api/listings/:id/neighbourhood` | Status, data and summary. POST regenerates now (202) |
| `POST /api/digest` | `{tz, bounds: [today, tomorrow, day after] start times, refresh?, ai?}` → `{facts, tasks, ai: {configured, summary?, error?, cached?}}`. `ai: false` skips the AI call |
| `GET /api/public/listings/:code` (+ `/photo`), `POST …/enquiries` | Public form data and submission (no login; rate limited to 5 per 10 min per IP; hidden honeypot field) |

All listing and image routes require a session, and they only reach listings that belong to the signed-in agent. Anyone else's listing returns 404.

## Security notes

- Passwords: scrypt (N=16384, r=8, p=1) with a random 16-byte salt per user. Minimum 8 characters.
- Sessions: a random 32-byte token in an `HttpOnly`, `SameSite=Lax` cookie, valid for 7 days. Only its SHA-256 hash is stored, so a leaked database can't be used to sign in.
- Login failures return one generic message, and unknown emails take as long as wrong passwords.
- Rate limits (in memory): 5 failed logins per email and 20 per IP every 15 minutes, and 10 sign-ups per IP per hour.
- CSRF: POST APIs accept only `application/json` from the same origin.
- Pages send a strict Content-Security-Policy. Only files on a whitelist are served.
- Neighbourhood data comes from OpenStreetMap (© OpenStreetMap contributors, ODbL) and the page credits it. Requests identify the app via `NEIGHBOURHOOD_CONTACT`, go one at a time, and space Nominatim calls at least 1.1 s apart, per the public servers' usage policies.
- The public enquiry page shows only marketing details (never seller info), uses unguessable 16-character codes that can be turned off, and accepts same-origin JSON only.
- Viewing emails go out one per recipient (no shared To/CC), with the subject's line breaks stripped and Reply-To set to the agent.
- Uploaded images are checked against their real file signature (JPEG/PNG/WebP only, never SVG), stored in SQLite, and served with a sandboxing CSP.

## Not yet built

Password reset and email verification (the email provider above could power them), Instagram API for real post insights, "remember me" options, and account settings. Rate limits reset when the server restarts.
