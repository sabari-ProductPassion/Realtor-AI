/* Listing Studio drawing code, shared by the browser (index.html) and the server renderer.
   No DOM access: everything draws on a CanvasRenderingContext2D passed in.

   Layout model: each slide is drawn against a "frame" built from a format profile (formats.js):
     L, R, T, B   safe-area edges (text and logos stay inside them)
     v            vertical scale: safe height / Instagram's safe height (1230), capped at 1
     z            type scale: max(0.8, v)
     yt(k), yb(k) k px (in the 4:5 design) below the safe top / above the safe bottom
   On Instagram (1080x1350, 60 px margins) v = z = 1, so yt/yb reproduce the original coordinates. */
(function (root) {
  'use strict';

  /* ---------- fonts ---------- */
  const AR = 'Archivo, "Arial Black", Arial, sans-serif';
  const MA = 'Manrope, system-ui, "Segoe UI", sans-serif';
  const SE = '"DM Serif Display", Georgia, "Times New Roman", serif';

  /* ---------- per-draw context: frame + model (set by drawSlide) ---------- */
  let F = null, M = null;

  function makeFrame(fmt) {
    const s = fmt.safe, L = s.left, R = fmt.w - s.right, T = s.top, B = fmt.h - s.bottom;
    const v = Math.min(1, (B - T) / 1230), z = Math.max(0.8, v);
    return {
      fmt, w: fmt.w, h: fmt.h, L, R, T, B, cw: R - L, cx: (L + R) / 2, v, z,
      yt: k => T + k * v, yb: k => B - k * v, px: n => Math.round(n * z)
    };
  }

  /* ---------- helpers ---------- */
  /* draw image cropped to fill a rect (object-fit: cover) */
  function cover(ctx, img, x, y, w, h, fx = 0.5, fy = 0.5) {
    const ir = img.width / img.height, r = w / h;
    let sw, sh, sx, sy;
    if (ir > r) { sh = img.height; sw = sh * r; sx = (img.width - sw) * fx; sy = 0; }
    else { sw = img.width; sh = sw / r; sx = 0; sy = (img.height - sh) * fy; }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
    if (M && M.aiImages && M.aiImages.includes(img)) M.aiDrawn.push({ img, x, y, w, h }); // labelled after the slide is drawn
  }

  /* Visible "AI-generated image" label on every AI image a slide shows (guardrail; cannot be turned off). */
  const AI_LABEL = 'AI-generated image';
  function aiLabel(ctx, rect) {
    const { px } = F, h = px(46);
    ctx.save();
    ctx.font = `700 ${px(24)}px ${MA}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; setSpacing(ctx, 0);
    const w = ctx.measureText(AI_LABEL).width + px(36);
    const right = Math.min(rect.x + rect.w, F.R), left = Math.max(rect.x, F.L);
    const x = Math.max(left, right - w - (right < F.R ? px(16) : 0));
    const y = Math.min(Math.max(rect.y + rect.h / 2 - h / 2, F.T), F.B - h);
    ctx.fillStyle = 'rgba(12,18,16,.82)'; rr(ctx, x, y, w, h, h / 2); ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.fillText(AI_LABEL, x + px(18), y + h / 2 + 1);
    ctx.restore();
  }
  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function circleImg(ctx, img, cx, cy, r, fallbackColor, initials) {
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
    if (img) cover(ctx, img, cx - r, cy - r, r * 2, r * 2, 0.5, 0.3);
    else {
      ctx.fillStyle = fallbackColor; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.font = `700 ${Math.round(r * 0.8)}px ${MA}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(initials, cx, cy + 2);
    }
    ctx.restore();
  }
  function initialsOf(name) {
    return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('') || '?';
  }
  /* wrap text to a max width, return lines (max n, last gets ellipsis) */
  function wrapLines(ctx, text, maxW, maxLines) {
    const words = (text || '').split(/\s+/).filter(Boolean), lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; } else cur = test;
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) {
      lines.length = maxLines;
      let last = lines[maxLines - 1];
      while (ctx.measureText(last + '…').width > maxW && last.length > 1) last = last.slice(0, -1);
      lines[maxLines - 1] = last + '…';
    }
    // A single word longer than the line is shortened too, so nothing spills out of the safe area.
    return lines.map(l => { let t = l; while (ctx.measureText(t).width > maxW && t.length > 1) t = t.slice(0, -2) + '…'; return t; });
  }
  function hexToRgb(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return [14, 90, 74];
    const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  function rgba(h, a) { const [r, g, b] = hexToRgb(h); return `rgba(${r},${g},${b},${a})`; }
  function luminance(h) {
    const [r, g, b] = hexToRgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function onColor(h) { return luminance(h) > 0.4 ? '#14201d' : '#ffffff'; }
  /* "Beds · Baths · Area" facts line */
  function facts(d) {
    const p = [];
    if (d.beds) p.push(d.beds + ' bed');
    if (d.baths) p.push(d.baths + ' bath');
    if (d.area) p.push(d.area);
    return p;
  }
  function setSpacing(ctx, px) { if ('letterSpacing' in ctx) ctx.letterSpacing = px + 'px'; }
  function fit(ctx, text, wt, fam, maxW, px, min) {
    while (px > min) { ctx.font = `${wt} ${px}px ${fam}`; if (ctx.measureText(text).width <= maxW) return px; px -= 2; }
    ctx.font = `${wt} ${min}px ${fam}`; return min;
  }
  /* Text that never exceeds maxW: shrinks to `min`, then is shortened with an ellipsis. */
  function fitText(ctx, text, wt, fam, maxW, px, min) {
    fit(ctx, text, wt, fam, maxW, px, min);
    let t = String(text);
    while (ctx.measureText(t).width > maxW && t.length > 1) t = t.slice(0, -2) + '…';
    return t;
  }
  function fillPhoto(ctx, img, x, y, w, h) {
    if (img) { cover(ctx, img, x, y, w, h); return; }
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, '#7e8f89'); g.addColorStop(1, '#43524d');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 ${F ? F.px(34) : 34}px ${MA}`; ctx.fillText('Add a photo', x + w / 2, y + h / 2);
  }
  function pill(ctx, text, x, y, h, bg, fg, font, padX, align) {
    ctx.font = font; setSpacing(ctx, 2);
    const tw = ctx.measureText(text).width, w = tw + padX * 2, px = align === 'right' ? x - w : x;
    ctx.fillStyle = bg; rr(ctx, px, y, w, h, h / 2); ctx.fill();
    ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, px + padX, y + h / 2 + 1);
    setSpacing(ctx, 0); return w;
  }
  const logo = () => M && M.logoImg;
  const LOGO_H = () => F.px(60);
  function brandTag(ctx, d, x, cy, color, fam, size, maxW) {
    let cx = x;
    const lg = logo();
    if (lg) {
      const lh = LOGO_H(), lw = Math.min(F.px(190), lg.width * lh / lg.height);
      cy = Math.min(Math.max(cy, F.T + lh / 2), F.B - lh / 2); // a logo is taller than the text: keep it inside the safe area
      ctx.drawImage(lg, cx, cy - lh / 2, lw, lh); cx += lw + F.px(16);
    }
    if (d.brand) {
      ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      setSpacing(ctx, 3); ctx.font = `700 ${size || F.px(26)}px ${fam || AR}`;
      let t = d.brand.toUpperCase();
      const room = (maxW || (F.R - x)) - (cx - x);
      while (ctx.measureText(t).width > room && t.length > 1) t = t.slice(0, -2) + '…';
      ctx.fillText(t, cx, cy + 1); setSpacing(ctx, 0);
    }
  }
  function brandWidth(ctx, d, fam, size) {
    let w = 0;
    const lg = logo();
    if (lg) w += Math.min(F.px(190), lg.width * LOGO_H() / lg.height) + F.px(16);
    if (d.brand) { setSpacing(ctx, 3); ctx.font = `700 ${size || F.px(26)}px ${fam || AR}`; w += ctx.measureText(d.brand.toUpperCase()).width; setSpacing(ctx, 0); }
    return w;
  }
  function agentStrip(ctx, d, x, cy, color, sub, fam, r, maxW) {
    r = r || F.px(46);
    circleImg(ctx, M && M.agentImg, x + r, cy, r, d.brandColor, initialsOf(d.agent));
    ctx.lineWidth = 3; ctx.strokeStyle = d.accentColor; ctx.beginPath(); ctx.arc(x + r, cy, r + 3, 0, 7); ctx.stroke();
    const tx = x + r * 2 + F.px(22), room = (maxW || (F.R - x)) - (tx - x);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = color; ctx.font = `700 ${Math.round(r * 0.72)}px ${fam || AR}`;
    ctx.fillText(wrapLines(ctx, d.agent || 'Agent name', room, 1)[0], tx, cy - r * 0.28);
    ctx.fillStyle = sub || color; ctx.font = `500 ${Math.round(r * 0.62)}px ${fam || AR}`;
    ctx.fillText(wrapLines(ctx, d.phone || 'Phone number', room, 1)[0], tx, cy + r * 0.42);
  }
  function darken(ctx, y0, y1, a0, a1, rgb) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, `rgba(${rgb},${a0})`); g.addColorStop(1, `rgba(${rgb},${a1})`);
    ctx.fillStyle = g; ctx.fillRect(0, Math.min(y0, y1), F.w, Math.abs(y1 - y0));
  }
  function counter(ctx, i, total, x, y, color, fam, align) {
    ctx.fillStyle = color; ctx.font = `700 ${F.px(28)}px ${fam}`; ctx.textAlign = align || 'right'; ctx.textBaseline = 'middle';
    setSpacing(ctx, 2); ctx.fillText(`${i} / ${total}`, x, y); setSpacing(ctx, 0);
  }

  /* ---------- BER badge ----------
     A stand-in for SEAI's official BER motif (A green to G red; the rating is always printed). It is drawn
     in one place so the official artwork can replace it later. Returns its width, or 0 when there's no BER. */
  const BER_COLOURS = { A: ['#00843d', '#fff'], B: ['#4aa83d', '#fff'], C: ['#a5c53a', '#14201d'], D: ['#f6d31e', '#14201d'],
    E: ['#f5a623', '#14201d'], F: ['#e8642a', '#fff'], G: ['#d0202e', '#fff'], X: ['#d4dad6', '#14201d'] };
  function drawBer(ctx, d, x, y, h, align) {
    if (!d.ber) return 0;
    const grade = d.ber === 'Exempt' ? 'X' : String(d.ber)[0].toUpperCase();
    const [bg, fg] = BER_COLOURS[grade] || BER_COLOURS.X;
    ctx.save();
    ctx.font = `800 ${Math.round(h * 0.46)}px ${MA}`; setSpacing(ctx, 1);
    const kw = ctx.measureText('BER').width + h * 0.5, vw = ctx.measureText(d.ber).width + h * 0.6, w = kw + vw;
    const x0 = align === 'right' ? x - w : x, r = Math.round(h * 0.18);
    ctx.fillStyle = '#1f2a27'; rr(ctx, x0, y, w, h, r); ctx.fill();
    ctx.fillStyle = bg; rr(ctx, x0 + kw, y, vw, h, r); ctx.fill(); ctx.fillRect(x0 + kw, y, r, h);
    ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    ctx.fillStyle = '#fff'; ctx.fillText('BER', x0 + kw / 2, y + h / 2 + 1);
    ctx.fillStyle = fg; ctx.fillText(d.ber, x0 + kw + vw / 2, y + h / 2 + 1);
    setSpacing(ctx, 0); ctx.restore();
    return w;
  }

  /* ---------- template 1: Full bleed ---------- */
  const T1 = {
    name: 'Full bleed',
    cover(ctx, d, img, i, n) {
      const { L, R, cw, yt, yb, px, v } = F;
      fillPhoto(ctx, img, 0, 0, F.w, F.h);
      darken(ctx, 0, yt(180), 0.55, 0, '8,14,13'); darken(ctx, yb(730), F.h, 0, 0.93, '8,14,13');
      const statusW = pill(ctx, (d.status || 'Just Listed').toUpperCase(), R, F.T, px(58), d.accentColor, onColor(d.accentColor), `800 ${px(24)}px ${AR}`, px(26), 'right');
      brandTag(ctx, d, L, yt(22), '#fff', AR, px(26), cw - statusW - px(24));
      ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(fitText(ctx, d.price || '€000,000', 900, AR, cw, px(118), px(60)), L, yb(430));
      ctx.font = `500 ${px(42)}px ${AR}`; ctx.fillStyle = 'rgba(255,255,255,.95)';
      wrapLines(ctx, d.address || 'Property address', cw, 2).forEach((l, k) => ctx.fillText(l, L, yb(360) + k * 54 * v));
      const berW = drawBer(ctx, d, R, yb(222) - px(36), px(48), 'right');
      const f = facts(d);
      if (f.length) {
        ctx.font = `700 ${px(28)}px ${AR}`; ctx.fillStyle = d.accentColor; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; setSpacing(ctx, 2);
        ctx.fillText(wrapLines(ctx, f.join('   ·   ').toUpperCase(), cw - berW - px(24), 1)[0], L, yb(222)); setSpacing(ctx, 0);
      }
      ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fillRect(L, yb(172), cw, 2);
      let swipeW = 0;
      if (n > 1) { ctx.fillStyle = '#fff'; ctx.font = `700 ${px(26)}px ${AR}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; setSpacing(ctx, 3); swipeW = ctx.measureText('SWIPE  →').width + px(20); ctx.fillText('SWIPE  →', R, yb(76)); setSpacing(ctx, 0); }
      agentStrip(ctx, d, L, yb(76), '#fff', 'rgba(255,255,255,.85)', AR, px(46), cw - swipeW);
    },
    photo(ctx, d, img, i, n) {
      const { L, R, cw, yt, yb, px } = F;
      fillPhoto(ctx, img, 0, 0, F.w, F.h);
      darken(ctx, 0, yt(140), 0.5, 0, '8,14,13'); darken(ctx, yb(190), F.h, 0, 0.85, '8,14,13');
      brandTag(ctx, d, L, yt(22), '#fff', AR, px(26));
      ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = `600 ${px(32)}px ${AR}`; ctx.fillText(wrapLines(ctx, d.address || '', cw - px(180), 1)[0] || '', L, yb(20));
      counter(ctx, i, n, R, yb(20), '#fff', AR);
    },
    contact(ctx, d, img) { contactSlide(ctx, d, img, { fam: AR, align: 'left' }); },
    neighbourhood(ctx, d, img, i, n) { neighbourhoodSlide(ctx, d, { fam: AR }, i, n); }
  };

  /* ---------- template 2: Split card ---------- */
  const T2 = {
    name: 'Split card',
    cover(ctx, d, img, i, n) {
      const { L, R, cw, yb, px, v } = F, split = yb(500), ink = onColor(d.brandColor);
      fillPhoto(ctx, img, 0, 0, F.w, split);
      ctx.fillStyle = d.brandColor; ctx.fillRect(0, split, F.w, F.h - split);
      // Brand pill: at least 60 px from the edges (was 40).
      const bw = Math.min(cw, brandWidth(ctx, d, MA, px(24)) + px(44));
      ctx.fillStyle = '#fff'; rr(ctx, L, F.T, bw, px(80), px(40)); ctx.fill();
      brandTag(ctx, d, L + px(22), F.T + px(40), '#16201d', MA, px(24), bw - px(44));
      pill(ctx, (d.status || 'Just Listed'), L, split - px(34), px(68), d.accentColor, onColor(d.accentColor), `800 ${px(28)}px ${MA}`, px(30), 'left');
      drawBer(ctx, d, R, split + 92 * v, px(48), 'right');
      ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(fitText(ctx, d.price || '€000,000', 800, MA, cw - px(220), px(92), px(56)), L, split + 150 * v);
      ctx.font = `600 ${px(38)}px ${MA}`; ctx.fillStyle = ink;
      wrapLines(ctx, d.address || 'Property address', cw, 2).forEach((l, k) => ctx.fillText(l, L, split + (218 + k * 50) * v));
      let fx = L;
      facts(d).forEach(t => {
        ctx.font = `700 ${px(24)}px ${MA}`; setSpacing(ctx, 2);
        const need = ctx.measureText(t).width + px(44); setSpacing(ctx, 0);
        if (fx + need > R) return; // no room: skip rather than overflow
        const w = pill(ctx, t, fx, split + 300 * v, px(52), rgba(ink === '#ffffff' ? '#ffffff' : '#000000', 0.16), ink, `700 ${px(24)}px ${MA}`, px(22), 'left'); fx += w + px(12);
      });
      let swipeW = 0;
      if (n > 1) { ctx.fillStyle = ink; ctx.font = `800 ${px(26)}px ${MA}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; swipeW = ctx.measureText('Swipe →').width + px(20); ctx.fillText('Swipe →', R, yb(50)); }
      agentStrip(ctx, d, L, yb(50), ink, ink, MA, px(44), cw - swipeW);
    },
    photo(ctx, d, img, i, n) {
      const { L, R, cx, px, v } = F, ink = onColor(d.brandColor);
      const barTop = Math.min(F.h - 150 * v, F.B - 90 * v), mid = Math.min(barTop + 79 * v, F.B - px(18));
      fillPhoto(ctx, img, 0, 0, F.w, barTop);
      ctx.fillStyle = d.brandColor; ctx.fillRect(0, barTop, F.w, F.h - barTop);
      ctx.fillStyle = d.accentColor; ctx.fillRect(0, barTop, F.w, 8);
      brandTag(ctx, d, L, mid, ink, MA, px(24), (cx - L) - px(240));
      counter(ctx, i, n, R, mid, ink, MA);
      ctx.fillStyle = ink; ctx.font = `600 ${px(24)}px ${MA}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const a = wrapLines(ctx, d.address || '', px(380), 1)[0] || ''; ctx.globalAlpha = 0.9; ctx.fillText(a, cx + px(40), mid); ctx.globalAlpha = 1;
    },
    contact(ctx, d, img) { contactSlide(ctx, d, img, { fam: MA, align: 'center' }); },
    neighbourhood(ctx, d, img, i, n) { neighbourhoodSlide(ctx, d, { fam: MA }, i, n); }
  };

  /* ---------- template 3: Open house ---------- */
  const T3 = {
    name: 'Open house',
    cover(ctx, d, img, i, n) {
      const { L, R, cw, cx, yt, px, v } = F, ink = '#15201d';
      fillPhoto(ctx, img, 0, 0, F.w, F.h);
      darken(ctx, 0, yt(160), 0.5, 0, '8,14,13'); darken(ctx, 0, F.h, 0.12, 0.12, '8,14,13');
      brandTag(ctx, d, L, yt(22), '#fff', AR, px(26));
      const label = (d.open ? 'Open house' : (d.status || 'Just Listed')).toUpperCase();
      ctx.save(); ctx.translate(cx, yt(340)); ctx.rotate(-0.09);
      ctx.fillStyle = d.brandColor; ctx.fillRect(-F.w * 1.5, -108 * v, F.w * 3, 216 * v);
      ctx.fillStyle = d.accentColor; ctx.fillRect(-F.w * 1.5, -90 * v, F.w * 3, 180 * v);
      ctx.fillStyle = onColor(d.accentColor); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      setSpacing(ctx, 4); const t = fitText(ctx, label, 900, AR, cw - px(80), px(124), px(56)); ctx.fillText(t, 0, 6); setSpacing(ctx, 0);
      ctx.restore();
      if (d.open) {
        const txt = fitText(ctx, d.open, 800, AR, cw - px(64), px(36), px(26)), tw = ctx.measureText(txt).width + px(64);
        ctx.fillStyle = '#fff'; rr(ctx, cx - tw / 2, yt(500), tw, px(76), px(38)); ctx.fill();
        ctx.fillStyle = ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, cx, yt(500) + px(38));
      }
      // White card: at least 60 px from every edge (was 40), ending at the safe bottom.
      const top = F.B - 370 * v, pad = px(40), inner = cw - 2 * pad;
      ctx.fillStyle = '#fff'; rr(ctx, L, top, cw, F.B - top, px(30)); ctx.fill();
      ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.font = `800 ${px(44)}px ${AR}`;
      wrapLines(ctx, d.address || 'Property address', inner, 2).forEach((l, k) => ctx.fillText(l, L + pad, top + (70 + k * 54) * v));
      const f = facts(d);
      let factsW = 0;
      if (f.length) { ctx.font = `700 ${px(24)}px ${AR}`; setSpacing(ctx, 1); const ft = wrapLines(ctx, f.join('  ·  ').toUpperCase(), inner * 0.42, 1)[0]; factsW = ctx.measureText(ft).width; ctx.fillStyle = '#4f5d58'; ctx.textAlign = 'right'; ctx.fillText(ft, R - pad, top + 206 * v); setSpacing(ctx, 0); }
      ctx.fillStyle = d.brandColor; ctx.textAlign = 'left';
      ctx.fillText(fitText(ctx, d.price || '€000,000', 900, AR, inner - factsW - px(30), px(74), px(44)), L + pad, top + 210 * v);
      ctx.fillStyle = '#dde3df'; ctx.fillRect(L + pad, top + 242 * v, inner, 2);
      const berW = drawBer(ctx, d, R - pad, top + 310 * v - px(24), px(48), 'right');
      agentStrip(ctx, d, L + pad, top + 310 * v, ink, '#4f5d58', AR, px(38), inner - berW - px(20));
    },
    photo(ctx, d, img, i, n) {
      const { L, R, yt, yb, px } = F;
      fillPhoto(ctx, img, 0, 0, F.w, F.h);
      darken(ctx, 0, yt(140), 0.5, 0, '8,14,13'); darken(ctx, yb(140), F.h, 0, 0.7, '8,14,13');
      brandTag(ctx, d, L, yt(22), '#fff', AR, px(26));
      const label = (d.open ? 'Open house' : (d.status || 'Just Listed')).toUpperCase();
      pill(ctx, label, L, yb(60), px(64), d.accentColor, onColor(d.accentColor), `900 ${px(26)}px ${AR}`, px(28), 'left');
      counter(ctx, i, n, R, yb(28), '#fff', AR);
    },
    contact(ctx, d, img) { contactSlide(ctx, d, img, { fam: AR, align: 'center' }); },
    neighbourhood(ctx, d, img, i, n) { neighbourhoodSlide(ctx, d, { fam: AR }, i, n); }
  };

  /* ---------- template 4: Editorial frame ---------- */
  const STONE = '#ebe8e1', STONE_INK = '#1c2321';
  const T4 = {
    name: 'Editorial',
    cover(ctx, d, img, i, n) {
      const { L, R, cw, yb, px, v } = F;
      ctx.fillStyle = STONE; ctx.fillRect(0, 0, F.w, F.h);
      const photoBottom = yb(450);
      fillPhoto(ctx, img, L, F.T, F.w - 2 * L, photoBottom - F.T); // the photo is symmetric; text stays in the safe area
      drawBer(ctx, d, R - px(20), photoBottom - px(20) - px(48), px(48), 'right');
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = d.brandColor; ctx.font = `800 ${px(22)}px ${MA}`; setSpacing(ctx, 5);
      ctx.fillText(wrapLines(ctx, (d.status || 'Just Listed').toUpperCase(), cw - px(200), 1)[0], L, yb(388)); setSpacing(ctx, 0);
      if (n > 1) { ctx.textAlign = 'right'; ctx.fillStyle = '#6a746f'; setSpacing(ctx, 4); ctx.fillText('SWIPE →', R, yb(388)); setSpacing(ctx, 0); ctx.textAlign = 'left'; }
      ctx.fillStyle = STONE_INK; ctx.font = `400 ${px(66)}px ${SE}`;
      const lines = wrapLines(ctx, d.address || 'Property address', cw, 2);
      lines.forEach((l, k) => ctx.fillText(l, L, yb(308) + k * 74 * v));
      const py = yb(308) + ((lines.length - 1) * 74 + 86) * v;
      const f = facts(d);
      let factsW = 0;
      if (f.length) { ctx.font = `700 ${px(22)}px ${MA}`; setSpacing(ctx, 2); const ft = wrapLines(ctx, f.join('  ·  ').toUpperCase(), cw * 0.5, 1)[0]; factsW = ctx.measureText(ft).width; ctx.fillStyle = '#4c5853'; ctx.textAlign = 'right'; ctx.fillText(ft, R, py - 6 * v); setSpacing(ctx, 0); ctx.textAlign = 'left'; }
      ctx.fillStyle = d.brandColor; ctx.fillText(fitText(ctx, d.price || '€000,000', 'italic 400', SE, cw - factsW - px(30), px(56), px(36)), L, py);
      ctx.fillStyle = '#c9c5bb'; ctx.fillRect(L, yb(94), cw, 2);
      const r = px(38), ax = R - r, ay = F.B - r - 2;
      circleImg(ctx, M && M.agentImg, ax, ay, r, d.brandColor, initialsOf(d.agent));
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillStyle = STONE_INK; ctx.font = `700 ${px(26)}px ${MA}`;
      const agent = wrapLines(ctx, d.agent || 'Agent name', cw * 0.45, 1)[0];
      ctx.fillText(agent, ax - r - px(16), ay - px(16)); ctx.fillStyle = '#4c5853'; ctx.font = `500 ${px(24)}px ${MA}`;
      ctx.fillText(wrapLines(ctx, d.phone || 'Phone number', cw * 0.45, 1)[0], ax - r - px(16), ay + px(18));
      brandTag(ctx, d, L, ay, STONE_INK, MA, px(22), cw * 0.45);
    },
    photo(ctx, d, img, i, n) {
      const { L, R, cw, yb, px } = F;
      ctx.fillStyle = STONE; ctx.fillRect(0, 0, F.w, F.h);
      fillPhoto(ctx, img, L, F.T, F.w - 2 * L, yb(150) - F.T);
      ctx.fillStyle = STONE_INK; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = `400 ${px(36)}px ${SE}`;
      ctx.fillText(wrapLines(ctx, d.address || '', cw - px(200), 1)[0] || '', L, yb(92));
      counter(ctx, i, n, R, yb(92), '#4c5853', MA);
      ctx.fillStyle = '#c9c5bb'; ctx.fillRect(L, yb(50), cw, 2);
      brandTag(ctx, d, L, yb(14), STONE_INK, MA, px(20));
    },
    contact(ctx, d, img) { contactSlide(ctx, d, img, { fam: SE, align: 'center', serif: true }); },
    neighbourhood(ctx, d, img, i, n) { neighbourhoodSlide(ctx, d, { fam: SE, serif: true }, i, n); }
  };

  /* ---------- template 5: Side band ---------- */
  const BAND = 180; // band width; its text sits 60+ px from the left edge
  const T5 = {
    name: 'Side band',
    bandWidth: BAND,
    band(ctx, d, small) {
      const { px, yt, v } = F, ink = onColor(d.brandColor), mid = (BAND - 8) / 2;
      ctx.fillStyle = d.brandColor; ctx.fillRect(0, 0, BAND, F.h);
      ctx.fillStyle = d.accentColor; ctx.fillRect(BAND - 8, 0, 8, F.h);
      // The band is too narrow for a logo inside the safe area, so it carries the initials; a logo is shown in the brand line.
      ctx.fillStyle = d.accentColor; ctx.beginPath(); ctx.arc(mid, yt(46), px(46), 0, 7); ctx.fill();
      ctx.fillStyle = onColor(d.accentColor); ctx.font = `900 ${px(40)}px ${AR}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(initialsOf(d.brand), mid, yt(46) + 3);
      const maxLen = F.B - (F.T + 140 * v);
      ctx.save(); ctx.translate(mid, F.B); ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(fitText(ctx, d.address || 'Property address', 800, AR, maxLen, small ? px(40) : px(52), px(28)), 0, 0); ctx.restore();
    },
    cover(ctx, d, img, i, n) {
      const { R, yt, yb, px, v } = F, x0 = BAND + px(40), cw = R - x0;
      fillPhoto(ctx, img, BAND, 0, F.w - BAND, F.h);
      darken(ctx, 0, yt(170), 0.55, 0, '8,14,13'); darken(ctx, yb(590), F.h, 0, 0.9, '8,14,13');
      T5.band(ctx, d, false);
      ctx.textBaseline = 'middle';
      brandTag(ctx, d, x0, yt(22), '#fff', AR, px(24));
      pill(ctx, (d.status || 'Just Listed').toUpperCase(), x0, yt(70), px(54), '#fff', '#15201d', `800 ${px(22)}px ${AR}`, px(24), 'left');
      drawBer(ctx, d, x0, yt(140), px(48), 'left');
      const r = px(138), bx = R - r, by = yb(490);
      ctx.fillStyle = d.accentColor; ctx.beginPath(); ctx.arc(bx, by, r, 0, 7); ctx.fill();
      ctx.lineWidth = 6; ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, r - px(14), 0, 7); ctx.stroke();
      ctx.fillStyle = onColor(d.accentColor); ctx.textAlign = 'center';
      ctx.font = `700 ${px(22)}px ${AR}`; setSpacing(ctx, 3); ctx.fillText('GUIDE PRICE', bx, by - r * 0.41); setSpacing(ctx, 0);
      ctx.fillText(fitText(ctx, d.price || '€000,000', 900, AR, r * 1.38, px(52), px(26)), bx, by + px(6));
      const f = facts(d);
      if (f.length) { ctx.font = `700 ${px(22)}px ${AR}`; ctx.fillText(wrapLines(ctx, f.slice(0, 2).join(' · '), r * 1.5, 1)[0], bx, by + r * 0.42); }
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#fff'; ctx.font = `700 ${px(42)}px ${AR}`;
      wrapLines(ctx, d.address || '', Math.min(px(560), cw), 2).forEach((l, k) => ctx.fillText(l, x0, yb(290) + k * 52 * v));
      const top = F.B - 150 * v;
      ctx.fillStyle = '#fff'; rr(ctx, x0, top, cw, F.B - top, px(24)); ctx.fill();
      let swipeW = 0;
      if (n > 1) { ctx.fillStyle = d.brandColor; ctx.font = `800 ${px(24)}px ${AR}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; swipeW = ctx.measureText('SWIPE →').width + px(24); ctx.fillText('SWIPE →', R - px(24), top + 75 * v); }
      agentStrip(ctx, d, x0 + px(26), top + 75 * v, '#15201d', '#4f5d58', AR, px(44), cw - px(52) - swipeW);
    },
    photo(ctx, d, img, i, n) {
      const { R, yt, yb, px } = F;
      fillPhoto(ctx, img, BAND, 0, F.w - BAND, F.h);
      darken(ctx, 0, yt(140), 0.5, 0, '8,14,13'); darken(ctx, yb(130), F.h, 0, 0.8, '8,14,13');
      T5.band(ctx, d, true);
      brandTag(ctx, d, BAND + px(40), yt(22), '#fff', AR, px(24));
      counter(ctx, i, n, R, yb(20), '#fff', AR);
    },
    contact(ctx, d, img) { contactSlide(ctx, d, img, { fam: AR, align: 'center' }); },
    neighbourhood(ctx, d, img, i, n) { neighbourhoodSlide(ctx, d, { fam: AR }, i, n); }
  };

  /* ---------- contact slide (last in every carousel) ---------- */
  function contactSlide(ctx, d, img, o) {
    const { L, cw, yt, px, v } = F, ink = onColor(d.brandColor), left = o.align === 'left';
    const r = px(170), cx = left ? L + r + px(12) : F.cx, tx = left ? L : F.cx;
    if (img) cover(ctx, img, 0, 0, F.w, F.h);
    ctx.fillStyle = rgba(d.brandColor, img ? 0.9 : 1); ctx.fillRect(0, 0, F.w, F.h);
    ctx.textBaseline = 'alphabetic';
    circleImg(ctx, M && M.agentImg, cx, yt(340), r, rgba('#000000', 0.25), initialsOf(d.agent));
    ctx.lineWidth = 8; ctx.strokeStyle = d.accentColor; ctx.beginPath(); ctx.arc(cx, yt(340), r + px(12), 0, 7); ctx.stroke();
    const ui = o.serif ? MA : o.fam;
    ctx.textAlign = left ? 'left' : 'center'; ctx.fillStyle = d.accentColor;
    ctx.font = `800 ${px(26)}px ${ui}`; setSpacing(ctx, 6); ctx.fillText('BOOK A VIEWING', tx, yt(left ? 630 : 618)); setSpacing(ctx, 0);
    ctx.fillStyle = ink; ctx.fillText(fitText(ctx, d.agent || 'Agent name', o.serif ? 400 : 800, o.fam, cw, px(92), px(52)), tx, yt(720));
    ctx.fillStyle = d.accentColor; ctx.fillText(fitText(ctx, d.phone || 'Phone number', o.serif ? 400 : 800, o.fam, cw, px(74), px(40)), tx, yt(814));
    ctx.fillStyle = rgba(ink, 0.3); ctx.fillRect(left ? L : F.cx - 80, yt(870), 160, 4);
    ctx.fillStyle = ink; ctx.font = `500 ${px(36)}px ${ui}`;
    wrapLines(ctx, d.address || 'Property address', cw - px(40), 2).forEach((l, k) => ctx.fillText(l, tx, yt(940) + k * 48 * v));
    if (d.price) { ctx.fillStyle = d.accentColor; ctx.font = `700 ${px(40)}px ${ui}`; ctx.fillText(wrapLines(ctx, d.price, cw, 1)[0], tx, yt(1064)); }
    const bw = Math.min(cw, brandWidth(ctx, d, ui, px(28))), bx = left ? L : F.cx - bw / 2;
    brandTag(ctx, d, bx, yt(1202), ink, ui, px(28), cw);
  }

  /* ---------- neighbourhood slide (second to last; only when the listing has a neighbourhood profile) ----------
     d.neighbourhood = { walking, rows: [{ label, name, dist }] } where name is null when none was found. */
  function neighbourhoodSlide(ctx, d, o, i, n) {
    const { L, R, cw, yt, px, v } = F, nb = d.neighbourhood, ink = '#16201d', muted = '#56635e', ui = o.serif ? MA : o.fam;
    ctx.fillStyle = '#f4f1ea'; ctx.fillRect(0, 0, F.w, F.h);
    ctx.fillStyle = d.brandColor; ctx.fillRect(0, 0, F.w, 14);
    let cW = 0;
    if (n) { counter(ctx, i, n, R, yt(32), muted, ui); ctx.font = `700 ${px(28)}px ${ui}`; cW = ctx.measureText(`${i} / ${n}`).width + px(24); }
    brandTag(ctx, d, L, yt(32), ink, ui, px(24), cw - cW);
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = ink;
    ctx.fillText(fitText(ctx, 'The neighbourhood', o.serif ? 400 : 800, o.fam, cw, px(88), px(56)), L, yt(192));
    ctx.fillStyle = d.accentColor; ctx.fillRect(L, yt(222), 120, 8);
    ctx.fillStyle = muted; ctx.font = `500 ${px(32)}px ${MA}`;
    ctx.fillText(wrapLines(ctx, d.address || '', cw, 1)[0] || '', L, yt(286));
    const rows = nb.rows, top = yt(350), bottom = F.B - 70 * v;
    const rowH = Math.min(150 * v, (bottom - top) / Math.max(1, rows.length)), pillH = Math.min(px(60), rowH * 0.42);
    rows.forEach((r, k) => {
      const y = top + k * rowH;
      if (r.label) { ctx.fillStyle = muted; ctx.font = `800 ${px(22)}px ${MA}`; setSpacing(ctx, 3); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillText(wrapLines(ctx, r.label.toUpperCase(), cw, 1)[0], L, y + rowH * 0.21); setSpacing(ctx, 0); }
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      if (!r.name) { ctx.fillStyle = muted; ctx.font = `500 ${px(38)}px ${MA}`; ctx.fillText('None within 2 km', L, y + rowH * 0.59); }
      else {
        let pw = 0;
        if (r.dist) { ctx.font = `800 ${px(24)}px ${MA}`; setSpacing(ctx, 2); pw = ctx.measureText(r.dist).width + px(48) + px(24); setSpacing(ctx, 0); }
        ctx.fillStyle = ink; ctx.font = `${o.serif ? 400 : 700} ${px(42)}px ${o.fam}`;
        ctx.fillText(wrapLines(ctx, r.name, cw - pw, 1)[0] || '', L, y + rowH * 0.59);
        if (r.dist) pill(ctx, r.dist, R, y + rowH * 0.31, pillH, d.brandColor, onColor(d.brandColor), `800 ${px(24)}px ${MA}`, px(24), 'right');
      }
      if (k < rows.length - 1 && rows[k + 1].label) { ctx.fillStyle = '#dcd6ca'; ctx.fillRect(L, y + rowH - 12, cw, 2); }
    });
    ctx.fillStyle = muted; ctx.font = `500 ${px(22)}px ${MA}`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(nb.walking ? 'Walking times along paths and roads.' : 'Straight-line distances.', L, F.B - 38 * v);
    ctx.fillText('Map data © OpenStreetMap contributors', L, F.B - px(6)); // descenders stay inside the safe area
  }

  /* ---------- slide model + rendering ----------
     model = { d, photos: [image|null], aiPhotos: [bool] (same order; AI images get a visible label), agentImg, logoImg }   (d: listing fields, brand colours, neighbourhood) */
  const TEMPLATES = [T1, T2, T3, T4, T5];

  /* cover + one slide per extra photo + neighbourhood (if any) + contact, within the format's slide limit. */
  function slideList(model, fmt) {
    const hasNb = !!(model.d.neighbourhood && model.d.neighbourhood.rows && model.d.neighbourhood.rows.length);
    const max = fmt ? fmt.maxSlides : Infinity;
    const photoSlides = Math.max(0, Math.min(model.photos.length - 1, max - 2 - (hasNb ? 1 : 0)));
    const out = [{ kind: 'cover' }];
    for (let k = 1; k <= photoSlides; k++) out.push({ kind: 'photo', idx: k });
    if (hasNb) out.push({ kind: 'neighbourhood' });
    out.push({ kind: 'contact' });
    return out;
  }

  function drawSlide(ctx, model, slides, si, tplIdx, fmt) {
    F = makeFrame(fmt); M = model;
    M.aiImages = (model.photos || []).filter((p, k) => p && model.aiPhotos && model.aiPhotos[k]); M.aiDrawn = [];
    const T = TEMPLATES[tplIdx || 0], d = model.d, s = slides[si], n = slides.length;
    const imgAt = k => model.photos[k] || null;
    ctx.save(); ctx.clearRect(0, 0, F.w, F.h);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, F.w, F.h);
    if (s.kind === 'cover') T.cover(ctx, d, imgAt(0), 1, n);
    else if (s.kind === 'photo') {
      T.photo(ctx, d, imgAt(s.idx), si + 1, n);
      if (fmt.berOnPhotoSlides) drawBer(ctx, d, T.bandWidth ? T.bandWidth + F.px(40) : F.L, F.yt(70), F.px(44), 'left');
    }
    else if (s.kind === 'neighbourhood') T.neighbourhood(ctx, d, imgAt(0), si + 1, n);
    else T.contact(ctx, d, imgAt(0));
    ctx.restore();
    const shown = M.aiDrawn; M.aiDrawn = []; M.aiImages = null;
    const biggest = new Map(); // one label per AI image, on its largest drawn area
    for (const r of shown) { const b = biggest.get(r.img); if (!b || r.w * r.h > b.w * b.h) biggest.set(r.img, r); }
    for (const r of biggest.values()) aiLabel(ctx, r);
    const labelled = shown.length > 0;
    F = null; M = null;
    return { aiLabel: labelled };
  }

  /* ---------- listing → slide data (shared by the studio and the server, so facts are mapped identically) ----------
     Price, address, beds, baths, area and BER come only from the listing row; nothing is generated. */
  /* Neighbourhood profile → slide rows: nearest primary school, nearest secondary school, up to 3 grocery stores. */
  function neighbourhoodRows(data) {
    if (!data || !data.categories) return null;
    const c = data.categories, walking = data.distance_type === 'walking';
    const dist = p => {
      if (p.distance_type === 'walking' && p.walking_time_s) return `${Math.max(1, Math.round(p.walking_time_s / 60))} min walk`;
      const m = p.distance_m, t = m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
      return p.distance_type === 'walking' ? `${t} walk` : t;
    };
    const first = k => c[k] && c[k].places[0];
    const rows = [
      { label: 'Primary school', name: first('primary_school') ? first('primary_school').name : null, dist: first('primary_school') ? dist(first('primary_school')) : '' },
      { label: 'Secondary school', name: first('secondary_school') ? first('secondary_school').name : null, dist: first('secondary_school') ? dist(first('secondary_school')) : '' }
    ];
    const shops = (c.grocery && c.grocery.places.slice(0, 3)) || [];
    if (!shops.length) rows.push({ label: 'Grocery stores', name: null, dist: '' });
    shops.forEach((p, k) => rows.push({ label: k === 0 ? 'Grocery stores' : '', name: p.name, dist: dist(p) }));
    return rows.some(r => r.name) ? { walking, rows } : null;
  }

  const DEFAULT_COLOURS = { brandColor: '#0e5a4a', accentColor: '#f2b544' };
  function slideData(listing, agent, neighbourhoodData) {
    const l = listing || {}, a = agent || {};
    const eur = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
    const num = v => (v === null || v === undefined ? '' : String(Number(v.toFixed ? v.toFixed(1) : v)));
    return {
      address: l.address || '', price: l.price === null || l.price === undefined ? '' : eur.format(l.price),
      beds: num(l.bedrooms), baths: num(l.bathrooms), area: l.area_sqm === null || l.area_sqm === undefined ? '' : num(l.area_sqm) + ' m²',
      features: l.features || [], status: l.status || 'Just Listed', open: '', ber: l.ber || '',
      agent: a.name || '', phone: a.phone || '', brand: a.company || '',
      neighbourhood: neighbourhoodRows(neighbourhoodData), ...DEFAULT_COLOURS
    };
  }

  const api = {
    slideData, neighbourhoodRows, DEFAULT_COLOURS, AI_LABEL,
    AR, MA, SE, TEMPLATES, makeFrame, slideList, drawSlide, drawBer,
    cover, rr, circleImg, initialsOf, wrapLines, hexToRgb, rgba, luminance, onColor, facts, setSpacing, fit
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ListingRender = api;
})(typeof self !== 'undefined' ? self : this);
