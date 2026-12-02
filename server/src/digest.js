'use strict';
/* Daily digest: facts and tasks are computed from the database (always exact); Claude writes a short
   summary on top of them when ANTHROPIC_API_KEY is set. */
const crypto = require('node:crypto');

const DAY = 24 * 3600 * 1000;
const STATUS_OPEN = ['new', 'contacted', 'viewing_booked'];

function safeTz(tz) {
  try { new Intl.DateTimeFormat('en-IE', { timeZone: tz }); return tz; } catch { return 'UTC'; }
}

/* bounds = [start of today, start of tomorrow, start of the day after], computed in the agent's browser. */
function validateRequest(body, now = Date.now()) {
  const b = body.bounds;
  if (!Array.isArray(b) || b.length !== 3 || !b.every(Number.isFinite)) return { error: 'Missing day boundaries.' };
  const [t0, t1, t2] = b;
  const ok = d => d >= 22 * 3600e3 && d <= 26 * 3600e3; // allows for daylight-saving days
  if (!ok(t1 - t0) || !ok(t2 - t1) || Math.abs(now - t0) > 1.5 * DAY) return { error: 'Day boundaries are not valid.' };
  return { value: { bounds: [t0, t1, t2], tz: safeTz(typeof body.tz === 'string' ? body.tz : 'UTC'), refresh: body.refresh === true, skipAI: body.ai === false } };
}

