'use strict';
/* Parsing for the Department of Education school lists (CSV). Column names are matched by common
   variants rather than fixed positions, and the importer stops with the headers it found when the
   required ones are missing, so a format change is reported instead of silently mis-imported. */
const { itmToWgs84 } = require('./geo');

/* RFC 4180-ish CSV: quoted fields, doubled quotes, CRLF; delimiter guessed from the first line. Strips a BOM. */
function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim() !== ''));
}

const norm = h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES = {
  roll: ['rollnumber', 'rollno', 'schoolrollnumber', 'roll', 'rollnum'],
  name: ['officialschoolname', 'schoolname', 'officialname', 'name'],
  county: ['county', 'countydescription'],
  eircode: ['eircode', 'eircodes', 'postcode'],
  lat: ['latitude', 'lat', 'ylatitude', 'wgs84latitude'],
  lon: ['longitude', 'long', 'lon', 'lng', 'xlongitude', 'wgs84longitude'],
  east: ['easting', 'itmeasting', 'xitm', 'itmx', 'x', 'eastingitm'],
  north: ['northing', 'itmnorthing', 'yitm', 'itmy', 'y', 'northingitm'],
  ethos: ['ethos', 'ethosdescription', 'ethosreligion', 'religion', 'patron'],
  gender: ['gender', 'schoolgender', 'genderdescription'],
  deis: ['deis', 'deisstatus', 'deisschool'],
  enrolment: ['enrolment', 'enrolments', 'totalpupils', 'pupils', 'totalenrolment', 'total'],
  type: ['schooltype', 'type', 'schooltypedescription']
};

/* Finds the header row (the first row with a roll-number column, so title rows above the table are skipped)
   and maps column names to indexes. Throws with the headers it saw when something required is missing. */
function mapColumns(rows) {
  const at = rows.findIndex(r => r.some(h => ALIASES.roll.includes(norm(h))));
  if (at < 0) throw new Error(`No roll number column found. First row: ${JSON.stringify((rows[0] || []).slice(0, 15))}`);
  const headers = rows[at].map(norm);
  const find = key => { for (const a of ALIASES[key]) { const i = headers.indexOf(a); if (i >= 0) return i; } return -1; };
  const map = Object.fromEntries(Object.keys(ALIASES).map(k => [k, find(k)]));
  map.address = headers.map((h, i) => (h.startsWith('address') ? i : -1)).filter(i => i >= 0);
  const missing = [];
  if (map.name < 0) missing.push('school name');
  const hasLatLon = map.lat >= 0 && map.lon >= 0, hasItm = map.east >= 0 && map.north >= 0;
  if (!hasLatLon && !hasItm) missing.push('coordinates (latitude/longitude or ITM easting/northing)');
  if (missing.length) {
    throw new Error(`Missing ${missing.join(' and ')}. Headers found: ${JSON.stringify(rows[at])}` +
      (map.eircode >= 0 && !hasLatLon && !hasItm ? '. The file has Eircodes but no coordinates; it needs a geocoder that resolves Eircodes before it can be imported.' : ''));
  }
  return { headerRow: at, map, coords: hasLatLon ? 'latlon' : 'itm' };
}

const IRELAND = { minLat: 51.3, maxLat: 55.5, minLon: -10.8, maxLon: -5.3 };
const num = v => { const n = Number(String(v || '').replace(/,/g, '').trim()); return String(v || '').trim() === '' ? NaN : n; };

/* Rows → { schools: [...], skipped: [{ roll, reason }] } */
function toSchools(rows, { map, headerRow, coords }, { includeSpecial = false } = {}) {
  const schools = [], skipped = [], seen = new Set();
  const get = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  for (const r of rows.slice(headerRow + 1)) {
    const roll = get(r, map.roll).toUpperCase(), name = get(r, map.name);
    if (!roll || !name) { skipped.push({ roll: roll || '?', reason: 'missing roll number or name' }); continue; }
    if (seen.has(roll)) { skipped.push({ roll, reason: 'duplicate roll number' }); continue; }
    const type = get(r, map.type);
    // Special schools are skipped by default: by the type column when the file has one, otherwise by name.
    if (!includeSpecial && (/special/i.test(type) || /\bspecial school\b/i.test(name))) { skipped.push({ roll, reason: 'special school' }); continue; }
    let lat, lon;
    if (coords === 'latlon') { lat = num(get(r, map.lat)); lon = num(get(r, map.lon)); }
    else {
      const e = num(get(r, map.east)), n = num(get(r, map.north));
      if (Number.isFinite(e) && Number.isFinite(n)) {
        if (e < 400000 || e > 800000 || n < 500000 || n > 1000000) { skipped.push({ roll, reason: 'coordinates are not ITM (old Irish Grid is not supported)' }); continue; }
        ({ lat, lon } = itmToWgs84(e, n));
      }
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) { skipped.push({ roll, reason: 'no coordinates' }); continue; }
    if (lat < IRELAND.minLat || lat > IRELAND.maxLat || lon < IRELAND.minLon || lon > IRELAND.maxLon) { skipped.push({ roll, reason: 'coordinates outside Ireland' }); continue; }
    const details = {};
    for (const k of ['ethos', 'gender', 'deis', 'type']) { const v = get(r, map[k]); if (v) details[k] = v; }
    const enrol = num(get(r, map.enrolment)); if (Number.isFinite(enrol)) details.enrolment = enrol;
    const county = get(r, map.county);
    const address = [...map.address.map(i => get(r, i)), county].filter(Boolean).join(', ');
    seen.add(roll);
    schools.push({ roll_number: roll, name, address, eircode: get(r, map.eircode).toUpperCase(), lat, lon, details });
  }
  return { schools, skipped };
}

const LEVELS = { primary: 'primary_school', 'post-primary': 'secondary_school', postprimary: 'secondary_school', secondary: 'secondary_school' };

module.exports = { parseCsv, mapColumns, toSchools, LEVELS, ALIASES };
