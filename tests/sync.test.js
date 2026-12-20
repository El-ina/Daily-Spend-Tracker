// Run with: node --test tests/sync.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/sync.js');

const salt = () => crypto.getRandomValues(new Uint8Array(16));
const base = () => ({ version: 1, months: {}, entries: [], deleted: {}, revolut: { seen: {}, rules: {}, inbox: [] } });

test('encrypted data only opens with the right passphrase', async () => {
  const blob = await S.encrypt({ hello: 'Ivan €150' }, 'correct horse battery', salt());
  assert.ok(!blob.includes('Ivan'));
  assert.deepEqual(await S.decrypt(blob, 'correct horse battery'), { hello: 'Ivan €150' });
  await assert.rejects(S.decrypt(blob, 'wrong passphrase'));
  const tampered = JSON.parse(blob);
  tampered.c = tampered.c.slice(0, -4) + 'AAAA';
  await assert.rejects(S.decrypt(JSON.stringify(tampered), 'correct horse battery'));
});

test('merge keeps both sides, newest change wins, deletions stick', () => {
  const a = base();
  const b = base();
  a.entries.push({ id: 'x', type: 'expense', amount: 5, ts: 100 });
  b.entries.push({ id: 'y', type: 'expense', amount: 7, ts: 200 });
  b.entries.push({ id: 'x', type: 'expense', amount: 5, ts: 100, rid: 'r1', u: 300 }); // linked later on b
  const m = S.merge(a, S.shared(b));
  assert.deepEqual(m.entries.map((e) => e.id), ['x', 'y']);
  assert.equal(m.entries[0].rid, 'r1');

  m.deleted.y = 400;
  m.entries = m.entries.filter((e) => e.id !== 'y');
  const back = S.merge(b, S.shared(m)); // b still has y, but it was deleted later on a
  assert.deepEqual(back.entries.map((e) => e.id), ['x']);

  const undone = { id: 'y', type: 'expense', amount: 7, ts: 200, u: 500 }; // undo after the delete
  const again = S.merge(back, { ...S.shared(back), entries: [...back.entries, undone] });
  assert.deepEqual(again.entries.map((e) => e.id), ['x', 'y']);
});

test('months: the newer setup wins', () => {
  const a = base();
  const b = base();
  a.months['2026-12'] = { income: 2000, currency: 'EUR', u: 1 };
  b.months['2026-12'] = { income: 2530, currency: 'EUR', u: 2 };
  assert.equal(S.merge(a, b).months['2026-12'].income, 2530);
  assert.equal(S.merge(b, a).months['2026-12'].income, 2530);
});

test('the same Revolut payment imported on two devices is kept once', () => {
  const a = base();
  const b = base();
  a.entries.push({ id: 'a1', type: 'expense', amount: 9, ts: 10, rid: 'r9' });
  b.entries.push({ id: 'b1', type: 'expense', amount: 9, ts: 20, rid: 'r9' });
  const m = S.merge(a, b);
  assert.deepEqual(m.entries.map((e) => e.id), ['a1']);
  assert.ok(m.deleted.b1);
  assert.deepEqual(S.merge(b, S.shared(m)).entries.map((e) => e.id), ['a1']);
});

test('payments reviewed elsewhere leave the review list; connection details stay local', () => {
  const a = base();
  a.revolut = { url: 'https://mine', inbox: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }], seen: {}, rules: {} };
  const b = base();
  b.revolut.seen.r1 = 'ignore';
  b.entries.push({ id: 'e', type: 'expense', amount: 3, ts: 1, rid: 'r2' });
  const m = S.merge(a, S.shared(b));
  assert.deepEqual(m.revolut.inbox.map((t) => t.id), ['r3']);
  assert.equal(m.revolut.url, 'https://mine');
  assert.equal(S.shared(m).revolut.url, undefined);
});

function fakeCloud() {
  const slots = {};
  return {
    slots,
    api: async (path, method, body) => {
      if (path === '/vault') return { devices: Object.entries(slots).map(([id, blob]) => ({ id, blob })) };
      slots[path.split('/')[2]] = body.blob;
      return {};
    },
  };
}
function device(cloud, id, pass) {
  let data = base();
  const client = S.createClient({
    api: cloud.api, deviceId: id, salt: salt(), passphrase: () => pass,
    getData: () => data, setData: (d) => { data = d; }, onChange() {},
  });
  return { client, get data() { return data; }, set data(d) { data = d; } };
}

test('two devices end up the same, and a wrong passphrase is refused', async () => {
  const cloud = fakeCloud();
  const phone = device(cloud, 'phone0001', 'my long passphrase');
  const laptop = device(cloud, 'laptop001', 'my long passphrase');
  phone.data.entries.push({ id: 'p', type: 'expense', amount: 4, ts: 1 });
  await phone.client.syncNow();
  laptop.data.entries.push({ id: 'l', type: 'income', amount: 50, ts: 2 });
  await laptop.client.syncNow();
  await phone.client.syncNow();
  assert.deepEqual(phone.data.entries.map((e) => e.id), ['p', 'l']);
  assert.deepEqual(laptop.data.entries.map((e) => e.id), ['p', 'l']);
  assert.equal(phone.client.status.devices, 2);
  assert.ok(!Object.values(cloud.slots).some((b) => b.includes('income')));

  const stranger = device(cloud, 'tablet001', 'some other phrase');
  const st = await stranger.client.syncNow();
  assert.equal(st.wrongPassphrase, true);
  assert.equal(stranger.data.entries.length, 0);
  assert.equal(cloud.slots.tablet001, undefined); // nothing saved over
});

test('the most recently changed payday wins when merging', () => {
  const a = { version: 1, months: {}, entries: [], payday: { day: 1, weekend: 'after', u: 10 } };
  const b = { version: 1, months: {}, entries: [], payday: { day: 4, weekend: 'same', u: 20 } };
  assert.equal(S.merge(a, b).payday.day, 4);
  assert.equal(S.merge(b, a).payday.day, 4);
  assert.equal(S.merge({ version: 1, months: {}, entries: [] }, a).payday.day, 1);
  assert.equal(S.shared(a).payday.day, 1);
});
