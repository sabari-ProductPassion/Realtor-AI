'use strict';
/* Validation for buyer enquiries and the "email selected enquiries" request. */
const { text, longText, email, phone } = require('./listings');

const SOURCES = ['enquiry_form', 'instagram', 'website', 'daft', 'myhome', 'phone', 'walk_in', 'referral', 'other'];
const STATUSES = ['new', 'contacted', 'viewing_booked', 'closed'];
const pick = (list, label) => v => list.includes(v) ? { value: v } : { error: `${label} is not valid.` };

const RULES = {
  name: v => text(v, 120, 'Name', { required: true }),
  email: v => email(v, 'Email'),
  phone: v => { const r = phone(v); return r.error ? { error: r.error.replace('Seller phone', 'Phone') } : r; },
  message: v => longText(v, 2000, 'Message'),
  source: pick(SOURCES, 'Source'),
  status: pick(STATUSES, 'Status')
};

/* mode: 'create' (agent adds one), 'update' (agent edits), 'public' (buyer submits the enquiry form). */
function validateEnquiry(body, mode) {
  const value = {}, errors = {};
  const keys = mode === 'public' ? ['name', 'email', 'phone', 'message'] : mode === 'create' ? ['name', 'email', 'phone', 'message', 'source'] : Object.keys(RULES);
  for (const k of keys) {
    if (!(k in body)) { if (mode !== 'update' && k === 'name') errors.name = 'Enter a name.'; continue; }
    const r = RULES[k](body[k]);
    if (r.error) errors[k] = r.error; else value[k] = r.value;
  }
  if (mode !== 'update' && !errors.email && !errors.phone && !value.email && !value.phone) {
    errors.email = 'Enter an email address or a phone number.';
  }
  if (mode === 'public') value.source = 'enquiry_form';
  return { value, errors };
}

function validateEmailRequest(body) {
  const errors = {};
  const ids = Array.isArray(body.enquiry_ids) ? [...new Set(body.enquiry_ids.map(Number))] : [];
  if (!ids.length || ids.some(n => !Number.isInteger(n) || n <= 0)) errors.enquiry_ids = 'Select at least one enquiry.';
  else if (ids.length > 100) errors.enquiry_ids = 'Send to 100 people or fewer at a time.';
  const subject = text(body.subject, 200, 'Subject', { required: true });
  if (subject.error) errors.subject = subject.error;
  const msg = longText(body.body, 10000, 'Message');
  if (msg.error) errors.body = msg.error; else if (!msg.value) errors.body = 'Write a message.';
  return { errors, value: { ids, subject: subject.value, body: msg.value } };
}

/* Fills {first_name}, {name}, {address}, {agent_name}, {agent_email} placeholders. */
function fillTemplate(tpl, vars) {
  return tpl.replace(/\{(first_name|name|address|agent_name|agent_email|property_id)\}/g, (_, k) => vars[k] ?? '');
}

module.exports = { validateEnquiry, validateEmailRequest, fillTemplate, SOURCES, STATUSES };
