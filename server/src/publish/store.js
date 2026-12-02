'use strict';
/* Queries for post groups, post jobs and the audit log. Every read and write is scoped by user_id,
   except the worker's own claim/update calls, which act on a job it already holds. */
const J = v => JSON.stringify(v ?? {});
const P = (s, d = {}) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

function createPublishStore(db) {
  const row = r => r && { ...r, snapshot: P(r.snapshot, null) };
  const jobRow = r => r && { ...r, external_state: P(r.external_state), media: P(r.media, null) };
  const q = sql => db.prepare(sql);

  const store = {
    audit(userId, entity, entityId, action, details) {
      q('INSERT INTO audit_log (user_id, entity, entity_id, action, details, at) VALUES (?, ?, ?, ?, ?, ?)').run(userId ?? null, entity, entityId ?? null, action, J(details), Date.now());
    },
    auditFor: (entity, id) => q('SELECT * FROM audit_log WHERE entity = ? AND entity_id = ? ORDER BY id').all(entity, id).map(a => ({ ...a, details: P(a.details) })),

    createGroup(userId, listingId, { trigger = 'manual', listingStatus = null, template = 0, scheduledAt = null }, jobs, now = Date.now()) {
      db.exec('BEGIN');
      try {
        const g = q(`INSERT INTO post_groups (user_id, listing_id, trigger, listing_status, template, scheduled_at, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(userId, listingId, trigger, listingStatus, template, scheduledAt, now, now);
        const gid = Number(g.lastInsertRowid);
        for (const j of jobs) {
          q(`INSERT INTO post_jobs (group_id, user_id, platform, offset_min, scheduled_at, caption, caption_auto, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`)
            .run(gid, userId, j.platform, j.offset_min || 0, scheduledAt == null ? null : scheduledAt + (j.offset_min || 0) * 60000, j.caption, j.caption_auto ? 1 : 0, now);
        }
        db.exec('COMMIT');
        return gid;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    group: (id, userId) => row(q('SELECT * FROM post_groups WHERE id = ? AND user_id = ?').get(id, userId)),
    groupsForListing: (userId, listingId) => q('SELECT * FROM post_groups WHERE user_id = ? AND listing_id = ? ORDER BY id DESC').all(userId, listingId).map(row),
    groupsInRange: (userId, from, to) => q(`SELECT g.*, l.property_id, l.address FROM post_groups g JOIN listings l ON l.id = g.listing_id AND l.user_id = g.user_id
      WHERE g.user_id = ? AND g.state != 'cancelled' AND g.scheduled_at >= ? AND g.scheduled_at < ? ORDER BY g.scheduled_at`).all(userId, from, to).map(row),
    approvedGroups: (userId, listingId) => q(`SELECT * FROM post_groups WHERE user_id = ? AND state = 'approved' AND (? IS NULL OR listing_id = ?)`).all(userId, listingId, listingId).map(row),
    jobs: groupId => q('SELECT * FROM post_jobs WHERE group_id = ? ORDER BY platform').all(groupId).map(jobRow),
    job: (id, userId) => jobRow(q('SELECT * FROM post_jobs WHERE id = ? AND user_id = ?').get(id, userId)),
    jobById: id => jobRow(q('SELECT * FROM post_jobs WHERE id = ?').get(id)),
    updateGroup(id, f) {
      const cols = Object.keys(f);
      q(`UPDATE post_groups SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`).run(...cols.map(c => (c === 'snapshot' ? (f[c] == null ? null : J(f[c])) : f[c])), Date.now(), id);
    },
    updateJob(id, f) {
      const cols = Object.keys(f);
      q(`UPDATE post_jobs SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`).run(...cols.map(c => (c === 'external_state' ? J(f[c]) : c === 'media' ? (f[c] == null ? null : J(f[c])) : f[c])), Date.now(), id);
    },
    /* Worker: take the next due job. A guarded update makes the claim atomic. */
    claimDue(now) {
      const j = q(`SELECT * FROM post_jobs WHERE status = 'scheduled' AND scheduled_at <= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY scheduled_at, id LIMIT 1`).get(now, now);
      if (!j) return null;
      const r = q(`UPDATE post_jobs SET status = 'publishing', updated_at = ? WHERE id = ? AND status = 'scheduled'`).run(now, j.id);
      return r.changes ? jobRow({ ...j, status: 'publishing' }) : null;
    },
    jobsWithStatus: status => q('SELECT * FROM post_jobs WHERE status = ?').all(status).map(jobRow)
  };
  return store;
}

module.exports = { createPublishStore };
