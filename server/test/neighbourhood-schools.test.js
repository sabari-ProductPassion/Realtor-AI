'use strict';
/* Department of Education school lists: CSV parsing, column matching, coordinates, import script,
   and official schools replacing OpenStreetMap's in profiles. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const S = require('../src/neighbourhood/school-import');
const { itmToWgs84, haversine } = require('../src/neighbourhood/geo');
const { openDb } = require('../src/db');
const { createDoeSchools } = require('../src/neighbourhood/providers/doe-schools');
const { buildProfile } = require('../src/neighbourhood/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'schools-'));

test('ITM → WGS84: false origin and a known Dublin point', () => {
  const o = itmToWgs84(600000, 750000);
  assert.ok(Math.abs(o.lat - 53.5) < 1e-9 && Math.abs(o.lon + 8) < 1e-9);
  const spire = itmToWgs84(715830, 734697);
  assert.ok(haversine(spire.lat, spire.lon, 53.34981, -6.26031) < 15, `got ${spire.lat}, ${spire.lon}`);
});

test('parseCsv: quotes, doubled quotes, BOM, CRLF, semicolons', () => {
  assert.deepEqual(S.parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n'), [['a', 'b'], ['x, y', 'say "hi"']]);
  assert.deepEqual(S.parseCsv('a;b\n1;2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(S.parseCsv('a,b\n\n1,2'), [['a', 'b'], ['1', '2']], 'blank lines dropped');
});

test('mapColumns: skips title rows, matches common header variants', () => {
  const rows = S.parseCsv('Primary Schools 2024/25\n,\nRoll Number,Official School Name,Address (Line 1),Address (Line 2),County Description,Eircode,Latitude,Longitude,Ethos Description,Total Pupils\n12345A,Scoil Mhuire,Main St,Stillorgan,Dublin,A94 X2Y7,53.29,-6.19,Catholic,210\n');
  const m = S.mapColumns(rows);
  assert.equal(m.headerRow, 1, 'title row skipped; the blank "," line is dropped by the parser');
  assert.equal(m.coords, 'latlon');
  assert.deepEqual(m.map.address, [2, 3]);
  const { schools } = S.toSchools(rows, m);
  assert.deepEqual(schools, [{ roll_number: '12345A', name: 'Scoil Mhuire', address: 'Main St, Stillorgan, Dublin', eircode: 'A94 X2Y7', lat: 53.29, lon: -6.19 }],
    'ethos and pupil numbers are not kept');
});

test('mapColumns: clear errors listing the headers it found', () => {
  assert.throws(() => S.mapColumns(S.parseCsv('Name,Town\nA,B')), /No roll number column found/);
  assert.throws(() => S.mapColumns(S.parseCsv('Roll No,Town,Latitude,Longitude\n1,B,53,-6')), /Missing school name. Headers found: \["Roll No","Town","Latitude","Longitude"\]/);
  assert.throws(() => S.mapColumns(S.parseCsv('Roll Number,School Name,Eircode\n1,A,A94X2Y7')), /no coordinates; it needs a geocoder that resolves Eircodes/);
});

test('toSchools: ITM coordinates, skips special schools, duplicates, bad or missing coordinates', () => {
  const rows = S.parseCsv([
    'Roll No,School Name,School Type,Easting,Northing',
    '1A,Central School,Mainstream,715830,734697',
    '2B,St Michael\'s Special School,Special,715000,734000',
    '1A,Central School again,Mainstream,715830,734697',
    '3C,No Coords School,Mainstream,,',
    '4D,Old Grid School,Mainstream,315000,234000'
  ].join('\n'));
  const { schools, skipped } = S.toSchools(rows, S.mapColumns(rows));
  assert.deepEqual(schools.map(s => s.roll_number), ['1A']);
  assert.ok(Math.abs(schools[0].lat - 53.3498) < 0.001);
  assert.deepEqual(skipped.map(s => s.reason), ['special school', 'duplicate roll number', 'no coordinates', 'coordinates are not ITM (old Irish Grid is not supported)']);
  assert.equal(S.toSchools(rows, S.mapColumns(rows), { includeSpecial: true }).schools.length, 2);
  const noType = S.parseCsv("Roll Number,School Name,Latitude,Longitude\n5E,St Laurence's Special School,53.29,-6.19\n6F,Scoil Bhríde,53.29,-6.19");
  assert.deepEqual(S.toSchools(noType, S.mapColumns(noType)).schools.map(s => s.roll_number), ['6F'], 'special schools found by name when there is no type column');
  const outside = S.parseCsv('Roll Number,School Name,Latitude,Longitude\n9Z,Somewhere,48.85,2.35');
  assert.equal(S.toSchools(outside, S.mapColumns(outside)).skipped[0].reason, 'coordinates outside Ireland');
});

test('import script: imports, reports skips, replaces a level, and fails clearly on a bad file', () => {
  const dir = tmp(), db = path.join(dir, 't.db');
  const good = path.join(dir, 'primary.csv'), bad = path.join(dir, 'bad.csv');
  fs.writeFileSync(good, 'Roll Number,Official School Name,Latitude,Longitude\n11111A,Scoil A,53.29,-6.19\n22222B,Scoil B,53.30,-6.20\n33333C,Scoil C,,\n');
  fs.writeFileSync(bad, 'Roll Number,Official School Name,Eircode\n1,A,A94X2Y7\n');
  const run = args => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'scripts', 'import-schools.js'), ...args], { encoding: 'utf8' });
  const out = run(['--level', 'primary', good, '--db', db]);
  assert.match(out, /primary.csv: 2 primary schools imported \(coordinates: latlon\); skipped 1: 1 no coordinates/);
  assert.match(out, /Restart the server/);
  const d = openDb(db);
  assert.equal(d.schoolsCount(), 2);
  d.close();
  fs.writeFileSync(good, 'Roll Number,Official School Name,Latitude,Longitude\n44444D,Scoil D,53.29,-6.19\n');
  run(['--level', 'primary', good, '--db', db]);
  const d2 = openDb(db); assert.equal(d2.schoolsCount(), 1, 'a level is replaced, not appended'); d2.close();
  assert.throws(() => run(['--level', 'post-primary', bad, '--db', db]), e => e.status === 1 && /no coordinates; it needs a geocoder/.test(e.stderr));
  const dry = run(['--dry-run', '--level', 'primary', good]);
  assert.match(dry, /^\[dry run\]/);
  const home = os.homedir(), rel = path.relative(home, good);
  if (!rel.startsWith('..')) assert.match(run(['--dry-run', '--level', 'primary', `~/${rel}`]), /^\[dry run\]/, 'a quoted ~ path is expanded');
  assert.throws(() => run(['--dry-run', '--level', 'primary', path.join(dir, 'missing file.csv')]), e => e.status === 1 && e.stderr.includes(`File not found: ${path.join(dir, 'missing file.csv')}`));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('profiles use official schools when imported, and record the source', async () => {
  const dir = tmp(), db = openDb(path.join(dir, 't.db'));
  const home = { lat: 53.29, lon: -6.19 }, north = m => home.lat + m / 111195;
  db.replaceSchools('primary_school', [{ roll_number: '11111A', name: 'Scoil Mhuire', lat: north(500), lon: home.lon }], 'primary.csv', 1);
  db.replaceSchools('secondary_school', [{ roll_number: '22222B', name: 'Coláiste Eoin', lat: north(1200), lon: home.lon }, { roll_number: '33333C', name: 'Far College', lat: north(5000), lon: home.lon }], 'pp.csv', 2);
  const schools = createDoeSchools({ db });
  assert.equal(schools.available(), true);
  const geocoder = { name: 'g', geocode: async () => ({ ...home, confidence: 'high', matched: 'x', source: 'fake', query: 'address' }) };
  const places = { name: 'p', findNearby: async () => [
    { category: 'primary_school', name: 'OSM Guess N.S.', lat: north(100), lon: home.lon, source: 'openstreetmap', source_id: 'osm:node/1', tags: {} },
    { category: 'grocery', name: 'Tesco', lat: north(300), lon: home.lon, source: 'openstreetmap', source_id: 'osm:node/2', tags: {} }] };
  const { data, summary } = await buildProfile({ address: 'x', geocoder, places, router: null, schools });
  assert.deepEqual(data.categories.primary_school.places.map(p => [p.name, p.source, p.id, p.details]), [['Scoil Mhuire', 'department_of_education', 'doe:11111A', undefined]]);
  assert.deepEqual(data.categories.secondary_school.places.map(p => p.name), ['Coláiste Eoin'], 'outside 2 km excluded');
  assert.equal(data.categories.other_school.places.length, 0, 'OpenStreetMap schools dropped');
  assert.equal(data.schools_source, 'department_of_education');
  assert.ok(data.sources.some(s => /Department of Education/.test(s.name)));
  assert.doesNotMatch(summary, /Department of Education/, 'no credit in the summary');
  assert.equal(data.categories.grocery.places[0].name, 'Tesco');
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});
