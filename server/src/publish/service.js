'use strict';
/* "Schedule listing": one post group per action, one job per platform, approval before anything is scheduled.
   Editing an approved group sends it back for approval. Every change is written to the audit log. */
const crypto = require('node:crypto');
const { PLATFORMS, defaultCaption, captionProblems } = require('./captions');
const { AI_NOTE } = require('./guardrails');

const MAX_OFFSET_MIN = 7 * 24 * 60;
const httpErr = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });

function createPublishingService({ store, media, now = Date.now, guardrails = null }) {
  const jobView = j => ({
    id: j.id, platform: j.platform, offset_min: j.offset_min, scheduled_at: j.scheduled_at, caption: j.caption, caption_auto: !!j.caption_auto, status: j.status,
    attempts: j.attempts, next_attempt_at: j.next_attempt_at, external_id: j.external_id, error: j.error, published_at: j.published_at,
    caption_problems: captionProblems(j.platform, j.caption),
    media: j.media && { set_id: j.media.set_id, slides: j.media.slides.map(({ index, kind, width, height, url, key }) => ({ index, kind, width, height, url, src: `/media/${key}` })) }
  });
  const view = g => g && ({
    id: g.id, listing_id: g.listing_id, trigger: g.trigger, listing_status: g.listing_status, template: g.template, scheduled_at: g.scheduled_at,
    state: g.state, approved_by: g.approved_by, approved_at: g.approved_at, created_at: g.created_at, updated_at: g.updated_at,
    jobs: store.jobs(g.id).map(jobView)
  });
  // Jobs still to publish (a job with an external id has been posted and is never touched again).
  const pendingJobs = gid => store.jobs(gid).filter(j => ['draft', 'scheduled', 'blocked', 'failed'].includes(j.status) && !j.external_id);
  const own = (userId, groupId) => { const g = store.group(groupId, userId); if (!g) throw httpErr(404, 'Post group not found.'); return g; };

  function parseTime(v) {
    if (v === null || v === undefined || v === '') return null;
    const t = typeof v === 'number' ? v : Date.parse(v);
    if (!Number.isFinite(t)) throw httpErr(400, 'Choose a valid date and time.');
    return Math.round(t);
  }
  function parseJobs(body, inputs, existing) {
    const d = inputs.d, hasAI = inputs.photos.some(p => p.ai_generated);
    const withNote = c => (hasAI && !c.includes(AI_NOTE) ? `${c}\n\n${AI_NOTE}` : c);
    const platforms = body.platforms === undefined ? (existing ? existing.map(j => j.platform) : PLATFORMS) : body.platforms;
    if (!Array.isArray(platforms) || !platforms.length || !platforms.every(p => PLATFORMS.includes(p)) || new Set(platforms).size !== platforms.length) throw httpErr(400, 'Choose at least one of Instagram, Facebook and TikTok.');
    const per = body.jobs || {};
    return platforms.map(p => {
      const prev = existing && existing.find(j => j.platform === p);
      const o = per[p] || {};
      const offset = o.offset_min === undefined ? (prev ? prev.offset_min : 0) : Number(o.offset_min);
      if (!Number.isInteger(offset) || Math.abs(offset) > MAX_OFFSET_MIN) throw httpErr(400, `${p}: the time offset must be a whole number of minutes, at most 7 days either way.`);
      const custom = typeof o.caption === 'string' && o.caption.trim() !== '';
      const auto = !custom && (!prev || !!prev.caption_auto || typeof o.caption === 'string');
      const caption = custom ? o.caption.replace(/\r\n?/g, '\n').trim() : auto ? withNote(defaultCaption(p, d)) : prev.caption;
      const problems = captionProblems(p, caption);
      if (problems.length) throw httpErr(400, `${p}: ${problems[0]}`, { fields: { [p]: problems } });
      return { platform: p, offset_min: offset, caption, caption_auto: auto };
    });
  }

  function create(userId, listingId, body = {}, { trigger = 'manual', listingStatus = null } = {}) {
    const inputs = media.inputsFor(userId, listingId);
    if (!inputs) throw httpErr(404, 'Listing not found.');
    const template = body.template === undefined ? 0 : Number(body.template);
    if (!Number.isInteger(template) || template < 0 || template > 4) throw httpErr(400, 'Template must be 0–4.');
    const scheduledAt = parseTime(body.scheduled_at);
    const jobs = parseJobs(body, inputs, null);
    const id = store.createGroup(userId, listingId, { trigger, listingStatus, template, scheduledAt }, jobs, now());
    store.audit(userId, 'post_group', id, 'created', { listing_id: listingId, trigger, platforms: jobs.map(j => j.platform), scheduled_at: scheduledAt });
    return view(store.group(id, userId));
  }

  /* Edits are allowed until a job starts publishing; an approved group goes back to awaiting approval. */
  function update(userId, groupId, body = {}) {
    const g = own(userId, groupId);
    if (g.state === 'cancelled') throw httpErr(409, 'This post group was cancelled.');
    const jobs = store.jobs(g.id);
    if (jobs.some(j => !['draft', 'scheduled', 'blocked'].includes(j.status) || j.external_id)) throw httpErr(409, 'Publishing has started for this group, so it can no longer be edited.');
    const inputs = media.inputsFor(userId, g.listing_id);
    const scheduledAt = body.scheduled_at === undefined ? g.scheduled_at : parseTime(body.scheduled_at);
    const template = body.template === undefined ? g.template : Number(body.template);
    if (!Number.isInteger(template) || template < 0 || template > 4) throw httpErr(400, 'Template must be 0–4.');
    const live = jobs.filter(j => j.status !== 'cancelled');
    const next = parseJobs(body, inputs, live);
    if (next.some(n => !live.some(j => j.platform === n.platform))) throw httpErr(400, 'Platforms can only be removed from an existing group; create a new group to add one.');
    for (const j of live) if (!next.some(n => n.platform === j.platform)) store.updateJob(j.id, { status: 'cancelled' });
    for (const n of next) {
      const j = live.find(x => x.platform === n.platform);
      const at = scheduledAt == null ? null : scheduledAt + n.offset_min * 60000;
      store.updateJob(j.id, { offset_min: n.offset_min, caption: n.caption, caption_auto: n.caption_auto ? 1 : 0, scheduled_at: at, status: 'draft', media: null, error: null });
    }
    store.updateGroup(g.id, { scheduled_at: scheduledAt, template, state: 'awaiting_approval', approved_by: null, approved_at: null, snapshot: null, snapshot_hash: null });
    store.audit(userId, 'post_group', g.id, g.state === 'approved' ? 'edited_after_approval' : 'edited', { scheduled_at: scheduledAt, template, jobs: next.map(n => ({ platform: n.platform, offset_min: n.offset_min })) });
    return view(store.group(g.id, userId));
  }

  /* Renders (or reuses) every platform's images for review; default captions are rewritten from the current listing. */
  async function preview(userId, groupId) {
    const g = own(userId, groupId);
    const inputs = media.inputsFor(userId, g.listing_id, { template: g.template });
    if (!inputs) throw httpErr(404, 'Listing not found.');
    const hasAI = inputs.photos.some(p => p.ai_generated);
    for (const j of pendingJobs(g.id)) {
      if (j.caption_auto) { const c = defaultCaption(j.platform, inputs.d); store.updateJob(j.id, { caption: hasAI ? `${c}\n\n${AI_NOTE}` : c }); }
      const m = await media.prepare(userId, g.listing_id, j.platform, { template: g.template });
      const { facts, ...rest } = m;
      store.updateJob(j.id, { media: rest });
    }
    return view(store.group(g.id, userId));
  }

  async function approve(userId, groupId) {
    const g = own(userId, groupId);
    if (g.state !== 'awaiting_approval') throw httpErr(409, g.state === 'approved' ? 'Already approved.' : 'This post group was cancelled.');
    if (g.scheduled_at == null) throw httpErr(400, 'Pick a date and time before approving.');
    const jobs = pendingJobs(g.id);
    if (!jobs.length) throw httpErr(409, 'Nothing left to publish in this group.');
    if (jobs.some(j => j.scheduled_at <= now())) throw httpErr(400, 'The scheduled time (with offsets) must be in the future.');
    await preview(userId, groupId); // previews are always current at approval
    const inputs = media.inputsFor(userId, g.listing_id, { template: g.template });
    const fresh = pendingJobs(g.id);
    if (guardrails) {
      const verdict = guardrails.checkGroup({ group: g, jobs: fresh, inputs });
      if (!verdict.ok) {
        store.audit(userId, 'post_group', g.id, 'approval_blocked', { reasons: verdict.reasons });
        throw httpErr(422, verdict.reasons[0], { reasons: verdict.reasons });
      }
    }
    store.updateGroup(g.id, { state: 'approved', approved_by: userId, approved_at: now(), snapshot: { facts: inputs.d, photos: inputs.fingerprint.photos, ai_photos: inputs.fingerprint.ai_photos, template: g.template }, snapshot_hash: inputs.snapshotHash });
    for (const j of fresh) store.updateJob(j.id, { status: 'scheduled', attempts: 0, next_attempt_at: null, error: null });
    store.audit(userId, 'post_group', g.id, 'approved', { scheduled: fresh.map(j => ({ platform: j.platform, at: j.scheduled_at, set_id: j.media && j.media.set_id })) });
    return view(store.group(g.id, userId));
  }

  function cancel(userId, groupId) {
    const g = own(userId, groupId);
    const kept = [];
    for (const j of store.jobs(g.id)) {
      if (['published', 'publishing', 'scheduled_on_platform'].includes(j.status)) { kept.push(j.platform); continue; }
      store.updateJob(j.id, { status: 'cancelled' });
    }
    store.updateGroup(g.id, { state: 'cancelled' });
    store.audit(userId, 'post_group', g.id, 'cancelled', { not_cancelled: kept });
    return view(store.group(g.id, userId));
  }

  /* failed → retry now; needs_check → retry only when the agent confirms it was NOT posted. */
  function retry(userId, jobId, { confirmNotPosted = false } = {}) {
    const j = store.job(jobId, userId);
    if (!j) throw httpErr(404, 'Post not found.');
    if (j.status === 'needs_check' && !confirmNotPosted) throw httpErr(409, 'Check the platform first. Retry only if the post is not there.');
    if (!['failed', 'needs_check', 'blocked'].includes(j.status)) throw httpErr(409, 'Only failed, blocked or unconfirmed posts can be retried.');
    const g = store.group(j.group_id, userId);
    if (!g || g.state !== 'approved') throw httpErr(409, 'Approve the post group again first.');
    store.updateJob(j.id, { status: 'scheduled', next_attempt_at: now(), error: null, external_state: j.status === 'needs_check' ? { ...j.external_state, irreversible: false } : j.external_state });
    store.audit(userId, 'post_job', j.id, 'retry_requested', { platform: j.platform, from: j.status, confirm_not_posted: !!confirmNotPosted });
    return jobView(store.job(j.id, userId));
  }
  function markPublished(userId, jobId, { externalId = null } = {}) {
    const j = store.job(jobId, userId);
    if (!j) throw httpErr(404, 'Post not found.');
    if (j.status !== 'needs_check') throw httpErr(409, 'Only unconfirmed posts can be marked as published.');
    store.updateJob(j.id, { status: 'published', published_at: now(), external_id: j.external_id || externalId || `manual-${j.id}`, error: null });
    store.audit(userId, 'post_job', j.id, 'marked_published', { platform: j.platform });
    return jobView(store.job(j.id, userId));
  }

  /* After the listing, its photos or the agent's profile change: approvals made on the old content are revoked,
     so nothing publishes until the agent reviews the new previews. (The worker re-checks before every post too.) */
  function revalidate(userId, listingId = null) {
    let n = 0;
    for (const g of store.approvedGroups(userId, listingId)) {
      const pending = store.jobs(g.id).filter(j => j.status === 'scheduled' && !j.external_id);
      if (!pending.length) continue;
      const inputs = media.inputsFor(userId, g.listing_id, { template: g.template });
      if (inputs && inputs.snapshotHash === g.snapshot_hash) continue;
      store.updateGroup(g.id, { state: 'awaiting_approval', approved_by: null, approved_at: null });
      for (const j of pending) store.updateJob(j.id, { status: 'blocked', error: 'The listing changed after approval. Review the previews and approve again.' });
      store.audit(userId, 'post_group', g.id, 'approval_revoked', { reason: 'listing changed', jobs: pending.map(j => j.platform) });
      n++;
    }
    return n;
  }

  /* Listing status events: a draft group (no time yet) awaiting the agent's approval; older unapproved drafts are superseded. */
  function statusEvent(userId, listingId, status) {
    for (const g of store.groupsForListing(userId, listingId)) {
      if (g.trigger === 'status_change' && g.state === 'awaiting_approval' && store.jobs(g.id).every(j => ['draft', 'blocked', 'cancelled'].includes(j.status))) {
        for (const j of store.jobs(g.id)) store.updateJob(j.id, { status: 'cancelled' });
        store.updateGroup(g.id, { state: 'cancelled' });
        store.audit(userId, 'post_group', g.id, 'superseded', { by_status: status });
      }
    }
    return create(userId, listingId, {}, { trigger: 'status_change', listingStatus: status });
  }

  return {
    create, update, revalidate, statusEvent, preview, approve, cancel, retry, markPublished,
    get: (userId, id) => view(own(userId, id)),
    forListing: (userId, listingId) => store.groupsForListing(userId, listingId).map(view),
    inRange: (userId, from, to) => store.groupsInRange(userId, from, to).map(g => ({ ...view(g), property_id: g.property_id, address: g.address })),
    audit: (userId, id) => { own(userId, id); return store.auditFor('post_group', id).concat(...store.jobs(id).map(j => store.auditFor('post_job', j.id))).sort((a, b) => a.at - b.at || a.id - b.id); }
  };
}

module.exports = { createPublishingService };