function buildFacts(db, user, { bounds: [t0, t1, t2], tz }, now = Date.now()) {
  const time = t => new Intl.DateTimeFormat('en-IE', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(t);
  const dayLabel = t => new Intl.DateTimeFormat('en-IE', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(t);
  const dateLabel = t => new Intl.DateTimeFormat('en-IE', { timeZone: tz, day: 'numeric', month: 'short' }).format(t);
  const firstName = n => String(n || '').trim().split(/\s+/)[0] || 'Someone';

  const listings = db.listListings(user.id);
  const byId = new Map(listings.map(l => [l.id, l]));
  const ref = (listingId, pid, addr) => ({ listing_id: byId.has(listingId) ? listingId : null, property_id: pid || 'No ID', address: addr || '' });

  const postsIn = (a, b) => db.listPosts(user.id, a, b).map(p => ({ time: time(p.scheduled_at), status: p.status, handle: p.handle || '', ...ref(p.listing_id, p.property_id, p.address) }));
  const overdue = db.listPosts(user.id, now - 30 * DAY, now).filter(p => p.status === 'scheduled')
    .map(p => ({ due: `${dateLabel(p.scheduled_at)} ${time(p.scheduled_at)}`, ...ref(p.listing_id, p.property_id, p.address) }));

  const enquiries = db.allEnquiries(user.id);
  const perListing = new Map();
  const waiting = [], emailProblems = [];
  for (const e of enquiries) {
    const l = byId.get(e.listing_id); if (!l) continue;
    if (!perListing.has(l.id)) perListing.set(l.id, { ...ref(l.id, l.property_id, l.address), open: 0, new: 0, last_24h: 0, viewing_booked: 0 });
    const s = perListing.get(l.id);
    if (STATUS_OPEN.includes(e.status)) s.open++;
    if (e.status === 'new') s.new++;
    if (e.status === 'viewing_booked') s.viewing_booked++;
    if (e.created_at >= now - DAY) s.last_24h++;
    if (e.status === 'new' && e.created_at < now - DAY) waiting.push({ name: firstName(e.name), hours_waiting: Math.round((now - e.created_at) / 3600e3), ...ref(l.id, l.property_id, l.address) });
    if (e.last_email_status === 'failed' || e.last_email_status === 'outbox') emailProblems.push({ name: firstName(e.name), problem: e.last_email_status, ...ref(l.id, l.property_id, l.address) });
  }
  const byProperty = [...perListing.values()].sort((a, b) => b.new - a.new || b.last_24h - a.last_24h || b.open - a.open);

  const gaps = listings.map(l => {
    const missing = [];
    if (!l.images.length) missing.push('photos');
    if (l.price == null) missing.push('guide price');
    if (!l.ber) missing.push('BER rating');
    if (!l.seller_phone && !l.seller_email) missing.push('seller contact');
    return missing.length ? { ...ref(l.id, l.property_id, l.address), missing } : null;
  }).filter(Boolean);

  // Social posts (post groups): drafts waiting for approval, and platform posts that need the agent.
  const awaiting = [], attention = [];
  if (db.raw) {
    for (const g of db.raw.prepare(`SELECT id, listing_id, listing_status FROM post_groups WHERE user_id = ? AND state = 'awaiting_approval' ORDER BY id`).all(user.id)) {
      const l = byId.get(g.listing_id); if (l) awaiting.push({ status: g.listing_status || '', ...ref(l.id, l.property_id, l.address) });
    }
    for (const j of db.raw.prepare(`SELECT j.platform, j.status, g.listing_id FROM post_jobs j JOIN post_groups g ON g.id = j.group_id
        WHERE j.user_id = ? AND g.state != 'cancelled' AND j.status IN ('failed', 'needs_check') ORDER BY j.id`).all(user.id)) {
      const l = byId.get(j.listing_id); if (l) attention.push({ platform: j.platform, problem: j.status, ...ref(l.id, l.property_id, l.address) });
    }
  }

  const facts = {
    agent_first_name: firstName(user.name),
    today: { label: dayLabel(t0), posts: postsIn(t0, t1) },
    tomorrow: { label: dayLabel(t1), posts: postsIn(t1, t2) },
    overdue_posts: overdue,
    enquiries: {
      open: byProperty.reduce((n, p) => n + p.open, 0),
      new: byProperty.reduce((n, p) => n + p.new, 0),
      last_24h: byProperty.reduce((n, p) => n + p.last_24h, 0),
      viewings_booked: byProperty.reduce((n, p) => n + p.viewing_booked, 0),
      by_property: byProperty,
      waiting_over_24h: waiting.sort((a, b) => b.hours_waiting - a.hours_waiting).slice(0, 20),
      email_problems: emailProblems.slice(0, 20)
    },
    listing_gaps: gaps,
    social_posts: { awaiting_approval: awaiting.slice(0, 20), need_attention: attention.slice(0, 20) },
    listings_count: listings.length
  };
  return { facts, tasks: buildTasks(facts) };
}

/* Concrete to-dos in priority order. `when`: overdue | today | tomorrow | soon. */
function buildTasks(f) {
  const t = [];
  const label = r => r.property_id + (r.address ? ` · ${r.address}` : '');
  const sp = f.social_posts || { awaiting_approval: [], need_attention: [] };
  const PN = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok' };
  for (const j of sp.need_attention) t.push({ when: 'overdue', kind: 'post', listing_id: j.listing_id, text: j.problem === 'needs_check'
    ? `Check ${PN[j.platform]} for the ${label(j)} post: it may or may not have gone out.` : `The ${PN[j.platform]} post for ${label(j)} failed. Retry it from the property page.` });
  for (const p of f.overdue_posts) t.push({ when: 'overdue', kind: 'post', listing_id: p.listing_id, text: `Post for ${label(p)} was due ${p.due}. Publish it or mark it as posted.` });
  for (const e of f.enquiries.waiting_over_24h) t.push({ when: 'overdue', kind: 'enquiry', listing_id: e.listing_id, text: `${e.name} has waited ${e.hours_waiting} h for a reply about ${e.property_id}.` });
  for (const p of f.today.posts.filter(x => x.status === 'scheduled')) t.push({ when: 'today', kind: 'post', listing_id: p.listing_id, text: `Publish the post for ${label(p)} at ${p.time}${p.handle ? ' on ' + p.handle : ''}.` });
  for (const p of f.enquiries.by_property.filter(x => x.new)) t.push({ when: 'today', kind: 'enquiry', listing_id: p.listing_id, text: `Reply to ${p.new} new enquir${p.new === 1 ? 'y' : 'ies'} for ${label(p)}.` });
  for (const g of sp.awaiting_approval) t.push({ when: 'today', kind: 'post', listing_id: g.listing_id, text: `Review and approve the ${g.status ? g.status + ' ' : ''}posts for ${label(g)}.` });
  const failed = f.enquiries.email_problems.filter(e => e.problem === 'failed');
  const outbox = f.enquiries.email_problems.filter(e => e.problem === 'outbox');
  for (const e of failed) t.push({ when: 'today', kind: 'email', listing_id: e.listing_id, text: `Email to ${e.name} about ${e.property_id} failed. Follow up another way.` });
  if (outbox.length) t.push({ when: 'today', kind: 'email', listing_id: null, text: `${outbox.length} viewing email${outbox.length === 1 ? ' was' : 's were'} saved to the outbox but not delivered (email sending isn't set up).` });
  for (const p of f.tomorrow.posts.filter(x => x.status === 'scheduled')) t.push({ when: 'tomorrow', kind: 'post', listing_id: p.listing_id, text: `Post for ${label(p)} goes out tomorrow at ${p.time}.` });
  for (const g of f.listing_gaps) t.push({ when: 'soon', kind: 'listing', listing_id: g.listing_id, text: `Add ${g.missing.join(', ')} for ${label(g)}.` });
  return t;
}

const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'summary', 'priorities'],
  properties: {
    headline: { type: 'string', description: 'One short line, under 90 characters.' },
    summary: { type: 'string', description: '2 to 4 plain sentences.' },
    priorities: {
      type: 'array',
      description: 'Up to 5 most important actions, most urgent first.',
      items: {
        type: 'object', additionalProperties: false, required: ['title', 'detail', 'listing_id'],
        properties: {
          title: { type: 'string', description: 'Imperative, under 70 characters.' },
          detail: { type: 'string', description: 'One sentence of context.' },
          listing_id: { type: ['integer', 'null'], description: 'listing_id from the data, or null.' }
        }
      }
    }
  }
};

