'use strict';
/* Primary and post-primary schools from the Department of Education's school lists, imported into the
   local `schools` table with scripts/import-schools.js. When the table is empty, the pipeline keeps using
   OpenStreetMap's best-effort schools. */

const DEG_LAT_M = 111195;

function createDoeSchools({ db }) {
  return {
    name: 'doe-schools',
    available: () => db.schoolsCount() > 0,
    /* Changes whenever a list is re-imported, so profiles built from older lists are rebuilt. */
    version: () => db.schoolsMeta().map(m => `${m.level}:${m.n}:${m.imported_at}`).join('|'),
    sourceInfo() {
      const meta = db.schoolsMeta();
      return { name: 'Department of Education school lists', attribution: 'Contains data from the Department of Education (data.gov.ie)',
        files: meta.map(m => m.source_file), imported_at: Math.max(...meta.map(m => m.imported_at)) };
    },
    async findNearby({ lat, lon, radiusM }) {
      const dLat = radiusM / DEG_LAT_M, dLon = radiusM / (DEG_LAT_M * Math.cos(lat * Math.PI / 180));
      return db.schoolsInBox(lat - dLat, lat + dLat, lon - dLon, lon + dLon).map(r => {
        let details = {}; try { details = JSON.parse(r.details); } catch {}
        return { category: r.level, name: r.name, lat: r.lat, lon: r.lon, source: 'department_of_education',
          source_id: `doe:${r.roll_number}`, tags: {}, details: { roll_number: r.roll_number, ...details } };
      });
    }
  };
}

module.exports = { createDoeSchools };
