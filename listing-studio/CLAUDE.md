# Listing Studio

Single-file web app that builds Instagram carousel posts (1080x1350, 4:5) for property listings.
Open `index.html` in a browser; no build step. Dependencies: JSZip (CDN) and Google Fonts (Archivo, Manrope, DM Serif Display, Figtree).

## Structure of index.html (inline <script>, in order)
- State `S`, helpers (cover-crop, rounded rects, text wrapping, colour maths)
- Sheet import: `parseSheet` (paste/CSV, header aliases in `ALIASES`)
- `sampleArt(v)`: drawn placeholder photos (no external images)
- Templates `T1..T5` (`TEMPLATES` array): each is `{name, cover, photo, contact}` drawing on a 2D canvas. `contactSlide` is the shared last slide.
- `slideList()` / `drawSlide()`: cover + one slide per extra photo + contact
- UI wiring, export (PNG / ZIP through `saveFile`), brand kits (localStorage `ls.kits`), caption builder, schedule queue (in memory)

## Backend integration (only when served by `server/`, i.e. over http/https)
- An account bar (`#acct`) appears from `GET /api/me`.
- `/studio?listing=<id>`: `fetchListing()` loads `/api/listings/<id>` plus its images into `S.d` / `S.photos` (same origin, so canvases stay exportable) and skips the sample sheet. `S.d.features` (key features) only feeds the caption.
- Schedule queue sync: once `/api/me` answers, `calendarSync` is true. **Add to schedule** also sends `POST /api/posts` (with `listing_id` when a listing is loaded, plus a 640x480 cover picture from `coverPicture()`). The queue's Mark posted and Remove buttons PATCH or DELETE that post, and these posts appear in the app's Calendar.
- When the file is opened directly, none of this runs.

## Conventions
- To add a template: create an object like `T1`, push it to `TEMPLATES`; the picker and thumbnails build themselves.
- All drawing is canvas, so exports match the preview exactly. Keep text fitting via `fit()` / `wrapLines()`.
- Colours come from `S.d.brandColor` / `S.d.accentColor`; use `onColor()` for text on them.

## Known limits / next steps
- Starter brand kits are generic palettes. Real agency kits (Sherry FitzGerald, Hooke & MacDonald, DNG) need their official hex codes, fonts and logo files from the owner.
- Google Sheets: paste/CSV only. Outside the Claude sandbox, fetching a sheet published to the web as CSV is probably possible; add a URL field.
- No Instagram login or publishing. The queue is in memory and exports a ZIP pack + CSV. Real publishing needs a small backend using Meta's Instagram Graph API (business account, public image URLs); decide that deliberately.
- Ideas: story size (1080x1920), "Sold / Price reduced" variants, BER badge. With the backend, scheduled posts persist (Calendar), but the queue's download packs only exist in the open page.