const SYSTEM = `You write the morning briefing for an estate agent in Ireland, inside their listings app.
You get JSON with the agent's posts, enquiries, listing gaps and a pre-computed task list for today and tomorrow.
Use only those facts: never invent names, times, numbers or properties. Refer to properties by Property ID and a short form of the address.
Be warm but brief, in plain Irish/UK English, addressed to the agent by first name. Lead with what needs doing first (overdue items, then today, then tomorrow).
If little or nothing is due, say so plainly and suggest the most useful listing gap to fix.
Priorities must point at real items: set listing_id to the listing_id from the data, or null when the item isn't about one property.`;

const MODEL = 'claude-opus-5-5';

/* Returns an async (facts, tasks) => {headline, summary, priorities}, or null when no API key is configured. */
function createDigestAI({ apiKey, baseURL } = {}) {
  if (!apiKey) return null;
  let client = null;
  return async (facts, tasks) => {
    if (!client) {
      const Anthropic = require('@anthropic-ai/sdk').default;
      client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1, ...(baseURL ? { baseURL } : {}) });
    }
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // on a safety decline, the API retries on a suitable fallback model
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SUMMARY_SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: `Today's data:\n${JSON.stringify({ ...facts, tasks })}` }]
    });
    if (response.stop_reason === 'refusal') throw Object.assign(new Error('The AI declined to write this summary.'), { code: 'refusal' });
    if (response.stop_reason === 'max_tokens') throw new Error('The AI summary was cut off.');
    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    return JSON.parse(text);
  };
}

/* Keep only well-formed priorities that point at the agent's own listings. */
function cleanSummary(s, facts) {
  const ids = new Set();
  for (const p of [...facts.today.posts, ...facts.tomorrow.posts, ...facts.overdue_posts, ...facts.enquiries.by_property, ...facts.listing_gaps]) if (p.listing_id) ids.add(p.listing_id);
  const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
  return {
    headline: str(s && s.headline, 140),
    summary: str(s && s.summary, 1200),
    priorities: (Array.isArray(s && s.priorities) ? s.priorities : []).slice(0, 5).map(p => ({
      title: str(p && p.title, 120), detail: str(p && p.detail, 300), listing_id: p && ids.has(p.listing_id) ? p.listing_id : null
    })).filter(p => p.title)
  };
}

/* A short message the agent can act on, from the SDK's typed errors. */
function describeAIError(err) {
  if (err && err.code === 'refusal') return err.message;
  if (err instanceof SyntaxError) return 'The AI reply could not be read.';
  const Anthropic = require('@anthropic-ai/sdk').default;
  if (err instanceof Anthropic.AuthenticationError) return 'The AI key was rejected. Check ANTHROPIC_API_KEY.';
  if (err instanceof Anthropic.RateLimitError) return 'The AI service is busy. Try again in a minute.';
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach the AI service.';
  if (err instanceof Anthropic.APIError) return `The AI service returned an error (${err.status}).`;
  return (err && err.message) || 'The AI summary failed.';
}

const hashOf = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

module.exports = { validateRequest, buildFacts, buildTasks, createDigestAI, cleanSummary, describeAIError, hashOf, MODEL };
