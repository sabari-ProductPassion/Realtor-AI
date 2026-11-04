'use strict';
/* Realtor AI app shell: profile menu, side nav, and the Airtable-style listings grid. No framework. */
(function () {
  const $ = id => document.getElementById(id);

  /* ---------- columns ---------- */
  const COLS = [
    { key: 'property_id', label: 'Property ID', type: 'text', icon: 'ID', width: 124, cls: 'c-pid' },
    { key: 'address', label: 'Property address', type: 'text', icon: 'Aa', width: 300 },
    { key: 'bedrooms', label: 'Bedrooms', type: 'int', icon: '#', width: 112, num: true },
    { key: 'bathrooms', label: 'Bathrooms', type: 'num', icon: '#', width: 116, num: true },
    { key: 'area_sqm', label: 'Area (m²)', type: 'num', icon: '#', width: 112, num: true },
    { key: 'price', label: 'List price', type: 'money', icon: '€', width: 136, num: true },
    { key: 'features', label: 'Key features', type: 'tags', icon: '≡', width: 300 },
    { key: 'images', label: 'Images', type: 'images', icon: '▣', width: 184 },
    { key: 'seller_name', label: 'Seller name', type: 'text', icon: 'Aa', width: 176 },
    { key: 'seller_phone', label: 'Seller contact number', type: 'text', icon: '☎', width: 196 }
  ];
  const COL = Object.fromEntries(COLS.map(c => [c.key, c]));
  const ROW_W = 136; // row number + delete + Make post (keep in sync with .c-pid left in app.css)
  const studioUrl = id => '/studio?listing=' + encodeURIComponent(id);

  /* ---------- state ---------- */
  let listings = [], view = [], query = '', sort = { key: null, dir: 1 };
  let active = null;   // { id, col }
  let editing = null;  // { id, col, input, td }
  let pending = 0;
  let me = null, avatarStamp = Date.now();

  /* ---------- api ---------- */
  async function api(method, url, body) {
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) { location.href = '/login'; throw new Error('Not logged in.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status, fields: data.fields });
    return data;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3800);
  }
  function setSaving(delta, err) {
    pending += delta;
    const s = $('saveState');
    if (err) { s.textContent = 'Not saved'; s.className = 'save-state err'; return; }
    s.className = 'save-state';
    s.textContent = pending > 0 ? 'Saving…' : 'All changes saved';
  }

  /* ---------- formatting & parsing ---------- */
  const eur = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const dec = new Intl.NumberFormat('en-IE', { maximumFractionDigits: 1 });
  function displayText(col, l) {
    const v = l[col.key];
    if (v === null || v === undefined || v === '') return '';
    if (col.type === 'money') return eur.format(v);
    if (col.key === 'area_sqm') return dec.format(v) + ' m²';
    if (col.type === 'num' || col.type === 'int') return dec.format(v);
    return String(v);
  }
  function editText(col, l) {
    const v = l[col.key];
    if (col.type === 'tags') return (v || []).join(', ');
    return v === null || v === undefined ? '' : String(v);
  }
  /* Returns { value } or { error }. Server validation is the real check; this catches typos early. */
  function parse(col, raw) {
    const s = raw.trim();
    if (col.type === 'tags') return { value: s.split(',').map(x => x.trim()).filter(Boolean) };
    if (col.type === 'text') return { value: s };
    if (!s) return { value: null };
    let t = s.replace(/[€,\s]|m²|m2|sqm/gi, ''), mult = 1;
    if (col.type === 'money') {
      const m = /^([\d.]+)([km])$/i.exec(t);
      if (m) { t = m[1]; mult = m[2].toLowerCase() === 'k' ? 1e3 : 1e6; }
    }
    const n = Number(t) * mult;
    if (!Number.isFinite(n) || t === '') return { error: `${col.label}: enter a number.` };
    if (n < 0) return { error: `${col.label} can't be negative.` };
    if (col.type === 'int' && !Number.isInteger(n)) return { error: `${col.label} must be a whole number.` };
    if (col.type === 'money') return { value: Math.round(n) };
    return { value: n };
  }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  /* ---------- view (search + sort) ---------- */
  function computeView() {
    const q = query.trim().toLowerCase();
    view = !q ? listings.slice() : listings.filter(l =>
      [l.property_id, l.address, l.seller_name, l.seller_phone, (l.features || []).join(' '), l.price == null ? '' : eur.format(l.price)]
        .some(v => String(v || '').toLowerCase().includes(q)));
    if (sort.key) {
      const c = COL[sort.key];
      const val = l => c.type === 'tags' ? (l.features || []).join(', ') : c.type === 'images' ? l.images.length : l[c.key];
      view.sort((a, b) => {
        const x = val(a), y = val(b), ex = x === null || x === '' || x === undefined, ey = y === null || y === '' || y === undefined;
        if (ex || ey) return ex === ey ? 0 : ex ? 1 : -1; // blanks last
        return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true, sensitivity: 'base' })) * sort.dir;
      });
    }
  }

  /* ---------- rendering ---------- */
  function svg(path) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = path; return s;
  }
  const ICON_TRASH = '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>';
  const ICON_POST = '<rect x="4" y="4" width="16" height="16" rx="4.5"/><circle cx="12" cy="12" r="3.6"/><circle cx="16.6" cy="7.4" r=".6" fill="currentColor"/>';
  const ICON_CLIP = '<path d="M8 12.5l5.5-5.5a3 3 0 014.2 4.2l-7 7a5 5 0 01-7-7l6.5-6.5"/>';

  function renderHead() {
    const tr = $('headRow'); tr.innerHTML = '';
    const rn = document.createElement('th'); rn.className = 'c-row'; rn.style.width = ROW_W + 'px';
    rn.innerHTML = '<span class="sr">Row</span>'; tr.appendChild(rn);
    COLS.forEach(c => {
      const th = document.createElement('th');
      th.style.width = c.width + 'px'; th.dataset.col = c.key;
      if (c.cls) th.className = c.cls;
      if (c.num) th.classList.add('num');
      th.setAttribute('aria-sort', sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
      const b = document.createElement('button'); b.type = 'button';
      b.title = 'Sort by ' + c.label;
      const ty = document.createElement('span'); ty.className = 'ty'; ty.textContent = c.icon; ty.setAttribute('aria-hidden', 'true');
      const lb = document.createElement('span'); lb.textContent = c.label;
      const so = document.createElement('span'); so.className = 'sort'; so.setAttribute('aria-hidden', 'true');
      so.textContent = sort.key === c.key ? (sort.dir === 1 ? '▲' : '▼') : '';
      b.append(ty, lb, so);
      b.onclick = () => {
        if (sort.key !== c.key) sort = { key: c.key, dir: 1 };
        else if (sort.dir === 1) sort.dir = -1;
        else sort = { key: null, dir: 1 };
        renderHead(); render();
      };
      th.appendChild(b); tr.appendChild(th);
    });
  }

  function cellContent(td, c, l) {
    td.textContent = '';
    td.classList.remove('empty-cell');
    if (c.type === 'tags') {
      const wrap = document.createElement('div'); wrap.className = 'chips';
      (l.features || []).forEach(f => { const s = document.createElement('span'); s.className = 'chip'; s.textContent = f; wrap.appendChild(s); });
      td.appendChild(wrap);
      td.title = (l.features || []).join(', ');
      return;
    }
    if (c.type === 'images') {
      const wrap = document.createElement('div'); wrap.className = 'thumbs';
      l.images.slice(0, 3).forEach(iid => {
        const im = document.createElement('img'); im.alt = ''; im.loading = 'lazy';
        im.src = `/api/listings/${l.id}/images/${iid}?size=thumb`; wrap.appendChild(im);
      });
      if (l.images.length > 3) { const m = document.createElement('span'); m.className = 'more'; m.textContent = '+' + (l.images.length - 3); wrap.appendChild(m); }
      if (!l.images.length) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'attach'; b.tabIndex = -1;
        b.append(svg(ICON_CLIP), document.createTextNode('Add photos')); wrap.appendChild(b);
      }
      td.appendChild(wrap);
      td.title = l.images.length ? `${l.images.length} photo${l.images.length > 1 ? 's' : ''}. Press Enter to manage.` : '';
      return;
    }
    const t = displayText(c, l);
    td.textContent = t;
    td.title = t.length > 30 ? t : '';
  }

  function render() {
    if (editing) return; // never rebuild under an open editor
    computeView();
    const body = $('gridBody'); body.innerHTML = '';
    view.forEach((l, i) => {
      const tr = document.createElement('tr'); tr.dataset.id = l.id; tr.setAttribute('aria-rowindex', i + 2);
      const rn = document.createElement('td'); rn.className = 'c-row';
      rn.innerHTML = '<div class="rownum"><span class="slot"><span class="n"></span><button type="button" class="icon-btn del" tabindex="-1"></button></span>' +
        '<a class="post" tabindex="-1"></a></div>';
      const post = rn.querySelector('.post');
      post.href = studioUrl(l.id); post.append(svg(ICON_POST), document.createTextNode('Make post'));
      post.setAttribute('aria-label', `Make an Instagram post for ${l.property_id}`);
      post.title = 'Open Listing Studio with this listing (Ctrl+Enter on any cell in the row)';
      rn.querySelector('.n').textContent = i + 1;
      const del = rn.querySelector('.del'); del.appendChild(svg(ICON_TRASH));
      del.setAttribute('aria-label', 'Delete listing ' + l.property_id); del.title = 'Delete listing';
      tr.appendChild(rn);
      COLS.forEach(c => {
        const td = document.createElement('td');
        td.dataset.col = c.key; td.setAttribute('role', 'gridcell'); td.tabIndex = -1;
        if (c.cls) td.className = c.cls;
        if (c.num) td.classList.add('num');
        cellContent(td, c, l);
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    $('listingsGrid').setAttribute('aria-rowcount', view.length + 1);
    const has = listings.length > 0;
    $('listingsGrid').hidden = !has;
    $('addRow').hidden = !has;
    $('empty').hidden = has;
    $('noResults').hidden = !has || view.length > 0;
    $('count').textContent = !has ? '' : query.trim() ? `${view.length} of ${listings.length}` : String(listings.length);
    paintActive(false);
  }

  function cellEl(id, col) {
    return $('gridBody').querySelector(`tr[data-id="${id}"] td[data-col="${col}"]`);
  }
  function refreshRow(l) {
    if (editing && editing.id === l.id) return;
    const tr = $('gridBody').querySelector(`tr[data-id="${l.id}"]`);
    if (!tr) return render();
    COLS.forEach(c => cellContent(tr.querySelector(`td[data-col="${c.key}"]`), c, l));
  }

  /* ---------- selection ---------- */
  function paintActive(focus) {
    $('gridBody').querySelectorAll('td.active').forEach(td => { td.classList.remove('active'); td.tabIndex = -1; td.removeAttribute('aria-selected'); });
    let td = active && cellEl(active.id, active.col);
    if (!td) {
      // keep the grid reachable by Tab: first cell is the tab stop
      const first = $('gridBody').querySelector('td[role=gridcell]');
      if (first) first.tabIndex = 0;
      return;
    }
    td.classList.add('active'); td.tabIndex = 0; td.setAttribute('aria-selected', 'true');
    if (focus) { td.focus({ preventScroll: true }); td.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  function select(id, col, focus = true) { active = { id, col }; paintActive(focus); }
  function move(dr, dc) {
    if (!active || !view.length) return;
    let r = view.findIndex(l => l.id === active.id), c = COLS.findIndex(x => x.key === active.col);
    if (r < 0) r = 0;
    c += dc;
    if (c >= COLS.length) { c = 0; r++; } else if (c < 0) { c = COLS.length - 1; r--; }
    r = Math.max(0, Math.min(view.length - 1, r + dr));
    select(view[r].id, COLS[c].key);
  }
  const byId = id => listings.find(l => l.id === id);

  /* ---------- editing ---------- */
  function startEdit(seed) {
    if (!active || editing) return;
    const c = COL[active.col], l = byId(active.id), td = cellEl(active.id, active.col);
    if (!l || !td) return;
    if (c.type === 'images') return openImages(l.id);
    const input = document.createElement('input');
    input.className = 'ed'; input.type = 'text'; input.spellcheck = c.type === 'text' || c.type === 'tags';
    input.setAttribute('aria-label', c.label);
    if (c.num) input.inputMode = 'decimal';
    if (c.key === 'seller_phone') input.inputMode = 'tel';
    if (c.type === 'tags') input.placeholder = 'Comma-separated, e.g. Garden, Garage';
    input.value = seed !== undefined ? seed : editText(c, l);
    td.textContent = ''; td.classList.add('editing'); td.appendChild(input);
    editing = { id: l.id, col: c.key, input, td };
    input.focus();
    if (seed === undefined) input.select(); else input.setSelectionRange(input.value.length, input.value.length);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); if (commit()) move(e.shiftKey ? -1 : 1, 0); }
      else if (e.key === 'Tab') { e.preventDefault(); if (commit()) move(0, e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => { if (editing && editing.input === input) commit(true); });
  }
  function endEdit() {
    const e = editing; editing = null;
    e.td.classList.remove('editing');
    const l = byId(e.id); if (l) cellContent(e.td, COL[e.col], l);
  }
  function cancel() { const e = editing; endEdit(); select(e.id, e.col); }

  /* Returns false when the value is invalid and the editor stays open. */
  function commit(fromBlur) {
    const e = editing, c = COL[e.col], l = byId(e.id);
    const p = parse(c, e.input.value);
    if (p.error) {
      toast(p.error);
      if (fromBlur) { endEdit(); flagBad(e.id, e.col); return false; }
      e.input.focus(); return false;
    }
    if (c.key === 'property_id' && !p.value) {
      toast("Property ID can't be empty.");
      if (fromBlur) { endEdit(); return false; }
      return false;
    }
    endEdit();
    if (!fromBlur) select(e.id, e.col);
    if (same(p.value, l[c.key])) return true;
    save(l, { [c.key]: p.value });
    return true;
  }
  function flagBad(id, col) {
    const td = cellEl(id, col); if (!td) return;
    td.classList.add('bad'); setTimeout(() => td.classList.remove('bad'), 2000);
  }

  async function save(l, patch) {
    const before = {}; for (const k in patch) before[k] = l[k];
    Object.assign(l, patch); refreshRow(l);
    const keys = Object.keys(patch);
    keys.forEach(k => { const td = cellEl(l.id, k); if (td) td.classList.add('saving'); });
    setSaving(1);
    try {
      const { listing } = await api('PATCH', `/api/listings/${l.id}`, patch);
      for (const k of keys) l[k] = listing[k];
      l.updated_at = listing.updated_at;
      setSaving(-1);
      if (sort.key && keys.includes(sort.key)) render(); else refreshRow(l);
    } catch (err) {
      Object.assign(l, before); setSaving(-1, true);
      refreshRow(l); toast(err.message);
      keys.forEach(k => flagBad(l.id, k));
    }
    keys.forEach(k => { const td = cellEl(l.id, k); if (td) td.classList.remove('saving'); });
  }

  /* ---------- grid events ---------- */
  const body = $('gridBody');
  body.addEventListener('mousedown', e => {
    const td = e.target.closest('td[role=gridcell]');
    if (!td || td.classList.contains('editing')) return;
    const id = +td.parentElement.dataset.id, col = td.dataset.col;
    const wasActive = active && active.id === id && active.col === col;
    if (editing) commit(true);
    e.preventDefault(); // keep focus handling ours
    select(id, col);
    if (COL[col].type === 'images' && (e.target.closest('.attach') || e.target.closest('img') || wasActive)) openImages(id);
    else if (wasActive) startEdit();
  });
  body.addEventListener('dblclick', e => {
    const td = e.target.closest('td[role=gridcell]');
    if (td && !editing) startEdit();
  });
  body.addEventListener('click', e => {
    const del = e.target.closest('.del');
    if (del) confirmDelete(+del.closest('tr').dataset.id);
  });
  body.addEventListener('focusin', e => {
    const td = e.target.closest('td[role=gridcell]');
    if (td && !editing && !(active && active.id === +td.parentElement.dataset.id && active.col === td.dataset.col)) {
      select(+td.parentElement.dataset.id, td.dataset.col, false);
    }
  });
  body.addEventListener('keydown', e => {
    if (editing || !active) return;
    const c = COL[active.col];
    const keys = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (keys[e.key]) { e.preventDefault(); move(...keys[e.key]); return; }
    if (e.key === 'Tab') {
      const atEnd = e.shiftKey ? (COLS[0].key === active.col && view[0] && view[0].id === active.id)
        : (COLS[COLS.length - 1].key === active.col && view[view.length - 1].id === active.id);
      if (!atEnd) { e.preventDefault(); move(0, e.shiftKey ? -1 : 1); }
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); location.href = studioUrl(active.id); return; }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(); return; }
    if (e.key === 'Escape') { e.preventDefault(); active = null; paintActive(false); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && c.type !== 'images' && c.key !== 'property_id') {
      e.preventDefault();
      const l = byId(active.id), v = c.type === 'tags' ? [] : c.type === 'text' ? '' : null;
      if (!same(l[c.key], v)) save(l, { [c.key]: v });
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && c.type !== 'images') { e.preventDefault(); startEdit(e.key); }
  });
  $('search').addEventListener('input', e => { query = e.target.value; render(); });

  /* ---------- add / delete ---------- */
  async function addListing(fields = {}, edit = true) {
    if (editing) commit(true);
    setSaving(1);
    try {
      const { listing } = await api('POST', '/api/listings', fields);
      listings.push(listing); setSaving(-1);
      if (query) { query = ''; $('search').value = ''; }
      render();
      if (edit) { select(listing.id, 'address'); startEdit(); }
      return listing;
    } catch (err) { setSaving(-1, true); toast(err.message); }
  }
  $('addBtn').onclick = () => addListing();
  $('addRow').onclick = () => addListing();
  $('emptyAdd').onclick = () => addListing();
  $('sampleAdd').onclick = async () => {
    const samples = [
      { address: '14 Maple Avenue, Stillorgan, Co. Dublin', bedrooms: 4, bathrooms: 3, area_sqm: 152, price: 575000,
        features: ['South-facing garden', 'Garage', 'A2 BER', 'Close to Luas'], seller_name: 'Mary Byrne', seller_phone: '+353 87 555 0101' },
      { address: 'Apt 7, The Quays, Ringsend, Dublin 4', bedrooms: 2, bathrooms: 2, area_sqm: 81, price: 398000,
        features: ['Balcony', 'Parking space', 'Concierge'], seller_name: 'David Nolan', seller_phone: '+353 86 555 0177' },
      { address: '3 Orchard Lane, Celbridge, Co. Kildare', bedrooms: 3, bathrooms: 2, area_sqm: 118, price: 449500,
        features: ['Cul-de-sac', 'Renovated kitchen', 'Solar panels'], seller_name: 'Siobhán Kelly', seller_phone: '+353 85 555 0142' }
    ];
    $('sampleAdd').disabled = true;
    for (const s of samples) await addListing(s, false);
    $('sampleAdd').disabled = false;
    if (view[0]) select(view[0].id, 'property_id');
  };

  let pendingDelete = null;
  function confirmDelete(id) {
    const l = byId(id); if (!l) return;
    pendingDelete = id;
    $('confirmText').textContent = `${l.property_id}${l.address ? ' · ' + l.address : ''} and its photos will be deleted. This can't be undone.`;
    $('confirmDialog').showModal();
    $('confirmNo').focus();
  }
  $('confirmNo').onclick = () => $('confirmDialog').close();
  $('confirmDialog').addEventListener('close', () => {
    if (pendingDelete !== null && active) paintActive(true);
    pendingDelete = null;
  });
  $('confirmYes').onclick = async () => {
    const id = pendingDelete; pendingDelete = null; $('confirmDialog').close();
    const idx = view.findIndex(l => l.id === id);
    setSaving(1);
    try {
      await api('DELETE', `/api/listings/${id}`);
      listings = listings.filter(l => l.id !== id); setSaving(-1);
      if (active && active.id === id) active = null;
      render();
      const next = view[Math.min(idx, view.length - 1)];
      if (next) select(next.id, active ? active.col : 'property_id');
      toast('Listing deleted');
    } catch (err) { setSaving(-1, true); toast(err.message); }
  };

  /* ---------- images ---------- */
  let imgListing = null;
  function loadBitmap(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name} could not be read as an image.`)); };
      im.src = url;
    });
  }
  /* Draws the image onto a white canvas no larger than `max` px and returns a JPEG data URL. */
  function toJpeg(img, max, quality, square) {
    let sw = img.naturalWidth, sh = img.naturalHeight, sx = 0, sy = 0;
    if (square) { const s = Math.min(sw, sh); sx = (sw - s) / 2; sy = (sh - s) / 2; sw = sh = s; }
    const scale = Math.min(1, max / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * scale)); c.height = Math.max(1, Math.round(sh * scale));
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high'; x.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality);
  }

  function openImages(id) {
    if (editing) commit(true);
    imgListing = id; renderGallery(); $('viewer').hidden = true; $('gallery').hidden = false;
    $('imgStatus').textContent = ''; $('imgStatus').className = 'img-status';
    $('imgDialog').showModal();
  }
  function renderGallery() {
    const l = byId(imgListing); if (!l) return;
    $('imgTitle').textContent = `Images · ${l.property_id}`;
    $('imgSub').textContent = l.address || 'No address yet';
    const g = $('gallery'); g.innerHTML = '';
    l.images.forEach((iid, i) => {
      const li = document.createElement('li');
      li.innerHTML = '<button type="button" class="open"><img alt=""></button><div class="bar"><span></span><button type="button">Remove</button></div>';
      const img = li.querySelector('img'); img.src = `/api/listings/${l.id}/images/${iid}?size=thumb`;
      img.alt = `Photo ${i + 1} of ${l.property_id}`;
      li.querySelector('.open').setAttribute('aria-label', `View photo ${i + 1} full size`);
      li.querySelector('.open').onclick = () => {
        $('viewerImg').src = `/api/listings/${l.id}/images/${iid}`; $('viewerImg').alt = img.alt;
        $('gallery').hidden = true; $('viewer').hidden = false; $('viewerBack').focus();
      };
      li.querySelector('.bar span').textContent = `Photo ${i + 1}`;
      const rm = li.querySelector('.bar button'); rm.setAttribute('aria-label', `Remove photo ${i + 1}`);
      rm.onclick = async () => {
        rm.disabled = true;
        try {
          const { listing } = await api('DELETE', `/api/listings/${l.id}/images/${iid}`);
          l.images = listing.images; renderGallery(); refreshRow(l);
        } catch (err) { rm.disabled = false; toast(err.message); }
      };
      if (i === 0) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'Cover'; li.appendChild(t); }
      g.appendChild(li);
    });
  }
  async function uploadFiles(files) {
    const l = byId(imgListing); if (!l) return;
    const st = $('imgStatus'); st.className = 'img-status';
    files = [...files];
    const room = 20 - l.images.length;
    if (room <= 0) { st.textContent = 'This listing already has 20 photos.'; st.className = 'img-status err'; return; }
    if (files.length > room) toast(`Only the first ${room} photo${room > 1 ? 's' : ''} will be added (20 max).`);
    files = files.slice(0, room);
    let done = 0, failed = [];
    for (const f of files) {
      st.textContent = `Uploading ${done + 1} of ${files.length}…`;
      try {
        if (!/^image\/(jpeg|png|webp)$/.test(f.type)) throw new Error(`${f.name} is not a JPEG, PNG or WebP image.`);
        const img = await loadBitmap(f);
        const { listing } = await api('POST', `/api/listings/${l.id}/images`, { image: toJpeg(img, 1600, 0.85), thumb: toJpeg(img, 320, 0.8) });
        l.images = listing.images; done++;
        renderGallery(); refreshRow(l);
      } catch (err) { failed.push(err.message); }
    }
    if (failed.length) { st.textContent = failed.join(' '); st.className = 'img-status err'; }
    else st.textContent = `${done} photo${done === 1 ? '' : 's'} added.`;
  }
  $('imgPick').onclick = () => $('imgInput').click();
  $('imgInput').onchange = e => { uploadFiles(e.target.files); e.target.value = ''; };
  const dz = $('dropZone');
  ['dragenter', 'dragover'].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.remove('over'); }));
  dz.addEventListener('drop', e => uploadFiles(e.dataTransfer.files));
  $('imgClose').onclick = () => $('imgDialog').close();
  $('viewerBack').onclick = () => { $('viewer').hidden = true; $('gallery').hidden = false; };
  $('imgDialog').addEventListener('close', () => { imgListing = null; if (active) paintActive(true); });

  /* ---------- profile ---------- */
  const initials = n => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('') || '?';
  function paintAvatar(el) {
    el.textContent = '';
    if (me.has_avatar) {
      const im = document.createElement('img'); im.alt = ''; im.src = '/api/me/avatar?v=' + avatarStamp;
      im.onerror = () => { el.textContent = initials(me.name); };
      el.appendChild(im);
    } else el.textContent = initials(me.name);
  }
  function renderProfile() {
    $('topName').textContent = me.name; $('menuName').textContent = me.name; $('menuEmail').textContent = me.email;
    $('profileBtn').setAttribute('aria-label', `Account menu for ${me.name}`);
    paintAvatar($('topAvatar')); paintAvatar($('menuAvatar'));
    $('avatarRemove').hidden = !me.has_avatar;
    $('avatarUpload').textContent = me.has_avatar ? 'Change profile photo' : 'Upload profile photo';
  }
  const menu = $('profileMenu'), pbtn = $('profileBtn');
  const items = () => [...menu.querySelectorAll('[role=menuitem]')].filter(x => !x.hidden);
  function openMenu(open) {
    menu.hidden = !open; pbtn.setAttribute('aria-expanded', String(open));
    if (open) items()[0].focus();
  }
  pbtn.onclick = () => openMenu(menu.hidden);
  document.addEventListener('mousedown', e => { if (!menu.hidden && !e.target.closest('.profile')) openMenu(false); });
  menu.addEventListener('keydown', e => {
    const list = items(), i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); openMenu(false); pbtn.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    else if (e.key === 'Tab') openMenu(false);
  });
  $('avatarUpload').onclick = () => { openMenu(false); $('avatarInput').click(); };
  $('avatarInput').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const img = await loadBitmap(f);
      await api('POST', '/api/me/avatar', { image: toJpeg(img, 256, 0.88, true) });
      me.has_avatar = true; avatarStamp = Date.now(); renderProfile(); toast('Profile photo updated');
    } catch (err) { toast(err.message); }
  };
  $('avatarRemove').onclick = async () => {
    openMenu(false);
    try { await api('DELETE', '/api/me/avatar'); me.has_avatar = false; renderProfile(); toast('Profile photo removed'); }
    catch (err) { toast(err.message); }
  };

  /* ---------- side nav (mobile) ---------- */
  function navOpen(open) {
    $('sidenav').classList.toggle('open', open); $('scrim').hidden = !open;
    $('menuBtn').setAttribute('aria-expanded', String(open));
  }
  $('menuBtn').onclick = () => navOpen(!$('sidenav').classList.contains('open'));
  $('scrim').onclick = () => navOpen(false);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('sidenav').classList.contains('open')) navOpen(false); });

  /* ---------- boot ---------- */
  (async function boot() {
    renderHead();
    try {
      const [u, l] = await Promise.all([api('GET', '/api/me'), api('GET', '/api/listings')]);
      me = u.user; listings = l.listings;
      renderProfile(); render();
    } catch (err) { toast(err.message); }
    $('loading').hidden = true;
  })();
})();
