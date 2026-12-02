'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');
const D = require('../src/digest');

const HOUR = 3600e3, DAY = 24 * HOUR;
let server, base, aoife, calls = [], aiImpl;
const fakeAI = async (facts, tasks) => { calls.push({ facts, tasks }); return aiImpl(facts, tasks); };
const req = (method, path, cookie, body) => fetch(base + path, {
  method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const t0 = (() => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); })();
const bounds = [t0, t0 + DAY, t0 + 2 * DAY];
const digest = (extra = {}) => req('POST', '/api/digest', aoife, { tz: 'UTC', bounds, ...extra });

before(async () => {
  aiImpl = async () => ({ headline: 'Busy day, Aoife', summary: 'Two posts and new enquiries.', priorities: [
    { title: 'Reply to Niamh', detail: 'She asked about Saturday.', listing_id: 1 },
    { title: 'Made-up item', detail: 'Points at a listing that is not yours.', listing_id: 999 }] });
  server = createApp({ dbPath: ':memory:', signupLimit: 1000, digestAI: fakeAI, digestLimit: 3 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await req('POST', '/api/signup', null, { name: 'Aoife Brennan', email: 'aoife@example.com', password: 'correct horse' });
  aoife = r.headers.get('set-cookie').split(';')[0];
  const mk = async b => (await (await req('POST', '/api/listings', aoife, b)).json()).listing;
  const l1 = await mk({ address: '14 Maple Avenue', price: 575000, ber: 'B2', seller_phone: '087 555 0101' });
  await mk({ address: '3 Orchard Lane' }); // no photos, price, BER or seller contact
  const now = Date.now();
  const post = b => req('POST', '/api/posts', aoife, b);
  await post({ listing_id: l1.id, scheduled_at: Math.max(t0 + 1000, now + 60e3) > t0 + DAY - 1 ? t0 + DAY - 60e3 : Math.max(t0 + 1000, now + 60e3), handle: '@hh' }); // later today
  await post({ listing_id: l1.id, scheduled_at: t0 + DAY + 10 * HOUR });                // tomorrow 10:00
  await post({ listing_id: l1.id, scheduled_at: now - 2 * DAY });                       // overdue
  await post({ listing_id: l1.id, scheduled_at: now - 3 * DAY, status: 'posted' });     // done, not a task
  await req('POST', `/api/listings/${l1.id}/enquiries`, aoife, { name: 'Niamh Doyle', email: 'niamh@example.com' });
});
after(() => new Promise(r => server.close(r)));

test('digest needs a session and valid day boundaries', async () => {
  assert.equal((await req('POST', '/api/digest', null, { bounds })).status, 401);
  assert.equal((await req('POST', '/api/digest', aoife, { bounds: [1, 2, 3] })).status, 400);
  assert.equal((await req('POST', '/api/digest', aoife, { bounds: [t0 - 10 * DAY, t0 - 9 * DAY, t0 - 8 * DAY] })).status, 400);
});

test('facts and tasks are exact; AI summary is attached and cleaned', async () => {
  const r = await digest();
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.facts.today.posts.length, 1);
  assert.equal(j.facts.tomorrow.posts.length, 1);
  assert.equal(j.facts.tomorrow.posts[0].time, '10:00');
  assert.equal(j.facts.overdue_posts.length, 1);
  assert.equal(j.facts.enquiries.new, 1);
  assert.equal(j.facts.enquiries.last_24h, 1);
  assert.deepEqual(j.facts.listing_gaps.map(g => g.missing), [['photos'], ['photos', 'guide price', 'BER rating', 'seller contact']]);
  // two new listings drafted "Just Listed" social posts awaiting approval
  assert.deepEqual(j.facts.social_posts.awaiting_approval.map(g => g.status), ['Just Listed', 'Just Listed']);
  assert.deepEqual(j.tasks.map(t => t.when), ['overdue', 'today', 'today', 'today', 'today', 'tomorrow', 'soon', 'soon']);
  assert.match(j.tasks[0].text, /was due/);
  assert.match(j.tasks[3].text, /^Review and approve the Just Listed posts for P-0001/);
  assert.equal(j.ai.configured, true);
  assert.equal(j.ai.summary.headline, 'Busy day, Aoife');
  assert.deepEqual(j.ai.summary.priorities.map(p => p.listing_id), [1, null], 'unknown listing ids are dropped');
  // nothing private beyond first names goes to the model
  const sent = JSON.stringify(calls[0]);
  assert.ok(!sent.includes('niamh@example.com') && !sent.includes('Doyle') && !sent.includes('087 555'));
});

test('unchanged data reuses the summary; Regenerate calls the AI again', async () => {
  const before = calls.length;
  const again = await (await digest()).json();
  assert.equal(again.ai.cached, true);
  assert.equal(calls.length, before);
  await digest({ refresh: true });
  assert.equal(calls.length, before + 1);
});

test('ai:false returns facts without calling the AI', async () => {
  const before = calls.length;
  const j = await (await digest({ ai: false })).json();
  assert.equal(calls.length, before);
  assert.equal(j.ai.summary, undefined);
  assert.equal(j.tasks.length, 8);
});

test('AI failures still return the exact facts with a message', async () => {
  aiImpl = async () => { throw Object.assign(new Error('The AI declined to write this summary.'), { code: 'refusal' }); };
  const j = await (await digest({ refresh: true })).json();
  assert.equal(j.ai.error, 'The AI declined to write this summary.');
  assert.equal(j.tasks.length, 8);
});

test('AI calls are rate limited per agent', async () => {
  aiImpl = async () => ({ headline: 'h', summary: 's', priorities: [] });
  const j = await (await digest({ refresh: true })).json(); // 4th call in the hour, limit is 3
  assert.match(j.ai.error, /limit/);
});

test('without an API key the digest works without AI', async () => {
  const plain = createApp({ dbPath: ':memory:', digestAI: null });
  await new Promise(r => plain.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${plain.address().port}`;
  const s = await fetch(b + '/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Dev', email: 'd@example.com', password: 'correct horse' }) });
  const ck = s.headers.get('set-cookie').split(';')[0];
  const j = await (await fetch(b + '/api/digest', { method: 'POST', headers: { Cookie: ck, 'Content-Type': 'application/json' }, body: JSON.stringify({ tz: 'Not/AZone', bounds }) })).json();
  assert.equal(j.ai.configured, false);
  assert.equal(j.ai.summary, undefined);
  assert.deepEqual(j.tasks, []);
  await new Promise(r => plain.close(r));
});

test('the real SDK call sends the expected request and parses structured output', async () => {
  let seen;
  const fake = http.createServer((rq, rs) => {
    let body = ''; rq.on('data', c => body += c); rq.on('end', () => {
      seen = { path: rq.url, headers: rq.headers, body: JSON.parse(body) };
      rs.writeHead(200, { 'Content-Type': 'application/json' });
      rs.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: D.MODEL, stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
        content: [{ type: 'text', text: JSON.stringify({ headline: 'Hi', summary: 'All quiet.', priorities: [] }) }] }));
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const ai = D.createDigestAI({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${fake.address().port}` });
  const out = await ai({ agent_first_name: 'Aoife' }, []);
  await new Promise(r => fake.close(r));
  assert.deepEqual(out, { headline: 'Hi', summary: 'All quiet.', priorities: [] });
  assert.match(seen.path, /^\/v1\/messages/);
  assert.equal(seen.body.model, 'claude-opus-5-5');
  assert.equal(seen.body.fallbacks, 'default');
  assert.match(seen.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(seen.body.output_config.effort, 'low');
  assert.equal(seen.body.output_config.format.type, 'json_schema');
  assert.ok(seen.headers['x-api-key'] === 'test-key' || seen.headers.authorization === 'Bearer test-key', 'API key is sent');
});

test('refusals and SDK errors become readable messages', async () => {
  const Anthropic = require('@anthropic-ai/sdk').default;
  assert.match(D.describeAIError(new SyntaxError('bad')), /could not be read/);
  assert.match(D.describeAIError(Object.assign(new Error('The AI declined to write this summary.'), { code: 'refusal' })), /declined/);
  const conn = new Anthropic.APIConnectionError({ message: 'down' });
  assert.match(D.describeAIError(conn), /Could not reach/);
});
