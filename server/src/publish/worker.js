'use strict';
/* Publishing worker: polls due post jobs and publishes each through its platform adapter.

   Rules:
   - Each job is independent: a failure on one platform never blocks, delays or cancels the others.
   - Never post twice: a job with an external_id is never published again. Adapters record progress in
     external_state through ctx.saveState(), and set { irreversible: true } just before the step that
     actually posts. A job found mid-publish after a restart is retried only if that step hadn't started;
     otherwise it becomes needs_check and waits for the agent to confirm.
   - Transient errors retry after 1 min, 5 min, 30 min, 2 h; then (or on a permanent error) the job fails.
   - Before publishing, guard(job, group) can block a job (guardrails; see guardrails.js). */
const BACKOFF_MS = [60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3];

function createPublishWorker({ store, adapters, now = Date.now, pollMs = 5000, log = console.error, guard = async () => ({ ok: true }),
  accountFor = async () => null, backoff = BACKOFF_MS }) {
  let busy = false, timer = null;

  async function processJob(job) {
    const audit = (action, details) => store.audit(job.user_id, 'post_job', job.id, action, { platform: job.platform, ...details });
    if (job.external_id) { // already posted: record it, never post again
      store.updateJob(job.id, { status: job.external_state.platform_status === 'scheduled' ? 'scheduled_on_platform' : 'published' });
      return;
    }
    const group = store.group(job.group_id, job.user_id);
    if (!group || group.state !== 'approved') { store.updateJob(job.id, { status: 'cancelled', error: 'The post group is no longer approved.' }); return; }
    const adapter = adapters[job.platform];
    const verdict = await guard(job, group, adapter);
    if (!verdict.ok) {
      store.updateJob(job.id, { status: 'blocked', error: verdict.reasons.join(' ') });
      audit('blocked', { reasons: verdict.reasons });
      return;
    }
    const ctx = {
      media: job.media, caption: job.caption, now, state: { ...job.external_state }, account: await accountFor(job),
      saveState(patch) { ctx.state = { ...ctx.state, ...patch }; store.updateJob(job.id, { external_state: ctx.state }); }
    };
    audit('publish_attempt', { attempt: job.attempts + 1, adapter: adapter.mode });
    try {
      const r = await adapter.publish(job, ctx);
      if (!r || !r.external_id) throw Object.assign(new Error('The adapter returned no post id.'), { permanent: true });
      const onPlatform = r.status === 'scheduled_on_platform';
      ctx.saveState({ platform_status: onPlatform ? 'scheduled' : 'published' });
      store.updateJob(job.id, { external_id: r.external_id, status: onPlatform ? 'scheduled_on_platform' : 'published',
        published_at: onPlatform ? null : now(), error: null, next_attempt_at: null, attempts: job.attempts + 1 });
      audit(onPlatform ? 'scheduled_on_platform' : 'published', { external_id: r.external_id });
    } catch (e) {
      const attempts = job.attempts + 1, msg = String(e && e.message || e);
      if (ctx.state.irreversible) { // the posting call may have gone through: never guess
        store.updateJob(job.id, { status: 'needs_check', attempts, error: `Unsure whether it was posted: ${msg}` });
        audit('needs_check', { error: msg });
      } else if ((e && e.permanent) || attempts > backoff.length) {
        store.updateJob(job.id, { status: 'failed', attempts, error: msg, next_attempt_at: null });
        audit('failed', { error: msg, attempts });
        log(`publish: ${job.platform} job ${job.id} failed: ${msg}`);
      } else {
        store.updateJob(job.id, { status: 'scheduled', attempts, error: msg, next_attempt_at: now() + backoff[attempts - 1] });
        audit('retry_scheduled', { error: msg, attempts, retry_in_ms: backoff[attempts - 1] });
      }
    }
  }

  /* Facebook-style native scheduling: once the time has passed, confirm with the platform (or trust it). */
  async function confirmScheduled() {
    for (const job of store.jobsWithStatus('scheduled_on_platform')) {
      if (job.scheduled_at > now()) continue;
      const a = adapters[job.platform];
      try {
        const ok = a.confirm ? await a.confirm(job, { state: job.external_state, account: await accountFor(job) }) : true;
        if (ok) { store.updateJob(job.id, { status: 'published', published_at: job.scheduled_at }); store.audit(job.user_id, 'post_job', job.id, 'published', { platform: job.platform, external_id: job.external_id, confirmed: true }); }
      } catch (e) { log(`publish: could not confirm ${job.platform} job ${job.id}: ${e.message}`); }
    }
  }

  /* Runs at most one due job; returns true if one ran. Tests call this directly. */
  async function tick() {
    if (busy) return false;
    busy = true;
    try {
      await confirmScheduled();
      const job = store.claimDue(now());
      if (!job) return false;
      try { await processJob(job); }
      catch (e) { store.updateJob(job.id, { status: 'scheduled', next_attempt_at: now() + backoff[0], error: e.message }); log(`publish: unexpected error on job ${job.id}: ${e.message}`); }
      return true;
    } finally { busy = false; }
  }

  /* After a restart: jobs left "publishing" either resume safely or wait for the agent. */
  function recover() {
    let n = 0;
    for (const job of store.jobsWithStatus('publishing')) {
      n++;
      if (job.external_id) store.updateJob(job.id, { status: 'published' });
      else if (job.external_state.irreversible) {
        store.updateJob(job.id, { status: 'needs_check', error: 'The server stopped while posting. Check the platform: if the post is there, mark it as published; if not, retry.' });
        store.audit(job.user_id, 'post_job', job.id, 'needs_check', { platform: job.platform, reason: 'restart during publish' });
      } else store.updateJob(job.id, { status: 'scheduled', next_attempt_at: now() });
    }
    return n;
  }

  function start() { recover(); timer = setInterval(() => { tick().catch(() => {}); }, pollMs); timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  return { tick, recover, start, stop };
}

module.exports = { createPublishWorker, BACKOFF_MS };
