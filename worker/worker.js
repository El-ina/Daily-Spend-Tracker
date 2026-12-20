/*
 * Daily spend: cloud function (Cloudflare Worker) that reads your Revolut
 * transactions through Enable Banking and hands them to the app.
 *
 * Settings (Cloudflare → your worker → Settings):
 *   Secrets:   EB_APP_ID        Enable Banking application ID
 *              EB_PRIVATE_KEY   the application's private key (.pem file contents)
 *              ACCESS_CODE      a long random code; the app sends it with every request
 *   Variables: APP_URL          where the app lives, e.g. https://el-ina.github.io/Daily-Spend-Tracker/
 *              COUNTRY          (optional) your country code for Enable Banking, default BG
 *   KV binding: DATA            a KV namespace for the connection and transactions
 *   Cron trigger: every 6 hours ("0 0,6,12,18 * * *"). Banks allow about 4 background reads a day.
 *
 * Endpoints (all but /callback need  Authorization: Bearer <ACCESS_CODE>):
 *   GET  /status        connection state
 *   POST /connect       { start } → { url } to approve access in Revolut
 *   GET  /callback      Enable Banking sends you back here after approval
 *   POST /sync          { since } → reads new transactions (if stale) and returns them
 *   POST /disconnect    ends Revolut access and forgets the transactions
 *   GET  /vault         every device's encrypted copy of your app data
 *   PUT  /vault/<id>    { blob } saves this device's encrypted copy
 *
 * Device sync: the app encrypts your data with a passphrase before sending it.
 * This function only stores the scrambled result; it cannot read it.
 * Each device writes only its own slot, so devices never overwrite each other.
 */

const EB = 'https://api.enablebanking.com';
const DAY = 86400000;
const KEEP_DAYS = 120;        // transactions older than this are dropped
const REFETCH_DAYS = 10;      // each sync re-reads this many recent days
const MIN_SYNC_GAP = 5 * 60 * 1000;
const MAX_VAULT = 5 * 1024 * 1024; // per device

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      return json({ error: String((err && err.message) || err) }, 500, env);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sync(env, null, { force: true }).catch(() => {}));
  },
};

/* ---------- routing ---------- */

export async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
  if (url.pathname === '/callback') return callback(url, request, env);

  if (!authorized(request, env)) return json({ error: 'Wrong or missing access code.' }, 401, env);

  if (url.pathname === '/status' && request.method === 'GET') return json(await status(env), 200, env);
  if (url.pathname === '/connect' && request.method === 'POST') return json(await connect(url, await body(request), env), 200, env);
  if (url.pathname === '/sync' && request.method === 'POST') {
    const b = await body(request);
    await sync(env, psuHeaders(request), { force: !!b.force });
    const all = (await getJSON(env, 'transactions')) || [];
    const since = /^\d{4}-\d{2}-\d{2}$/.test(b.since || '') ? b.since : '0000-00-00';
    return json({ status: await status(env), transactions: all.filter((t) => t.date >= since) }, 200, env);
  }
  if (url.pathname === '/disconnect' && request.method === 'POST') return json(await disconnect(env), 200, env);
  if (url.pathname === '/vault' && request.method === 'GET') return json(await vaultList(env), 200, env);
  const slot = url.pathname.match(/^\/vault\/([a-z0-9]{8,40})$/);
  if (slot && request.method === 'PUT') {
    const b = await body(request);
    if (typeof b.blob !== 'string' || !b.blob) return json({ error: 'Nothing to save.' }, 400, env);
    if (b.blob.length > MAX_VAULT) return json({ error: 'Your data is too large to sync.' }, 413, env);
    return json(await vaultPut(env, slot[1], b.blob), 200, env);
  }
  return json({ error: 'Not found' }, 404, env);
}

function cors(env) {
  let origin = '*';
  try { origin = new URL(env.APP_URL).origin; } catch (e) { /* not set yet */ }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(env) },
  });
}

async function body(request) {
  try { return await request.json(); } catch (e) { return {}; }
}

