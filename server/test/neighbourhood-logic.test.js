'use strict';
/* Pure logic: distance, dedupe, ranking, Eircode, categories, summary checks. No network. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/neighbourhood/geo');
const { extractEircode } = require('../src/neighbourhood/eircode');
const C = require('../src/neighbourhood/categories');
const V = require('../src/neighbourhood/validate');
const { templateSummary } = require('../src/neighbourhood/summary-template');

const near = (m, from = [53.3, -6.2]) => [from[0] + m / 111195, from[1]]; // ~m metres north

test('haversine: zero, symmetric, 1° of latitude, known Dublin pair', () => {
  assert.equal(G.haversine(53.3, -6.2, 53.3, -6.2), 0);
  assert.equal(G.haversine(53.3, -6.2, 53.4, -6.3), G.haversine(53.4, -6.3, 53.3, -6.2));
  assert.ok(Math.abs(G.haversine(53, -6, 54, -6) - 111195) < 5);
  // Spire of Dublin to Trinity College front gate: ~600 m
  const d = G.haversine(53.34981, -6.26031, 53.34459, -6.25920);
  assert.ok(d > 550 && d < 650, `got ${d}`);
});

test('formatDistance', () => {
  assert.equal(G.formatDistance(4), '10 m');
  assert.equal(G.formatDistance(642), '640 m');
  assert.equal(G.formatDistance(999), '1000 m');
  assert.equal(G.formatDistance(1234), '1.2 km');
  assert.equal(G.formatDistance(null), '');
});

test('normaliseName: case, accents, punctuation, N.S.', () => {
  assert.equal(G.normaliseName('Scoil Mhuire N.S.'), G.normaliseName('scoil mhuire national school'));
  assert.equal(G.normaliseName('Coláiste Íosagáin'), 'colaiste iosagain');
  assert.equal(G.normaliseName("Dunnes Stores & Co."), 'dunnes stores and co');
});

test('dedupe: point and building outline of the same shop merge; distant branches stay', () => {
  const [lat, lon] = near(0);
  const places = [
    { category: 'grocery', name: 'Tesco', lat, lon, tags: { shop: 'supermarket' } },
    { category: 'grocery', name: 'TESCO', lat: lat + 0.0003, lon, tags: { shop: 'supermarket', brand: 'Tesco', opening_hours: '24/7' } }, // ~33 m away
    { category: 'grocery', name: 'Tesco', lat: lat + 0.01, lon, tags: {} },                                                     // ~1.1 km away
    { category: 'other_school', name: 'Tesco', lat, lon, tags: {} }                                                             // other category
  ];
  const out = G.dedupe(places);
  assert.equal(out.length, 3);
  assert.ok(out.some(p => p.tags.opening_hours), 'keeps the richer of the merged pair');
});

test('dedupe: school name variants merge', () => {
  const [lat, lon] = near(0);
  const out = G.dedupe([
    { category: 'primary_school', name: 'Scoil Mhuire N.S.', lat, lon, tags: {} },
    { category: 'primary_school', name: 'Scoil Mhuire National School', lat: lat + 0.0002, lon, tags: { 'isced:level': '1' } }
  ]);
  assert.equal(out.length, 1);
});

test('nearest: sorted, capped at 5, ties by name, falls back to straight line', () => {
  const ps = [700, 100, 300, 900, 300, 500, 200].map((d, i) => ({ name: 'P' + (7 - i), distance_m: d }));
  const out = G.nearest(ps, 5);
  assert.deepEqual(out.map(p => p.distance_m), [100, 200, 300, 300, 500]);
  assert.deepEqual(out.slice(2, 4).map(p => p.name), ['P3', 'P5']);
  assert.deepEqual(G.nearest([{ name: 'a', straight_m: 50 }, { name: 'b', distance_m: 20 }]).map(p => p.name), ['b', 'a']);
  assert.deepEqual(G.nearest([]), []);
});

test('extractEircode: finds and normalises, otherwise null', () => {
  assert.deepEqual(extractEircode('14 Maple Avenue, Stillorgan, Co. Dublin, A94 X2Y7'), { eircode: 'A94 X2Y7', addressWithout: '14 Maple Avenue, Stillorgan, Co. Dublin' });
  assert.equal(extractEircode('Apt 7, Ringsend d04ke66').eircode, 'D04 KE66');
  assert.equal(extractEircode('5 Main St, D6W XY12').eircode, 'D6W XY12');
  assert.equal(extractEircode('3 Orchard Lane, Dublin 4').eircode, null);
  assert.equal(extractEircode('Unit B12 3456').eircode, null, 'B is not a valid routing key letter');
  assert.equal(extractEircode('').eircode, null);
});

test('school level: tags first, then names; secondary patterns win', () => {
  assert.equal(C.schoolLevel({ 'isced:level': '1', name: 'X' }), 'primary_school');
  assert.equal(C.schoolLevel({ 'isced:level': '2;3', name: 'X' }), 'secondary_school');
  assert.equal(C.schoolLevel({ school: 'primary', name: 'X' }), 'primary_school');
  assert.equal(C.schoolLevel({ name: 'Scoil Mhuire N.S.' }), 'primary_school');
  assert.equal(C.schoolLevel({ name: 'Gaelscoil na Fuinseoige' }), 'primary_school');
  assert.equal(C.schoolLevel({ name: 'Coláiste Íosagáin' }), 'secondary_school');
  assert.equal(C.schoolLevel({ name: 'Pobalscoil Neasáin' }), 'secondary_school');
  assert.equal(C.schoolLevel({ name: 'Stillorgan Educate Together Secondary School' }), 'secondary_school');
  assert.equal(C.schoolLevel({ name: 'Celbridge Community School' }), 'secondary_school');
  assert.equal(C.schoolLevel({ name: "St Anne's School" }), 'other_school');
});

test('categorise and grocery brands', () => {
  assert.equal(C.categorise({ amenity: 'school', name: 'Scoil Bhríde' }), 'primary_school');
  assert.equal(C.categorise({ shop: 'convenience', name: 'Centra' }), 'grocery');
  assert.equal(C.categorise({ amenity: 'cafe' }), 'cafe');
  assert.equal(C.categorise({ amenity: 'restaurant' }), 'restaurant');
  assert.equal(C.categorise({ amenity: 'university' }), 'college');
  assert.equal(C.categorise({ amenity: 'college' }), 'college');
  assert.equal(C.categorise({ leisure: 'fitness_centre' }), 'gym');
  assert.equal(C.categorise({ amenity: 'gym' }), 'gym');
  assert.equal(C.categorise({ leisure: 'playground' }), 'playground');
  assert.equal(C.categorise({ leisure: 'park' }), 'park');
  assert.equal(C.categorise({ amenity: 'community_centre' }), 'community_centre');
  assert.equal(C.categorise({ amenity: 'bank' }), null);
  assert.equal(C.categorise({ amenity: 'fast_food' }), 'restaurant', 'fast food counts as a restaurant');
  assert.equal(C.groceryBrand({ name: 'Tesco Express' }), 'Tesco');
  assert.equal(C.groceryBrand({ brand: 'Dunnes' }), 'Dunnes Stores');
  assert.equal(C.groceryBrand({ name: 'EUROSPAR Stillorgan' }), 'Eurospar');
  assert.equal(C.groceryBrand({ name: 'SuperValu' }), 'SuperValu');
  assert.equal(C.groceryBrand({ name: "Murphy's Shop" }), null);
});

const data = {
  radius_m: 2000, location: { confidence: 'high', matched: 'x' },
  categories: {
    primary_school: { places: [{ id: 'osm:node/1', name: 'Scoil Mhuire N.S.', distance_m: 640, distance_type: 'walking', walking_time_s: 480 }] },
    secondary_school: { places: [] },
    grocery: { places: [{ id: 'osm:way/2', name: 'Tesco', distance_m: 410, distance_type: 'walking', walking_time_s: 300 }] }
  }
};

test('validate: accepts clean text with known ids', () => {
  const r = V.validateSummary('The nearest primary school is {{p:osm:node/1}} and the nearest supermarket is {{p:osm:way/2}}.', data);
  assert.deepEqual(r, { ok: true, errors: [] });
  assert.equal(V.renderTokens('Near {{p:osm:way/2}}.', data), 'Near Tesco.');
});

test('validate: rejects unknown ids, subjective words and places not in the data', () => {
  assert.match(V.validateSummary('Close to {{p:osm:node/999}}.', data).errors[0], /unknown place id/);
  const tone = V.validateSummary('A safe, family-friendly area with the best schools.', data);
  assert.equal(tone.ok, false);
  assert.match(tone.errors[0], /safe.*family-friendly.*best|safe/);
  const other = V.validateSummary('Lidl is also close by.', data, { otherNames: ['Lidl', 'Tesco'] });
  assert.equal(other.ok, false);
  assert.match(other.errors[0], /not in the data: lidl/);
  assert.equal(V.validateSummary('Tesco is 410 m away.', data, { otherNames: ['Tesco'] }).ok, true, 'listed names are fine');
  assert.equal(V.validateSummary('Safety notes', data).ok, false);
  assert.equal(V.validateSummary('Bestow', data).ok, true, 'whole words only');
});

test('template summary: neutral, mentions empty categories, flags approximate location', () => {
  const s = templateSummary(data);
  assert.match(s, /Primary schools: Scoil Mhuire N\.S\. \(640 m walk, about 8 min\)/);
  assert.match(s, /No secondary schools were found within 2 km/);
  assert.match(s, /walking distances/);
  assert.equal(V.validateSummary(s, data).ok, true);
  const low = templateSummary({ ...data, location: { confidence: 'low', matched: 'Stillorgan, Dún Laoghaire-Rathdown, County Dublin, Ireland' } });
  assert.match(low, /^Location is approximate: the address was matched to "Stillorgan, Dún Laoghaire-Rathdown, County Dublin"/);
});
