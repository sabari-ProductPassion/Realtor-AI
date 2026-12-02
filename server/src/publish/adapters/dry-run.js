'use strict';
/* Dry-run adapter (the default, and the one used in tests): instead of posting, writes the pack that would be
   posted to disk: the slides, caption.txt and job.json, under <outbox>/<platform>/job-<id>/.
   Idempotent: a job that already has a pack returns the same external id. */
const fs = require('node:fs');
const path = require('node:path');

function createDryRunAdapter(platform, { outboxDir, storage }) {
  return {
    platform, mode: 'dry-run', live: false,
    async publish(job, ctx) {
      const dir = path.join(outboxDir, platform, `job-${job.id}`);
      const meta = path.join(dir, 'job.json');
      if (fs.existsSync(meta)) return { external_id: JSON.parse(fs.readFileSync(meta, 'utf8')).external_id, status: 'published' };
      fs.mkdirSync(dir, { recursive: true });
      for (const s of ctx.media.slides) {
        const buf = storage.read(s.key);
        if (!buf) throw Object.assign(new Error(`Rendered slide ${s.index + 1} is missing from storage.`), { permanent: true });
        fs.writeFileSync(path.join(dir, `${String(s.index + 1).padStart(2, '0')}.jpg`), buf);
      }
      fs.writeFileSync(path.join(dir, 'caption.txt'), ctx.caption);
      const external_id = `dryrun-${platform}-${job.id}`;
      const tmp = meta + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ external_id, platform, job_id: job.id, group_id: job.group_id, scheduled_at: job.scheduled_at,
        published_at: ctx.now(), slides: ctx.media.slides.map(s => ({ index: s.index, kind: s.kind, width: s.width, height: s.height, url: s.url })) }, null, 2));
      fs.renameSync(tmp, meta); // job.json appears only when the pack is complete
      return { external_id, status: 'published' };
    }
  };
}

module.exports = { createDryRunAdapter };