function authorized(request, env) {
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const want = env.ACCESS_CODE || '';
  if (!want || want.length < 16 || given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// Sent along when you are using the app, so the bank knows you are present
// and the read doesn't count against the background limit.
function psuHeaders(request) {
  const h = {};
  const ip = request.headers.get('CF-Connecting-IP');
  const ua = request.headers.get('User-Agent');
  if (ip) h['Psu-Ip-Address'] = ip;
  if (ua) h['Psu-User-Agent'] = ua;
  return h;
}

/* ---------- storage ---------- */

async function getJSON(env, key) {
  const v = await env.DATA.get(key);
  return v ? JSON.parse(v) : null;
}
const putJSON = (env, key, value, opts) => env.DATA.put(key, JSON.stringify(value), opts);

/* ---------- Enable Banking ---------- */

const b64url = (bytes) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

function pemToDer(pem) {
  const isPkcs1 = /BEGIN RSA PRIVATE KEY/.test(pem);
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return isPkcs1 ? wrapPkcs1(raw) : raw;
}

// Old-style "RSA PRIVATE KEY" files need wrapping before WebCrypto accepts them.
function wrapPkcs1(pkcs1) {
  const len = (n) => n < 128 ? [n] : n < 256 ? [0x81, n] : n < 65536 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255];
  const tlv = (tag, bytes) => [tag, ...len(bytes.length), ...bytes];
  const algo = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  return new Uint8Array(tlv(0x30, [0x02, 0x01, 0x00, ...algo, ...tlv(0x04, Array.from(pkcs1))]));
}

let cachedToken = null;
export async function ebToken(env, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  if (cachedToken && cachedToken.appId === env.EB_APP_ID && cachedToken.exp - 300 > iat) return cachedToken.jwt;
  const exp = iat + 3600;
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ typ: 'JWT', alg: 'RS256', kid: env.EB_APP_ID }) + '.' +
    enc({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp });
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(env.EB_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const jwt = unsigned + '.' + b64url(new Uint8Array(sig));
  cachedToken = { jwt, exp, appId: env.EB_APP_ID };
  return jwt;
}

