'use strict';
/* Provider parsing and request shapes, with a fake fetch. Response shapes follow each service's documentation. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const N = require('../src/neighbourhood/providers/nominatim');
const O = require('../src/neighbourhood/providers/overpass');
const VH = require('../src/neighbourhood/providers/valhalla');

const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), init }); return handler(String(url), init, calls.length); };
  f.calls = calls; return f;
}
const nomResult = (o) => ({ place_id: 1, osm_type: 'way', osm_id: 42, lat: '53.29', lon: '-6.19', place_rank: 30, display_name: '14, Maple Avenue, Stillorgan, County Dublin, A94 X2Y7, Ireland', address: {}, ...o });

test('nominatim: confidence from place_rank', () => {
  assert.equal(N.confidenceFor({ place_rank: 30 }), 'high');
  assert.equal(N.confidenceFor({ place_rank: 26 }), 'medium');
  assert.equal(N.confidenceFor({ place_rank: 20 }), 'low');
  assert.equal(N.confidenceFor({ place_rank: 12 }), null);
  assert.equal(N.toLocation(nomResult({ place_rank: 8 }), { kind: 'address' }), null, 'county-level matches are rejected');
});

test('nominatim: Eircode query only counts as high when the postcode matches', () => {
  const q = { kind: 'eircode', eircode: 'A94 X2Y7' };
  assert.equal(N.toLocation(nomResult({ place_rank: 21, address: { postcode: 'A94X2Y7' } }), q).confidence, 'high');
  assert.equal(N.toLocation(nomResult({ place_rank: 30, address: { postcode: 'A94 Z999' } }), q).confidence, 'low');
});

const plan = a => N.queriesFor(a).queries.map(q => `${q.kind}: ${q.params.q || q.params.postalcode}`);

test('nominatim: search plan goes Eircode, full address, without house number, then coarser areas', () => {
  assert.deepEqual(plan('14 Maple Avenue, Stillorgan, Co. Dublin, A94 X2Y7'), [
    'eircode: A94X2Y7', 'address: 14 Maple Avenue, Stillorgan, County Dublin', 'street: Maple Avenue, Stillorgan, County Dublin',
    'area: Stillorgan, County Dublin', 'area: County Dublin']);
});

test('nominatim: apartment lines, "Ireland" and duplicates are dropped; lone house numbers join the street', () => {
  assert.deepEqual(plan('Apt 7, The Quays, Ringsend, Dublin 4, Ireland'), ['address: The Quays, Ringsend, Dublin 4', 'area: Ringsend, Dublin 4', 'area: Dublin 4']);
  assert.deepEqual(plan('12\nMain Street\nKilkenny'), ['address: 12 Main Street, Kilkenny', 'street: Main Street, Kilkenny', 'area: Kilkenny']);
  assert.deepEqual(plan('Rose Cottage, Ballyboy, Clonmel, Co Tipperary'),
    ['address: Rose Cottage, Ballyboy, Clonmel, County Tipperary', 'area: Ballyboy, Clonmel, County Tipperary', 'area: Clonmel, County Tipperary', 'area: County Tipperary']);
  assert.deepEqual(N.addressParts('Unit 4, Flat 2, Main St, Ireland').parts, ['Main St']);
});

test('nominatim: an unknown townland no longer means "not found": a coarser search is used, with low confidence', async () => {
  const f = fakeFetch(url => { const q = new URL(url).searchParams.get('q') || ''; return res(q.startsWith('Clonmel') ? [nomResult({ place_rank: 16, display_name: 'Clonmel, County Tipperary, Ireland' })] : []); });
  const seen = [];
  const loc = await N.createNominatim({ url: 'http://nom.test', fetchImpl: f, minGapMs: 0 }).geocode('Rose Cottage, Ballyboy, Clonmel, Co. Tipperary', { onAttempt: a => seen.push([a.kind, !!a.location]) });
  assert.equal(loc.confidence, 'low');
  assert.match(loc.matched, /^Clonmel/);
  assert.deepEqual(seen, [['address', false], ['area', false], ['area', true], ['area', false]]);
});

test('nominatim: stops at the first good match; sends Ireland-only search with a User-Agent', async () => {
  const f = fakeFetch(() => res([nomResult({ address: { postcode: 'A94 X2Y7' } })]));
  const g = N.createNominatim({ url: 'http://nom.test', userAgent: 'Realtor-AI/test (me@example.com)', fetchImpl: f, minGapMs: 0 });
  const loc = await g.geocode('14 Maple Avenue, Stillorgan, A94 X2Y7');
  assert.deepEqual([loc.lat, loc.lon, loc.confidence, loc.query, loc.eircode], [53.29, -6.19, 'high', 'eircode', 'A94 X2Y7']);
  assert.equal(f.calls.length, 1);
  const u = new URL(f.calls[0].url);
  assert.equal(u.pathname, '/search');
  assert.equal(u.searchParams.get('countrycodes'), 'ie');
  assert.equal(u.searchParams.get('format'), 'jsonv2');
  assert.equal(f.calls[0].init.headers['User-Agent'], 'Realtor-AI/test (me@example.com)');
});

test('nominatim: falls back through queries, keeps the best low match, or returns null', async () => {
  const f = fakeFetch((url, init, n) => res(n === 1 ? [] : [nomResult({ place_rank: 20 })]));
  const g = N.createNominatim({ url: 'http://nom.test', fetchImpl: f, minGapMs: 0 });
  const loc = await g.geocode('Apt 7, The Quays, Ringsend, D04 KE66');
  assert.equal(loc.confidence, 'low');
  assert.equal(f.calls.length, 3, 'Eircode, "The Quays, Ringsend", then "Ringsend"');
  const none = N.createNominatim({ url: 'http://nom.test', fetchImpl: fakeFetch(() => res([])), minGapMs: 0 });
  assert.equal(await none.geocode('Nowhere'), null);
});

test('nominatim: HTTP errors are marked transient or permanent', async () => {
  const g = s => N.createNominatim({ url: 'http://nom.test', fetchImpl: fakeFetch(() => res({}, s)), minGapMs: 0 });
  await assert.rejects(g(503).geocode('x'), e => e.transient === true);
  await assert.rejects(g(429).geocode('x'), e => e.transient === true);
  await assert.rejects(g(400).geocode('x'), e => e.transient === false);
  const down = N.createNominatim({ url: 'http://nom.test', fetchImpl: async () => { throw new TypeError('fetch failed'); }, minGapMs: 0 });
  await assert.rejects(down.geocode('x'), e => e.transient === true && /could not connect/.test(e.message));
});

test('overpass: query searches 2 km for every category and asks for bounding boxes', () => {
  const q = O.buildQuery(53.29, -6.19, 2000);
  assert.match(q, /\[out:json\]/);
  assert.match(q, /around:2000,53\.290000,-6\.190000/);
  for (const v of ['school', 'college', 'university', 'cafe', 'restaurant', 'fast_food', 'community_centre', 'gym']) assert.match(q, new RegExp(`"amenity"~"[^"]*\\b${v}\\b`));
  assert.match(q, /supermarket\|convenience/);
  assert.match(q, /"leisure"~"\^\(fitness_centre\|playground\|park\)\$"/);
  assert.match(q, /out tags bb;/);
});

test('overpass: parses nodes, bounding boxes and centres; unnamed kept only for playgrounds and parks', () => {
  const places = O.parseElements({ elements: [
    { type: 'node', id: 1, lat: 53.29, lon: -6.19, tags: { amenity: 'school', name: 'Scoil Mhuire N.S.' } },
    { type: 'way', id: 2, bounds: { minlat: 53.290, minlon: -6.192, maxlat: 53.292, maxlon: -6.190 }, tags: { shop: 'supermarket', name: 'Tesco Extra', brand: 'Tesco' } },
    { type: 'node', id: 3, lat: 53.29, lon: -6.19, tags: { shop: 'convenience' } },                       // unnamed shop → dropped
    { type: 'node', id: 4, lat: 53.29, lon: -6.19, tags: { shop: 'convenience', brand: 'Centra' } },      // brand used as name
    { type: 'node', id: 5, lat: 53.29, lon: -6.19, tags: { amenity: 'cafe', name: 'Bean' } },
    { type: 'way', id: 6, bounds: { minlat: 53.28, minlon: -6.20, maxlat: 53.30, maxlon: -6.18 }, tags: { leisure: 'park' } },   // unnamed park → kept
    { type: 'way', id: 7, center: { lat: 53.295, lon: -6.195 }, tags: { leisure: 'playground', name: 'Kilmacud Playground' } },
    { type: 'node', id: 8, lat: 53.29, lon: -6.19, tags: { amenity: 'bank', name: 'AIB' } },             // not a category
    { type: 'relation', id: 9, tags: { amenity: 'school', name: 'No position' } }                         // no coordinates → dropped
  ] });
  assert.deepEqual(places.map(p => [p.source_id, p.category, p.name, p.brand, !!p.unnamed]), [
    ['osm:node/1', 'primary_school', 'Scoil Mhuire N.S.', undefined, false],
    ['osm:way/2', 'grocery', 'Tesco Extra', 'Tesco', false],
    ['osm:node/4', 'grocery', 'Centra', 'Centra', false],
    ['osm:node/5', 'cafe', 'Bean', undefined, false],
    ['osm:way/6', 'park', 'Unnamed park', undefined, true],
    ['osm:way/7', 'playground', 'Kilmacud Playground', undefined, false]
  ]);
  const tesco = places[1];
  assert.ok(Math.abs(tesco.lat - 53.291) < 1e-9 && Math.abs(tesco.lon + 6.191) < 1e-9, 'bounding-box centre');
  assert.deepEqual(places[4].bounds, { minlat: 53.28, minlon: -6.20, maxlat: 53.30, maxlon: -6.18 });
  assert.deepEqual(O.parseElements({}), []);
});

test('overpass: sends the query as a form POST', async () => {
  const f = fakeFetch(() => res({ elements: [] }));
  await O.createOverpass({ url: 'http://op.test/api/interpreter', fetchImpl: f }).findNearby({ lat: 53.29, lon: -6.19, radiusM: 2000 });
  assert.equal(f.calls[0].init.method, 'POST');
  assert.match(decodeURIComponent(f.calls[0].init.body), /^data=\[out:json\]/);
});

test('valhalla: parses verbose and concise matrix shapes; unroutable targets are null', () => {
  const verbose = { sources_to_targets: [[{ distance: 0.642, time: 480, to_index: 0, from_index: 0 }, { distance: null, time: null, to_index: 1, from_index: 0 }, { distance: 1.2, time: 900, to_index: 2, from_index: 0 }]] };
  assert.deepEqual(VH.parseMatrix(verbose, 3), [{ distance_m: 642, time_s: 480 }, null, { distance_m: 1200, time_s: 900 }]);
  const concise = { sources_to_targets: { distances: [[0.5, null]], durations: [[400, null]] } };
  assert.deepEqual(VH.parseMatrix(concise, 2), [{ distance_m: 500, time_s: 400 }, null]);
  assert.deepEqual(VH.parseMatrix({}, 2), [null, null]);
});

test('valhalla: pedestrian matrix request, chunked', async () => {
  const f = fakeFetch((url, init) => { const b = JSON.parse(init.body); return res({ sources_to_targets: [b.targets.map((t, i) => ({ distance: 0.1, time: 60, to_index: i }))] }); });
  const r = VH.createValhalla({ url: 'http://vh.test', fetchImpl: f, chunk: 2 });
  const out = await r.walking({ lat: 53.29, lon: -6.19 }, [1, 2, 3].map(i => ({ lat: 53.29 + i / 1000, lon: -6.19 })));
  assert.equal(out.length, 3);
  assert.equal(f.calls.length, 2);
  const body = JSON.parse(f.calls[0].init.body);
  assert.equal(body.costing, 'pedestrian');
  assert.equal(f.calls[0].url, 'http://vh.test/sources_to_targets');
});
