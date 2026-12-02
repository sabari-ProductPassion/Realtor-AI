# Realtor AI

**An AI-assisted workspace for estate agents.** It brings a property from "just listed" to on-brand social posts, organised buyer enquiries and a daily to-do list without the copy-pasting in between.

Built for independent and small-agency estate agents in Ireland first (Eircodes, BER ratings, Department of Education school lists), with a design that works elsewhere.

---

## The problem

A typical agent juggles a dozen live listings. Each one needs the same chores:

- **Marketing every listing on social media.** Photos have to be cropped and laid out for Instagram, Facebook and TikTok, captions written, and posts scheduled. Most agents do this by hand in Canva and then re-type the price and room count, which is where mistakes creep in.
- **Answering "what's nearby?"** Buyers want to know about schools, shops and parks, so agents look these up again for every address.
- **Keeping on top of enquiries.** Interest arrives by email, phone and portals. Leads go cold when nobody replies within a day.
- **Knowing what to do today.** The information is spread across spreadsheets, calendars and inboxes, so things slip.

Realtor AI puts the listing at the centre. You enter a property once, and everything else (posts, neighbourhood facts, enquiry pages, reminders) is built from that single source of truth.

## Key features

| Feature | What it does for the agent |
|---|---|
| **Listings table** | A spreadsheet-style list of every property, with photos, price, BER, key features and seller details. It's fast to edit with the keyboard and private to each agent. |
| **Listing Studio** | Turns a listing into a ready-to-post carousel in seconds. Choose from 5 templates, save brand kits (colours, logo, agent details), and export for Instagram (4:5), Facebook (1:1) or TikTok (9:16). A contact slide is added automatically. |
| **Automatic Instagram carousel** | Each property page prepares its own carousel: cover photo, extra photos, a **neighbourhood slide** with walking times to the nearest schools and supermarkets, and your contact slide. It always reflects the listing's latest data. |
| **Neighbourhood profiles** | Locates the address and finds the schools, supermarkets, cafés, gyms, parks and playgrounds within 2 km, each with a walking distance. Profiles build in the background and refresh when the address changes. Schools can come from the official Department of Education lists. |
| **Property page** | One page per property: photo gallery, BER badge, description, seller contact, social post performance, and every buyer enquiry with its status. |
| **Buyer enquiry link** | A public page you can share for each property, with a viewing-request form. Seller details are never shown, and you can switch the link off at any time. |
| **Viewing emails** | Pick several interested buyers and send each a personalised email in one go. Their status moves from *New* to *Contacted* automatically. |
| **Calendar** | Month, week and day views of every scheduled post, with overdue posts flagged in red. |
| **Multi-platform publishing** | Schedule one listing to several platforms at once, with an approval step before anything goes out. When a listing's status changes (Just Listed, Price Reduced, Sale Agreed, Sold), a draft post is prepared for approval. |
| **Daily digest** | One click gives an AI-written briefing on what matters today and tomorrow, plus exact lists of overdue tasks, new enquiries and listings missing information. |

## AI capabilities

The rule is: **AI writes and summarises, but it never invents facts.** Numbers, prices and places always come from the agent's own data, and the AI only works with what it's given.

- **AI daily digest (Claude).** The digest sends the day's facts to Claude: posts due, enquiries waiting, viewings booked and gaps in listings. Claude returns a short headline, a summary and up to five priorities, each linked to a property.
  - It uses structured output (a fixed JSON schema), so the app always receives the same fields.
  - **Privacy by design:** only property IDs, addresses, times, counts and buyers' first names are sent. Emails, phone numbers, surnames, messages and seller details stay on the server.
  - Summaries are cached until the underlying data changes, and AI calls are rate-limited per agent.
  - If the model declines or errors, the agent still gets the exact lists with a plain message. The app works fully without an API key.
- **Fact-checked neighbourhood summaries.** Neighbourhood summaries currently come from a template. Each summary passes a validator that rejects subjective or loaded wording such as "safe", "family-friendly" or "sought-after", which in property marketing can be misleading or discriminatory. The validator also rejects any place that isn't in the verified data. The same gate is in place for when Claude starts writing these summaries.
- **Guardrails on AI-generated images.** Photos flagged as AI-generated (for example, virtually staged rooms) get a visible label on the slide and a note in every caption. Publishing is blocked if either is missing.
- **Captions built from listing facts.** Default captions are generated from the listing record, and a caption that contradicts the listing blocks approval. For example, it can't say "3 bed" if the listing has 4.

## Evals and quality checks

The project has **132 automated tests**. All of them pass, and they run with `npm test`. The AI-related checks:

| What's checked | How |
|---|---|
| **AI digest contract** | The real SDK call sends the expected request, and the structured output is parsed and cleaned. Refusals and API errors become readable messages. With no API key, the app still works. |
| **AI privacy** | A test confirms that buyer emails, surnames and seller phone numbers never appear in what's sent to the model. |
| **AI cost control** | Unchanged data reuses the cached summary, and calls are capped per agent per hour. |
| **Summary validator** | Accepts clean text and rejects unknown places, subjective wording and places outside the saved data. |
| **Publishing guardrails** | Caption facts must match the listing, and a BER rating is required. A changed listing revokes approval, the worker re-checks right before every post, and AI-image labels are enforced. |
| **Never post twice** | A crash mid-post becomes *needs check* rather than a blind retry. Each platform publishes independently, and temporary failures retry with backoff. |
| **Neighbourhood data** | Distance maths, duplicate merging, school-level detection, Eircode parsing, and the official school-list import. |
| **Security basics** | Login, sessions, rate limits, and each agent seeing only their own data. |

These tests check the AI features' behaviour, safety and privacy. They don't score the quality of the AI's writing; a golden-set eval for summary quality is on the roadmap.

## Current status and roadmap

Realtor AI is a working prototype that runs locally.

- **Publishing runs in dry-run mode.** Scheduled posts are rendered and saved as ready-to-upload packs rather than posted directly. Live posting stays switched off until the official SEAI BER artwork is installed.
- **Instagram insights are entered by hand** until the Instagram API is connected.
- **Next:**
  - Claude-written neighbourhood summaries, gated by the validator above.
  - A quality eval for AI summaries.
  - Live connections to Instagram, Facebook and TikTok.

## Try it locally

Requires **Node 22.5+**.

```bash
cd server
npm install        # only needed for the AI digest and server-side rendering
npm start          # then open http://127.0.0.1:3000
```

Sign up, add a listing, and open its property page. To turn on the AI digest, set `ANTHROPIC_API_KEY`. To send real emails, set `RESEND_API_KEY` and `MAIL_FROM`. Without them, emails are saved to an outbox.

Listing Studio also works on its own with no server: open `listing-studio/index.html` in a browser.

Run the tests:

```bash
cd server && npm test
```

## Built with

- Node.js using built-in modules only (`node:http`, `node:sqlite`, `node:crypto`). There's no framework.
- Plain HTML, CSS and JavaScript on the front end, with no build step.
- **Claude** (Anthropic API) for the AI digest.
- Headless Chromium (Playwright) to render slides on the server, so previews and published images match exactly.
- OpenStreetMap services (Nominatim, Overpass, Valhalla) for maps and walking distances, plus Department of Education open data for schools.
- Resend for email.

## More detail

- [`server/README.md`](server/README.md) covers every screen, setting and API route.
- [`listing-studio/CLAUDE.md`](listing-studio/CLAUDE.md) covers the Listing Studio code layout.
