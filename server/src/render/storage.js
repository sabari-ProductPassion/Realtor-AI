'use strict';
/* Where rendered images live. Interface: put(key, buffer) → url, read(key), exists(key), url(key), isPublic.
   `local` writes under a folder and the app serves it at /media/<key>. Platforms (Instagram, TikTok) fetch
   images themselves, so live publishing needs PUBLIC_BASE_URL to be a public https:// address.
   Keys are "<40 hex set id>/<NN>.jpg" or "<set id>/manifest.json"; nothing else is accepted. */
const fs = require('node:fs');
const path = require('node:path');

const KEY = /^[a-f0-9]{40}\/(?:\d{2}\.jpg|manifest\.json)$/;
const isKey = k => typeof k === 'string' && KEY.test(k);

function createLocalStorage({ dir, publicBaseUrl = '' }) {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const file = key => { if (!isKey(key)) throw new Error(`Invalid media key: ${key}`); return path.join(dir, key); };
  return {
    kind: 'local',
    dir,
    isPublic: /^https:\/\//.test(base),
    url: key => `${base}/media/${key}`,
    async put(key, buffer) {
      const p = file(key);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buffer); fs.renameSync(tmp, p); // atomic: readers never see half a file
      return `${base}/media/${key}`;
    },
    read(key) { try { return fs.readFileSync(file(key)); } catch { return null; } },
    exists(key) { try { return fs.statSync(file(key)).isFile(); } catch { return false; } }
  };
}

module.exports = { createLocalStorage, isKey };
