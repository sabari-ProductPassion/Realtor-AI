'use strict';
/* Entry point: node src/server.js (see server/README.md for settings). */
const path = require('node:path');
const { createApp } = require('./app');
const { neighbourhoodFromEnv } = require('./neighbourhood/config');

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
const app = createApp({
  dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'realtor-ai.db'),
  secureCookies: process.env.COOKIE_SECURE === '1',
  trustProxy: process.env.TRUST_PROXY === '1',
  resendKey: process.env.RESEND_API_KEY,
  mailFrom: process.env.MAIL_FROM,
  anthropicKey: process.env.ANTHROPIC_API_KEY,
  publicBaseUrl: process.env.PUBLIC_BASE_URL,
  mediaDir: process.env.MEDIA_DIR,
  outboxDir: process.env.OUTBOX_DIR,
  berAssetsOfficial: process.env.BER_ASSETS_OFFICIAL === '1',
  neighbourhood: neighbourhoodFromEnv()
});

app.listen(port, host, () => console.log(`Realtor AI running at http://${host}:${port}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close(() => process.exit(0)));
