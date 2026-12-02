'use strict';
/* Post groups and the publishing worker: approval gate, never posting twice, one platform failing while the
   others publish, retries with backoff, needs_check after a crash mid-post, ownership. A fake renderer keeps
   these fast (the real one is covered in render.test.js); the dry-run adapter writes real packs to disk. */
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { createApp } = require('../src/app');
const { BACKOFF_MS } = require('../src/publish/worker');
const FORMATS = require('../../listing-studio/formats.js');

const fakeRenderer = () => ({
  version: () => 'fake-1', close: async () => {},
  async render({ d, formats, photos }) {
    const out = {};
    for (const f of formats) out[f] = ['cover', 'photo', 'contact'].map((kind, index) => {
      const buffer = Buffer.from(`${f}|${index}|${d.price}|${d.address}`);
      const shown = kind === 'cover' ? photos[0] : kind === 'photo' ? photos[index] : null; // like render-core: label AI images
      return { index, kind, ai_label: !!(shown && shown.ai_generated), width: FORMATS[f].w, height: FORMATS[f].h, mime: 'image/jpeg', buffer, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
    });
    return out;
  }
});

let server, base, dir, clock, ck, listingId, calls;
const HOUR = 3600e3;
const call = async (m, p, body, cookie = ck) => {
  const r = await fetch(base + p, { method: m, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
/* An adapter that records calls and can be told to fail. */
const scripted = (platform, behaviour = () => ({ external_id: `${platform}-ext` })) => ({
  platform, mode: 'test', live: false, behaviour,
  async publish(job, ctx) { calls.push(platform); return this.behaviour(job, ctx); }
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea7d6a4ab0000000049454e44ae426082', 'hex');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 7)]);
const addPhoto = (ai = false) => call('POST', `/api/listings/${listingId}/images`, { image: 'data:image/png;base64,' + PNG.toString('base64'), thumb: 'data:image/jpeg;base64,' + JPG.toString('base64'), ai_generated: ai });
async function boot(adapters = {}, extra = {}) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-'));
  clock = Date.UTC(2026, 10, 5, 9, 0);
  calls = [];
  server = createApp({ dbPath: ':memory:', signupLimit: 1000, renderer: fakeRenderer(), mediaDir: path.join(dir, 'media'), outboxDir: path.join(dir, 'outbox'),
    publishing: { autoStart: false, now: () => clock, adapters, log: () => {} }, ...extra });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  ck = (await fetch(base + '/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Aoife Brennan', email: 'a@x.ie', password: 'correct horse' }) })).headers.get('set-cookie').split(';')[0];
  listingId = (await call('POST', '/api/listings', { address: '14 Maple Avenue, Stillorgan, Co. Dublin', price: 575000, bedrooms: 4, bathrooms: 3, area_sqm: 152, ber: 'B2' })).body.listing.id;
  await addPhoto();
  // creating the listing drafted a "Just Listed" group; these tests make their own
  for (const g of (await call('GET', `/api/listings/${listingId}/post-groups`)).body.groups) await call('POST', `/api/post-groups/${g.id}/cancel`, {});
}
afterEach(async () => {
  if (server && server.listening) await new Promise(r => server.close(r));
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  server = null; dir = null;
});

const W = () => server.publishing.worker;
async function drain() { let n = 0; while (await W().tick()) n++; return n; }
async function approvedGroup(body = {}) {
  const g = (await call('POST', `/api/listings/${listingId}/post-groups`, { scheduled_at: clock + 2 * HOUR, ...body })).body.group;
  const a = await call('POST', `/api/post-groups/${g.id}/approve`, {});
  assert.equal(a.status, 200, JSON.stringify(a.body));
  return a.body.group;
}
const job = (g, p) => g.jobs.find(j => j.platform === p);
const status = async gid => Object.fromEntries((await call('GET', `/api/post-groups/${gid}`)).body.group.jobs.map(j => [j.platform, j.status]));

test('schedule listing creates one job per platform with the same time, per-platform offsets and captions', async () => {
  await boot();
  const r = await call('POST', `/api/listings/${listingId}/post-groups`, { scheduled_at: clock + 2 * HOUR, jobs: { tiktok: { offset_min: 90 }, facebook: { caption: 'Open to view this Saturday.' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const g = r.body.group;
  assert.equal(g.state, 'awaiting_approval');
  assert.deepEqual(g.jobs.map(j => j.platform).sort(), ['facebook', 'instagram', 'tiktok']);
  assert.ok(g.jobs.every(j => j.status === 'draft'));
  assert.equal(job(g, 'instagram').scheduled_at, clock + 2 * HOUR);
  assert.equal(job(g, 'tiktok').scheduled_at, clock + 2 * HOUR + 90 * 60e3);
  assert.equal(job(g, 'facebook').caption, 'Open to view this Saturday.');
  for (const p of ['instagram', 'tiktok']) assert.match(job(g, p).caption, /14 Maple Avenue/, 'default caption from the listing');
  assert.notEqual(job(g, 'instagram').caption, job(g, 'tiktok').caption, 'captions differ per platform');

  // nothing is published before approval, even when due
  clock += 5 * HOUR;
  assert.equal(await drain(), 0);
  assert.deepEqual(await status(g.id), { facebook: 'draft', instagram: 'draft', tiktok: 'draft' });

  const bad = await call('POST', `/api/listings/${listingId}/post-groups`, { jobs: { instagram: { caption: '#a '.repeat(31) } } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /instagram/);
  assert.equal((await call('POST', `/api/listings/${listingId}/post-groups`, { platforms: ['myspace'] })).status, 400);
  assert.equal((await call('POST', `/api/listings/${listingId}/post-groups`, { jobs: { tiktok: { offset_min: 99999 } } })).status, 400);
});

test('approval needs a future time, renders every platform and schedules the jobs; edits send it back for approval', async () => {
  await boot();
  const g0 = (await call('POST', `/api/listings/${listingId}/post-groups`, {})).body.group;
  assert.match((await call('POST', `/api/post-groups/${g0.id}/approve`, {})).body.error, /date and time/);
  await call('PATCH', `/api/post-groups/${g0.id}`, { scheduled_at: clock - 60e3 });
  assert.equal((await call('POST', `/api/post-groups/${g0.id}/approve`, {})).status, 400, 'past time');

  const pv = (await call('POST', `/api/post-groups/${g0.id}/preview`, {})).body.group;
  for (const j of pv.jobs) {
    assert.equal(j.media.slides[0].width, FORMATS[j.platform].w);
    assert.equal(j.media.slides[0].height, FORMATS[j.platform].h);
    assert.match(j.media.slides[0].url, /^\/media\/[a-f0-9]{40}\/01\.jpg$/);
  }

  const g = await approvedGroup();
  assert.equal(g.state, 'approved');
  assert.ok(g.jobs.every(j => j.status === 'scheduled' && j.media));
  const e = await call('PATCH', `/api/post-groups/${g.id}`, { jobs: { instagram: { caption: 'New words.' } } });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.group.state, 'awaiting_approval');
  assert.ok(e.body.group.jobs.every(j => j.status === 'draft'));
  clock += 3 * HOUR;
  assert.equal(await drain(), 0, 'an edited group does not publish until approved again');
  const log = (await call('GET', `/api/post-groups/${g.id}/audit`)).body.audit.map(a => a.action);
  assert.deepEqual(log, ['created', 'approved', 'edited_after_approval']);
});

test('worker publishes each platform at its own time with the dry-run adapter and never posts twice', async () => {
  await boot();
  const g = await approvedGroup({ jobs: { tiktok: { offset_min: 60 } } });
  clock += 2 * HOUR;
  assert.equal(await drain(), 2, 'instagram and facebook are due; tiktok is an hour later');
  assert.deepEqual(await status(g.id), { facebook: 'published', instagram: 'published', tiktok: 'scheduled' });
  clock += HOUR;
  assert.equal(await drain(), 1);

  const after = (await call('GET', `/api/post-groups/${g.id}`)).body.group;
  for (const j of after.jobs) {
    assert.equal(j.status, 'published');
    assert.equal(j.external_id, `dryrun-${j.platform}-${j.id}`);
    const pack = path.join(server.publishing.outboxDir, j.platform, `job-${j.id}`);
    assert.deepEqual(fs.readdirSync(pack).sort(), ['01.jpg', '02.jpg', '03.jpg', 'caption.txt', 'job.json']);
    assert.equal(fs.readFileSync(path.join(pack, 'caption.txt'), 'utf8'), j.caption);
  }

  // force a published job back into the queue: the external id stops a second post
  const ig = job(after, 'instagram');
  server.publishing.store.updateJob(ig.id, { status: 'scheduled' });
  const spy = server.publishing.adapters.instagram, orig = spy.publish; let n = 0;
  spy.publish = async (...a) => { n++; return orig.apply(spy, a); };
  await drain();
  assert.equal(n, 0, 'the adapter is not called again');
  assert.equal((await status(g.id)).instagram, 'published');
  // and the dry-run adapter itself is idempotent if called again for the same job
  const again = await orig.call(spy, server.publishing.store.jobById(ig.id), { media: ig.media, caption: ig.caption, now: () => clock });
  assert.equal(again.external_id, ig.external_id);
  assert.equal(after.jobs.filter(j => j.status === 'published').length, 3);
});

test('a failure on one platform does not block the others; transient errors retry with backoff, then fail', async () => {
  const tiktok = scripted('tiktok', () => { throw new Error('503 from TikTok'); });
  await boot({ instagram: scripted('instagram'), facebook: scripted('facebook'), tiktok });
  const g = await approvedGroup();
  clock += 2 * HOUR;
  await drain();
  let s = await status(g.id);
  assert.equal(s.instagram, 'published');
  assert.equal(s.facebook, 'published');
  assert.equal(s.tiktok, 'scheduled', 'waiting to retry');
  let tj = server.publishing.store.jobById(job(g, 'tiktok').id);
  assert.equal(tj.attempts, 1);
  assert.equal(tj.next_attempt_at, clock + BACKOFF_MS[0]);

  assert.equal(await drain(), 0, 'not before the backoff');
  for (const wait of BACKOFF_MS) { clock += wait; await drain(); }
  tj = server.publishing.store.jobById(tj.id);
  assert.equal(tj.status, 'failed');
  assert.equal(tj.attempts, BACKOFF_MS.length + 1);
  assert.match(tj.error, /503/);
  assert.deepEqual(calls.filter(c => c === 'tiktok').length, BACKOFF_MS.length + 1);
  assert.deepEqual(calls.filter(c => c !== 'tiktok').sort(), ['facebook', 'instagram'], 'the others posted exactly once');

  // a manual retry after the platform recovers
  tiktok.behaviour = () => ({ external_id: 'tt-1' });
  assert.equal((await call('POST', `/api/post-jobs/${tj.id}/retry`, {})).status, 200);
  await drain();
  assert.equal((await status(g.id)).tiktok, 'published');
});

test('a permanent error fails at once; a recovered transient error publishes', async () => {
  let n = 0;
  await boot({
    instagram: scripted('instagram', () => { throw Object.assign(new Error('Invalid image'), { permanent: true }); }),
    facebook: scripted('facebook', () => { if (++n < 3) throw new Error('timeout'); return { external_id: 'fb-1' }; }),
    tiktok: scripted('tiktok')
  });
  const g = await approvedGroup();
  clock += 2 * HOUR;
  await drain();
  clock += BACKOFF_MS[0]; await drain();
  clock += BACKOFF_MS[1]; await drain();
  assert.deepEqual(await status(g.id), { facebook: 'published', instagram: 'failed', tiktok: 'published' });
  assert.equal(calls.filter(c => c === 'instagram').length, 1);
});

test('a crash during the posting step becomes needs_check, never a blind retry', async () => {
  // the adapter marks the irreversible step, then the process "dies" (simulated by leaving the job in publishing)
  await boot({ instagram: scripted('instagram', (job, ctx) => { ctx.saveState({ container_id: 'c1', irreversible: true }); throw new Error('socket hang up'); }), facebook: scripted('facebook'), tiktok: scripted('tiktok') });
  const g = await approvedGroup();
  clock += 2 * HOUR;
  await drain();
  const ig = server.publishing.store.jobById(job(g, 'instagram').id);
  assert.equal(ig.status, 'needs_check', 'error after the posting call');
  assert.equal(ig.external_state.container_id, 'c1', 'progress is kept');
  assert.equal(calls.filter(c => c === 'instagram').length, 1);
  clock += 10 * HOUR;
  await drain();
  assert.equal(calls.filter(c => c === 'instagram').length, 1, 'not retried automatically');

  assert.equal((await call('POST', `/api/post-jobs/${ig.id}/retry`, {})).status, 409, 'needs the agent to confirm it is not posted');
  const m = await call('POST', `/api/post-jobs/${ig.id}/mark-published`, {});
  assert.equal(m.body.job.status, 'published');

  // restart recovery: publishing + irreversible → needs_check; publishing before that step → back to scheduled
  const fb = server.publishing.store.jobById(job(g, 'facebook').id);
  server.publishing.store.updateJob(fb.id, { status: 'publishing', external_id: null, external_state: { irreversible: true } });
  const tt = server.publishing.store.jobById(job(g, 'tiktok').id);
  server.publishing.store.updateJob(tt.id, { status: 'publishing', external_id: null, external_state: {} });
  assert.equal(W().recover(), 2);
  assert.equal(server.publishing.store.jobById(fb.id).status, 'needs_check');
  assert.equal(server.publishing.store.jobById(tt.id).status, 'scheduled');
  const r = await call('POST', `/api/post-jobs/${fb.id}/retry`, { confirm_not_posted: true });
  assert.equal(r.body.job.status, 'scheduled');
});

test('cancel stops pending jobs; groups and jobs are private to their owner', async () => {
  await boot();
  const g = await approvedGroup();
  const other = (await fetch(base + '/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Conor', email: 'c@x.ie', password: 'correct horse' }) })).headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', `/api/post-groups/${g.id}`, null, other)).status, 404);
  assert.equal((await call('POST', `/api/post-groups/${g.id}/approve`, {}, other)).status, 404);
  assert.equal((await call('POST', `/api/post-groups/${g.id}/cancel`, {}, other)).status, 404);
  assert.equal((await call('POST', `/api/post-jobs/${g.jobs[0].id}/retry`, {}, other)).status, 404);
  assert.equal((await call('POST', `/api/listings/${listingId}/post-groups`, {}, other)).status, 404);
  assert.equal((await call('GET', `/api/post-groups?from=${clock}&to=${clock + 86400e3}`, null, other)).body.groups.length, 0);
  const cal = (await call('GET', `/api/post-groups?from=${clock}&to=${clock + 86400e3}`)).body.groups;
  assert.equal(cal.length, 1, 'shown in the calendar');
  assert.equal(cal[0].property_id, 'P-0001');
  assert.equal(cal[0].address, '14 Maple Avenue, Stillorgan, Co. Dublin');

  const c = (await call('POST', `/api/post-groups/${g.id}/cancel`, {})).body.group;
  assert.equal(c.state, 'cancelled');
  clock += 3 * HOUR;
  assert.equal(await drain(), 0);
  assert.ok((await call('GET', `/api/post-groups/${g.id}`)).body.group.jobs.every(j => j.status === 'cancelled'));
  assert.equal((await call('POST', `/api/listings/${listingId}/post-groups`, {}, null)).status, 401);
});

/* ---------- guardrails ---------- */
const { captionFactProblems, AI_NOTE } = require('../src/publish/guardrails');
const draft = async (body = {}) => (await call('POST', `/api/listings/${listingId}/post-groups`, { scheduled_at: clock + 2 * HOUR, ...body })).body.group;

test('caption facts must match the listing row', () => {
  const l = { price: 575000, bedrooms: 4, bathrooms: 3, area_sqm: 152, ber: 'B2' };
  assert.deepEqual(captionFactProblems('instagram', 'Just Listed · €575,000 · 4 bed · 3 bath · 152 m² · BER B2. Viewings Sat 2pm, call 087 555 0142.', l), []);
  assert.deepEqual(captionFactProblems('instagram', '€575k, 4 bedrooms, 3 bathrooms, 152 sqm, BER rating: B2', l), []);
  const bad = captionFactProblems('facebook', '€550,000 · 5 bed · 2 baths · 160m2 · BER A1', l);
  assert.equal(bad.length, 5);
  assert.match(bad[0], /€550,000.*listing price is €575,000/);
  assert.match(bad.join(' '), /5 bed.*4 bedrooms/);
  assert.match(bad.join(' '), /BER A1.*B2/);
  assert.equal(captionFactProblems('tiktok', '€1.2m', { ...l, price: 1200000 }).length, 0);
});

test('BER is required: approval is blocked without it, and the block is audited', async () => {
  await boot();
  await call('PATCH', `/api/listings/${listingId}`, { ber: '' });
  const g = await draft();
  const r = await call('POST', `/api/post-groups/${g.id}/approve`, {});
  assert.equal(r.status, 422);
  assert.match(r.body.error, /BER rating is missing/);
  assert.equal((await call('GET', `/api/post-groups/${g.id}`)).body.group.state, 'awaiting_approval');
  assert.ok((await call('GET', `/api/post-groups/${g.id}/audit`)).body.audit.some(a => a.action === 'approval_blocked'));
  await call('PATCH', `/api/listings/${listingId}`, { ber: 'B2' });
  assert.equal((await call('POST', `/api/post-groups/${g.id}/approve`, {})).status, 200);
});

test('a caption that contradicts the listing blocks approval', async () => {
  await boot();
  const g = await draft({ jobs: { facebook: { caption: 'Stunning 5 bed home, €550,000. BER B2.' } } });
  const r = await call('POST', `/api/post-groups/${g.id}/approve`, {});
  assert.equal(r.status, 422);
  assert.equal(r.body.reasons.length, 2);
  assert.match(r.body.reasons.join(' '), /Facebook caption says €550,000/);
});

test('AI images: visible label on the slide, a note in every caption, enforced before publishing', async () => {
  await boot();
  await addPhoto(true); // second photo is AI-generated
  const g = await draft({ jobs: { instagram: { caption: 'Just Listed: 14 Maple Avenue' } } });
  for (const p of ['facebook', 'tiktok']) assert.ok(job(g, p).caption.endsWith(AI_NOTE), 'default captions carry the note');
  const r = await call('POST', `/api/post-groups/${g.id}/approve`, {});
  assert.equal(r.status, 422);
  assert.match(r.body.error, /Instagram caption must say "Includes AI-generated imagery\."/);
  await call('PATCH', `/api/post-groups/${g.id}`, { jobs: { instagram: { caption: `Just Listed: 14 Maple Avenue\n${AI_NOTE}` } } });
  const ok = await call('POST', `/api/post-groups/${g.id}/approve`, {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const set = server.media && (await server.media.prepare(1, listingId, 'instagram', {}));
  assert.deepEqual(set.slides.map(s => s.ai_label), [false, true, false], 'the AI photo slide is labelled');
});

test('the approval is revoked when the listing changes; default captions follow the new facts', async () => {
  await boot();
  const g = await approvedGroup();
  await call('PATCH', `/api/listings/${listingId}`, { price: 560000 });
  const after = (await call('GET', `/api/post-groups/${g.id}`)).body.group;
  assert.equal(after.state, 'awaiting_approval');
  assert.ok(after.jobs.every(j => j.status === 'blocked' && /changed after approval/.test(j.error)));
  clock += 3 * HOUR;
  assert.equal(await drain(), 0);
  clock -= 3 * HOUR;
  const again = await call('POST', `/api/post-groups/${g.id}/approve`, {});
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.ok(again.body.group.jobs.every(j => j.caption.includes('€560,000')), 'auto captions rewritten');
  clock += 3 * HOUR;
  assert.equal(await drain(), 3);
  const log = (await call('GET', `/api/post-groups/${g.id}/audit`)).body.audit.map(a => a.action);
  assert.ok(log.includes('approval_revoked'));
});

test('the worker re-checks before each post: a change that skipped revalidation still blocks', async () => {
  await boot();
  const g = await approvedGroup();
  server.publishing.store.updateGroup(g.id, { snapshot_hash: 'stale' }); // as if the listing changed behind our back
  clock += 3 * HOUR;
  await drain();
  const s = await status(g.id);
  assert.deepEqual(s, { facebook: 'blocked', instagram: 'blocked', tiktok: 'blocked' });
  assert.deepEqual(calls, []);
  const audit = (await call('GET', `/api/post-groups/${g.id}/audit`)).body.audit;
  assert.ok(audit.some(a => a.action === 'blocked' && /changed after approval/.test(a.details.reasons.join(' '))));
});

test('live adapters are blocked until the official SEAI BER motif is installed', async () => {
  const live = p => ({ ...scripted(p), live: true, mode: 'live' });
  await boot({ instagram: live('instagram'), facebook: live('facebook'), tiktok: scripted('tiktok') });
  const g = await approvedGroup();
  clock += 3 * HOUR;
  await drain();
  assert.deepEqual(await status(g.id), { facebook: 'blocked', instagram: 'blocked', tiktok: 'published' });
  assert.match(server.publishing.store.jobById(job(g, 'instagram').id).error, /official SEAI BER motif/);
  assert.deepEqual(calls, ['tiktok'], 'the dry-run platform is unaffected');
  await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true });

  await boot({ instagram: live('instagram'), facebook: live('facebook'), tiktok: scripted('tiktok') }, { berAssetsOfficial: true });
  const g2 = await approvedGroup();
  clock += 3 * HOUR;
  await drain();
  assert.deepEqual(await status(g2.id), { facebook: 'published', instagram: 'published', tiktok: 'published' });
});

test('listing status events create a draft post group awaiting approval', async () => {
  await boot();
  let groups = (await call('GET', `/api/listings/${listingId}/post-groups`)).body.groups;
  assert.equal(groups.length, 1, 'the new listing drafted a Just Listed group (cancelled by boot)');
  assert.equal(groups[0].listing_status, 'Just Listed');
  assert.equal(groups[0].trigger, 'status_change');

  assert.equal((await call('PATCH', `/api/listings/${listingId}`, { status: 'Bargain' })).status, 400);
  await call('PATCH', `/api/listings/${listingId}`, { status: 'Price Reduced', price: 550000 });
  groups = (await call('GET', `/api/listings/${listingId}/post-groups`)).body.groups;
  const pr = groups.find(g => g.listing_status === 'Price Reduced');
  assert.equal(pr.state, 'awaiting_approval');
  assert.equal(pr.scheduled_at, null, 'the agent picks the time');
  assert.ok(pr.jobs.every(j => j.status === 'draft' && j.caption.startsWith('Price Reduced: 14 Maple Avenue') && j.caption.includes('€550,000')));
  assert.equal((await call('POST', `/api/post-groups/${pr.id}/approve`, {})).status, 400, 'needs a time first');

  await call('PATCH', `/api/listings/${listingId}`, { status: 'Sale Agreed' });
  groups = (await call('GET', `/api/listings/${listingId}/post-groups`)).body.groups;
  assert.equal(groups.find(g => g.id === pr.id).state, 'cancelled', 'an unapproved older draft is superseded');
  const sa = groups.find(g => g.listing_status === 'Sale Agreed');
  assert.equal(sa.state, 'awaiting_approval');
  await call('PATCH', `/api/post-groups/${sa.id}`, { scheduled_at: clock + HOUR });
  assert.equal((await call('POST', `/api/post-groups/${sa.id}/approve`, {})).status, 200);
  await call('PATCH', `/api/listings/${listingId}`, { status: 'Sold' });
  groups = (await call('GET', `/api/listings/${listingId}/post-groups`)).body.groups;
  const old = groups.find(g => g.id === sa.id);
  assert.equal(old.state, 'awaiting_approval', 'an approved post saying "Sale Agreed" no longer matches the listing: approval revoked, not deleted');
  assert.ok(old.jobs.every(j => j.status === 'blocked'));
  assert.ok(groups.some(g => g.listing_status === 'Sold' && g.state === 'awaiting_approval'));
  assert.equal((await call('GET', `/api/listings/${listingId}`)).body.listing.status, 'Sold');
});
