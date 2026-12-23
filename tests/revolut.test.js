// Run with: node --test tests/revolut.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../js/budget.js');
globalThis.Budget = B;
const R = require('../js/revolut.js');

let n = 0;
const newId = () => 'n' + ++n;
const tx = (id, dir, amount, name, extra = {}) => ({ id, dir, amount, name, date: '2026-12-20', text: '', code: '', currency: 'EUR', ...extra });
const money = (v) => '€' + v.toFixed(2);

function data() {
  return {
    version: 1,
    months: { '2026-12': { income: 2000, currency: 'EUR' } },
    entries: [
      { id: 'g', type: 'expense', date: '2026-12-20', amount: 15, note: 'Groceries', ts: 1 },
      { id: 'l1', type: 'loan', date: '2026-12-08', amount: 150, who: 'Ivan', ts: 2 },
      { id: 'l2', type: 'loan', date: '2026-12-14', amount: 40, who: 'Maria', ts: 3 },
    ],
  };
}

test('suggestions match the design', () => {
  const d = data();
  const inbox = [
    tx('lidl', 'out', 15, 'Lidl'),
    tx('top', 'in', 800, 'Top-Up by *4821'),
    tx('vault', 'out', 100, 'To EUR Savings vault'),
    tx('ivan', 'in', 150, 'IVAN PETROV'),
    tx('wolt', 'out', 14.5, 'Wolt'),
  ];
  const s = R.suggestAll(inbox, { entries: d.entries, rules: {}, money });
  assert.equal(s.lidl.pick, 'same');
  assert.equal(s.lidl.matchId, 'g');
  assert.equal(s.top.pick, 'own');
  assert.equal(s.vault.pick, 'ignore');
  assert.equal(s.ivan.pick, 'return');
  assert.equal(s.ivan.note, 'Ivan owes you €150.00.');
  assert.equal(s.wolt.pick, 'expense');
});

test('one manual entry is matched by only one payment', () => {
  const d = data();
  const s = R.suggestAll([tx('a', 'out', 15, 'Lidl'), tx('b', 'out', 15, 'Lidl')], { entries: d.entries, rules: {} });
  assert.equal(s.a.pick, 'same');
  assert.equal(s.b.pick, 'expense');
});

test('ingest skips what was seen, linked, too old, in the future or another currency', () => {
  const d = data();
  d.entries[0].rid = 'linked';
  d.revolut = { seen: { old: 'ignore' } };
  const added = R.ingest(d, [
    tx('new', 'out', 5, 'Kiosk'),
    tx('old', 'out', 5, 'Kiosk'),
    tx('linked', 'out', 15, 'Lidl'),
    tx('early', 'out', 5, 'Kiosk', { date: '2026-11-30' }),
    tx('future', 'out', 5, 'Kiosk', { date: '2026-12-21' }),
    tx('usd', 'out', 5, 'Kiosk', { currency: 'USD' }),
    tx('new', 'out', 5, 'Kiosk'),
  ], { start: '2026-12-01', today: '2026-12-20', currency: 'EUR' });
  assert.equal(added, 1);
  assert.deepEqual(d.revolut.inbox.map((t) => t.id), ['new']);
});

test('apply adds, links, pays back loans and remembers choices', () => {
  const d = data();
  R.ingest(d, [
    tx('lidl', 'out', 15, 'Lidl'),
    tx('top', 'in', 800, 'Top-Up by *4821'),
    tx('ivan', 'in', 200, 'IVAN PETROV'),
    tx('wolt', 'out', 14.5, 'Wolt'),
  ], { start: '2026-12-01', today: '2026-12-20', currency: 'EUR' });
  const r = R.apply(d, {}, { money, newId });
  assert.deepEqual(r, { added: 2, skipped: 2 });
  assert.equal(d.revolut.inbox.length, 0);
  assert.equal(d.entries.find((e) => e.id === 'g').rid, 'lidl');

  const ret = d.entries.find((e) => e.rid === 'ivan');
  assert.equal(ret.type, 'return');
  assert.deepEqual(ret.allocations, [{ loanId: 'l1', amount: 150 }]); // the extra €50 joins the budget
  assert.deepEqual(B.openLoans(d.entries).map((l) => l.who), ['Maria']);

  assert.equal(d.revolut.rules['out|wolt'], 'expense');
  assert.equal(d.revolut.rules['in|top up by 4821'], 'own');
  // Seen payments never come back.
  assert.equal(R.ingest(d, [tx('wolt', 'out', 14.5, 'Wolt')], { currency: 'EUR' }), 0);
});

test('a remembered choice is suggested next time', () => {
  const s = R.suggest(tx('v2', 'out', 30, 'Wolt'), { entries: [], rules: { 'out|wolt': 'ignore' } });
  assert.equal(s.pick, 'ignore');
});

test('payments from the same place are grouped', () => {
  const inbox = [tx('a', 'out', 10, 'Lidl'), tx('b', 'out', 12.5, 'LIDL', { date: '2026-12-02' }), tx('c', 'out', 3, 'Wolt')];
  const s = R.suggestAll(inbox, { entries: [], rules: {} });
  const g = R.group(inbox, s);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].ids, ['a', 'b']);
  assert.equal(g[0].total, 22.5);
  assert.equal(g[0].first, '2026-12-02');
});

test('a payment chosen separately leaves its group', () => {
  const inbox = [tx('a', 'out', 10, 'Lidl'), tx('b', 'out', 12.5, 'Lidl'), tx('c', 'out', 4, 'Lidl')];
  const s = R.suggestAll(inbox, { entries: [], rules: {} });
  const g = R.group(inbox, s, { b: true });
  assert.equal(g.length, 2);
  assert.deepEqual(g.find((x) => x.ids.length === 2).ids, ['a', 'c']);
  assert.deepEqual(g.find((x) => x.ids.length === 1).ids, ['b']);
});

test('loan names match whole words only', () => {
  const loans = [{ who: 'Ivan', outstanding: 10 }, { who: 'Maria Ivanova', outstanding: 5 }];
  assert.deepEqual(R.loansFor('IVAN PETROV', loans).map((l) => l.who), ['Ivan']);
  assert.deepEqual(R.loansFor('Ivanova Maria', loans).map((l) => l.who), ['Maria Ivanova']);
});

test('moves to and from Flexible Cash Funds are skipped without review', () => {
  const d = data();
  d.revolut = { inbox: [tx('old', 'out', 50, 'To Flexible Cash Funds')] };
  const added = R.ingest(d, [
    tx('f1', 'out', 200, 'To Flexible Cash Funds'),
    tx('f2', 'in', 80, 'From Flexible Cash Funds'),
    tx('f3', 'out', 30, 'Transfer', { text: 'To EUR Flexible Cash Funds' }),
    tx('f4', 'out', 25, 'Flexible account'),
    tx('k', 'out', 5, 'Kiosk'),
  ], { currency: 'EUR' });
  assert.equal(added, 1);
  assert.deepEqual(d.revolut.inbox.map((t) => t.id), ['k']);
  for (const id of ['old', 'f1', 'f2', 'f3', 'f4']) assert.equal(d.revolut.seen[id], 'ignore');
  assert.equal(d.entries.some((e) => e.amount === 200), false);
});
