// Pure helpers for choosing the backend (unit-tested in tests/config-core.test.mjs).
//
// Production (marine-traffic.ose.vn, phase 7):
//   api    = Cloudflare Worker "ose-failover": VPS first, home server (READ_ONLY) when the VPS is down.
//   backup = home server directly, used only for the one call that could not reach the Worker
//            (network error, 502, 504). 503 is NOT a server failure: it means read-only.
//   direct = VPS directly, for the live WebSocket (long-lived, not proxied by the Worker).
// The browser never pins the backup: every call tries the Worker first.

const TRAFFIC_BACKENDS = {
  api: 'https://api-traffic.ose.vn',
  backup: 'https://api-traffic-home.ose.vn',
  direct: 'https://api-traffic-vps.ose.vn',
};

// Pages custom domain marine-traffic.ose.vn; traffic.ose.vn kept as an alias.
export const PRODUCTION_HOSTS = {
  'marine-traffic.ose.vn': TRAFFIC_BACKENDS,
  'traffic.ose.vn': TRAFFIC_BACKENDS,
};

const trim = (s) => (s || '').replace(/\/$/, '');

/**
 * Backend bases for a page location.
 * @param {{protocol: string, hostname: string, port: string}} loc window.location
 * @param {string|null} forced ?api=<url> value or the remembered one ('' or null = none)
 * @returns {{api: string, backup: string|null, direct: string, failover: boolean}}
 */
export function resolveBases(loc, forced) {
  if (forced) {
    const base = trim(forced);
    return { api: base, backup: null, direct: base, failover: false };
  }
  const prod = PRODUCTION_HOSTS[loc.hostname];
  if (prod) return { api: prod.api, backup: prod.backup, direct: prod.direct, failover: true };
  let base;
  if (loc.port === '8000') base = '';
  else if (loc.protocol === 'file:') base = 'http://localhost:8000';
  else base = `${loc.protocol}//${loc.hostname}:8000`;
  return { api: base, backup: null, direct: base, failover: false };
}

/** True when a response status means "the Worker could not be reached" (retry on the backup). */
export function isGatewayFailure(status) {
  return status === 502 || status === 504;
}

/** Rewrite an absolute URL that starts with `from` so that it starts with `to`. */
export function rebase(url, from, to) {
  return url.startsWith(from) ? to + url.slice(from.length) : url;
}
