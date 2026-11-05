#!/usr/bin/env node
'use strict';
/* Imports the Department of Education's school lists (saved as CSV) into the local `schools` table.

   node scripts/import-schools.js --level primary primary.csv --level post-primary post-primary.csv [--db data/realtor-ai.db] [--dry-run] [--include-special]

   Each --level replaces all schools of that level. Restart the server afterwards: on start it rebuilds
   neighbourhood profiles that were made with OpenStreetMap's schools. */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/* "~/x" → home/x, so quoted paths with a tilde (which the shell doesn't expand) still work. */
const expandHome = p => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
const { parseCsv, mapColumns, toSchools, LEVELS } = require('../src/neighbourhood/school-import');

function main(argv) {
  const files = [], opts = { db: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'realtor-ai.db'), dryRun: false, includeSpecial: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--level') { const level = LEVELS[String(argv[++i]).toLowerCase()]; const file = argv[++i]; if (!level || !file) usage(`--level needs primary|post-primary and a file`); files.push({ level, file: path.resolve(expandHome(file)) }); }
    else if (a === '--db') opts.db = argv[++i];
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--include-special') opts.includeSpecial = true;
    else usage(`Unknown argument: ${a}`);
  }
  if (!files.length) usage('Give at least one --level <primary|post-primary> <file.csv>');
  const db = opts.dryRun ? null : require('../src/db').openDb(opts.db);
  let failed = false;
  for (const { level, file } of files) {
    try {
      const rows = parseCsv(fs.readFileSync(file, 'utf8'));
      const mapping = mapColumns(rows);
      const { schools, skipped } = toSchools(rows, mapping, opts);
      if (!schools.length) throw new Error('No schools with usable coordinates were found.');
      if (db) db.replaceSchools(level, schools, path.basename(file), Date.now());
      const reasons = skipped.reduce((m, s) => (m[s.reason] = (m[s.reason] || 0) + 1, m), {});
      console.log(`${opts.dryRun ? '[dry run] ' : ''}${path.basename(file)}: ${schools.length} ${level.replace('_', ' ')}s imported (coordinates: ${mapping.coords})` +
        (skipped.length ? `; skipped ${skipped.length}: ${Object.entries(reasons).map(([r, n]) => `${n} ${r}`).join(', ')}` : ''));
    } catch (e) { failed = true; console.error(e.code === 'ENOENT' ? `File not found: ${file}` : `${path.basename(file)}: ${e.message}`); }
  }
  if (db) db.close();
  if (!failed && !opts.dryRun) console.log('Done. Restart the server to rebuild neighbourhood profiles with the official school lists.');
  process.exitCode = failed ? 1 : 0;
}
function usage(msg) {
  console.error(`${msg}\nUsage: node scripts/import-schools.js --level primary <primary.csv> --level post-primary <post-primary.csv> [--db path] [--dry-run] [--include-special]`);
  process.exit(2);
}

main(process.argv.slice(2));
