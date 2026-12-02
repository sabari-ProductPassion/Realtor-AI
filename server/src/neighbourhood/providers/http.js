'use strict';
/* Shared HTTP helper for providers: timeouts, identifying User-Agent, and errors marked transient
   (worth retrying: network, 429, 5xx) or permanent. */
class ProviderError extends Error {
  constructor(message, { transient = true, provider } = {}) { super(message); this.transient = transient; this.provider = provider; }
}

async function request(provider, url, { method = 'GET', body, headers = {}, userAgent, timeoutMs = 30000, fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { method, body, headers: { 'User-Agent': userAgent, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new ProviderError(`${provider}: could not connect (${e.name === 'TimeoutError' ? 'timed out' : 'network error'})`, { provider });
  }
  if (!res.ok) {
    const transient = res.status === 429 || res.status >= 500;
    throw new ProviderError(`${provider}: HTTP ${res.status}`, { transient, provider });
  }
  try { return await res.json(); }
  catch { throw new ProviderError(`${provider}: response was not JSON`, { provider }); }
}

/* Simple spacing between calls to one service (e.g. Nominatim allows 1 request per second). */
function spacer(minGapMs, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms))) {
  let last = 0;
  return async () => { const wait = last + minGapMs - now(); if (wait > 0) await sleep(wait); last = now(); };
}

module.exports = { ProviderError, request, spacer };
