'use strict';
/* Background job runner for neighbourhood profiles. State lives in the neighbourhood_jobs table, so
   jobs survive restarts. One job at a time (public OSM services ask for low request rates).
   Listing create/update only enqueues; it never waits for, or fails because of, a job. */
const crypto = require('node:crypto');
const { buildProfile, VERSION } = require('./index');

const BACKOFF_MS = [60e3, 5 * 60e3, 30 * 60e3];

function createNeighbourhoodService({ db, geocoder, places, router, schools, debounceMs = 10000, pollMs = 1000,
  now = Date.now, backoff = BACKOFF_MS, log = console.error } = {}) {
  let busy = false, timer = null;
  const providerKey = () => [geocoder && geocoder.name, places && places.name, router ? router.name : 'no-router', schools && schools.available() ? schools.version() : 'osm-schools'].join('+');
  const hashFor = address => crypto.createHash('sha256').update(JSON.stringify([VERSION, providerKey(), String(address || '').trim().toLowerCase()])).digest('hex');

  /* Queue (or re-queue) a listing. Re-triggering during the pause just moves the start time (debounce). */
  function enqueue(listingId, userId, { delayMs = debounceMs, force = false, clear = false } = {}) {
    if (clear) db.nbClearProfile(listingId, userId);
    db.nbUpsertJob(listingId, userId, now() + delayMs, force);
  }

  async function processJob(job) {
    const listing = db.getListing(job.listing_id, job.user_id);
    if (!listing) { db.nbDeleteJob(job.listing_id); return; }
    const address = (listing.address || '').trim();
    const hash = hashFor(address);
    if (!address) { db.nbClearProfile(job.listing_id, job.user_id); db.nbFinish(job.listing_id, 'skipped_no_address', hash, null); return; }
    if (!job.force && job.input_hash === hash && listing.neighbourhood_generated_at) { db.nbFinish(job.listing_id, 'done', hash, null); return; } // already up to date

    try {
      const { data, summary } = await buildProfile({ address, geocoder, places, router, schools, now });
      const current = db.getListing(job.listing_id, job.user_id);
      if (!current || hashFor(current.address) !== hash) return; // address changed mid-run; the newer job will handle it
      if (!db.nbStillRunning(job.listing_id)) return; // re-queued mid-run
      db.nbSaveProfile(job.listing_id, job.user_id, data, summary, now());
      db.nbFinish(job.listing_id, 'done', hash, null);
    } catch (e) {
      if (!db.nbStillRunning(job.listing_id)) return;
      if (e.permanent || e.transient === false) { db.nbFinish(job.listing_id, 'not_found', hash, e.message); return; }
      const attempts = job.attempts + 1;
      if (attempts >= backoff.length + 1) { db.nbFinish(job.listing_id, 'failed', hash, e.message); log(`neighbourhood: listing ${job.listing_id} failed: ${e.message}`); return; }
      db.nbRetry(job.listing_id, attempts, now() + backoff[attempts - 1], e.message);
    }
  }

  /* Runs at most one due job. Returns true if one ran. Tests call this directly. */
  async function tick() {
    if (busy) return false;
    const job = db.nbClaimDue(now());
    if (!job) return false;
    busy = true;
    try { await processJob(job); }
    catch (e) { log(`neighbourhood: unexpected error for listing ${job.listing_id}: ${e.message}`); db.nbRetry(job.listing_id, job.attempts + 1, now() + backoff[0], e.message); }
    finally { busy = false; }
    return true;
  }

  /* After a restart: re-queue jobs that were mid-run, and queue every listing with an address whose profile is missing
     or was built by an older pipeline version. */
  function recoverAndBackfill() {
    db.nbResetRunning(now());
    let n = 0;
    for (const l of db.nbListingsNeedingProfile(VERSION, schools && schools.available() ? schools.version() : null)) { db.nbUpsertJob(l.id, l.user_id, now() + 5000 + n * 100, true); n++; }
    return n;
  }

  function start() {
    const queued = recoverAndBackfill();
    if (queued) log(`neighbourhood: queued ${queued} listing(s) for a new or updated profile`);
    timer = setInterval(() => { tick().catch(() => {}); }, pollMs);
    timer.unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { enqueue, tick, start, stop, recoverAndBackfill, status: (listingId) => db.nbGetJob(listingId), hashFor };
}

module.exports = { createNeighbourhoodService, BACKOFF_MS };
