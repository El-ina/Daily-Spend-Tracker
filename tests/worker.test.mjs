// Run with: node --test tests/worker.test.mjs
// Uses a fake Enable Banking API and an in-memory store, so no accounts are needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import worker, { normalize, ebToken } from '../worker/worker.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'pem' });
const pkcs1 = privateKey.export({ type: 'pkcs1', format: 'pem' });
const CODE = 'test-access-code-1234567890';

function kv() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}
const envWith = (extra = {}) => ({
  EB_APP_ID: 'app-123', EB_PRIVATE_KEY: pkcs8, ACCESS_CODE: CODE,
  APP_URL: 'https://el-ina.github.io/Daily-Spend-Tracker/', COUNTRY: 'BG', DATA: kv(), ...extra,
});

// Fake Enable Banking
const calls = [];
const today = new Date().toISOString().slice(0, 10);
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  calls.push({ method: init.method, path: u.pathname + u.search, headers: init.headers, body: init.body });
  const ok = (data) => new Response(JSON.stringify(data), { status: 200 });
  if (u.pathname === '/aspsps') return ok({ aspsps: [{ name: 'Revolut', country: 'BG', maximum_consent_validity: 15552000 }] });
  if (u.pathname === '/auth') return ok({ url: 'https://revolut.example/approve?x=1' });
  if (u.pathname === '/sessions' && init.method === 'POST') {
    return ok({ session_id: 'sess-1', accounts: [{ uid: 'acc-1', currency: 'EUR', name: 'Main' }], access: { valid_until: '2027-06-01T00:00:00Z' } });
  }
  if (u.pathname.startsWith('/sessions/') && init.method === 'DELETE') return ok({ message: 'OK' });
  if (u.pathname === '/accounts/acc-1/transactions') {
    if (!u.searchParams.get('continuation_key')) {
      return ok({
        continuation_key: 'page2',
        transactions: [
          { entry_reference: 'r1', transaction_amount: { amount: '15.00', currency: 'EUR' }, credit_debit_indicator: 'DBIT', status: 'BOOK', booking_date: today, creditor: { name: 'Lidl' } },
          { entry_reference: 'r2', transaction_amount: { amount: '800.00', currency: 'EUR' }, credit_debit_indicator: 'CRDT', status: 'BOOK', booking_date: today, remittance_information: ['Top-Up by *4821'] },
        ],
      });
    }
    return ok({ transactions: [{ entry_reference: 'r3', transaction_amount: { amount: '150.00', currency: 'EUR' }, credit_debit_indicator: 'CRDT', status: 'BOOK', booking_date: today, debtor: { name: 'IVAN PETROV' } }] });
  }
  return new Response('{"message":"unknown"}', { status: 404 });
};

const req = (method, path, body, headers = {}) => new Request('https://worker.example' + path, {
  method,
  headers: { Authorization: 'Bearer ' + CODE, 'Content-Type': 'application/json', 'User-Agent': 'test', 'CF-Connecting-IP': '1.2.3.4', ...headers },
  body: body ? JSON.stringify(body) : undefined,
});
const run = (env, r) => worker.fetch(r, env, { waitUntil() {} });

function verifies(jwt) {
  const [h, p, s] = jwt.split('.');
  const v = createVerify('RSA-SHA256');
  v.update(h + '.' + p);
  return v.verify(publicKey, Buffer.from(s, 'base64url'));
}

test('signs a valid Enable Banking token (both key formats)', async () => {
  for (const pem of [pkcs8, pkcs1]) {
    const jwt = await ebToken({ EB_APP_ID: 'app-' + pem.length, EB_PRIVATE_KEY: pem });
    assert.ok(verifies(jwt));
    const header = JSON.parse(Buffer.from(jwt.split('.')[0], 'base64url'));
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'));
    assert.equal(header.alg, 'RS256');
    assert.equal(header.kid, 'app-' + pem.length);
    assert.equal(claims.iss, 'enablebanking.com');
    assert.equal(claims.aud, 'api.enablebanking.com');
    assert.ok(claims.exp - claims.iat <= 86400);
  }
});

