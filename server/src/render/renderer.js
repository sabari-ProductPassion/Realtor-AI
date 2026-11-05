'use strict';
/* Server-side slide rendering with headless Chromium, using the studio's own drawing code
   (listing-studio/formats.js + render-core.js) so server output matches the studio preview.

   Deterministic by construction: pinned playwright-core / Chromium build, bundled fonts (no network),
   fixed device scale factor and colour profile, every input served from memory on a private origin,
   and render-core.js draws nothing time- or random-based. Renders are serialised on one page. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STUDIO = path.join(__dirname, '..', '..', '..', 'listing-studio');
const ORIGIN = 'http://render.local';
const FONT_FACES = ['500 40px Archivo', '600 40px Archivo', '700 40px Archivo', '800 40px Archivo', '900 40px Archivo',
  '500 40px Manrope', '600 40px Manrope', '700 40px Manrope', '800 40px Manrope',
  '400 40px "DM Serif Display"', 'italic 400 40px "DM Serif Display"'];

function asset(urlPath) {
  if (urlPath === '/formats.js') return [path.join(STUDIO, 'formats.js'), 'text/javascript'];
  if (urlPath === '/render-core.js') return [path.join(STUDIO, 'render-core.js'), 'text/javascript'];
  if (urlPath === '/fonts.css') return [path.join(__dirname, 'fonts.css'), 'text/css'];
  const m = /^\/fonts\/([a-z0-9-]+\.woff2)$/.exec(urlPath);
  if (m) return [path.join(__dirname, 'fonts', m[1]), 'font/woff2'];
  return null;
}
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fonts.css"></head>' +
  '<body><script src="/formats.js"></script><script src="/render-core.js"></script></body></html>';

/* Hash of everything that affects pixels apart from the listing data: drawing code, formats, fonts, engine. */
let codeHash = null;
function rendererVersion() {
  if (codeHash) return codeHash;
  const h = crypto.createHash('sha256');
  h.update(require('playwright-core/package.json').version);
  for (const f of ['formats.js', 'render-core.js']) h.update(fs.readFileSync(path.join(STUDIO, f)));
  h.update(fs.readFileSync(path.join(__dirname, 'fonts.css')));
  for (const f of fs.readdirSync(path.join(__dirname, 'fonts')).sort()) h.update(f);
  return (codeHash = h.digest('hex'));
}

function createRenderer({ executablePath = process.env.CHROMIUM_PATH || undefined, quality = 0.9 } = {}) {
  let browser = null, page = null, images = new Map(), queue = Promise.resolve();

  async function ready() {
    if (page) return page;
    let chromium;
    try { ({ chromium } = require('playwright-core')); }
    catch { throw new Error('Rendering needs playwright-core. Run `npm install` in server/.'); }
    try {
      browser = await chromium.launch({ executablePath, args: ['--font-render-hinting=none', '--disable-lcd-text', '--force-color-profile=srgb', '--disable-gpu'] });
    } catch (e) {
      throw new Error(`Could not start Chromium for rendering. Run \`npx playwright-core install chromium\` in server/ (or set CHROMIUM_PATH). ${e.message.split('\n')[0]}`);
    }
    const context = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 400, height: 300 }, offline: false });
    page = await context.newPage();
    // Everything comes from memory on a private origin: no network, so nothing can vary between runs.
    await context.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin !== ORIGIN) return route.abort();
      if (u.pathname === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: PAGE });
      const img = /^\/img\/(\d+)$/.exec(u.pathname);
      if (img && images.has(img[1])) { const { buffer, mime } = images.get(img[1]); return route.fulfill({ status: 200, contentType: mime, body: buffer }); }
      const a = asset(u.pathname);
      if (a) return route.fulfill({ status: 200, contentType: a[1], body: fs.readFileSync(a[0]) });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(ORIGIN + '/');
    const missing = await page.evaluate(async faces => {
      await Promise.all(faces.map(f => document.fonts.load(f)));
      await document.fonts.ready;
      return faces.filter(f => !document.fonts.check(f));
    }, FONT_FACES);
    if (missing.length) throw new Error(`Bundled fonts did not load: ${missing.join(', ')}`);
    return page;
  }

  /* input = { d, photos: [{buffer, mime, ai_generated}], agentPhoto: {buffer, mime} | null, logo: {buffer, mime} | null,
               template: 0-4, formats: ['instagram', 'facebook', 'tiktok'] }
     → { instagram: [{ index, kind, width, height, mime, buffer, sha256 }], ... } */
  function render(input) {
    const run = queue.then(() => renderNow(input));
    queue = run.catch(() => {});
    return run;
  }
  async function renderNow(input) {
    const p = await ready();
    images = new Map();
    let n = 0;
    const ref = img => { if (!img) return null; const id = String(++n); images.set(id, img); return `${ORIGIN}/img/${id}`; };
    const job = {
      d: input.d, template: input.template || 0, formats: input.formats, quality,
      photos: (input.photos || []).map(ref), aiPhotos: (input.photos || []).map(p => !!(p && p.ai_generated)), agentPhoto: ref(input.agentPhoto), logo: ref(input.logo)
    };
    const out = await p.evaluate(async job => {
      const load = src => src ? new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('image failed to load')); im.src = src; }) : null;
      const photos = await Promise.all(job.photos.map(load));
      const model = { d: job.d, photos, aiPhotos: job.aiPhotos, agentImg: await load(job.agentPhoto), logoImg: await load(job.logo) };
      const result = {};
      for (const id of job.formats) {
        const fmt = LISTING_FORMATS[id];
        if (!fmt) throw new Error(`Unknown format ${id}`);
        const slides = ListingRender.slideList(model, fmt);
        result[id] = slides.map((s, i) => {
          const c = document.createElement('canvas'); c.width = fmt.w; c.height = fmt.h;
          const info = ListingRender.drawSlide(c.getContext('2d'), model, slides, i, job.template, fmt);
          return { index: i, kind: s.kind, ai_label: info.aiLabel, width: c.width, height: c.height, mime: fmt.mime, data: c.toDataURL(fmt.mime, job.quality).split(',')[1] };
        });
      }
      return result;
    }, job);
    images = new Map();
    for (const id of Object.keys(out)) {
      out[id] = out[id].map(({ data, ...s }) => {
        const buffer = Buffer.from(data, 'base64');
        return { ...s, buffer, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
      });
    }
    return out;
  }

  async function close() { if (browser) await browser.close(); browser = null; page = null; }
  return { render, close, version: rendererVersion };
}

/* Width and height from a JPEG's SOF marker (used by tests and as a final size check before publishing). */
function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

module.exports = { createRenderer, rendererVersion, jpegSize };
