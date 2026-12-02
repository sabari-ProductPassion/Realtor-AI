'use strict';
/* Format profiles and the shared renderer (listing-studio/render-core.js), drawn on a recording fake canvas:
   exact sizes, every text box / logo / white card inside the safe area, BER badge, slide limits. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const FORMATS = require('../../listing-studio/formats.js');
const R = require('../../listing-studio/render-core.js');

/* Canvas stand-in that records the bounding box of text, tracked images and filled shapes (with transforms). */
function fakeCtx(w, h) {
  const boxes = [];
  let m = [1, 0, 0, 1, 0, 0], path = [];
  const stack = [];
  const st = { font: '10px x', textAlign: 'start', textBaseline: 'alphabetic', letterSpacing: '0px', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1, imageSmoothingQuality: 'low' };
  const size = () => +(/(\d+(?:\.\d+)?)px/.exec(st.font) || [0, 10])[1];
  const tp = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const box = (kind, pts, extra) => {
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    boxes.push({ kind, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), ...extra });
  };
  const ctx = {
    __boxes: boxes,
    canvas: { width: w, height: h },
    measureText(t) { t = String(t); return { width: t.length * size() * 0.56 + (parseFloat(st.letterSpacing) || 0) * t.length }; },
    fillText(t, x, y) {
      const tw = ctx.measureText(t).width, s = size();
      const x0 = st.textAlign === 'right' || st.textAlign === 'end' ? x - tw : st.textAlign === 'center' ? x - tw / 2 : x;
      const [y0, y1] = st.textBaseline === 'middle' ? [y - s * 0.5, y + s * 0.5] : st.textBaseline === 'top' ? [y, y + s] : [y - s * 0.75, y + s * 0.2];
      box('text', [tp(x0, y0), tp(x0 + tw, y0), tp(x0, y1), tp(x0 + tw, y1)], { text: String(t) });
    },
    drawImage(img, ...a) {
      if (!img.__track) return;
      const [dx, dy, dw, dh] = a.length === 8 ? a.slice(4) : a.length === 4 ? a : [a[0], a[1], img.width, img.height];
      box('image', [tp(dx, dy), tp(dx + dw, dy), tp(dx, dy + dh), tp(dx + dw, dy + dh)], { name: img.__track });
    },
    save() { stack.push([m.slice(), { ...st }]); },
    restore() { const s = stack.pop(); if (s) { m = s[0]; Object.assign(st, s[1]); } },
    translate(x, y) { m = [m[0], m[1], m[2], m[3], m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; },
    rotate(a) { const c = Math.cos(a), s = Math.sin(a); m = [m[0] * c + m[2] * s, m[1] * c + m[3] * s, -m[0] * s + m[2] * c, -m[1] * s + m[3] * c, m[4], m[5]]; },
    beginPath() { path = []; }, closePath() {}, moveTo(x, y) { path.push(tp(x, y)); }, lineTo(x, y) { path.push(tp(x, y)); },
    arcTo(x1, y1, x2, y2) { path.push(tp(x1, y1), tp(x2, y2)); },
    arc(x, y, r) { path.push(tp(x - r, y - r), tp(x + r, y + r)); }, ellipse() {},
    fill() { if (path.length) box('shape', path, { fill: st.fillStyle }); },
    stroke() {}, clip() {}, fillRect() {}, clearRect() {}, strokeRect() {},
    createLinearGradient() { return { addColorStop() {} }; }
  };
  return new Proxy(ctx, { get: (t, k) => (k in t ? t[k] : st[k]), set: (t, k, v) => { if (k in st) st[k] = v; else t[k] = v; return true; }, has: (t, k) => k in t || k in st });
}

const img = (w, h, track) => ({ width: w, height: h, __track: track });
const LONG = {
  address: 'Apartment 117, The Old Distillery Building, Long Townland Road, Ballymount Industrial Estate, Co. Dublin',
  price: '€12,575,000', status: 'Price Reduced', beds: '12', baths: '10', area: '1,152 m²', open: 'Saturday 14 November · 11:00–12:30 and 14:00–15:30',
  brand: 'Harbour & Hill Estates and Partners International', agent: 'Aoife Ní Bhriain-Fitzgerald', phone: '+353 87 555 0142 ext. 214',
  brandColor: '#0e5a4a', accentColor: '#f2b544', ber: 'B2',
  neighbourhood: { walking: true, rows: [
    { label: 'Primary school', name: 'Scoil Mhuire Naofa National School of the Holy Family Stillorgan', dist: '6 min walk' },
    { label: 'Secondary school', name: 'Coláiste Íosagáin', dist: '21 min walk' },
    { label: 'Grocery stores', name: 'Tesco Superstore Stillorgan Shopping Centre', dist: '5 min walk' },
    { label: '', name: 'Lidl', dist: '10 min walk' }, { label: '', name: 'Centra', dist: '15 min walk' }] }
};
const model = (d = LONG, photos = 3) => ({ d, photos: Array.from({ length: photos }, () => img(1600, 1200)), agentImg: img(400, 400, 'agent'), logoImg: img(600, 200, 'logo') });

