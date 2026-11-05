'use strict';
/* Finds an Eircode inside a free-text address. Format: routing key (letter + 2 digits, or D6W)
   then a 4-character unique identifier from a reduced alphabet. Returns { eircode, addressWithout } */
const CHARS = '[ACDEFHKNPRTVWXY0-9]';
const RE = new RegExp(`(?:^|[\\s,(])((?:[ACDEFHKNPRTVWXY]\\d{2}|D6W)\\s?${CHARS}{4})(?=$|[\\s,.)])`, 'i');

function extractEircode(address) {
  const s = String(address || '');
  const m = RE.exec(s);
  if (!m) return { eircode: null, addressWithout: s.trim() };
  const raw = m[1].toUpperCase().replace(/\s+/g, '');
  const eircode = raw.slice(0, 3) + ' ' + raw.slice(3);
  const addressWithout = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).replace(/[\s,]+$/, '').replace(/\s{2,}/g, ' ').trim();
  return { eircode, addressWithout };
}

module.exports = { extractEircode };
