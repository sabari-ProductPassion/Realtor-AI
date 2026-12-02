#!/usr/bin/env node
'use strict';
/* Shows how an address is looked up for neighbourhood profiles: each search sent to Nominatim and what came back.
   npm run geocode -- "14 Maple Avenue, Stillorgan, Co. Dublin, A94 X2Y7"
   Uses the same settings as the server (NOMINATIM_URL, NEIGHBOURHOOD_CONTACT). */
const { createNominatim } = require('../src/neighbourhood/providers/nominatim');

const address = process.argv.slice(2).join(' ').trim();
if (!address) { console.error('Usage: npm run geocode -- "<address>"'); process.exit(2); }
const contact = process.env.NEIGHBOURHOOD_CONTACT;
const geocoder = createNominatim({ url: process.env.NOMINATIM_URL || undefined, userAgent: `Realtor-AI/0.1 (neighbourhood profiles${contact ? '; ' + contact : ''})` });

(async () => {
  console.log(`Address: ${address}\n`);
  let n = 0;
  try {
    const loc = await geocoder.geocode(address, { onAttempt: a => {
      n++;
      const r = a.result;
      console.log(`${n}. [${a.kind}] ${a.text}`);
      if (!r) console.log('   → no result');
      else console.log(`   → ${r.display_name}\n     place_rank ${r.place_rank}${r.address && r.address.postcode ? `, postcode ${r.address.postcode}` : ''} → ${a.location ? `${a.location.confidence} confidence` : 'too vague, not used'}`);
    } });
    console.log(loc ? `\nUsing: ${loc.matched}\n       ${loc.lat}, ${loc.lon} (${loc.confidence} confidence)` : '\nNo usable match: the profile would show "couldn\'t find this address".');
  } catch (e) {
    console.error(`\nLookup failed: ${e.message}`);
    process.exitCode = 1;
  }
})();
