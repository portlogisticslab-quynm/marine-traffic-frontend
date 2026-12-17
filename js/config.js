// Backend API base URL. The frontend only calls this backend, never an AIS provider directly.
//
// Order: ?api=<url> in the page URL (remembered in localStorage), then a saved value, then the
// same origin when the page is served by the API itself (port 8000), else port 8000 on the
// same host (local development: frontend on :8080, API on :8000).

const params = new URLSearchParams(window.location.search);
const fromQuery = params.get('api');
if (fromQuery !== null) {
  if (fromQuery) window.localStorage.setItem('pti.apiBase', fromQuery);
  else window.localStorage.removeItem('pti.apiBase');
}

function defaultBase() {
  const { protocol, hostname, port } = window.location;
  if (port === '8000') return '';
  if (protocol === 'file:') return 'http://localhost:8000';
  return `${protocol}//${hostname}:8000`;
}

export const API_BASE = (fromQuery || window.localStorage.getItem('pti.apiBase') || defaultBase())
  .replace(/\/$/, '');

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
  const res = await fetch(url, { headers: authHeaders() });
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
  const url = new URL(`${API_BASE}${path}`, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const t = getToken();
  if (t) url.searchParams.set('token', t.access_token);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  return url.toString();
}

export async function apiPost(path, body, headers = {}) {
  const res = await fetch(new URL(`${API_BASE}${path}`, window.location.href), {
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
