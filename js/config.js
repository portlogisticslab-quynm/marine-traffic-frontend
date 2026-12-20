// Backend API base URL. The frontend only calls this backend, never an AIS provider directly.
//
// Order: ?api=<url> in the page URL (remembered in localStorage; ?api= with no value clears it),
// then a saved value, then the production hosts of marine-traffic.ose.vn (Worker + home backup + VPS for
// the WebSocket, see config-core.js), then the same origin when the page is served by the API
// itself (port 8000), else port 8000 on the same host (local development).
import { isGatewayFailure, rebase, resolveBases } from './config-core.js';

const params = new URLSearchParams(window.location.search);
const fromQuery = params.get('api');
if (fromQuery !== null) {
  if (fromQuery) window.localStorage.setItem('pti.apiBase', fromQuery);
  else window.localStorage.removeItem('pti.apiBase');
}

const BASES = resolveBases(window.location, fromQuery || window.localStorage.getItem('pti.apiBase'));

export const API_BASE = BASES.api;
export const BACKUP_BASE = BASES.backup;
export const DIRECT_BASE = BASES.direct;

/**
 * fetch() against the backend. On marine-traffic.ose.vn, when the Worker cannot be reached (network
 * error, 502, 504) this one call is sent again to the home server (read-only); nothing is
 * remembered, so the next call tries the Worker again.
 */
export async function apiFetch(url, options = {}) {
  const href = String(url);
  const canFailover = BASES.failover && BACKUP_BASE && href.startsWith(API_BASE);
  try {
    const res = await fetch(href, options);
    if (!canFailover || !isGatewayFailure(res.status)) return res;
  } catch (e) {
    if (!canFailover) throw e;
  }
  console.warn('[PTI] Worker unreachable, retrying this call on the read-only backup');
  return fetch(rebase(href, API_BASE, BACKUP_BASE), options);
}

// JWT from the login form of index.html (phase 6). Same origin pages (analytics, capacity,
// review, playback) share it through localStorage.
const TOKEN_KEY = 'pti.token';

export function getToken() {
  try {
    const raw = window.localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const t = JSON.parse(raw);
    if (t.expires_at && Date.parse(t.expires_at) < Date.now()) {
      window.localStorage.removeItem(TOKEN_KEY);
      return null;
    }
    return t;
  } catch {
    return null;
  }
}

export function setToken(login) {
  if (login) window.localStorage.setItem(TOKEN_KEY, JSON.stringify(login));
  else window.localStorage.removeItem(TOKEN_KEY);
}

export function authHeaders() {
  const t = getToken();
  return t ? { Authorization: `Bearer ${t.access_token}` } : {};
}

export async function apiGet(path, query = {}) {
  const url = new URL(`${API_BASE}${path}`, window.location.href);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const res = await apiFetch(url.toString(), { headers: authHeaders() });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = JSON.stringify((await res.json()).detail);
    } catch {
      /* keep statusText */
    }
    throw new Error(`${res.status} ${detail}`);
  }
  return res.json();
}

/** WebSocket URL of an API path, with the token as a query parameter. */
export function wsUrl(path, query = {}) {
  const url = new URL(`${DIRECT_BASE}${path}`, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const t = getToken();
  if (t) url.searchParams.set('token', t.access_token);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  return url.toString();
}

export async function apiPost(path, body, headers = {}) {
  const res = await apiFetch(new URL(`${API_BASE}${path}`, window.location.href).toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = JSON.stringify((await res.json()).detail);
    } catch {
      /* keep statusText */
    }
    throw new Error(`${res.status} ${detail}`);
  }
  return res.json();
}

// Banner from the backend (/health "notice", DATA_NOTICE on the server), e.g. while the
// database holds the synthetic demo data set. Shown once per page, not inside the tab iframes.
async function showDataNotice() {
  if (window.top !== window) return;
  try {
    const res = await apiFetch(new URL(`${API_BASE}/health`, window.location.href).toString());
    const notice = (await res.json()).notice;
    if (!notice || document.getElementById('pti-data-notice')) return;
    const bar = document.createElement('div');
    bar.id = 'pti-data-notice';
    bar.setAttribute('role', 'status');
    bar.textContent = notice;
    // Fixed overlay (pages use grid layouts on <body>; an extra child would shift the rows).
    // pointer-events: none so it never blocks the map or buttons underneath.
    // Sit above the page footer (copyright line on index.html) when there is one.
    const footer = document.querySelector('body > footer.site-footer');
    const bottom = (footer ? footer.offsetHeight : 0) + 14;
    bar.style.cssText =
      `position:fixed;left:50%;bottom:${bottom}px;` +
      'transform:translateX(-50%);z-index:10000;' +
      'max-width:calc(100vw - 24px);box-sizing:border-box;pointer-events:none;' +
      'background:rgba(180,83,9,.92);color:#fff;font:600 13px/1.35 system-ui,sans-serif;' +
      'padding:6px 14px;border-radius:999px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.25)';
    document.body.append(bar);
  } catch {
    /* no banner when the backend is unreachable */
  }
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showDataNotice);
  else showDataNotice();
}