/* Draw one slide and return the recorded boxes. */
function recordBoxes(fmt, tpl, kind, d) {
  const mdl = model(d), slides = R.slideList(mdl, fmt), si = slides.findIndex(s => s.kind === kind);
  const ctx = fakeCtx(fmt.w, fmt.h);
  R.drawSlide(ctx, mdl, slides, si, tpl, fmt);
  return ctx.__boxes;
}

test('format profiles: exact pixel sizes, aspect ratios and safe areas', () => {
  assert.deepEqual(Object.keys(FORMATS), ['instagram', 'facebook', 'tiktok']);
  assert.deepEqual([FORMATS.instagram.w, FORMATS.instagram.h], [1080, 1350]);
  assert.deepEqual([FORMATS.facebook.w, FORMATS.facebook.h], [1080, 1080]);
  assert.deepEqual([FORMATS.tiktok.w, FORMATS.tiktok.h], [1080, 1920]);
  for (const f of Object.values(FORMATS)) {
    const [a, b] = f.aspect.split(':').map(Number);
    assert.equal(f.w * b, f.h * a, `${f.id} ${f.aspect}`);
    assert.equal(f.mime, 'image/jpeg');
  }
  // Instagram's 3:4 grid crop keeps the central 1012 px; text margins must be at least the cropped band.
  const ig = FORMATS.instagram, band = (ig.w - ig.centerSafeW) / 2;
  assert.equal(ig.centerSafeW, 1012);
  assert.ok(ig.safe.left >= band && ig.safe.right >= band);
  assert.deepEqual([ig.minSlides, ig.maxSlides], [2, 10]);
  // TikTok keeps clear of its top, bottom and right-edge UI.
  const tt = FORMATS.tiktok.safe;
  assert.ok(tt.top >= 150 && tt.bottom >= 400 && tt.right >= 120);
});

test('Instagram frame reproduces the original 4:5 coordinates', () => {
  const f = R.makeFrame(FORMATS.instagram);
  assert.deepEqual([f.L, f.R, f.T, f.B, f.v, f.z, f.yb(430), f.yt(22)], [60, 1020, 60, 1290, 1, 1, 860, 82]);
});

