# Listing Studio

Web app that builds social carousel posts for property listings: Instagram (1080x1350, 4:5), Facebook (1080x1080, 1:1) and TikTok (1080x1920, 9:16).
Open `index.html` in a browser; no build step. Dependencies: JSZip (CDN) and Google Fonts (Archivo, Manrope, DM Serif Display, Figtree).

## Files
- `formats.js`: format profiles (size, safe area, slide limits, BER on photo slides). Config, not template code. Platform numbers still need checking against each platform's docs.
- `render-core.js`: all drawing, shared with the server renderer (no DOM; works in the browser as `ListingRender` and in Node via `require`).
  - Helpers (cover-crop, rounded rects, `wrapLines`/`fit`/`fitText`, colour maths), `drawBer` (stand-in BER badge, one place to swap in SEAI's official motif).
  - Templates `T1..T5` (`TEMPLATES`): each `{name, cover, photo, contact, neighbourhood}`, laid out against a **frame** from `makeFrame(format)`: safe edges `L/R/T/B`, `yt(k)`/`yb(k)` offsets from the safe top/bottom, `px(n)` type scale. On Instagram the frame equals the original 1080x1350 coordinates. Never use fixed canvas sizes or edge offsets in templates.
  - `slideList(model, format)` (cover + extra photos + neighbourhood + contact, within the format's slide limit) and `drawSlide(ctx, model, slides, i, template, format)`. `model = { d, photos, aiPhotos, agentImg, logoImg }`; every image whose `aiPhotos` flag is set gets the "AI-generated image" label (`aiLabel`, drawn after the template, not optional), and `drawSlide` returns `{ aiLabel }`.
  - `server/test/render-formats.test.js` draws every template x slide x format on a recording canvas and fails if any text, logo, agent photo or white card leaves the safe area. Run it after layout changes.
- `index.html`: the studio UI. State `S`, sheet import (`parseSheet`, `ALIASES`), `sampleArt(v)`, a format picker (`FMT`), wrappers `slideList()`/`drawSlide()` that pass the studio state to `render-core.js`, export (PNG / ZIP through `saveFile`), brand kits (localStorage `ls.kits`), caption builder, schedule queue (in memory).

## Backend integration (only when served by `server/`, i.e. over http/https)
- An account bar (`#acct`) appears from `GET /api/me`.
- `/studio?listing=<id>`: `fetchListing()` loads `/api/listings/<id>` plus its images into `S.d` / `S.photos` (same origin, so canvases stay exportable) and skips the sample sheet. `S.d.features` (key features) only feeds the caption.
- Schedule queue sync: once `/api/me` answers, `calendarSync` is true. **Add to schedule** also sends `POST /api/posts` (with `listing_id` when a listing is loaded, plus a 640x480 cover picture from `coverPicture()`). The queue's Mark posted and Remove buttons PATCH or DELETE that post, and these posts appear in the app's Calendar.
- `fetchListing()` also loads `/api/listings/<id>/neighbourhood` (→ `S.d.neighbourhood` via `neighbourhoodRows()`: nearest primary school, nearest secondary school, up to 3 grocery stores, with walking times) and the agent's phone, company and profile photo from `/api/me`.
- `?preview=1` (`PREVIEW`): only the slide strip is shown; the app's property page embeds it in an iframe, and clicking a thumbnail opens `/studio?listing=<id>&slide=<n>` in the top window. `&slide=<n>` opens at that slide.
- When the file is opened directly, none of this runs.

## Conventions
- To add a template: create an object like `T1` in `render-core.js` (laid out against the frame `F`), push it to `TEMPLATES`; the picker and thumbnails build themselves. Add nothing that depends on time or randomness: the server renderer must be deterministic.
- All drawing is canvas, so exports match the preview exactly. Keep text fitting via `fit()` / `wrapLines()`.
- Colours come from `S.d.brandColor` / `S.d.accentColor`; use `onColor()` for text on them.

## Known limits / next steps
- Starter brand kits are generic palettes. Real agency kits (Sherry FitzGerald, Hooke & MacDonald, DNG) need their official hex codes, fonts and logo files from the owner.
- Google Sheets: paste/CSV only. Outside the Claude sandbox, fetching a sheet published to the web as CSV is probably possible; add a URL field.
- No Instagram login or publishing. The queue is in memory and exports a ZIP pack + CSV. Real publishing needs a small backend using Meta's Instagram Graph API (business account, public image URLs); decide that deliberately.
- Ideas: "Sold / Price reduced" variants. With the backend, scheduled posts persist (Calendar), but the queue's download packs only exist in the open page.
