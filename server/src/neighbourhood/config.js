'use strict';
/* Builds the neighbourhood providers from environment variables (see server/README.md). */
const { createNominatim } = require('./providers/nominatim');
const { createOverpass } = require('./providers/overpass');
const { createValhalla } = require('./providers/valhalla');

function neighbourhoodFromEnv(env = process.env) {
  if (env.NEIGHBOURHOOD_ENABLED === '0') return null;
  const contact = env.NEIGHBOURHOOD_CONTACT;
  const userAgent = `Realtor-AI/0.1 (neighbourhood profiles${contact ? '; ' + contact : ''})`;
  if (!contact) console.warn('neighbourhood: NEIGHBOURHOOD_CONTACT is not set. Public OpenStreetMap services ask for a contact in the User-Agent.');
  return {
    geocoder: createNominatim({ url: env.NOMINATIM_URL || undefined, userAgent }),
    places: createOverpass({ url: env.OVERPASS_URL || undefined, userAgent }),
    router: env.VALHALLA_URL === '' ? null : createValhalla({ url: env.VALHALLA_URL || undefined, userAgent })
  };
}

module.exports = { neighbourhoodFromEnv };