test('refuses requests without the access code', async () => {
  const env = envWith();
  const res = await run(env, req('GET', '/status', null, { Authorization: 'Bearer wrong-code-wrong-code-123' }));
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://el-ina.github.io');
});

test('connect → approve → callback → sync returns transactions', async () => {
  const env = envWith();
  const c = await (await run(env, req('POST', '/connect', { start: '2026-12-01' }))).json();
  assert.equal(c.url, 'https://revolut.example/approve?x=1');
  const auth = JSON.parse(calls.find((x) => x.path === '/auth').body);
  assert.equal(auth.aspsp.name, 'Revolut');
  assert.equal(auth.redirect_url, 'https://worker.example/callback');

  const back = await run(env, new Request('https://worker.example/callback?code=abc&state=' + auth.state));
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('Location'), 'https://el-ina.github.io/Daily-Spend-Tracker/#revolut-connected');

  const s = await (await run(env, req('POST', '/sync', { since: '2026-12-01', force: true }))).json();
  assert.equal(s.status.connected, true);
  assert.deepEqual(s.transactions.map((t) => t.id).sort(), ['r1', 'r2', 'r3']);
  const ivan = s.transactions.find((t) => t.id === 'r3');
  assert.deepEqual([ivan.dir, ivan.name, ivan.amount], ['in', 'IVAN PETROV', 150]);

  // The bank was told you are present when the app asked.
  const read = calls.filter((x) => x.path.startsWith('/accounts/')).pop();
  assert.equal(read.headers['Psu-Ip-Address'], '1.2.3.4');
});

test('a replayed or unknown approval is refused', async () => {
  const env = envWith();
  const back = await run(env, new Request('https://worker.example/callback?code=abc&state=nope'));
  assert.equal(back.headers.get('Location'), 'https://el-ina.github.io/Daily-Spend-Tracker/#revolut-error=expired');
});

test('disconnect forgets everything', async () => {
  const env = envWith();
  await env.DATA.put('session', JSON.stringify({ id: 'sess-9', accounts: [] }));
  await env.DATA.put('transactions', '[]');
  const r = await (await run(env, req('POST', '/disconnect'))).json();
  assert.equal(r.disconnected, true);
  assert.equal(env.DATA.m.size, 0);
});

test('normalize handles direction, names and missing ids', () => {
  const card = normalize({ transaction_amount: { amount: '-4.20', currency: 'EUR' }, booking_date: '2026-12-03', remittance_information: ['Coffee Lab'] });
  assert.deepEqual([card.dir, card.amount, card.name], ['out', 4.2, 'Coffee Lab']);
  assert.match(card.id, /^h/);
  assert.equal(normalize({ transaction_amount: { amount: '5', currency: 'EUR' }, status: 'PDNG', booking_date: '2026-12-03' }), null);
});

test('each device keeps its own encrypted slot', async () => {
  const env = envWith();
  const put = (id, blob) => run(env, req('PUT', '/vault/' + id, { blob }));
  assert.equal((await put('phone1234', 'AAA')).status, 200);
  assert.equal((await put('laptop5678', 'BBB')).status, 200);
  assert.equal((await put('phone1234', 'CCC')).status, 200);
  const v = await (await run(env, req('GET', '/vault'))).json();
  assert.deepEqual(v.devices.map((d) => [d.id, d.blob]).sort(), [['laptop5678', 'BBB'], ['phone1234', 'CCC']]);
  assert.equal((await put('BAD/ID', 'x')).status, 404);
  assert.equal((await run(env, req('GET', '/vault', null, { Authorization: 'Bearer nope-nope-nope-nope-nope' }))).status, 401);
  // Disconnecting Revolut keeps the synced data.
  await run(env, req('POST', '/disconnect'));
  assert.equal((await (await run(env, req('GET', '/vault'))).json()).devices.length, 2);
});
