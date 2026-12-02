'use strict';
/* Public enquiry form for one property (/enquire/<token>). No login. */
(function () {
  const $ = id => document.getElementById(id);
  const token = location.pathname.split('/').pop();
  const eur = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

  fetch('/api/public/listings/' + encodeURIComponent(token)).then(r => r.ok ? r.json() : null).then(j => {
    if (!j) { $('gone').hidden = false; return; }
    const l = j.listing;
    document.title = (l.address || 'Property') + ' · Enquire';
    $('addr').textContent = l.address || 'Property for sale';
    $('price').textContent = l.price != null ? 'Guide price ' + eur.format(l.price) : '';
    $('facts').textContent = [l.bedrooms != null && l.bedrooms + ' bed', l.bathrooms != null && l.bathrooms + ' bath', l.area_sqm != null && l.area_sqm + ' m²'].filter(Boolean).join(' · ');
    if (l.ber) { $('ber').textContent = 'BER ' + l.ber; $('ber').hidden = false; }
    (l.features || []).forEach(f => { const li = document.createElement('li'); li.textContent = f; $('feats').appendChild(li); });
    $('desc').textContent = l.description || '';
    if (l.has_photo) { const im = document.createElement('img'); im.alt = 'Photo of ' + (l.address || 'the property'); im.src = `/api/public/listings/${encodeURIComponent(token)}/photo`; $('photo').appendChild(im); }
    else $('photo').hidden = true;
    $('agentLine').textContent = l.agent_name ? `Your enquiry goes to ${l.agent_name}.` : '';
    $('card').hidden = false; $('formCard').hidden = false;
  }).catch(() => { $('gone').textContent = 'Could not load this property. Check your connection and try again.'; $('gone').hidden = false; });

  const form = $('form'), btn = form.querySelector('button[type=submit]');
  form.addEventListener('input', e => { // clear a field's error as soon as it's edited
    const n = e.target.name; if (!n || !$(n + '-err')) return;
    $(n + '-err').textContent = ''; e.target.removeAttribute('aria-invalid');
    if (n === 'phone' || n === 'email') { $('email-err').textContent = ''; form.elements.email.removeAttribute('aria-invalid'); }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    const errs = {};
    if (!v.name.trim()) errs.name = 'Enter your name.';
    if (v.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) errs.email = 'Enter a valid email address.';
    if (!v.email.trim() && !v.phone.trim()) errs.email = 'Enter an email address or a phone number.';
    show(errs);
    if (Object.keys(errs).length) return;
    btn.disabled = true; btn.textContent = 'Sending…'; $('formErr').textContent = '';
    try {
      const r = await fetch(`/api/public/listings/${encodeURIComponent(token)}/enquiries`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v)
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { form.hidden = true; $('done').hidden = false; $('done').focus(); return; }
      show(j.fields || {}); $('formErr').textContent = j.error || 'Something went wrong. Try again.';
    } catch (err) { $('formErr').textContent = 'Could not send. Check your connection and try again.'; }
    btn.disabled = false; btn.textContent = 'Send enquiry';
  });
  function show(errs) {
    for (const n of ['name', 'email', 'phone', 'message']) {
      $(n + '-err').textContent = errs[n] || '';
      const f = form.elements[n]; if (errs[n]) f.setAttribute('aria-invalid', 'true'); else f.removeAttribute('aria-invalid');
    }
    const first = form.querySelector('[aria-invalid=true]'); if (first) first.focus();
  }
})();