for (const fmt of Object.values(FORMATS)) {
  test(`${fmt.id}: every template keeps text, logos, photos of the agent and white cards inside the safe area`, () => {
    const s = fmt.safe, L = s.left, Rt = fmt.w - s.right, T = s.top, B = fmt.h - s.bottom, tol = 1;
    const problems = [];
    for (let t = 0; t < R.TEMPLATES.length; t++) {
      for (const kind of ['cover', 'photo', 'neighbourhood', 'contact']) {
        const rec = recordBoxes(fmt, t, kind);
        const where = `${fmt.id} / ${R.TEMPLATES[t].name} / ${kind}`;
        assert.ok(rec.some(b => b.kind === 'text'), `${where}: drew text`);
        for (const b of rec) {
          const check = b.kind === 'text' || b.kind === 'image' || (b.kind === 'shape' && /^#fff(fff)?$/i.test(b.fill));
          if (!check) continue;
          const label = b.text || b.name || `white shape (${b.fill})`;
          if (!(b.x0 >= L - tol && b.x1 <= Rt + tol && b.y0 >= T - tol && b.y1 <= B + tol))
            problems.push(`${where}: "${label}" at x ${b.x0.toFixed(0)}–${b.x1.toFixed(0)}, y ${b.y0.toFixed(0)}–${b.y1.toFixed(0)}`);
        }
      }
    }
    assert.deepEqual(problems, [], `outside the safe area ${L}–${Rt} × ${T}–${B}`);
  });
}

test('BER badge: on every cover; on TikTok photo slides too; absent when the listing has no BER', () => {
  for (const fmt of Object.values(FORMATS)) {
    for (let t = 0; t < R.TEMPLATES.length; t++) {
      const texts = recordBoxes(fmt, t, 'cover').filter(b => b.kind === 'text').map(b => b.text);
      assert.ok(texts.includes('BER') && texts.includes('B2'), `${fmt.id} / ${R.TEMPLATES[t].name}: BER on cover`);
      const photo = recordBoxes(fmt, t, 'photo').filter(b => b.kind === 'text').map(b => b.text);
      assert.equal(photo.includes('BER'), !!fmt.berOnPhotoSlides, `${fmt.id} / ${R.TEMPLATES[t].name}: BER on photo slides`);
      const none = recordBoxes(fmt, t, 'cover', { ...LONG, ber: '' }).filter(b => b.kind === 'text').map(b => b.text);
      assert.ok(!none.includes('BER'));
    }
  }
});

test('edge fixes: Split card brand pill and Open house card are at least 60 px from the edges', () => {
  for (const fmt of Object.values(FORMATS)) {
    for (const t of [1, 2]) {
      const white = recordBoxes(fmt, t, 'cover').filter(b => b.kind === 'shape' && /^#fff(fff)?$/i.test(b.fill));
      assert.ok(white.length, `${fmt.id} / ${R.TEMPLATES[t].name}: has white cards`);
      for (const b of white) assert.ok(b.x0 >= 60 && b.y0 >= 60 && fmt.w - b.x1 >= 60 && fmt.h - b.y1 >= 60, `${fmt.id} / ${R.TEMPLATES[t].name}: white card at ${b.x0},${b.y0}–${b.x1},${b.y1}`);
    }
  }
});

test('slide list: cover, photos, neighbourhood, contact, within each format\'s slide limits', () => {
  const kinds = (fmt, photos, d = LONG) => R.slideList(model(d, photos), fmt).map(s => s.kind);
  assert.deepEqual(kinds(FORMATS.instagram, 3), ['cover', 'photo', 'photo', 'neighbourhood', 'contact']);
  assert.equal(kinds(FORMATS.instagram, 20).length, 10, 'Instagram carousels stop at 10');
  assert.equal(kinds(FORMATS.instagram, 20).at(-2), 'neighbourhood', 'neighbourhood and contact kept when trimming photos');
  assert.equal(kinds(FORMATS.tiktok, 20).length, 22);
  assert.deepEqual(kinds(FORMATS.instagram, 1, { ...LONG, neighbourhood: null }), ['cover', 'contact'], 'minimum of 2');
  assert.deepEqual(kinds(FORMATS.facebook, 0, { ...LONG, neighbourhood: null }), ['cover', 'contact']);
});

test('AI-generated images carry a visible label inside the safe area; other slides do not', () => {
  for (const fmt of Object.values(FORMATS)) {
    const s = fmt.safe, L = s.left, Rt = fmt.w - s.right, T = s.top, B = fmt.h - s.bottom;
    for (let t = 0; t < R.TEMPLATES.length; t++) {
      const mdl = { ...model(), aiPhotos: [false, true, false] };
      const slides = R.slideList(mdl, fmt);
      const where = k => `${fmt.id} / ${R.TEMPLATES[t].name} / slide ${k + 1} (${slides[k].kind})`;
      slides.forEach((sl, k) => {
        const ctx = fakeCtx(fmt.w, fmt.h);
        const info = R.drawSlide(ctx, mdl, slides, k, t, fmt);
        const labels = ctx.__boxes.filter(b => b.kind === 'text' && b.text === R.AI_LABEL);
        const expected = sl.kind === 'photo' && sl.idx === 1;
        assert.equal(labels.length, expected ? 1 : 0, where(k));
        assert.equal(info.aiLabel, expected, where(k));
        for (const b of labels) assert.ok(b.x0 >= L - 1 && b.x1 <= Rt + 1 && b.y0 >= T - 1 && b.y1 <= B + 1, `${where(k)}: label inside the safe area`);
      });
      const cover = { ...model(), aiPhotos: [true] };
      const cs = R.slideList(cover, fmt);
      assert.ok(R.drawSlide(fakeCtx(fmt.w, fmt.h), cover, cs, 0, t, fmt).aiLabel, `${fmt.id} / ${R.TEMPLATES[t].name}: AI cover photo labelled`);
    }
  }
});
