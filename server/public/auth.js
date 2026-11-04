'use strict';
/* Submits the login / sign-up form to the JSON API and shows field errors. */
(function () {
  const form = document.getElementById('authForm');
  const mode = form.dataset.mode; // 'login' or 'signup'
  const formErr = document.getElementById('formErr');
  const submit = form.querySelector('button[type=submit]');
  const fields = [...form.querySelectorAll('input[name]')];

  document.querySelectorAll('.toggle').forEach(b => b.addEventListener('click', () => {
    const input = document.getElementById(b.getAttribute('aria-controls'));
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    b.textContent = show ? 'Hide' : 'Show';
    b.setAttribute('aria-pressed', String(show));
  }));

  function setErrors(errs) {
    fields.forEach(f => {
      const msg = errs[f.name] || '';
      document.getElementById(f.name + '-err').textContent = msg;
      if (msg) f.setAttribute('aria-invalid', 'true'); else f.removeAttribute('aria-invalid');
    });
  }

  function localCheck(v) {
    const e = {};
    if (mode === 'signup' && !v.name.trim()) e.name = 'Enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) e.email = 'Enter a valid email address.';
    if (!v.password) e.password = 'Enter your password.';
    else if (mode === 'signup' && v.password.length < 8) e.password = 'Password must be at least 8 characters.';
    return e;
  }

  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    formErr.textContent = '';
    const v = Object.fromEntries(fields.map(f => [f.name, f.value]));
    const errs = localCheck(v);
    setErrors(errs);
    if (Object.keys(errs).length) { form.querySelector('[aria-invalid=true]').focus(); return; }

    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = mode === 'signup' ? 'Creating account…' : 'Logging in…';
    try {
      const res = await fetch('/api/' + mode, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(v)
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { location.replace('/'); return; }
      setErrors(data.fields || {});
      formErr.textContent = data.error || 'Something went wrong. Try again.';
    } catch (e) {
      formErr.textContent = 'Could not reach the server. Check your connection and try again.';
    }
    submit.disabled = false; submit.textContent = label;
  });
})();
