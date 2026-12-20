// Run with: node --test tests/budget.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../js/budget.js');

let n = 0;
const entry = (type, date, amount, extra = {}) => ({ id: 'e' + ++n, type, date, amount, ts: n, ...extra });

// The example from the design: €2,000 for December, a €100 gift on the 12th.
const spentByDay = [52, 61, 70, 48, 95, 30, 58, 210, 44, 66, 72, 59, 40, 120, 55, 63, 48, 70, 59, 18.4];
function december() {
  const entries = spentByDay.map((a, i) => entry('expense', '2026-12-' + String(i + 1).padStart(2, '0'), a));
  entries.push(entry('income', '2026-12-12', 100));
  return entries;
}

test('an untouched month is an even split', () => {
  const p = B.monthPlan('2026-12', 2000, [], '2026-12-01');
  assert.equal(p.today.allow.toFixed(2), '64.52');
  // Nothing spent yet today, so later days are what's left over the other 30.
  assert.equal(p.days[30].allow.toFixed(2), '66.67');
  assert.equal(p.daysLeft, 31);
});

test('limits match the design example', () => {
  const p = B.monthPlan('2026-12', 2000, december(), '2026-12-20');
  assert.equal(p.today.allow.toFixed(2), '65.00');
  assert.equal(p.today.left.toFixed(2), '46.60');
  assert.equal(p.tomorrow.toFixed(2), '69.24');
  assert.equal(p.daysLeft, 12);
  assert.equal(p.days[25].allow.toFixed(2), '69.24'); // every future day the same
  assert.equal(p.days[7].over, true); // the €210 day
});

test('overspending today lowers every later day', () => {
  const base = december();
  const before = B.monthPlan('2026-12', 2000, base, '2026-12-20').tomorrow;
  const after = B.monthPlan('2026-12', 2000, [...base, entry('expense', '2026-12-20', 110)], '2026-12-20').tomorrow;
  assert.equal(B.round2(before - after), 10); // €110 spread over 11 days
});

test('lending counts as spending now', () => {
  const p = B.monthPlan('2026-12', 2000, [...december(), entry('loan', '2026-12-20', 25, { who: 'Petar' })], '2026-12-20');
  assert.equal(p.tomorrow.toFixed(2), '66.96');
});

test('a return pays off the chosen loans and the rest is extra', () => {
  const ivan = entry('loan', '2026-12-08', 150, { who: 'Ivan' });
  const maria = entry('loan', '2026-12-14', 40, { who: 'Maria' });
  const petar = entry('loan', '2026-12-17', 25, { who: 'Petar' });
  const entries = [ivan, maria, petar];
  const open = B.openLoans(entries);
  assert.deepEqual(open.map((l) => l.who), ['Ivan', 'Maria', 'Petar']);

  const chosen = open.filter((l) => l.who !== 'Petar');
  const r = B.allocate(200, chosen);
  assert.equal(r.toLoans, 190);
  assert.equal(r.extra, 10);

  entries.push(entry('return', '2026-12-20', 200, { allocations: r.allocations }));
  const after = B.openLoans(entries);
  assert.deepEqual(after.map((l) => l.who), ['Petar']);
});

test('a partial return leaves the rest owed', () => {
  const ivan = entry('loan', '2026-12-08', 150, { who: 'Ivan' });
  const r = B.allocate(100, B.openLoans([ivan]));
  assert.equal(r.extra, 0);
  const left = B.openLoans([ivan, entry('return', '2026-12-10', 100, { allocations: r.allocations })]);
  assert.equal(left[0].outstanding, 50);
});

test('the whole returned amount joins the budget', () => {
  const base = december();
  const before = B.monthPlan('2026-12', 2000, base, '2026-12-20').today.allow;
  const after = B.monthPlan('2026-12', 2000, [...base, entry('return', '2026-12-20', 200, { allocations: [] })], '2026-12-20').today.allow;
  assert.equal(after.toFixed(2), '81.67');
  assert.equal(B.round2(after - before), 16.67);
});

test('auto-select ticks the oldest loans until the amount is covered', () => {
  const loans = [{ id: 'a', outstanding: 150 }, { id: 'b', outstanding: 40 }, { id: 'c', outstanding: 25 }];
  assert.deepEqual(B.autoSelect(200, loans), ['a', 'b', 'c']);
  assert.deepEqual(B.autoSelect(190, loans), ['a', 'b']);
  assert.deepEqual(B.autoSelect(100, loans), ['a']);
});

test('the last day of the month has no tomorrow', () => {
  const p = B.monthPlan('2026-12', 3100, [entry('expense', '2026-12-15', 3000)], '2026-12-31');
  assert.equal(p.tomorrow, null);
  assert.equal(p.today.allow, 100);
  assert.equal(p.daysLeft, 1);
});

test('entries from other months are ignored', () => {
  const p = B.monthPlan('2026-12', 2000, [entry('expense', '2026-11-30', 500)], '2026-12-01');
  assert.equal(p.today.allow.toFixed(2), '64.52');
});

/* ---------- paydays and pay periods ---------- */

test('payday on a weekend moves to the Monday after, the Friday before, or stays', () => {
  // 1 Jan 2028 is a Saturday.
  assert.equal(B.paydayIn(2028, 1, { day: 1, weekend: 'after' }), '2028-01-03');
  assert.equal(B.paydayIn(2028, 1, { day: 1, weekend: 'before' }), '2027-12-31');
  assert.equal(B.paydayIn(2028, 1, { day: 1, weekend: 'same' }), '2028-01-01');
  // A weekday stays put; day 31 in February is its last day.
  assert.equal(B.paydayIn(2027, 1, { day: 1, weekend: 'after' }), '2027-01-01');
  assert.equal(B.paydayIn(2027, 2, { day: 31, weekend: 'same' }), '2027-02-28');
});

test('a period runs from payday to the day before the next one, across months', () => {
  const p = B.periodFrom('2026-12-04', { day: 4, weekend: 'same' });
  assert.equal(p.end, '2027-01-03');
  assert.equal(p.nextPayday, '2027-01-04');
});

test('a late or early salary does not shift the next expected payday', () => {
  const rule = { day: 1, weekend: 'after' };
  assert.equal(B.periodFrom('2027-01-05', rule).end, '2027-01-31');   // 4 days late
  assert.equal(B.periodFrom('2026-12-29', rule).end, '2027-01-31');   // 3 days early, for January
});

test('the period containing today starts at the latest payday', () => {
  const rule = { day: 25, weekend: 'same' };
  const p = B.periodContaining('2026-12-20', rule);
  assert.equal(p.start, '2026-11-25');
  assert.equal(p.end, '2026-12-24');
  assert.equal(B.periodContaining('2026-12-25', rule).start, '2026-12-25');
});

test('the plan spans both months and counts every day once', () => {
  const p = B.periodPlan('2026-12-04', '2027-01-03', 1800, [
    entry('expense', '2026-12-31', 100),
    entry('expense', '2027-01-02', 50),
    entry('expense', '2027-01-04', 999), // next period
  ], '2027-01-03');
  assert.equal(p.length, 31);
  assert.equal(p.days[p.days.length - 1].date, '2027-01-03');
  assert.equal(p.spent, 150);
  assert.equal(p.left, 1650);
  assert.equal(p.daysLeft, 1);
});
