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
    { key: 'ber', label: 'BER', type: 'text', icon: '⚡', width: 84 },
    { key: 'status', label: 'Status', type: 'text', icon: '◉', width: 136 },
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
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status, fields: data.fields, reasons: data.reasons });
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
    if (c.key === 'property_id') {
      const a = document.createElement('a'); a.className = 'pid-link'; a.href = '/listings/' + l.id; a.tabIndex = -1;
      a.textContent = l.property_id; a.title = 'Open property page (Shift+Enter)';
      td.appendChild(a); return;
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
    if (e.target.closest('a.pid-link') && !editing) return; // let the link open the property page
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
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); navigate('/listings/' + active.id); return; }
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

  /* Shared confirm dialog: onYes runs after it closes; onCancel runs if dismissed. */
  let confirmYes = null, confirmCancel = null;
  function askConfirm(title, text, onYes, onCancel) {
    confirmYes = onYes; confirmCancel = onCancel || null;
    $('confirmTitle').textContent = title; $('confirmText').textContent = text;
    $('confirmDialog').showModal(); $('confirmNo').focus();
  }
  $('confirmNo').onclick = () => $('confirmDialog').close();
  $('confirmDialog').addEventListener('close', () => {
    const cb = confirmCancel; confirmYes = confirmCancel = null;
    if (cb) cb();
  });
  $('confirmYes').onclick = () => {
    const fn = confirmYes; confirmCancel = null; $('confirmDialog').close();
    if (fn) fn();
  };

  function confirmDelete(id) {
    const l = byId(id); if (!l) return;
    askConfirm('Delete listing?', `${l.property_id}${l.address ? ' · ' + l.address : ''} and its photos will be deleted. ` +
      "Scheduled posts for it stay in the Calendar. This can't be undone.", () => deleteListing(id), () => { if (active) paintActive(true); });
  }
  async function deleteListing(id) {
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
      li.innerHTML = '<button type="button" class="open"><img alt=""></button><div class="bar"><span></span><label class="ai"><input type="checkbox"> AI image</label><button type="button" class="rm">Remove</button></div>';
      const img = li.querySelector('img'); img.src = `/api/listings/${l.id}/images/${iid}?size=thumb`;
      img.alt = `Photo ${i + 1} of ${l.property_id}`;
      li.querySelector('.open').setAttribute('aria-label', `View photo ${i + 1} full size`);
      li.querySelector('.open').onclick = () => {
        $('viewerImg').src = `/api/listings/${l.id}/images/${iid}`; $('viewerImg').alt = img.alt;
        $('gallery').hidden = true; $('viewer').hidden = false; $('viewerBack').focus();
      };
      li.querySelector('.bar span').textContent = `Photo ${i + 1}`;
      const ai = li.querySelector('.ai input'), isAI = (l.ai_images || []).includes(iid);
      ai.checked = isAI; ai.setAttribute('aria-label', `Photo ${i + 1} is AI-generated or AI-edited`);
      li.querySelector('.ai').title = 'AI-generated or AI-edited images get a visible label on the slides and a note in the captions.';
      ai.onchange = async () => {
        ai.disabled = true;
        try { const { listing } = await api('PATCH', `/api/listings/${l.id}/images/${iid}`, { ai_generated: ai.checked }); Object.assign(l, listing); renderGallery(); }
        catch (err) { ai.checked = !ai.checked; toast(err.message); } finally { ai.disabled = false; }
      };
      if (isAI) { const t = document.createElement('span'); t.className = 'tag ai-tag'; t.textContent = 'AI'; li.appendChild(t); }
      const rm = li.querySelector('.bar .rm'); rm.setAttribute('aria-label', `Remove photo ${i + 1}`);
      rm.onclick = async () => {
        rm.disabled = true;
        try {
          const { listing } = await api('DELETE', `/api/listings/${l.id}/images/${iid}`);
          l.images = listing.images; l.ai_images = listing.ai_images; renderGallery(); refreshRow(l);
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
  $('imgDialog').addEventListener('close', () => {
    const id = imgListing; imgListing = null;
    if (!$('viewProperty').hidden && pp.id === id) {
      renderGalleryHero(); refreshCarouselCard(); refreshGroups();
      const facts = $('factsCard'); if (facts) facts.replaceWith(factsCard(cur())); // photo count
      return;
    }
    if (active) paintActive(true);
  });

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
  function openProfile() {
    openMenu(false);
    const f = $('profileForm'); f.elements.name.value = me.name; f.elements.phone.value = me.phone || ''; f.elements.company.value = me.company || '';
    $('profileErr').textContent = ''; $('profileDialog').showModal(); f.elements.phone.focus();
  }
  $('profileEdit').onclick = openProfile;
  $('profileCancel').onclick = () => $('profileDialog').close();
  $('profileForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const { user } = await api('PATCH', '/api/me', Object.fromEntries(new FormData(e.target)));
      Object.assign(me, user); renderProfile(); $('profileDialog').close(); toast('Profile saved');
      refreshCarouselCard();
    } catch (err) { $('profileErr').textContent = err.message; }
  });
  $('avatarInput').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const img = await loadBitmap(f);
      await api('POST', '/api/me/avatar', { image: toJpeg(img, 256, 0.88, true) });
      me.has_avatar = true; avatarStamp = Date.now(); renderProfile(); toast('Profile photo updated'); refreshCarouselCard();
    } catch (err) { toast(err.message); }
  };
  $('avatarRemove').onclick = async () => {
    openMenu(false);
    try { await api('DELETE', '/api/me/avatar'); me.has_avatar = false; avatarStamp = Date.now(); renderProfile(); toast('Profile photo removed'); refreshCarouselCard(); }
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

  /* ---------- calendar ---------- */
  const DAY = 864e5;
  const cal = { mode: 'month', cursor: startOfDay(new Date()), posts: [], loaded: false, openId: null, anchorKey: null };
  try { const m = localStorage.getItem('rai.calMode'); if (['month', 'week', 'day'].includes(m)) cal.mode = m; } catch (e) {}

  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; } // DST-safe
  function startOfWeek(d) { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)); } // Monday
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const fmt = (d, o) => d.toLocaleString('en-IE', o);
  const timeOf = d => fmt(d, { hour: '2-digit', minute: '2-digit', hour12: false });
  const postState = p => p.status === 'posted' ? 'posted' : p.scheduled_at < Date.now() ? 'due' : 'scheduled';
  const STATE_LABEL = { posted: 'Posted', due: 'Due — not posted', scheduled: 'Scheduled' };
  const postsOn = day => cal.posts.filter(p => sameDay(new Date(p.scheduled_at), day));

  function calRange() {
    if (cal.mode === 'day') return [cal.cursor, addDays(cal.cursor, 1)];
    if (cal.mode === 'week') { const s = startOfWeek(cal.cursor); return [s, addDays(s, 7)]; }
    const first = new Date(cal.cursor.getFullYear(), cal.cursor.getMonth(), 1);
    const s = startOfWeek(first), last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    return [s, addDays(startOfWeek(last), 7)];
  }
  function calTitle() {
    const c = cal.cursor;
    if (cal.mode === 'month') return fmt(c, { month: 'long', year: 'numeric' });
    if (cal.mode === 'day') return fmt(c, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const s = startOfWeek(c), e = addDays(s, 6);
    if (s.getMonth() === e.getMonth()) return `${s.getDate()} – ${fmt(e, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    if (s.getFullYear() === e.getFullYear()) return `${fmt(s, { day: 'numeric', month: 'short' })} – ${fmt(e, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    return `${fmt(s, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmt(e, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }

  async function loadPosts() {
    try {
      const [from, to] = calRange();
      const [p, g] = await Promise.all([api('GET', '/api/posts'), api('GET', `/api/post-groups?from=${+addDays(from, -7)}&to=${+addDays(to, 7)}`).catch(() => ({ groups: [] }))]);
      cal.posts = p.posts.concat(g.groups.map(groupEvent)); cal.loaded = true;
    }
    catch (err) { toast(err.message); }
    renderCal();
  }

  /* A post group shows as one calendar entry with a mark per platform; clicking it opens the property page. */
  function groupEvent(g) {
    const l = { ...byId(g.listing_id), ...(g.property_id ? { property_id: g.property_id, address: g.address } : {}) };
    const jobs = g.jobs.filter(j => j.status !== 'cancelled');
    const done = jobs.length && jobs.every(j => j.status === 'published');
    return { id: 'g' + g.id, group: g, listing_id: g.listing_id, property_id: l.property_id, address: l.address || '', scheduled_at: g.scheduled_at,
      status: done ? 'posted' : 'scheduled', has_image: false, jobs };
  }
  const PLAT_SHORT = { instagram: 'IG', facebook: 'FB', tiktok: 'TT' };
  function evButton(p, kind) {
    const b = document.createElement('button'); b.type = 'button';
    const st = postState(p), when = new Date(p.scheduled_at);
    b.className = `ev ev-${kind} ${st}`; b.dataset.post = p.id;
    if (cal.openId === p.id) b.classList.add('open');
    b.setAttribute('aria-label', `${p.property_id || 'No ID'}, ${p.address || 'no address'}, ${fmt(when, { weekday: 'long', day: 'numeric', month: 'long' })} at ${timeOf(when)}, ${STATE_LABEL[st]}`);
    const span = (cls, text) => { const x = document.createElement('span'); x.className = cls; x.textContent = text; return x; };
    if (kind === 'chip') {
      b.append(span('t', timeOf(when)), span('id', p.property_id || 'No ID'), span('addr-part', p.address ? ' · ' + p.address : ''));
      b.title = `${timeOf(when)} · ${p.property_id || 'No ID'} · ${p.address}`;
    } else {
      const txt = document.createElement('span'); txt.className = 'txt';
      const l1 = span('line', ''); l1.append(span('t', timeOf(when)), span('id', p.property_id || 'No ID'));
      txt.append(l1, span('line addr', p.address || 'No address'));
      if (kind === 'tall' && p.has_image) {
        const im = document.createElement('img'); im.alt = ''; im.loading = 'lazy'; im.src = `/api/posts/${p.id}/image`;
        b.append(im);
      }
      b.append(txt);
    }
    if (p.group) {
      b.classList.add('ev-group');
      const marks = span('marks', '');
      p.jobs.forEach(j => { const m = span('pm st-' + j.status, PLAT_SHORT[j.platform]); m.title = `${j.platform}: ${j.status.replace(/_/g, ' ')}`; marks.append(m); });
      b.prepend(marks);
      b.setAttribute('aria-label', b.getAttribute('aria-label') + ', ' + p.jobs.map(j => `${j.platform} ${j.status.replace(/_/g, ' ')}`).join(', '));
      b.onclick = e => { e.stopPropagation(); navigate(`/listings/${p.listing_id}`); };
      return b;
    }
    b.onclick = e => { e.stopPropagation(); openPop(p.id, b); };
    return b;
  }

  function renderMonth(wrap) {
    const [start, end] = calRange(), today = new Date(), month = cal.cursor.getMonth();
    const dow = document.createElement('div'); dow.className = 'cal-dow';
    for (let i = 0; i < 7; i++) { const s = document.createElement('span'); s.textContent = fmt(addDays(start, i), { weekday: 'short' }); dow.appendChild(s); }
    const grid = document.createElement('div'); grid.className = 'cal-month';
    for (let d = new Date(start); d < end; d = addDays(d, 1)) {
      const cell = document.createElement('div'); cell.className = 'cal-day';
      if (d.getMonth() !== month) cell.classList.add('out');
      if (sameDay(d, today)) cell.classList.add('today');
      const day = new Date(d), items = postsOn(day);
      const num = document.createElement('button'); num.type = 'button'; num.className = 'dnum'; num.textContent = d.getDate();
      num.setAttribute('aria-label', `${fmt(day, { weekday: 'long', day: 'numeric', month: 'long' })}, ${items.length} post${items.length === 1 ? '' : 's'}. Open day view`);
      num.onclick = () => { cal.cursor = day; setMode('day'); };
      cell.appendChild(num);
      const max = items.length > 3 ? 2 : 3;
      items.slice(0, max).forEach(p => cell.appendChild(evButton(p, 'chip')));
      if (items.length > max) {
        const more = document.createElement('button'); more.type = 'button'; more.className = 'more-btn';
        more.textContent = `+${items.length - max} more`;
        more.onclick = () => { cal.cursor = day; setMode('day'); };
        cell.appendChild(more);
      }
      grid.appendChild(cell);
    }
    wrap.append(dow, grid);
  }

  function renderTimeGrid(wrap) {
    const [start] = calRange(), days = cal.mode === 'week' ? 7 : 1, today = new Date();
    const g = document.createElement('div'); g.className = 'cal-time';
    g.style.setProperty('--days', days); g.style.setProperty('--colmin', days === 7 ? '108px' : '220px');
    const hourPx = 52;
    g.appendChild(Object.assign(document.createElement('div'), { className: 'corner' }));
    for (let i = 0; i < days; i++) {
      const d = addDays(start, i), h = document.createElement('button'); h.type = 'button'; h.className = 'colhead';
      if (sameDay(d, today)) h.classList.add('today');
      const w = document.createElement('span'); w.textContent = fmt(d, { weekday: 'short' });
      const n = document.createElement('b'); n.textContent = d.getDate();
      h.append(w, n); h.setAttribute('aria-label', fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }) + (days > 1 ? '. Open day view' : ''));
      if (days > 1) h.onclick = () => { cal.cursor = d; setMode('day'); }; else h.disabled = true;
      g.appendChild(h);
    }
    const gut = document.createElement('div'); gut.className = 'gutter'; gut.setAttribute('aria-hidden', 'true');
    for (let hr = 1; hr < 24; hr++) { const s = document.createElement('span'); s.style.top = hr * hourPx + 'px'; s.textContent = String(hr).padStart(2, '0') + ':00'; gut.appendChild(s); }
    g.appendChild(gut);
    let earliest = 24;
    for (let i = 0; i < days; i++) {
      const d = addDays(start, i), col = document.createElement('div'); col.className = 'daycol';
      if (sameDay(d, today)) {
        col.classList.add('today');
        const now = document.createElement('div'); now.className = 'now';
        now.style.top = (today.getHours() + today.getMinutes() / 60) * hourPx + 'px'; col.appendChild(now);
      }
      // lay out overlapping posts side by side (each block covers ~1 hour)
      const items = postsOn(d).map(p => { const t = new Date(p.scheduled_at); return { p, m: t.getHours() * 60 + t.getMinutes() }; });
      let group = [], groupEnd = -1;
      const flush = () => {
        const lanes = [];
        group.forEach(it => { let l = lanes.findIndex(end => end <= it.m); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = it.m + 60; it.lane = l; });
        group.forEach(it => {
          const b = evButton(it.p, days === 1 ? 'tall' : 'block');
          b.classList.add('ev-block');
          b.style.top = (it.m / 60) * hourPx + 1 + 'px';
          b.style.height = Math.max(hourPx - 4, 36) + 'px';
          b.style.left = `calc(${(100 / lanes.length) * it.lane}% + 2px)`;
          b.style.width = `calc(${100 / lanes.length}% - 4px)`;
          col.appendChild(b);
        });
        group = []; groupEnd = -1;
      };
      items.forEach(it => { if (group.length && it.m >= groupEnd) flush(); group.push(it); groupEnd = Math.max(groupEnd, it.m + 60); earliest = Math.min(earliest, it.m / 60); });
      flush();
      g.appendChild(col);
    }
    wrap.appendChild(g);
    requestAnimationFrame(() => { wrap.scrollTop = Math.max(0, Math.max(0, Math.min(7, Math.floor(earliest) - 1)) * hourPx - 14); });
  }

  function renderCal() {
    $('calTitle').textContent = calTitle();
    document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === cal.mode)));
    const unit = { month: 'month', week: 'week', day: 'day' }[cal.mode];
    $('calPrev').setAttribute('aria-label', 'Previous ' + unit); $('calNext').setAttribute('aria-label', 'Next ' + unit);
    const wrap = $('calWrap'), keepScroll = wrap.scrollTop; wrap.innerHTML = '';
    if (cal.mode === 'month') renderMonth(wrap); else renderTimeGrid(wrap);
    if (cal.mode === 'month') wrap.scrollTop = keepScroll;
    $('calEmpty').hidden = !cal.loaded || cal.posts.length > 0;
    if (cal.openId !== null) {
      const b = wrap.querySelector(`.ev[data-post="${cal.openId}"]`);
      if (b && cal.posts.some(p => p.id === cal.openId)) placePop(b); else closePop(false);
    }
  }
  function setMode(m) {
    cal.mode = m; closePop(false);
    try { localStorage.setItem('rai.calMode', m); } catch (e) {}
    renderCal();
  }
  function step(dir) {
    closePop(false);
    const c = cal.cursor;
    cal.cursor = cal.mode === 'month' ? new Date(c.getFullYear(), c.getMonth() + dir, 1)
      : addDays(c, dir * (cal.mode === 'week' ? 7 : 1));
    renderCal();
  }
  $('calPrev').onclick = () => step(-1);
  $('calNext').onclick = () => step(1);
  $('calToday').onclick = () => { closePop(false); cal.cursor = startOfDay(new Date()); renderCal(); };
  document.querySelectorAll('.seg button').forEach(b => { b.onclick = () => setMode(b.dataset.mode); });

  /* ---------- post pop-up ---------- */
  const pop = $('postPop');
  let popAnchor = null;
  function openPop(id, anchor) {
    const p = cal.posts.find(x => x.id === id); if (!p) return;
    cal.openId = id; popAnchor = anchor;
    document.querySelectorAll('.ev.open').forEach(x => x.classList.remove('open')); anchor.classList.add('open');
    const when = new Date(p.scheduled_at), st = postState(p);
    $('popId').textContent = p.property_id || 'No Property ID';
    $('popAddr').textContent = p.address || 'No address';
    $('popWhen').textContent = fmt(when, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' at ' + timeOf(when);
    $('popStatus').textContent = STATE_LABEL[st]; $('popStatus').className = 'status ' + st;
    $('popHandle').textContent = p.handle || '';
    const img = $('popImg'); img.textContent = '';
    if (p.has_image) {
      const im = document.createElement('img'); im.alt = `Photo of ${p.address || 'the property'}`; im.src = `/api/posts/${p.id}/image`;
      im.onerror = () => { img.textContent = 'No picture'; };
      img.appendChild(im);
    } else img.textContent = 'No picture';
    $('popToggle').textContent = p.status === 'posted' ? 'Mark as scheduled' : 'Mark as posted';
    $('popStudio').hidden = !p.listing_id;
    if (p.listing_id) $('popStudio').href = '/studio?listing=' + p.listing_id;
    pop.hidden = false; placePop(anchor);
    $('popClose').focus();
  }
  function placePop(anchor) {
    popAnchor = anchor; anchor.classList.add('open');
    const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight, m = 8;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
    let left, top;
    if (r.right + m + pw <= innerWidth - m) { left = r.right + m; top = r.top; }          // right of the post
    else if (r.left - m - pw >= m) { left = r.left - pw - m; top = r.top; }              // left of it
    else { left = clamp(r.left, m, innerWidth - pw - m); top = r.bottom + m + ph <= innerHeight - m ? r.bottom + m : r.top - ph - m; }
    top = clamp(top, m, innerHeight - ph - m);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
  }
  function closePop(restoreFocus = true) {
    if (pop.hidden) { cal.openId = null; return; }
    pop.hidden = true;
    const id = cal.openId; cal.openId = null;
    document.querySelectorAll('.ev.open').forEach(x => x.classList.remove('open'));
    if (restoreFocus) { const b = $('calWrap').querySelector(`.ev[data-post="${id}"]`); if (b) b.focus(); }
  }
  $('popClose').onclick = () => closePop();
  document.addEventListener('mousedown', e => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('.ev')) closePop(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden && !$('confirmDialog').open) { e.preventDefault(); closePop(); } });
  addEventListener('resize', () => { if (!pop.hidden && popAnchor && popAnchor.isConnected) placePop(popAnchor); });
  $('calWrap').addEventListener('scroll', () => { if (!pop.hidden && popAnchor && popAnchor.isConnected) placePop(popAnchor); });
  $('popToggle').onclick = async () => {
    const p = cal.posts.find(x => x.id === cal.openId); if (!p) return;
    try {
      const { post } = await api('PATCH', `/api/posts/${p.id}`, { status: p.status === 'posted' ? 'scheduled' : 'posted' });
      Object.assign(p, post); renderCal();
      const b = $('calWrap').querySelector(`.ev[data-post="${p.id}"]`); if (b) openPop(p.id, b);
      toast(post.status === 'posted' ? 'Marked as posted' : 'Marked as scheduled');
    } catch (err) { toast(err.message); }
  };
  $('popDelete').onclick = () => {
    const p = cal.posts.find(x => x.id === cal.openId); if (!p) return;
    askConfirm('Delete scheduled post?', `The post for ${p.property_id || 'this property'}${p.address ? ' · ' + p.address : ''} on ${fmt(new Date(p.scheduled_at), { day: 'numeric', month: 'long' })} will be removed from the Calendar. The listing itself is not affected.`,
      async () => {
        try {
          await api('DELETE', `/api/posts/${p.id}`);
          cal.posts = cal.posts.filter(x => x.id !== p.id); closePop(false); renderCal(); toast('Post deleted');
        } catch (err) { toast(err.message); }
      }, () => $('popDelete').focus());
  };

  /* ---------- property page (/listings/:id) ---------- */
  const pp = { id: null, listing: null, posts: [], enquiries: [], selected: new Set(), filter: 'all', mail: null, editingSeller: false, nb: null, nbTimer: null, groups: [], sched: null, blocked: {} };
  const SOURCE_LABEL = { enquiry_form: 'Enquiry form', instagram: 'Instagram', website: 'Website', daft: 'Daft.ie', myhome: 'MyHome.ie',
    phone: 'Phone call', walk_in: 'Walk-in', referral: 'Referral', other: 'Other' };
  const STATUS_LABEL = { new: 'New', contacted: 'Contacted', viewing_booked: 'Viewing booked', closed: 'Closed' };
  const BERS = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3', 'D1', 'D2', 'E1', 'E2', 'F', 'G', 'Exempt'];
  const STATS = [['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['saves', 'Saves'], ['shares', 'Shares']];
  const ICON_INFO = '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>';
  const cur = () => byId(pp.id) || pp.listing;

  /* tiny DOM builder: h('div', {class:'x', onclick}, child, 'text') */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }
  const compact = new Intl.NumberFormat('en-IE', { notation: 'compact', maximumFractionDigits: 1 });
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    if (m < 24 * 60) return Math.round(m / 60) + ' h ago';
    if (m < 7 * 24 * 60) return Math.round(m / 1440) + ' d ago';
    return fmt(new Date(t), { day: 'numeric', month: 'short' });
  }

  async function loadProperty(id) {
    pp.id = id; pp.selected.clear(); pp.filter = 'all'; pp.editingSeller = false; pp.nb = null; clearTimeout(pp.nbTimer);
    $('ppCrumb').textContent = '…';
    $('ppBody').replaceChildren(h('p', { class: 'loading', text: 'Loading property…' }));
    try {
      const [l, p, e, m, n] = await Promise.all([api('GET', `/api/listings/${id}`), api('GET', `/api/posts?listing_id=${id}`),
        api('GET', `/api/listings/${id}/enquiries`), pp.mail ? { configured: pp.mail.configured, from: pp.mail.from } : api('GET', '/api/mail'),
        api('GET', `/api/listings/${id}/neighbourhood`).catch(() => null)]);
      const g = await api('GET', `/api/listings/${id}/post-groups`).catch(() => ({ groups: [] }));
      if (pp.id !== id) return; // navigated away meanwhile
      pp.groups = g.groups; pp.sched = null;
      pp.listing = l.listing; pp.posts = p.posts; pp.enquiries = e.enquiries; pp.mail = m; pp.nb = n;
      const known = byId(id); if (known) Object.assign(known, l.listing); else listings.push(l.listing);
      renderProperty();
    } catch (err) {
      if (pp.id !== id) return;
      $('ppCrumb').textContent = 'Not found';
      $('ppBody').replaceChildren(h('div', { class: 'card' }, h('h2', { text: err.status === 404 ? 'Property not found' : 'Could not load this property' }),
        h('p', { class: 'sub', text: err.status === 404 ? 'It may have been deleted.' : err.message }),
        h('a', { class: 'btn', href: '/listings', 'data-nav': true, text: 'Back to Listings' })));
    }
  }

  async function patchListing(patch, okMsg) {
    try {
      const { listing } = await api('PATCH', `/api/listings/${pp.id}`, patch);
      Object.assign(cur(), listing); pp.listing = cur();
      if (okMsg) toast(okMsg);
      refreshGroups(); // a status change drafts posts; a fact change revokes approvals
      return true;
    } catch (err) { toast(err.message); return false; }
  }

  function renderProperty() {
    const l = cur();
    document.title = `${l.property_id} · Realtor AI`;
    $('ppCrumb').textContent = l.property_id;
    const main = h('div', { class: 'pp-main' }, headerCard(l), carouselCard(), socialCard(), neighbourhoodCard(), insightsCard(), enquiriesCard());
    const side = h('aside', { class: 'pp-side', 'aria-label': 'Seller and listing details' }, sellerCard(l), linkCard(l), factsCard(l));
    $('ppBody').replaceChildren(h('div', { id: 'ppGallery' }), h('div', { class: 'pp' }, main, side));
    renderGalleryHero();
  }

  function renderGalleryHero() {
    const l = cur(), box = $('ppGallery'); if (!box || !l) return;
    const ids = l.images || [];
    if (!ids.length) {
      box.replaceChildren(h('div', { class: 'gal-empty' }, h('b', { text: 'No photos yet' }), 'Add photos to show them here and use them in posts.',
        h('button', { class: 'btn primary', type: 'button', onclick: () => openImages(l.id), text: 'Add photos' })));
      return;
    }
    const shown = ids.slice(0, 5), n = shown.length;
    const g = h('div', { class: 'gal' + (n < 5 ? ' n' + n : '') });
    shown.forEach((iid, i) => g.append(h('button', { type: 'button', class: 'g' + i, 'aria-label': `View photo ${i + 1} of ${ids.length}`,
      onclick: () => { openImages(l.id); const b = $('gallery').querySelectorAll('.open')[i]; if (b) b.click(); } },
      h('img', { src: `/api/listings/${l.id}/images/${iid}${i === 0 ? '' : '?size=thumb'}`, alt: i === 0 ? `Photo of ${l.address || l.property_id}` : '' }))));
    g.append(h('button', { type: 'button', class: 'all', onclick: () => openImages(l.id) }, ids.length > 1 ? `Show all ${ids.length} photos` : 'Manage photos'));
    box.replaceChildren(g);
  }

  function berBadge(l) {
    const v = l.ber, grade = !v ? 'X' : v === 'Exempt' ? 'X' : v[0];
    const sel = h('select', { 'aria-label': 'BER rating', onchange: async e => {
      if (await patchListing({ ber: e.target.value }, 'BER rating saved')) renderProperty();
    } }, h('option', { value: '', text: 'Not set' }), BERS.map(b => h('option', { value: b, text: b })));
    sel.value = v || '';
    return h('label', { class: 'ber ' + grade, title: 'Change BER rating' }, h('span', { class: 'k', text: 'BER' }), h('span', { class: 'v', text: v || 'Not set' }), sel);
  }

  const LISTING_STATUSES = ['Just Listed', 'Price Reduced', 'Sale Agreed', 'Sold'];
  function statusPicker(l) {
    const sel = h('select', { class: 'status-pick', 'aria-label': 'Listing status', title: 'Changing the status drafts new social posts for your approval',
      onchange: async e => { if (await patchListing({ status: e.target.value }, `Status: ${e.target.value}. New posts drafted for your approval.`)) renderProperty(); } },
      LISTING_STATUSES.map(s => h('option', { value: s, text: s })));
    sel.value = l.status || 'Just Listed';
    return sel;
  }
  function headerCard(l) {
    const fact = (n, label) => h('span', {}, n == null ? '—' : dec.format(n), h('small', { text: label }));
    const desc = h('textarea', { class: 'desc-box', rows: 4, maxlength: 5000, 'aria-label': 'Description',
      placeholder: 'Add a description: the layout, the garden, what makes it special…' });
    desc.value = l.description || '';
    desc.addEventListener('change', () => patchListing({ description: desc.value }, 'Description saved'));
    return h('section', { class: 'card pp-head', 'aria-labelledby': 'ppAddr' },
      h('div', { class: 'tags' }, h('span', { class: 'pill', text: l.property_id }), berBadge(l), statusPicker(l)),
      h('h1', { id: 'ppAddr', text: l.address || 'No address yet' }),
      h('div', { class: 'price-row' },
        h('div', { class: 'gp' }, h('small', { text: 'Guide price' }), h('b', { text: l.price == null ? 'Not set' : eur.format(l.price) })),
        h('div', { class: 'facts' }, fact(l.bedrooms, 'Bedrooms'), fact(l.bathrooms, 'Bathrooms'),
          h('span', {}, l.area_sqm == null ? '—' : dec.format(l.area_sqm) + ' m²', h('small', { text: 'Floor area' })))),
      (l.features || []).length ? h('div', { class: 'chips' }, l.features.map(f => h('span', { class: 'chip', text: f }))) : null,
      desc,
      h('div', { class: 'acts' },
        h('a', { class: 'btn primary', href: studioUrl(l.id) }, svg(ICON_POST), 'Make post'),
        h('a', { class: 'btn', href: '/listings', 'data-nav': true, text: 'Edit in table' })));
  }

  /* ---------- Instagram carousel (prepared from the listing's current data; the studio draws it) ---------- */
  function carouselState() {
    const l = cur(), n = pp.nb, st = n && n.job ? n.job.status : null;
    const photos = (l.images || []).length;
    const nbReady = !!(n && n.data);
    const nbWaiting = !!(n && n.enabled && !n.data && l.address.trim() && (!st || st === 'pending' || st === 'running'));
    const contactOk = !!(me && me.phone && me.company);
    const ready = !!l.address.trim() && photos > 0 && !nbWaiting;
    // Changes whenever a slide would look different, so the preview reloads only then.
    const key = [l.id, l.updated_at, (l.images || []).join('.'), n && n.generated_at, me && me.name, me && me.phone, me && me.company, me && me.has_avatar, avatarStamp].join('|');
    return { l, photos, nbReady, nbWaiting, st, contactOk, ready, key };
  }
  function carouselCard() {
    const c = carouselState(), l = c.l;
    const item = (ok, text, action) => h('li', { class: ok === true ? 'ok' : ok === 'wait' ? 'wait' : 'todo' },
      h('span', { class: 'mk', 'aria-hidden': 'true', text: ok === true ? '✓' : ok === 'wait' ? '…' : '!' }), h('span', { class: 'tx', text }), action || null);
    const btn = (text, fn) => h('button', { class: 'btn sm', type: 'button', text, onclick: fn });
    const checklist = h('ul', { class: 'car-check' },
      item(!!l.address.trim(), l.address.trim() ? 'Address' : 'Add an address'),
      item(c.photos > 0, c.photos ? `${c.photos} photo${c.photos === 1 ? '' : 's'}${c.photos > 8 ? ' (first 8 used)' : ''}` : 'Add at least one photo', c.photos ? null : btn('Add photos', () => openImages(l.id))),
      c.nbReady ? item(true, 'Neighbourhood slide (second to last)')
        : c.nbWaiting ? item('wait', 'Neighbourhood profile is being built; its slide will be added automatically')
        : item(false, 'No neighbourhood slide (profile not available)'),
      item(c.contactOk, c.contactOk ? `Contact slide: ${me.name}, ${me.phone}, ${me.company}` : 'Add your phone and company for the contact slide', c.contactOk ? null : btn('Edit profile', openProfile)));
    const card = h('section', { class: 'card', id: 'carCard', 'data-key': c.key, 'aria-labelledby': 'carH' },
      h('h2', { id: 'carH' }, 'Instagram carousel', h('span', { class: 'car-badge ' + (c.ready ? 'ready' : 'notyet'), text: c.ready ? 'Ready' : 'Not ready yet' })),
      h('p', { class: 'sub', text: c.ready ? 'Prepared from this listing: cover, photos, neighbourhood, then your contact details. Click a slide to edit it in the studio.'
        : 'Prepared automatically once the listing has an address, a photo and its neighbourhood profile.' }),
      checklist);
    if (c.ready) card.append(h('iframe', { class: 'car-preview', src: `/studio?listing=${l.id}&preview=1&v=${Date.now()}`, title: 'Carousel slide preview', loading: 'lazy' }));
    card.append(h('div', { class: 'side-acts' }, h('a', { class: 'btn ' + (c.ready ? 'primary' : ''), href: studioUrl(l.id) }, svg(ICON_POST), c.ready ? 'Open in studio' : 'Open in studio anyway')));
    return card;
  }
  /* Re-draw the card only when the slides would change (avoids reloading the preview). */
  function refreshCarouselCard() {
    const old = $('carCard'); if (!old || !pp.id || !cur()) return;
    if (old.dataset.key === carouselState().key) return;
    old.replaceWith(carouselCard());
  }

  /* ---------- Social posts: "Schedule listing" → one post group, one job per platform, approval, then the worker publishes ---------- */
  const PLATS = [['instagram', 'Instagram', 2200], ['facebook', 'Facebook', 63206], ['tiktok', 'TikTok', 4000]];
  const PLAT_NAME = Object.fromEntries(PLATS.map(([k, n]) => [k, n]));
  const JOB_LABEL = { draft: 'Awaiting approval', scheduled: 'Scheduled', publishing: 'Publishing…', scheduled_on_platform: 'Scheduled on platform',
    published: 'Published', failed: 'Failed', needs_check: 'Check the platform', blocked: 'Blocked', cancelled: 'Cancelled' };
  const GROUP_LABEL = { awaiting_approval: 'Awaiting approval', approved: 'Approved', cancelled: 'Cancelled' };
  const pad2 = n => String(n).padStart(2, '0');
  const localInput = t => { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const whenText = t => t == null ? 'No time yet' : fmt(new Date(t), { weekday: 'short', day: 'numeric', month: 'short' }) + ' at ' + timeOf(new Date(t));

  function socialCard() {
    const groups = pp.groups || [];
    const card = h('section', { class: 'card', id: 'socCard', 'aria-labelledby': 'socH' },
      h('h2', { id: 'socH', text: 'Social posts' }),
      h('p', { class: 'sub', text: 'Schedule once: Instagram (4:5), Facebook (1:1) and TikTok (9:16) are rendered from this listing and published automatically after you approve the previews.' }));
    if (pp.sched) card.append(scheduleForm(pp.sched));
    else card.append(h('div', { class: 'side-acts' }, h('button', { class: 'btn primary', type: 'button', onclick: () => openSchedule(null) }, svg(ICON_POST), 'Schedule listing')));
    const live = groups.filter(g => g.state !== 'cancelled'), old = groups.filter(g => g.state === 'cancelled');
    live.forEach(g => card.append(groupBox(g)));
    if (old.length) card.append(h('p', { class: 'soc-old', text: `${old.length} cancelled post group${old.length === 1 ? '' : 's'} not shown.` }));
    return card;
  }
  async function refreshGroups() {
    const id = pp.id; if (!id) return;
    try { const { groups } = await api('GET', `/api/listings/${id}/post-groups`); if (pp.id === id) { pp.groups = groups; if (!pp.sched) rerenderSocial(); } } catch (e) {}
  }
  function rerenderSocial() { const old = $('socCard'); if (old) old.replaceWith(socialCard()); }
  function setGroup(g) {
    const i = (pp.groups || []).findIndex(x => x.id === g.id);
    if (i < 0) pp.groups = [g, ...(pp.groups || [])]; else pp.groups[i] = g;
  }

  function openSchedule(g) {
    const t = g && g.scheduled_at != null ? g.scheduled_at : (() => { const d = new Date(Date.now() + DAY); d.setHours(18, 0, 0, 0); return +d; })();
    const jobs = {};
    for (const [k] of PLATS) {
      const j = g && g.jobs.find(x => x.platform === k && x.status !== 'cancelled');
      jobs[k] = { on: g ? !!j : true, offset_min: j ? j.offset_min : 0, caption: j && !j.caption_auto ? j.caption : null };
    }
    pp.sched = { groupId: g ? g.id : null, at: localInput(t), template: g ? g.template : 0, jobs };
    rerenderSocial();
    const f = $('socCard').querySelector('input[type=datetime-local]'); if (f) f.focus();
  }

  function scheduleForm(st) {
    const err = h('p', { class: 'soc-err', role: 'alert', hidden: true });
    const at = h('input', { type: 'datetime-local', value: st.at, required: true, oninput: e => { st.at = e.target.value; } });
    const tpl = h('select', { onchange: e => { st.template = +e.target.value; } },
      ['Overlay', 'Split card', 'Open house', 'Editorial', 'Side band'].map((n, i) => h('option', { value: i, text: n })));
    tpl.value = String(st.template);
    const rows = PLATS.map(([k, name, max]) => {
      const j = st.jobs[k];
      const count = h('span', { class: 'soc-count' });
      const cap = h('textarea', { rows: 4, maxlength: max, 'aria-label': `${name} caption`, placeholder: 'Leave empty to use a caption written from the listing facts' });
      cap.value = j.caption || '';
      const upd = () => { j.caption = cap.value || null; count.textContent = `${cap.value.length} / ${max}`; count.classList.toggle('over', cap.value.length > max); };
      cap.addEventListener('input', upd); upd();
      const on = h('input', { type: 'checkbox', checked: j.on, disabled: !!st.groupId && !j.on, onchange: e => { j.on = e.target.checked; body.hidden = !j.on; } });
      const off = h('input', { type: 'number', step: 5, min: -10080, max: 10080, value: j.offset_min, 'aria-label': `${name} offset in minutes`, oninput: e => { j.offset_min = e.target.value; } });
      const body = h('div', { class: 'soc-pbody', hidden: !j.on }, h('label', { class: 'soc-off' }, 'Offset ', off, ' min'), cap, count);
      return h('fieldset', { class: 'soc-plat' }, h('legend', {}, h('label', {}, on, ' ' + name)), body);
    });
    const save = async () => {
      err.hidden = true;
      const when = st.at ? new Date(st.at) : null;
      if (!when || isNaN(when)) { err.textContent = 'Choose a date and time.'; err.hidden = false; return; }
      const platforms = PLATS.map(([k]) => k).filter(k => st.jobs[k].on);
      const jobs = {};
      for (const k of platforms) {
        const o = Number(st.jobs[k].offset_min);
        jobs[k] = { offset_min: Number.isFinite(o) ? Math.round(o) : 0, caption: st.jobs[k].caption || '' }; // '' = written from the listing
      }
      const body = { scheduled_at: when.toISOString(), template: st.template, platforms, jobs };
      try {
        const { group } = st.groupId ? await api('PATCH', `/api/post-groups/${st.groupId}`, body) : await api('POST', `/api/listings/${pp.id}/post-groups`, body);
        setGroup(group); pp.sched = null; rerenderSocial();
        toast('Saved. Preview the posts, then approve them.');
        previewGroup(group.id);
      } catch (e) { err.textContent = e.message; err.hidden = false; }
    };
    return h('div', { class: 'soc-form' },
      h('div', { class: 'soc-row' }, h('label', {}, 'Publish at ', at), h('label', {}, 'Design ', tpl)),
      h('p', { class: 'soc-hint', text: 'Each platform posts at this time plus its offset. Captions start from the listing facts; edit them per platform.' }),
      rows, err,
      h('div', { class: 'side-acts' },
        h('button', { class: 'btn primary', type: 'button', onclick: save, text: st.groupId ? 'Save changes' : 'Create posts' }),
        h('button', { class: 'btn', type: 'button', onclick: () => { pp.sched = null; rerenderSocial(); }, text: 'Cancel' })));
  }

  async function groupAction(g, action, okMsg) {
    try {
      const { group } = await api('POST', `/api/post-groups/${g.id}/${action}`, {});
      delete pp.blocked[g.id]; setGroup(group); rerenderSocial(); if (okMsg) toast(okMsg); return group;
    } catch (e) {
      if (e.reasons) { pp.blocked[g.id] = e.reasons; refreshGroups().then(rerenderSocial); toast('Not approved: fix the problems listed.'); }
      else toast(e.message);
      return null;
    }
  }
  async function previewGroup(id) {
    const box = document.querySelector(`.soc-group[data-id="${id}"] .soc-prev`);
    if (box) box.replaceChildren(h('p', { class: 'loading', text: 'Rendering previews…' }));
    const g = (pp.groups || []).find(x => x.id === id); if (g) await groupAction(g, 'preview');
  }
  async function jobAction(j, action, body, okMsg) {
    try {
      await api('POST', `/api/post-jobs/${j.id}/${action}`, body || {});
      const { groups } = await api('GET', `/api/listings/${pp.id}/post-groups`); pp.groups = groups; rerenderSocial(); toast(okMsg);
    } catch (e) { toast(e.message); }
  }

  function groupBox(g) {
    const active = g.jobs.filter(j => j.status !== 'cancelled');
    const chips = h('div', { class: 'soc-chips' }, active.map(j => {
      const chip = h('span', { class: 'soc-chip st-' + j.status, title: j.error || '' }, h('b', { text: PLAT_NAME[j.platform] }), ' ' + JOB_LABEL[j.status],
        j.status === 'published' && j.published_at ? ' · ' + whenText(j.published_at) : j.scheduled_at != null && ['draft', 'scheduled'].includes(j.status) ? ' · ' + whenText(j.scheduled_at) : '');
      const acts = [];
      if (j.status === 'failed' || j.status === 'blocked') acts.push(h('button', { class: 'btn sm', type: 'button', text: 'Retry', onclick: () => jobAction(j, 'retry', {}, 'Retrying') }));
      if (j.status === 'needs_check') acts.push(
        h('button', { class: 'btn sm', type: 'button', text: 'It was posted', onclick: () => jobAction(j, 'mark-published', {}, 'Marked as published') }),
        h('button', { class: 'btn sm', type: 'button', text: 'Not posted: retry', onclick: () => askConfirm(`Retry ${PLAT_NAME[j.platform]}?`, `Check ${PLAT_NAME[j.platform]} first. Retry only if the post is not there, or it will be posted twice.`, () => jobAction(j, 'retry', { confirm_not_posted: true }, 'Retrying')) }));
      return h('div', { class: 'soc-job' }, chip, j.error && !['published'].includes(j.status) ? h('small', { class: 'soc-jerr', text: j.error }) : null, acts);
    }));
    const prev = h('div', { class: 'soc-prev' });
    if (active.some(j => j.media)) {
      prev.append(...active.filter(j => j.media).map(j => h('figure', { class: 'soc-pv ' + j.platform },
        h('figcaption', {}, h('b', { text: PLAT_NAME[j.platform] }), ` ${j.media.slides[0].width}×${j.media.slides[0].height} · ${j.media.slides.length} slides`),
        h('div', { class: 'soc-strip' }, j.media.slides.map(s => h('a', { href: s.src, target: '_blank', rel: 'noopener' },
          h('img', { src: s.src, alt: `${PLAT_NAME[j.platform]} slide ${s.index + 1}: ${s.kind}`, loading: 'lazy' })))),
        h('details', {}, h('summary', { text: 'Caption' }), h('pre', { class: 'soc-cap', text: j.caption })))));
    }
    const acts = h('div', { class: 'side-acts' });
    const editable = g.state !== 'cancelled' && active.every(j => ['draft', 'scheduled', 'blocked'].includes(j.status) && !j.external_id);
    if (g.state === 'awaiting_approval') {
      acts.append(h('button', { class: 'btn', type: 'button', text: active.some(j => j.media) ? 'Refresh previews' : 'Show previews', onclick: () => previewGroup(g.id) }),
        h('button', { class: 'btn primary', type: 'button', text: 'Approve and schedule', disabled: !active.every(j => j.media) || g.scheduled_at == null,
          title: active.every(j => j.media) ? '' : 'Review the previews first',
          onclick: () => groupAction(g, 'approve', 'Approved. The posts will be published at their scheduled times.') }));
    }
    if (editable) acts.append(h('button', { class: 'btn', type: 'button', text: 'Edit', onclick: () => openSchedule(g) }));
    if (g.state !== 'cancelled' && active.some(j => !['published', 'scheduled_on_platform', 'publishing'].includes(j.status)))
      acts.append(h('button', { class: 'btn', type: 'button', text: 'Cancel posts', onclick: () => askConfirm('Cancel these posts?', 'Posts that have not been published yet will not be published. Posts already published stay up.', () => groupAction(g, 'cancel', 'Posts cancelled')) }));
    return h('div', { class: 'soc-group', 'data-id': g.id },
      h('div', { class: 'soc-ghead' }, h('b', { text: whenText(g.scheduled_at) }),
        h('span', { class: 'car-badge ' + (g.state === 'approved' ? 'ready' : 'notyet'), text: GROUP_LABEL[g.state] }),
        g.trigger === 'status_change' && g.listing_status ? h('span', { class: 'chip', text: g.listing_status }) : null),
      chips, (pp.blocked[g.id] || []).length ? h('div', { class: 'soc-block', role: 'alert' }, h('b', { text: 'Publishing is blocked until these are fixed:' }),
        h('ul', {}, pp.blocked[g.id].map(r => h('li', { text: r })))) : null, prev, acts);
  }

  /* ---------- neighbourhood (generated in the background on the server) ---------- */
  const NB_ORDER = ['primary_school', 'secondary_school', 'other_school', 'college', 'grocery', 'cafe', 'restaurant', 'gym', 'playground', 'park', 'community_centre'];
  function osmLink(id) {
    const m = /^osm:(node|way|relation)\/(\d+)$/.exec(id || '');
    return m ? `https://www.openstreetmap.org/${m[1]}/${m[2]}` : null;
  }
  function nbDistance(p) {
    const d = p.distance_m < 1000 ? `${Math.max(10, Math.round(p.distance_m / 10) * 10)} m` : `${(p.distance_m / 1000).toFixed(1)} km`;
    const edge = p.measured_to === 'edge' ? ' to the edge' : '';
    if (p.distance_type !== 'walking') return `${d} straight line${edge}`;
    return `${d} walk${edge}` + (p.walking_time_s ? ` · ${Math.max(1, Math.round(p.walking_time_s / 60))} min` : '');
  }
  /* Poll while a job is queued or running, only while this property is on screen. */
  function nbPoll() {
    clearTimeout(pp.nbTimer);
    const st = pp.nb && pp.nb.job && pp.nb.job.status;
    if (st !== 'pending' && st !== 'running') return;
    const id = pp.id;
    pp.nbTimer = setTimeout(async () => {
      if (pp.id !== id || $('viewProperty').hidden) return;
      try { pp.nb = await api('GET', `/api/listings/${id}/neighbourhood`); } catch (e) { return; }
      if (pp.id !== id) return;
      const old = $('nbCard'); if (old) old.replaceWith(neighbourhoodCard());
      if (pp.nb.job && pp.nb.job.status === 'done') { const known = byId(id); if (known) known.neighbourhood_summary = pp.nb.summary; }
      refreshCarouselCard();
    }, 4000);
  }
  async function nbRegenerate() {
    try { pp.nb = await api('POST', `/api/listings/${pp.id}/neighbourhood`, {}); }
    catch (err) { toast(err.message); return; }
    const old = $('nbCard'); if (old) old.replaceWith(neighbourhoodCard());
  }

  function neighbourhoodCard() {
    const n = pp.nb, l = cur();
    const card = h('section', { class: 'card', id: 'nbCard', 'aria-labelledby': 'nbH', 'aria-live': 'polite' }, h('h2', { id: 'nbH', text: 'Neighbourhood' }));
    const regen = label => h('button', { class: 'btn sm', type: 'button', text: label, onclick: nbRegenerate });
    if (!n || !n.enabled) {
      card.append(h('p', { class: 'sub', text: 'Neighbourhood profiles are turned off on this server.' }));
      return card;
    }
    const st = n.job ? n.job.status : null, busy = st === 'pending' || st === 'running';
    if (!l.address.trim()) {
      card.append(h('p', { class: 'sub', text: 'Add an address to build a neighbourhood profile. Include the Eircode if you have it, for a more precise location.' }));
      return card;
    }
    if (!n.data) {
      if (busy || !st) card.append(h('p', { class: 'sub' }, h('span', { class: 'nb-spin', 'aria-hidden': 'true' }),
        n.job && n.job.attempts ? `Building the profile… (retry ${n.job.attempts}${n.job.last_error ? ': ' + n.job.last_error : ''})` : 'Building the neighbourhood profile. This takes a few seconds after the address is saved.'));
      else if (st === 'not_found') card.append(h('p', { class: 'nb-err', text: n.job.last_error || 'The address could not be found.' }), regen('Try again'));
      else if (st === 'failed') card.append(h('p', { class: 'nb-err', text: `Couldn't build the profile: ${n.job.last_error || 'unknown error'}. It won't retry on its own.` }), regen('Try again'));
      else if (st === 'skipped_no_address') card.append(h('p', { class: 'sub', text: 'Add an address to build a neighbourhood profile.' }));
      nbPoll();
      return card;
    }
    const d = n.data;
    const walking = d.distance_type === 'walking';
    card.append(h('p', { class: 'sub', text: `Within ${d.radius_m / 1000} km · ${walking ? 'walking distances' : 'straight-line distances'} · OpenStreetMap` +
      (d.schools_source === 'department_of_education' ? '' : d.schools_source === 'mixed' ? ' · some school levels are best-effort' : ' · school levels are best-effort') }));
    const notes = [];
    if (d.location.confidence === 'low') notes.push(`Approximate location: the address matched "${d.location.matched.split(',').slice(0, 3).join(',')}", not an exact building. Adding the Eircode to the address usually fixes this.`);
    if (d.warnings.includes('walking_distance_unavailable')) notes.push('Walking distances were unavailable, so these are straight-line distances.');
    if (busy) notes.push('Updating…');
    if (st === 'failed' || st === 'not_found') notes.push(`The last refresh didn't work (${n.job.last_error || st}). Showing the previous profile.`);
    notes.forEach(t => card.append(h('p', { class: 'nb-note', text: t })));
    // The stored summary starts with an "approximate location" line when relevant; the note above already says it here.
    card.append(h('div', { class: 'nb-summary' }, (n.summary || '').split('\n').filter(t => t && !(d.location.confidence === 'low' && t.startsWith('Location is approximate'))).map(t => h('p', { text: t }))));
    const shown = NB_ORDER.filter(k => d.categories[k] && (k !== 'other_school' || d.categories[k].places.length));
    const groups = [...new Set(shown.map(k => d.categories[k].group || 'Nearby'))];
    const extra = p => {
      const bits = [];
      if (p.brand && p.brand !== 'Other' && !p.name.toLowerCase().includes(p.brand.toLowerCase())) bits.push(p.brand);
      return bits.length ? h('span', { class: 'src', text: ` · ${bits.join(' · ')}` }) : null;
    };
    for (const g of groups) {
      card.append(h('h3', { class: 'nb-group', text: g }), h('div', { class: 'nb-grid' }, shown.filter(k => (d.categories[k].group || 'Nearby') === g).map(k => {
        const c = d.categories[k];
        const count = c.count_within_radius > c.places.length ? h('span', { class: 'src', text: ` · ${c.count_within_radius} within ${d.radius_m / 1000} km` }) : null;
        return h('div', { class: 'nb-cat' }, h('h4', {}, c.label, count),
          c.places.length ? h('ol', {}, c.places.map(p => h('li', {},
            h('span', { class: 'nm' }, osmLink(p.id) ? h('a', { href: osmLink(p.id), target: '_blank', rel: 'noopener', text: p.name, title: 'Open in OpenStreetMap' }) : p.name, extra(p)),
            h('span', { class: 'ds', text: nbDistance(p) }))))
            : h('p', { class: 'dg-empty', text: `None found within ${d.radius_m / 1000} km.` }));
      })));
    }
    card.append(h('div', { class: 'nb-foot' },
      h('span', {}, `Generated ${fmt(new Date(n.generated_at), { day: 'numeric', month: 'short', year: 'numeric' })} ${timeOf(new Date(n.generated_at))} · Data `,
        h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener', text: '© OpenStreetMap contributors' })),
      busy ? null : regen('Regenerate')));
    nbPoll();
    return card;
  }

  /* ---------- insights ---------- */
  function insightsCard() {
    const posts = pp.posts, posted = posts.filter(p => p.status === 'posted').length;
    const total = k => { const xs = posts.map(p => p[k]).filter(v => v != null); return xs.length ? xs.reduce((a, b) => a + b, 0) : null; };
    const kpis = h('div', { class: 'kpis' }, STATS.map(([k, label]) => {
      const v = total(k);
      return h('div', { class: 'kpi' }, h('div', { class: 'l', text: label }),
        h('div', { class: 'n' + (v == null ? ' none' : ''), text: v == null ? '—' : compact.format(v), title: v == null ? 'No stats entered yet' : v.toLocaleString('en-IE') }));
    }));
    const card = h('section', { class: 'card', 'aria-labelledby': 'insTitle' },
      h('h2', { id: 'insTitle', text: 'Social post insights' }),
      h('p', { class: 'sub', text: posts.length ? `${posts.length} post${posts.length === 1 ? '' : 's'} for this property · ${posted} posted · ${posts.length - posted} scheduled` : 'No posts for this property yet.' }),
      kpis);
    if (!posts.length) {
      card.append(h('p', { class: 'empty-note' }, 'Use ', h('b', { text: 'Make post' }), ' to design a carousel, then schedule it in the studio. It will show up here and in the Calendar.'));
      return card;
    }
    const rows = posts.slice().sort((a, b) => b.scheduled_at - a.scheduled_at).map(p => {
      const st = postState(p), when = new Date(p.scheduled_at);
      return h('tr', {},
        h('td', { class: 'when', text: fmt(when, { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + timeOf(when) }),
        h('td', {}, h('span', { class: 'status ' + st, text: STATE_LABEL[st] })),
        h('td', { class: 'src', text: p.handle || '—' }),
        STATS.map(([k, label]) => {
          const inp = h('input', { class: 'stat', type: 'number', min: 0, step: 1, inputmode: 'numeric', 'aria-label': `${label} for the ${fmt(when, { day: 'numeric', month: 'short' })} post`, placeholder: '—' });
          inp.value = p[k] ?? '';
          inp.addEventListener('change', async () => {
            const v = inp.value.trim() === '' ? null : Number(inp.value);
            try { const { post } = await api('PATCH', `/api/posts/${p.id}`, { [k]: v }); Object.assign(p, post); refreshKpis(); }
            catch (err) { toast(err.message); inp.value = p[k] ?? ''; }
          });
          return h('td', { class: 'num' }, inp);
        }));
    });
    card.append(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, h('th', { text: 'Post date' }), h('th', { text: 'Status' }), h('th', { text: 'Account' }),
        STATS.map(([, label]) => h('th', { class: 'num', text: label })))),
      h('tbody', {}, rows))));
    card.append(h('p', { class: 'note' }, svg(ICON_INFO), 'Instagram isn\'t connected yet, so type each post\'s numbers from Instagram Insights. Totals update as you go.'));
    return card;
  }
  function refreshKpis() {
    const old = document.querySelector('#ppBody .kpis'); if (!old) return;
    const fresh = insightsCard().querySelector('.kpis'); old.replaceWith(fresh);
  }

  /* ---------- enquiries ---------- */
  function enquiriesCard() {
    const all = pp.enquiries, list = pp.filter === 'all' ? all : all.filter(e => e.status === pp.filter);
    const fresh = all.filter(e => e.status === 'new').length;
    for (const id of [...pp.selected]) if (!all.some(e => e.id === id)) pp.selected.delete(id);
    const visibleSel = list.filter(e => pp.selected.has(e.id)).length;
    const selAll = h('input', { type: 'checkbox', 'aria-label': 'Select all shown enquiries', disabled: !list.length || null,
      onchange: e => { list.forEach(x => e.target.checked ? pp.selected.add(x.id) : pp.selected.delete(x.id)); rerenderEnquiries(); } });
    selAll.checked = list.length > 0 && visibleSel === list.length;
    selAll.indeterminate = visibleSel > 0 && visibleSel < list.length;
    const nSel = pp.selected.size;
    const filter = h('select', { 'aria-label': 'Filter enquiries by status', onchange: e => { pp.filter = e.target.value; rerenderEnquiries(); } },
      h('option', { value: 'all', text: `All (${all.length})` }),
      Object.entries(STATUS_LABEL).map(([k, v]) => h('option', { value: k, text: `${v} (${all.filter(e => e.status === k).length})` })));
    filter.value = pp.filter;
    const bar = h('div', { class: 'enq-bar' }, selAll,
      h('button', { class: 'btn primary sm', type: 'button', disabled: !nSel || null, onclick: openMail, text: nSel ? `Email ${nSel} about a viewing` : 'Email selected' }),
      h('span', { class: 'grow' }), filter,
      h('button', { class: 'btn sm', type: 'button', onclick: openEnqDialog, text: 'Add enquiry' }));
    const card = h('section', { class: 'card', id: 'enqCard', 'aria-labelledby': 'enqH' },
      h('h2', { id: 'enqH' }, 'Enquiries', fresh ? h('span', { class: 'count', text: `${fresh} new` }) : null),
      h('p', { class: 'sub', text: 'Buyers interested in this property. Select people to email them about a viewing.' }), bar);
    if (!all.length) {
      card.append(h('p', { class: 'empty-note', text: cur().enquiry_token
        ? 'No enquiries yet. Share the enquiry form link (in the sidebar) and new enquiries will appear here.'
        : 'No enquiries yet. Create an enquiry form link in the sidebar to collect them, or add one by hand.' }));
      return card;
    }
    if (!list.length) { card.append(h('p', { class: 'empty-note', text: 'No enquiries with this status.' })); return card; }
    const MAIL = { sent: 'Email sent', failed: 'Email failed', outbox: 'Not delivered (outbox)' };
    const rows = list.map(e => {
      const cb = h('input', { type: 'checkbox', 'aria-label': `Select ${e.name}`, onchange: ev => { ev.target.checked ? pp.selected.add(e.id) : pp.selected.delete(e.id); rerenderEnquiries(); } });
      cb.checked = pp.selected.has(e.id);
      const st = h('select', { 'aria-label': `Status for ${e.name}`, onchange: async ev => {
        try { const { enquiry } = await api('PATCH', `/api/enquiries/${e.id}`, { status: ev.target.value }); Object.assign(e, enquiry); rerenderEnquiries(); }
        catch (err) { toast(err.message); ev.target.value = e.status; }
      } }, Object.entries(STATUS_LABEL).map(([k, v]) => h('option', { value: k, text: v })));
      st.value = e.status;
      return h('tr', { class: pp.selected.has(e.id) ? 'sel' : null },
        h('td', {}, cb),
        h('td', { class: 'who' }, h('b', {}, e.status === 'new' ? h('span', { class: 'newdot', title: 'New' }) : null, e.name),
          e.email ? h('a', { href: 'mailto:' + e.email, text: e.email }) : null,
          e.phone ? h('a', { href: 'tel:' + e.phone.replace(/[^\d+]/g, ''), text: e.phone }) : null),
        h('td', {}, h('div', { class: 'msg', text: e.message || '—', title: e.message || '' })),
        h('td', { class: 'src', text: SOURCE_LABEL[e.source] || e.source }),
        h('td', { class: 'when', text: ago(e.created_at), title: new Date(e.created_at).toLocaleString('en-IE') }),
        h('td', {}, st),
        h('td', { class: 'mailst ' + (e.last_email_status || ''), text: e.last_email_status ? `${MAIL[e.last_email_status] || ''} · ${ago(e.last_emailed_at)}` : '—' }),
        h('td', {}, h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': `Delete enquiry from ${e.name}`, title: 'Delete enquiry',
          onclick: () => askConfirm('Delete enquiry?', `The enquiry from ${e.name} will be deleted. This can't be undone.`, async () => {
            try { await api('DELETE', `/api/enquiries/${e.id}`); pp.enquiries = pp.enquiries.filter(x => x.id !== e.id); pp.selected.delete(e.id); rerenderEnquiries(); toast('Enquiry deleted'); }
            catch (err) { toast(err.message); }
          }) }, svg(ICON_TRASH))));
    });
    card.append(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, h('th', {}, h('span', { class: 'sr', text: 'Select' })), h('th', { text: 'Name' }), h('th', { text: 'Message' }),
        h('th', { text: 'Source' }), h('th', { text: 'Received' }), h('th', { text: 'Status' }), h('th', { text: 'Last email' }), h('th', {}, h('span', { class: 'sr', text: 'Actions' })))),
      h('tbody', {}, rows))));
    return card;
  }
  function rerenderEnquiries() {
    const old = $('enqCard'); if (!old) return;
    const focusLabel = document.activeElement && old.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    const fresh = enquiriesCard(); old.replaceWith(fresh);
    if (focusLabel) { const el = [...fresh.querySelectorAll('[aria-label]')].find(x => x.getAttribute('aria-label') === focusLabel); if (el) el.focus(); }
  }

  function openEnqDialog() {
    const f = $('enqForm'); f.reset(); $('enqErr').textContent = '';
    $('enqDialog').showModal(); f.elements.name.focus();
  }
  $('enqCancel').onclick = () => $('enqDialog').close();
  $('enqForm').addEventListener('submit', async e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    try {
      const { enquiry } = await api('POST', `/api/listings/${pp.id}/enquiries`, v);
      pp.enquiries.unshift(enquiry); $('enqDialog').close(); rerenderEnquiries(); toast('Enquiry added');
    } catch (err) { $('enqErr').textContent = err.message; }
  });

  /* ---------- email selected enquiries ---------- */
  function mailTemplate() {
    return `Hi {first_name},\n\nThanks for your interest in {address}. We're arranging viewings and I'd love to show you around.\n\n` +
      `Would any of these times suit you?\n- \n- \n\nJust reply to this email with a time that works, or call me if it's easier.\n\nKind regards,\n{agent_name}`;
  }
  function openMail() {
    const l = cur(), chosen = pp.enquiries.filter(e => pp.selected.has(e.id));
    const withEmail = chosen.filter(e => e.email), without = chosen.length - withEmail.length;
    const f = $('mailForm');
    if (!f.dataset.for || f.dataset.for !== String(l.id)) { f.elements.subject.value = 'Viewing at {address}'; f.elements.body.value = mailTemplate(); f.dataset.for = l.id; }
    $('mailSub').textContent = `${l.property_id} · ${l.address || 'No address'}`;
    $('mailRcpts').replaceChildren(...chosen.map(e => h('span', { class: 'rcpt' + (e.email ? '' : ' off'), title: e.email || 'No email address: will be skipped', text: e.name })));
    const note = $('mailNote');
    if (pp.mail && pp.mail.configured) {
      note.className = 'mail-note';
      note.textContent = `${withEmail.length} email${withEmail.length === 1 ? '' : 's'} will be sent from ${pp.mail.from}. Replies go to ${me ? me.email : 'you'}.` + (without ? ` ${without} without an email address will be skipped.` : '');
    } else {
      note.className = 'mail-note warn';
      note.replaceChildren(h('b', { text: 'Email sending isn\'t set up on this server. ' }),
        'Messages will be saved to the outbox but not delivered. Use "Open in my email app" to send now from your own email, or ask your admin to set RESEND_API_KEY and MAIL_FROM.' +
        (without ? ` ${without} without an email address will be skipped.` : ''));
    }
    $('mailSend').textContent = withEmail.length ? `Send ${withEmail.length} email${withEmail.length === 1 ? '' : 's'}` : 'Send';
    $('mailSend').disabled = !withEmail.length;
    $('mailErr').textContent = '';
    updateMailApp();
    $('mailDialog').showModal(); f.elements.subject.focus();
  }
  /* mailto: fallback. One message, recipients in BCC, placeholders filled generically. */
  function updateMailApp() {
    const l = cur(), f = $('mailForm');
    const to = pp.enquiries.filter(e => pp.selected.has(e.id) && e.email).map(e => e.email);
    const fill = t => t.replace(/\{first_name\}/g, 'there').replace(/\{name\}/g, 'there').replace(/\{address\}/g, l.address || '')
      .replace(/\{property_id\}/g, l.property_id).replace(/\{agent_name\}/g, me ? me.name : '').replace(/\{agent_email\}/g, me ? me.email : '');
    $('mailApp').href = `mailto:?bcc=${encodeURIComponent(to.join(','))}&subject=${encodeURIComponent(fill(f.elements.subject.value))}&body=${encodeURIComponent(fill(f.elements.body.value))}`;
    $('mailApp').hidden = !to.length;
  }
  $('mailForm').addEventListener('input', updateMailApp);
  $('mailClose').onclick = () => $('mailDialog').close();
  $('mailForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, btn = $('mailSend'), label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Sending…'; $('mailErr').textContent = '';
    try {
      const r = await api('POST', `/api/listings/${pp.id}/enquiries/email`, { enquiry_ids: [...pp.selected], subject: f.elements.subject.value, body: f.elements.body.value });
      pp.enquiries = r.enquiries;
      const c = s => r.results.filter(x => x.status === s).length;
      const parts = [c('sent') && `${c('sent')} sent`, c('outbox') && `${c('outbox')} saved to outbox (not delivered)`, c('failed') && `${c('failed')} failed`, c('skipped') && `${c('skipped')} skipped`].filter(Boolean);
      $('mailDialog').close();
      if (c('sent')) pp.selected.clear();
      rerenderEnquiries(); toast(parts.join(' · '));
    } catch (err) { $('mailErr').textContent = err.message; }
    btn.disabled = false; btn.textContent = label;
  });

  /* ---------- sidebar ---------- */
  function sellerCard(l) {
    const card = h('section', { class: 'card', id: 'sellerCard', 'aria-labelledby': 'sellerH' }, h('h2', { id: 'sellerH', text: 'Seller' }));
    if (pp.editingSeller) {
      const form = h('form', { class: 'side-form', novalidate: true },
        h('label', {}, 'Name', h('input', { name: 'seller_name', maxlength: 120, autocomplete: 'off' })),
        h('label', {}, 'Phone', h('input', { name: 'seller_phone', type: 'tel', maxlength: 40, autocomplete: 'off' })),
        h('label', {}, 'Email', h('input', { name: 'seller_email', type: 'email', maxlength: 254, autocomplete: 'off' })),
        h('p', { class: 'form-err', role: 'alert' }),
        h('div', { class: 'side-acts' }, h('button', { class: 'btn primary sm', type: 'submit', text: 'Save' }),
          h('button', { class: 'btn sm', type: 'button', text: 'Cancel', onclick: () => { pp.editingSeller = false; swapSeller(); } })));
      for (const k of ['seller_name', 'seller_phone', 'seller_email']) form.elements[k].value = l[k] || '';
      form.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          const { listing } = await api('PATCH', `/api/listings/${pp.id}`, Object.fromEntries(new FormData(form)));
          Object.assign(cur(), listing); pp.editingSeller = false; swapSeller(); toast('Seller details saved');
        } catch (err) { form.querySelector('.form-err').textContent = err.message; }
      });
      card.append(form);
      requestAnimationFrame(() => form.elements.seller_name.focus());
      return card;
    }
    const tel = l.seller_phone ? l.seller_phone.replace(/[^\d+]/g, '') : '';
    card.append(
      h('div', { class: 'seller' }, h('span', { class: 'avatar', 'aria-hidden': 'true', text: l.seller_name ? initials(l.seller_name) : '?' }),
        h('div', {}, h('b', { text: l.seller_name || 'No seller added' }), h('span', { text: 'Vendor' }))),
      h('dl', { class: 'kv' },
        h('dt', { text: 'Phone' }), h('dd', {}, l.seller_phone ? h('a', { href: 'tel:' + tel, text: l.seller_phone }) : '—'),
        h('dt', { text: 'Email' }), h('dd', {}, l.seller_email ? h('a', { href: 'mailto:' + l.seller_email, text: l.seller_email }) : '—')),
      h('div', { class: 'side-acts' },
        l.seller_phone ? h('a', { class: 'btn sm', href: 'tel:' + tel, text: 'Call' }) : null,
        l.seller_email ? h('a', { class: 'btn sm', href: 'mailto:' + l.seller_email, text: 'Email' }) : null,
        h('button', { class: 'btn sm', type: 'button', text: 'Edit', onclick: () => { pp.editingSeller = true; swapSeller(); } })));
    return card;
  }
  function swapSeller() { const old = $('sellerCard'); if (old) old.replaceWith(sellerCard(cur())); if (!pp.editingSeller) { const b = $('sellerCard').querySelector('button'); if (b) b.focus(); } }

  function linkCard(l) {
    const card = h('section', { class: 'card', id: 'linkCard', 'aria-labelledby': 'linkH' }, h('h2', { id: 'linkH', text: 'Buyer enquiry form' }));
    const swap = () => { const old = $('linkCard'); if (old) old.replaceWith(linkCard(cur())); };
    if (!l.enquiry_token) {
      card.append(h('p', { class: 'sub', text: 'A public page with this property and a viewing request form. Share it in your Instagram bio, stories or ads; enquiries land in the list on this page.' }),
        h('button', { class: 'btn primary sm', type: 'button', text: 'Create enquiry link', onclick: async () => {
          try { const r = await api('POST', `/api/listings/${l.id}/enquiry-link`, {}); cur().enquiry_token = r.enquiry_token; swap(); rerenderEnquiries(); }
          catch (err) { toast(err.message); }
        } }));
      return card;
    }
    const url = `${location.origin}/enquire/${l.enquiry_token}`;
    const input = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Enquiry form link', onfocus: e => e.target.select() });
    card.append(h('p', { class: 'sub', text: 'Anyone with this link can see the address, price, photo and description, and send an enquiry. Seller details stay private.' }),
      h('div', { class: 'linkbox' }, input, h('button', { class: 'btn sm', type: 'button', text: 'Copy', onclick: async () => {
        try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch (e) { input.select(); toast('Press Ctrl+C to copy'); }
      } })),
      h('div', { class: 'side-acts' }, h('a', { class: 'btn sm', href: url, target: '_blank', rel: 'noopener', text: 'Open form' }),
        h('button', { class: 'btn sm link', type: 'button', text: 'Turn off link', onclick: () => askConfirm('Turn off enquiry link?',
          'The link will stop working for anyone you shared it with. Existing enquiries are kept. You can create a new link later.', async () => {
            try { await api('DELETE', `/api/listings/${l.id}/enquiry-link`); cur().enquiry_token = null; swap(); toast('Enquiry link turned off'); }
            catch (err) { toast(err.message); }
          }) })));
    return card;
  }

  function factsCard(l) {
    const d = t => fmt(new Date(t), { day: 'numeric', month: 'short', year: 'numeric' });
    return h('section', { class: 'card', id: 'factsCard', 'aria-labelledby': 'factsH' }, h('h2', { id: 'factsH', text: 'Listing' }),
      h('dl', { class: 'kv' },
        h('dt', { text: 'Property ID' }), h('dd', { text: l.property_id }),
        h('dt', { text: 'Photos' }), h('dd', { text: String((l.images || []).length) }),
        h('dt', { text: 'Posts' }), h('dd', { text: String(pp.posts.length) }),
        h('dt', { text: 'Enquiries' }), h('dd', { text: String(pp.enquiries.length) }),
        h('dt', { text: 'Added' }), h('dd', { text: d(l.created_at) }),
        h('dt', { text: 'Updated' }), h('dd', { text: d(l.updated_at) })),
      h('div', { class: 'side-acts' }, h('a', { class: 'btn sm', href: '/calendar', 'data-nav': true, text: 'Open Calendar' })));
  }

  /* ---------- daily digest (top bar) ---------- */
  const ICON_SPARK = '<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.6L12 15l-1.8-4.4L5.5 9l4.7-1.4zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z"/>';
  const KIND_ICON = {
    post: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><circle cx="12" cy="12" r="3.6"/>',
    enquiry: '<path d="M4 6h16v10H8l-4 4z"/>',
    email: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>',
    listing: '<path d="M4 11l8-6 8 6v8H4z"/><path d="M10 19v-5h4v5"/>'
  };
  const dg = { data: null, seq: 0 };
  function dayBounds() {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    return [d.getTime(), addDays(d, 1).getTime(), addDays(d, 2).getTime()];
  }
  const digestReq = extra => api('POST', '/api/digest', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, bounds: dayBounds(), ...extra });

  async function openDigest() {
    $('digestDate').textContent = fmt(new Date(), { weekday: 'long', day: 'numeric', month: 'long' });
    $('digestBody').replaceChildren(h('p', { class: 'loading', text: 'Gathering today\'s tasks…' }));
    $('digestDialog').showModal(); $('digestBtn').setAttribute('aria-expanded', 'true');
    loadDigest(false);
  }
  /* Facts first (instant), then the AI summary fills in. */
  async function loadDigest(refresh) {
    const seq = ++dg.seq;
    try {
      const facts = await digestReq({ ai: false });
      if (seq !== dg.seq) return;
      dg.data = facts; renderDigest(facts.ai.configured ? 'loading' : null);
      if (!facts.ai.configured) return;
      const full = await digestReq({ refresh });
      if (seq !== dg.seq) return;
      dg.data = full; renderDigest(null);
    } catch (err) {
      if (seq !== dg.seq) return;
      if (!dg.data) $('digestBody').replaceChildren(h('p', { class: 'dg-empty', text: err.message }));
      else { dg.data.ai = { ...dg.data.ai, error: err.message }; renderDigest(null); }
    }
  }

  function aiCard(ai, state) {
    const lbl = meta => h('div', { class: 'lbl' }, svg(ICON_SPARK), 'AI summary', meta ? h('span', { class: 'meta', text: meta }) : null);
    if (!ai.configured) {
      return h('section', { class: 'dg-ai off', 'aria-label': 'AI summary' }, lbl(),
        h('p', {}, 'The AI summary is off on this server. Set ', h('code', { text: 'ANTHROPIC_API_KEY' }), ' to turn it on. Everything below is worked out from your data and is up to date.'));
    }
    if (state === 'loading') {
      return h('section', { class: 'dg-ai', 'aria-label': 'AI summary', 'aria-busy': 'true' }, lbl('Writing…'),
        h('div', { class: 'skel w60' }), h('div', { class: 'skel w90' }), h('div', { class: 'skel w75' }));
    }
    const regen = h('button', { class: 'btn sm', type: 'button', text: ai.summary ? 'Regenerate' : 'Try again', onclick: () => {
      renderDigest('loading'); loadDigest(true);
    } });
    if (!ai.summary) {
      return h('section', { class: 'dg-ai err', 'aria-label': 'AI summary' }, lbl(),
        h('p', {}, h('b', { text: 'No AI summary right now. ' }), ai.error || '', ' Your task list below is complete.'), h('div', { class: 'acts' }, regen));
    }
    const s = ai.summary, when = timeOf(new Date(dg.data.generated_at));
    return h('section', { class: 'dg-ai', 'aria-label': 'AI summary' },
      lbl((ai.stale ? 'Earlier summary · ' : '') + 'Generated ' + when),
      s.headline ? h('h3', { text: s.headline }) : null,
      s.summary ? h('p', { text: s.summary }) : null,
      s.priorities.length ? h('ol', {}, s.priorities.map(p => h('li', {},
        h('b', {}, p.listing_id ? h('a', { href: '/listings/' + p.listing_id, 'data-nav': true, text: p.title }) : p.title),
        p.detail ? h('span', { text: p.detail }) : null))) : null,
      ai.error ? h('p', { class: 'fine', text: ai.error }) : null,
      h('div', { class: 'acts' }, regen, h('span', { class: 'fine', text: 'Written by AI from the data below. Check details before acting.' })));
  }

  function taskList(tasks, emptyText) {
    if (!tasks.length) return h('p', { class: 'dg-empty', text: emptyText });
    return h('ul', { class: 'dg-list' }, tasks.map(t => h('li', {}, svg(KIND_ICON[t.kind] || KIND_ICON.listing),
      h('span', { class: 'tx', text: t.text }),
      t.listing_id ? h('a', { href: '/listings/' + t.listing_id, 'data-nav': true, text: 'Open', 'aria-label': 'Open property for: ' + t.text })
        : t.kind === 'post' ? h('a', { href: '/calendar', 'data-nav': true, text: 'Calendar' }) : null)));
  }

  function renderDigest(aiState) {
    const d = dg.data, f = d.facts, by = w => d.tasks.filter(t => t.when === w);
    const overdue = by('overdue'), today = by('today'), tomorrow = by('tomorrow'), soon = by('soon');
    const kpi = (label, v) => h('div', { class: 'kpi' }, h('div', { class: 'l', text: label }), h('div', { class: 'n', text: String(v) }));
    const sec = (title, sub, body, cls) => h('section', { class: 'dg-sec' + (cls ? ' ' + cls : '') }, h('h3', {}, title, sub ? h('small', { text: sub }) : null), body);
    const props = f.enquiries.by_property;
    const enqTable = !props.length ? h('p', { class: 'dg-empty', text: 'No enquiries yet.' }) : h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, h('th', { text: 'Property' }), h('th', { class: 'num', text: 'New' }), h('th', { class: 'num', text: 'Last 24 h' }),
        h('th', { class: 'num', text: 'Viewings' }), h('th', { class: 'num', text: 'Open' }))),
      h('tbody', {}, props.map(p => h('tr', {},
        h('td', {}, h('a', { href: '/listings/' + p.listing_id, 'data-nav': true, text: p.property_id }), p.address ? h('div', { class: 'src', text: p.address }) : null),
        h('td', { class: 'num', text: String(p.new) }), h('td', { class: 'num', text: String(p.last_24h) }),
        h('td', { class: 'num', text: String(p.viewing_booked) }), h('td', { class: 'num', text: String(p.open) }))))));
    $('digestBody').replaceChildren(
      aiCard(d.ai, aiState),
      h('div', { class: 'dg-kpis' }, kpi('Due today', overdue.length + today.length), kpi('Tomorrow', tomorrow.length),
        kpi('New enquiries', f.enquiries.new), kpi('Enquiries, last 24 h', f.enquiries.last_24h)),
      overdue.length ? sec('Overdue', `${overdue.length}`, taskList(overdue, ''), 'overdue') : null,
      sec('Today', f.today.label, taskList(today, overdue.length ? 'Nothing else due today.' : 'Nothing due today.')),
      sec('Tomorrow', f.tomorrow.label, taskList(tomorrow, 'Nothing scheduled for tomorrow yet.')),
      sec('Enquiries by property', `${f.enquiries.open} open · ${f.enquiries.viewings_booked} viewing${f.enquiries.viewings_booked === 1 ? '' : 's'} booked`, enqTable),
      soon.length ? sec('Listing gaps', 'fix when you can', taskList(soon, '')) : null);
  }
  $('digestBtn').onclick = openDigest;
  $('digestClose').onclick = () => $('digestDialog').close();
  $('digestDialog').addEventListener('close', () => { dg.seq++; $('digestBtn').setAttribute('aria-expanded', 'false'); });
  $('digestDialog').addEventListener('click', e => {
    if (e.target === $('digestDialog')) $('digestDialog').close(); // backdrop click
    if (e.target.closest('a[data-nav]')) $('digestDialog').close();
  });

  /* ---------- views & routing (/listings, /listings/:id, /calendar) ---------- */
  const VIEWS = { listings: { el: 'viewListings', title: 'Listings', nav: 'listings' }, calendar: { el: 'viewCalendar', title: 'Calendar', nav: 'calendar' },
    property: { el: 'viewProperty', title: 'Property', nav: 'listings' } };
  function viewFromPath() {
    const p = location.pathname.replace(/\/+$/, '');
    if (p === '/calendar') return 'calendar';
    if (/^\/listings\/\d+$/.test(p)) return 'property';
    return 'listings';
  }
  function showView(name) {
    for (const k in VIEWS) $(VIEWS[k].el).hidden = k !== name;
    document.querySelectorAll('.sidenav a[data-view]').forEach(a => {
      if (a.dataset.view === VIEWS[name].nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    document.title = VIEWS[name].title + ' · Realtor AI';
    if (name !== 'calendar') closePop(false);
    if (name === 'calendar') { renderCal(); loadPosts(); }
    if (name === 'property') loadProperty(+location.pathname.split('/')[2]);
    if (name !== 'property') clearTimeout(pp.nbTimer);
    if (name === 'listings') { pp.id = null; if ($('loading').hidden) render(); } // before boot finishes, boot renders
  }
  function navigate(href) {
    navOpen(false);
    if (href !== location.pathname) history.pushState(null, '', href);
    showView(viewFromPath());
    window.scrollTo(0, 0); $('viewProperty').scrollTop = 0;
  }
  document.addEventListener('click', e => {
    const a = e.target.closest('.sidenav a[data-view], a[data-nav], a.pid-link');
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); navigate(a.getAttribute('href'));
  });
  addEventListener('popstate', () => showView(viewFromPath()));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!$('viewCalendar').hidden) loadPosts(); // e.g. after scheduling in a studio tab
    if (!$('viewProperty').hidden && !document.querySelector('dialog[open]') && !pp.editingSeller && pp.id) {
      Promise.all([api('GET', `/api/posts?listing_id=${pp.id}`), api('GET', `/api/listings/${pp.id}/enquiries`)]).then(([p, e]) => {
        pp.posts = p.posts; pp.enquiries = e.enquiries; renderProperty();
      }).catch(() => {});
    }
  });

  /* ---------- boot ---------- */
  (async function boot() {
    renderHead();
    showView(viewFromPath());
    try {
      const [u, l] = await Promise.all([api('GET', '/api/me'), api('GET', '/api/listings')]);
      me = u.user;
      const keep = pp.id && byId(pp.id); // property page may have loaded first
      listings = l.listings;
      if (keep) { const i = listings.findIndex(x => x.id === keep.id); if (i >= 0) listings[i] = keep; }
      renderProfile(); render();
    } catch (err) { toast(err.message); }
    $('loading').hidden = true;
  })();
})();
