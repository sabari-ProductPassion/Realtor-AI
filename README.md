# Realtor AI

Tools for estate agents. The first one is **Listing Studio**.

## Listing Studio

`listing-studio/index.html` is a single-file web app that turns a property listing into an Instagram carousel (1080 × 1350 px, 4:5).

- 5 templates: Full bleed, Split card, Open house, Editorial, Side band
- Import listings by pasting rows from Google Sheets, or open a CSV
- Up to 8 photos per listing; a contact slide is added at the end automatically
- Brand kits (colours, logo, agent details) saved in the browser
- Caption builder and a posting schedule that exports a ZIP pack plus a CSV
- Export one slide as PNG, or every slide as a ZIP

### Run it

**With accounts (recommended):** run the server (Node 22.5+, no dependencies) and open http://127.0.0.1:3000.

```bash
cd server && npm start
```

You'll get a sign-up / log-in page first, then the Listings table (an Airtable-style list of the properties you're selling). Listing Studio is at `/studio`. See `server/README.md`.

**Without accounts:** no build step. Open `listing-studio/index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000 --directory listing-studio
```

Then go to http://localhost:8000. It needs internet access for Google Fonts and JSZip (cdnjs).

### Limits

- It can't publish to Instagram directly. Posts are queued in the page and exported for upload through Meta Business Suite or the Instagram app.
- The schedule queue is in memory and is lost when the page closes.

See `listing-studio/CLAUDE.md` for the code layout and the roadmap.