async function eb(env, method, path, payload, extraHeaders = {}) {
  const res = await fetch(EB + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + (await ebToken(env)),
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = { message: text }; }
  if (!res.ok) {
    const err = new Error('Enable Banking ' + res.status + ': ' + ((data && (data.message || data.error || data.detail)) || 'request failed'));
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---------- connecting ---------- */

async function findRevolut(env) {
  const country = (env.COUNTRY || 'BG').toUpperCase();
  const list = await eb(env, 'GET', '/aspsps?country=' + encodeURIComponent(country) + '&psu_type=personal');
  const bank = (list.aspsps || []).find((a) => /revolut/i.test(a.name));
  if (!bank) throw new Error('Revolut was not found for country ' + country + '. Set COUNTRY to the country of your Revolut account.');
  return bank;
}

async function connect(url, b, env) {
  const bank = await findRevolut(env);
  const maxMs = (bank.maximum_consent_validity || 90 * 86400) * 1000;
  const validUntil = new Date(Date.now() + Math.min(maxMs, 180 * DAY) - 60000).toISOString();
  const state = crypto.randomUUID();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(b.start || '') ? b.start : null;
  await putJSON(env, 'state:' + state, { start }, { expirationTtl: 3600 });
  const res = await eb(env, 'POST', '/auth', {
    access: { valid_until: validUntil },
    aspsp: { name: bank.name, country: bank.country },
    state,
    redirect_url: url.origin + '/callback',
    psu_type: 'personal',
  });
  return { url: res.url };
}

async function callback(url, request, env) {
  const back = (hash) => Response.redirect((env.APP_URL || '/') + '#' + hash, 302);
  const state = url.searchParams.get('state') || '';
  const saved = state ? await getJSON(env, 'state:' + state) : null;
  if (!saved) return back('revolut-error=expired');
  await env.DATA.delete('state:' + state);
  if (url.searchParams.get('error')) return back('revolut-error=' + encodeURIComponent(url.searchParams.get('error')));
  const code = url.searchParams.get('code');
  if (!code) return back('revolut-error=no-code');

  const s = await eb(env, 'POST', '/sessions', { code });
  const old = await getJSON(env, 'session');
  if (old && old.id && old.id !== s.session_id) {
    try { await eb(env, 'DELETE', '/sessions/' + old.id); } catch (e) { /* already gone */ }
  }
  await putJSON(env, 'session', {
    id: s.session_id,
    accounts: (s.accounts || []).map((a) => ({ uid: a.uid, currency: a.currency || null, name: a.name || a.product || '' })),
    validUntil: s.access && s.access.valid_until,
    connectedAt: new Date().toISOString(),
  });
  const meta = (await getJSON(env, 'meta')) || {};
  meta.start = saved.start || meta.start || null;
  meta.lastSync = null;
  meta.lastError = null;
  await putJSON(env, 'meta', meta);
  try { await sync(env, psuHeaders(request), { force: true, full: true }); } catch (e) { /* the app will retry */ }
  return back('revolut-connected');
}

async function disconnect(env) {
  const session = await getJSON(env, 'session');
  if (session && session.id) {
    try { await eb(env, 'DELETE', '/sessions/' + session.id); } catch (e) { /* already gone */ }
  }
  await Promise.all(['session', 'meta', 'transactions'].map((k) => env.DATA.delete(k)));
  return { disconnected: true };
}

async function status(env) {
  const session = await getJSON(env, 'session');
  const meta = (await getJSON(env, 'meta')) || {};
  return {
    connected: !!session,
    validUntil: session ? session.validUntil : null,
    accounts: session ? session.accounts.map((a) => ({ currency: a.currency, name: a.name })) : [],
    lastSync: meta.lastSync || null,
    lastError: meta.lastError || null,
    start: meta.start || null,
  };
}

/* ---------- reading transactions ---------- */

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export async function sync(env, psu, opts = {}) {
  const session = await getJSON(env, 'session');
  if (!session) return;
  const meta = (await getJSON(env, 'meta')) || {};
  const now = Date.now();
  if (!opts.force && meta.lastSync && now - Date.parse(meta.lastSync) < MIN_SYNC_GAP) return;
  if (session.validUntil && Date.parse(session.validUntil) < now) {
    meta.lastError = 'Access has ended. Renew it in the app.';
    await putJSON(env, 'meta', meta);
    return;
  }

  const earliest = isoDay(now - 89 * DAY);
  let from = opts.full || !meta.lastSync ? (meta.start || isoDay(now - 30 * DAY)) : isoDay(now - REFETCH_DAYS * DAY);
  if (meta.start && from < meta.start) from = meta.start;
  if (from < earliest) from = earliest;

  const existing = (await getJSON(env, 'transactions')) || [];
  const byId = new Map(existing.map((t) => [t.id, t]));
  try {
    for (const account of session.accounts) {
      let key = null;
      let pages = 0;
      do {
        const q = new URLSearchParams({ date_from: from, transaction_status: 'BOOK' });
        if (key) q.set('continuation_key', key);
        const page = await eb(env, 'GET', '/accounts/' + encodeURIComponent(account.uid) + '/transactions?' + q, null, psu || {});
        for (const t of page.transactions || []) {
          const n = normalize(t, account);
          if (n) byId.set(n.id, n);
        }
        key = page.continuation_key || null;
      } while (key && ++pages < 50);
    }
    meta.lastError = null;
  } catch (err) {
    meta.lastError = err.status === 401 || err.status === 403
      ? 'Revolut access was refused. Renew it in the app.'
      : String(err.message || err);
  }
  const cutoff = isoDay(now - KEEP_DAYS * DAY);
  const list = [...byId.values()].filter((t) => t.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date));
  await putJSON(env, 'transactions', list);
  meta.lastSync = new Date(now).toISOString();
  await putJSON(env, 'meta', meta);
}

// One Enable Banking transaction → the small shape the app uses.
export function normalize(t, account = {}) {
  if (!t || !t.transaction_amount) return null;
  if (t.status && t.status !== 'BOOK') return null;
  const signed = parseFloat(t.transaction_amount.amount);
  if (!isFinite(signed) || signed === 0) return null;
  const out = t.credit_debit_indicator ? t.credit_debit_indicator === 'DBIT' : signed < 0;
  const party = out ? t.creditor : t.debtor;
  const text = (t.remittance_information || []).filter(Boolean).join(' ').trim();
  const code = t.bank_transaction_code
    ? [t.bank_transaction_code.description, t.bank_transaction_code.code, t.bank_transaction_code.sub_code].filter(Boolean).join(' ')
    : '';
  const name = ((party && party.name) || text || code || (out ? 'Payment' : 'Payment in')).trim().slice(0, 80);
  const date = t.booking_date || t.value_date || t.transaction_date;
  if (!date) return null;
  const currency = t.transaction_amount.currency || account.currency || null;
  const amount = Math.round(Math.abs(signed) * 100) / 100;
  const id = String(t.entry_reference || t.transaction_id || hash([date, amount, out, text, name, currency].join('|')));
  return { id, date: date.slice(0, 10), amount, dir: out ? 'out' : 'in', name, text: text.slice(0, 200), code, currency };
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 'h' + (h >>> 0).toString(36);
}

/* ---------- device sync (encrypted by the app; stored as-is) ---------- */

async function vaultList(env) {
  const devices = [];
  let cursor;
  do {
    const page = await env.DATA.list({ prefix: 'vault:', cursor });
    for (const k of page.keys) {
      const v = await getJSON(env, k.name);
      if (v && v.blob) devices.push({ id: k.name.slice(6), updatedAt: v.updatedAt || null, blob: v.blob });
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return { devices };
}

async function vaultPut(env, id, blob) {
  const updatedAt = new Date().toISOString();
  await putJSON(env, 'vault:' + id, { blob, updatedAt });
  return { updatedAt };
}
