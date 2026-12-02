'use strict';
/* Pipeline and background-job behaviour, with fake providers and a controllable clock. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createApp } = require('../src/app');
const { buildProfile, NotFoundError } = require('../src/neighbourhood/index');
const { haversine } = require('../src/neighbourhood/geo');

const HOME = { lat: 53.29, lon: -6.19 };
const north = m => HOME.lat + m / 111195;
const P = (category, name, m, extra = {}) => ({ category, name, lat: north(m), lon: HOME.lon, source: 'openstreetmap', source_id: `osm:node/${name.replace(/\W/g, '')}${m}`, tags: {}, ...extra });

function fakes(o = {}) {
  const calls = { geocode: 0, places: 0, walking: 0 };
  const f = {
    calls,
    geocoder: { name: 'fake-geo', geocode: async a => { calls.geocode++; return o.geocode ? o.geocode(a, calls.geocode) : { ...HOME, confidence: 'high', matched: a, source: 'fake', query: 'address', eircode: null }; } },
    places: { name: 'fake-places', findNearby: async () => { calls.places++; return o.places ? o.places() : [P('primary_school', 'Scoil Mhuire N.S.', 640), P('grocery', 'Tesco', 410, { brand: 'Tesco' })]; } },
    router: o.router === null ? null : { name: 'fake-walk', walking: async (origin, targets) => { calls.walking++; if (o.router) return o.router(origin, targets); return targets.map(t => ({ distance_m: Math.round(haversine(origin.lat, origin.lon, t.lat, t.lon) * 1.3), time_s: 60 })); } }
  };
  return f;
}

test('pipeline: walking distances, nearest 5, dedupe, empty categories, radius filter', async () => {
  const groceries = [100, 200, 300, 400, 500, 600, 700].map((m, i) => P('grocery', 'Shop ' + i, m));
  const f = fakes({
    places: () => [...groceries, P('grocery', 'Shop 0', 120), P('grocery', 'Far Away', 2600), P('primary_school', 'Scoil Bhríde', 900), P('primary_school', 'Gaelscoil Laighean', 800)],
    // Scoil Bhríde is further by straight line but nearer on foot
    router: (o, ts) => ts.map(t => { const m = haversine(o.lat, o.lon, t.lat, t.lon); return { distance_m: Math.abs(m - 900) < 1 ? 950 : Math.round(m * 1.4), time_s: 600 }; })
  });
  const { data, summary } = await buildProfile({ address: '14 Maple Avenue', ...f, now: () => 1 });
  const g = data.categories.grocery;
  assert.equal(g.places.length, 5);
  assert.deepEqual(g.places.map(p => p.name), ['Shop 0', 'Shop 1', 'Shop 2', 'Shop 3', 'Shop 4'], 'duplicate Shop 0 merged, Far Away excluded');
  assert.ok(g.places.every(p => p.distance_type === 'walking' && p.walking_time_s === 600));
  assert.deepEqual(data.categories.primary_school.places.map(p => p.name), ['Scoil Bhríde', 'Gaelscoil Laighean'], 'ranked by walking distance');
  assert.equal(data.categories.secondary_school.status, 'empty');
  assert.equal(data.distance_type, 'walking');
  assert.deepEqual(data.warnings, []);
  assert.match(summary, /No secondary schools were found within 2 km/);
  assert.equal(data.sources[0].attribution, '© OpenStreetMap contributors');
});

test('pipeline: parks measured to the nearest edge; unnamed playgrounds summarised as a count; empty groups listed', async () => {
  const park = { category: 'park', name: 'Park', unnamed: true, lat: north(1500), lon: HOME.lon, source: 'openstreetmap', source_id: 'osm:way/50', tags: {},
    bounds: { minlat: north(400), minlon: HOME.lon - 0.01, maxlat: north(2600), maxlon: HOME.lon + 0.01 } };
  const f = fakes({ router: null, places: () => [park,
    P('playground', 'Playground', 300, { unnamed: true }), P('playground', 'Playground', 900, { unnamed: true }), P('playground', 'Playground', 1400, { unnamed: true }),
    P('cafe', 'Bean There', 250), P('grocery', 'Tesco', 410)] });
  const { data, summary } = await buildProfile({ address: 'x', ...f });
  const p = data.categories.park.places[0];
  assert.equal(p.measured_to, 'edge');
  assert.ok(Math.abs(p.distance_m - 400) <= 2, `edge is 400 m away, got ${p.distance_m}`);
  assert.equal(data.categories.playground.count_within_radius, 3);
  assert.match(summary, /Playgrounds: 3 within 2 km, the nearest 300 m\./);
  assert.match(summary, /Coffee shops: Bean There \(250 m\)/);
  assert.match(summary, /None found within 2 km: colleges and universities, restaurants, gyms, community centres\./);
});

test('pipeline: walking service failure falls back to straight-line distances', async () => {
  const f = fakes({ router: () => { throw new Error('down'); } });
  const { data, summary } = await buildProfile({ address: 'x', ...f });
  assert.equal(data.distance_type, 'straight_line');
  assert.ok(data.warnings.includes('walking_distance_unavailable'));
  assert.equal(data.categories.grocery.places[0].distance_m, 410);
  assert.match(summary, /straight-line/);
});

test('pipeline: low-confidence location is flagged; no match is a permanent not-found', async () => {
  const low = fakes({ geocode: () => ({ ...HOME, confidence: 'low', matched: 'Stillorgan, County Dublin, Ireland', source: 'fake', query: 'address' }) });
  const { data, summary } = await buildProfile({ address: 'x', ...low });
  assert.ok(data.warnings.includes('low_confidence_geocode'));
  assert.match(summary, /^Location is approximate/);
  const none = fakes({ geocode: () => null });
  await assert.rejects(buildProfile({ address: 'x', ...none }), e => e instanceof NotFoundError && e.permanent);
});

test('pipeline: rural address with nothing nearby', async () => {
  const { data, summary } = await buildProfile({ address: 'x', ...fakes({ places: () => [] }) });
  assert.ok(Object.values(data.categories).every(c => c.status === 'empty'));
  assert.match(summary, /No primary schools/);
  assert.match(summary, /No grocery stores/);
  assert.doesNotMatch(summary, /Distances are/, 'no distance note when nothing was found');
});

/* ---------- jobs through the API ---------- */
let T = 1_800_000_000_000;
const clock = () => T;
async function startApp(f, extra = {}) {
  const server = createApp({ dbPath: extra.dbPath || ':memory:', signupLimit: 1000,
    neighbourhood: f ? { geocoder: f.geocoder, places: f.places, router: f.router, now: clock, autoStart: false, debounceMs: 10_000, log: () => {} } : undefined });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, cookie, body) => fetch(base + p, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const signup = async email => (await call('POST', '/api/signup', null, { name: 'Agent ' + email, email, password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  return { server, call, signup, nb: server.neighbourhood, close: () => new Promise(r => server.close(r)) };
}
const nbOf = async (a, ck, id) => (await a.call('GET', `/api/listings/${id}/neighbourhood`, ck)).json();

test('new listing with an address: queued, waits 10 s, then saved; listing JSON gets the summary', async () => {
  const f = fakes(), a = await startApp(f), ck = await a.signup('a@x.ie');
  const r = await a.call('POST', '/api/listings', ck, { address: '14 Maple Avenue, Stillorgan, A94 X2Y7' });
  assert.equal(r.status, 201);
  const id = (await r.json()).listing.id;
  assert.equal((await nbOf(a, ck, id)).job.status, 'pending');
  assert.equal(await a.nb.tick(), false, 'nothing runs during the pause');
  T += 10_001;
  assert.equal(await a.nb.tick(), true);
  const n = await nbOf(a, ck, id);
  assert.equal(n.job.status, 'done');
  assert.equal(n.data.categories.grocery.places[0].name, 'Tesco');
  assert.equal(n.generated_at, T);
  const l = (await (await a.call('GET', `/api/listings/${id}`, ck)).json()).listing;
  assert.match(l.neighbourhood_summary, /Grocery stores: Tesco/);
  const list = (await (await a.call('GET', '/api/listings', ck)).json()).listings;
  assert.equal(list[0].neighbourhood_data, undefined, 'bulk list stays small');
  await a.close();
});

test('blank listing gets no job until an address is typed; typing again restarts the pause', async () => {
  const f = fakes(), a = await startApp(f), ck = await a.signup('b@x.ie');
  const id = (await (await a.call('POST', '/api/listings', ck, {})).json()).listing.id;
  assert.equal((await nbOf(a, ck, id)).job, null);
  await a.call('PATCH', `/api/listings/${id}`, ck, { address: '3 Orchard Lane' });
  const first = (await nbOf(a, ck, id)).job.next_attempt_at;
  T += 5_000;
  await a.call('PATCH', `/api/listings/${id}`, ck, { address: '3 Orchard Lane, Celbridge' });
  assert.equal((await nbOf(a, ck, id)).job.next_attempt_at, first + 5_000);
  await a.call('PATCH', `/api/listings/${id}`, ck, { price: 450000 });
  assert.equal((await nbOf(a, ck, id)).job.next_attempt_at, first + 5_000, 'other fields do not re-trigger');
  T += 10_001; await a.nb.tick();
  assert.equal(f.calls.geocode, 1);
  await a.close();
});

test('idempotent: an unchanged address is skipped; Regenerate forces a fresh run', async () => {
  const f = fakes(), a = await startApp(f), ck = await a.signup('c@x.ie');
  const id = (await (await a.call('POST', '/api/listings', ck, { address: '14 Maple Avenue' })).json()).listing.id;
  T += 10_001; await a.nb.tick();
  const firstAt = (await nbOf(a, ck, id)).generated_at;
  const userId = 1; // single-user app instance
  a.nb.enqueue(id, userId, { delayMs: 0 }); await a.nb.tick();
  assert.equal(f.calls.geocode, 1, 'same address: no provider calls');
  assert.equal((await nbOf(a, ck, id)).job.status, 'done');
  T += 1000;
  const r = await a.call('POST', `/api/listings/${id}/neighbourhood`, ck, {});
  assert.equal(r.status, 202);
  await a.nb.tick();
  assert.equal(f.calls.geocode, 2);
  assert.ok((await nbOf(a, ck, id)).generated_at > firstAt);
  await a.close();
});

test('changing the address clears the old profile and queues a new one', async () => {
  const f = fakes(), a = await startApp(f), ck = await a.signup('d@x.ie');
  const id = (await (await a.call('POST', '/api/listings', ck, { address: '14 Maple Avenue' })).json()).listing.id;
  T += 10_001; await a.nb.tick();
  const r = await a.call('PATCH', `/api/listings/${id}`, ck, { address: '22 Seaview Terrace, Howth' });
  assert.equal((await r.json()).listing.neighbourhood_summary, null);
  const n = await nbOf(a, ck, id);
  assert.equal(n.data, null);
  assert.equal(n.job.status, 'pending');
  await a.close();
});

test('failures never block creation; transient errors retry 1, 5, 30 min, then stop', async () => {
  const f = fakes({ geocode: () => { throw Object.assign(new Error('Nominatim: HTTP 503'), { transient: true }); } });
  const a = await startApp(f), ck = await a.signup('e@x.ie');
  const r = await a.call('POST', '/api/listings', ck, { address: '14 Maple Avenue' });
  assert.equal(r.status, 201);
  const id = (await r.json()).listing.id;
  T += 10_001; await a.nb.tick();
  let j = (await nbOf(a, ck, id)).job;
  assert.deepEqual([j.status, j.attempts, j.next_attempt_at - T, j.last_error], ['pending', 1, 60_000, 'Nominatim: HTTP 503']);
  for (const wait of [60_000, 300_000, 1_800_000]) { T += wait; await a.nb.tick(); }
  j = (await nbOf(a, ck, id)).job;
  assert.equal(j.status, 'failed');
  assert.equal(f.calls.geocode, 4);
  T += 10 * 3_600_000; assert.equal(await a.nb.tick(), false, 'no more automatic retries');
  await a.close();
});

test('address not found: no retries, clear message', async () => {
  const f = fakes({ geocode: () => null }), a = await startApp(f), ck = await a.signup('f@x.ie');
  const id = (await (await a.call('POST', '/api/listings', ck, { address: 'Somewhere vague' })).json()).listing.id;
  T += 10_001; await a.nb.tick();
  const j = (await nbOf(a, ck, id)).job;
  assert.equal(j.status, 'not_found');
  assert.match(j.last_error, /couldn't find this address/);
  await a.close();
});

test('address changed while a job is running: results are discarded and the newer job runs', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const f = fakes({ geocode: async (addr, n) => { if (n === 1) await gate; return { ...HOME, confidence: 'high', matched: addr, source: 'fake', query: 'address' }; } });
  const a = await startApp(f), ck = await a.signup('g@x.ie');
  const id = (await (await a.call('POST', '/api/listings', ck, { address: 'Old address' })).json()).listing.id;
  T += 10_001;
  const running = a.nb.tick();
  await a.call('PATCH', `/api/listings/${id}`, ck, { address: 'New address' });
  release(); await running;
  let n = await nbOf(a, ck, id);
  assert.equal(n.data, null, 'old result not saved');
  assert.equal(n.job.status, 'pending');
  T += 10_001; await a.nb.tick();
  n = await nbOf(a, ck, id);
  assert.equal(n.data.location.matched, 'New address');
  await a.close();
});

test('restart: half-finished jobs resume and existing listings without a profile are backfilled', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-')), dbPath = path.join(dir, 't.db');
  const before = await startApp(null, { dbPath }), ck = await before.signup('h@x.ie');
  for (const addr of ['14 Maple Avenue', '', 'Apt 7, The Quays']) await before.call('POST', '/api/listings', ck, { address: addr });
  await before.close();

  const f = fakes({ geocode: () => new Promise(() => {}) }); // hangs, like a crash mid-run
  const a = await startApp(f, { dbPath }), ck2 = (await a.call('POST', '/api/login', null, { email: 'h@x.ie', password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  assert.equal(a.nb.recoverAndBackfill(), 2, 'the two listings with an address');
  T += 6_000;
  a.nb.tick(); // claims listing 1 and hangs
  await new Promise(r => setTimeout(r, 20));
  assert.equal((await nbOf(a, ck2, 1)).job.status, 'running');
  assert.equal(a.nb.recoverAndBackfill(), 0, 'already queued listings are not queued twice');
  assert.equal((await nbOf(a, ck2, 1)).job.status, 'pending', 'running job reset as after a restart');
  await a.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('startup upgrade: older-version profiles, and OpenStreetMap-school profiles once official lists exist, are rebuilt', async () => {
  const { openDb } = require('../src/db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbv-')), dbPath = path.join(dir, 't.db');
  const f = fakes(), a = await startApp(f, { dbPath }), ck = await a.signup('v@x.ie');
  for (const addr of ['14 Maple Avenue', 'Apt 7, The Quays']) await a.call('POST', '/api/listings', ck, { address: addr });
  T += 10_001; await a.nb.tick(); await a.nb.tick();
  assert.equal(a.nb.recoverAndBackfill(), 0, 'both up to date');
  await a.close();

  const d = openDb(dbPath);
  d.nbSaveProfile(1, 1, { version: 1, categories: {} }, 'old', 1);                 // built by Phase 1
  assert.deepEqual(d.nbListingsNeedingProfile(require('../src/neighbourhood/index').VERSION).map(l => l.id), [1]);
  d.replaceSchools('primary_school', [{ roll_number: '1A', name: 'Scoil', lat: 53.29, lon: -6.19 }], 'p.csv', 5);
  d.close();

  const b = await startApp(fakes(), { dbPath });
  assert.equal(b.nb.recoverAndBackfill(), 2, 'old version + both now built with OpenStreetMap schools');
  T += 6_000; await b.nb.tick();
  const ck2 = (await b.call('POST', '/api/login', null, { email: 'v@x.ie', password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
  assert.equal((await nbOf(b, ck2, 1)).data.schools_source, 'mixed', 'only the primary list was imported here');
  T += 1000; await b.nb.tick();
  assert.equal(b.nb.recoverAndBackfill(), 0, 'up to date with the current import');
  await b.close();
  const d2 = openDb(dbPath);
  d2.replaceSchools('primary_school', [{ roll_number: '1A', name: 'Scoil', lat: 53.29, lon: -6.19 }], 'p-2026.csv', 6); // newer list
  d2.close();
  const c = await startApp(fakes(), { dbPath });
  assert.equal(c.nb.recoverAndBackfill(), 2, 're-importing a list rebuilds profiles made from the older one');
  await c.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('only the owner can see or regenerate; turned off returns 503', async () => {
  const f = fakes(), a = await startApp(f), mine = await a.signup('i@x.ie'), theirs = await a.signup('j@x.ie');
  const id = (await (await a.call('POST', '/api/listings', mine, { address: '14 Maple Avenue' })).json()).listing.id;
  assert.equal((await a.call('GET', `/api/listings/${id}/neighbourhood`, theirs)).status, 404);
  assert.equal((await a.call('POST', `/api/listings/${id}/neighbourhood`, theirs, {})).status, 404);
  assert.equal((await a.call('GET', `/api/listings/${id}/neighbourhood`)).status, 401);
  const blank = (await (await a.call('POST', '/api/listings', mine, {})).json()).listing.id;
  assert.equal((await a.call('POST', `/api/listings/${blank}/neighbourhood`, mine, {})).status, 400);
  await a.call('DELETE', `/api/listings/${id}`, mine);
  assert.equal(a.nb.status(id), null, 'job removed with the listing');
  await a.close();

  const off = await startApp(null), ck = await off.signup('k@x.ie');
  const lid = (await (await off.call('POST', '/api/listings', ck, { address: 'x' })).json()).listing.id;
  assert.equal((await nbOf(off, ck, lid)).enabled, false);
  assert.equal((await off.call('POST', `/api/listings/${lid}/neighbourhood`, ck, {})).status, 503);
  await off.close();
});
