/*
 * Daily spend: budget maths.
 * Pure functions, no DOM. Loaded as a classic script in the browser
 * (window.Budget) and with require() in the tests.
 *
 * Entry types:
 *   expense  money you spent                      (out)
 *   loan     money you lent to someone            (out, expected back)
 *   income   money in: a gift, refund, side job   (in)
 *   return   money a borrower paid back           (in, may settle several loans)
 */
(function (root) {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');
  const round2 = (n) => Math.round(n * 100) / 100;

  function ymd(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }
  function parseYmd(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const monthKeyOf = (dateStr) => dateStr.slice(0, 7);
  function daysInMonth(key) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  }
  function previousMonthKey(key) {
    const [y, m] = key.split('-').map(Number);
    return ymd(new Date(y, m - 2, 1)).slice(0, 7);
  }
  const lastOfMonth = (key) => key + '-' + pad(daysInMonth(key));
  function addDays(s, n) {
    const d = parseYmd(s);
    d.setDate(d.getDate() + n);
    return ymd(d);
  }
  // Whole days from a to b (b later is positive). Rounded, so clock changes don't matter.
  const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);

  /* ---------- paydays and pay periods ---------- */

  /*
   * A payday rule: { day: 1–31, weekend: 'same' | 'before' | 'after' }.
   * "day" past the end of a short month means its last day.
   * On a weekend the salary can come the Friday before or the Monday after.
   */
  function paydayIn(y, m, rule) {
    const d = new Date(y, m - 1, Math.min(rule.day, new Date(y, m, 0).getDate()));
    const w = d.getDay();
    if (w === 6 || w === 0) {
      if (rule.weekend === 'after') d.setDate(d.getDate() + (w === 6 ? 2 : 1));
      else if (rule.weekend === 'before') d.setDate(d.getDate() - (w === 6 ? 1 : 2));
    }
    return ymd(d);
  }

  // A period that starts when a salary lands on `start`. It runs until the day
  // before the next expected payday, counted from the payday this salary was meant for,
  // so an early or late salary doesn't shift the next one.
  function periodFrom(start, rule) {
    const s = parseYmd(start);
    let best = null;
    for (let k = -1; k <= 1; k++) {
      const first = new Date(s.getFullYear(), s.getMonth() + k, 1);
      const y = first.getFullYear();
      const m = first.getMonth() + 1;
      const dist = Math.abs(daysBetween(start, paydayIn(y, m, rule)));
      if (!best || dist < best.dist) best = { dist, y, m };
    }
    let { y, m } = best;
    let next;
    do {
      m += 1;
      if (m > 12) { m = 1; y += 1; }
      next = paydayIn(y, m, rule);
    } while (daysBetween(start, next) < 14);
    return { start, end: addDays(next, -1), nextPayday: next };
  }

  // The period today falls in: from the latest expected payday up to today.
  function periodContaining(today, rule) {
    const t = parseYmd(today);
    let p = paydayIn(t.getFullYear(), t.getMonth() + 1, rule);
    if (p > today) {
      const prev = new Date(t.getFullYear(), t.getMonth() - 1, 1);
      p = paydayIn(prev.getFullYear(), prev.getMonth() + 1, rule);
    }
    return periodFrom(p, rule);
  }

  const OUT = { expense: true, loan: true };
  const IN = { income: true, return: true };

  /* ---------- loans ---------- */

  // Every loan with how much has been paid back so far.
  function loanStatus(entries) {
    const loans = {};
    for (const e of entries) if (e.type === 'loan') loans[e.id] = { loan: e, repaid: 0 };
    for (const e of entries) {
      if (e.type !== 'return') continue;
      for (const a of e.allocations || []) if (loans[a.loanId]) loans[a.loanId].repaid += a.amount;
    }
    return Object.values(loans).map((l) => ({
      id: l.loan.id,
      who: l.loan.who || '',
      date: l.loan.date,
      amount: l.loan.amount,
      repaid: round2(l.repaid),
      outstanding: round2(l.loan.amount - l.repaid),
      ts: l.loan.ts || 0,
    }));
  }

  // Loans that still have money owed, oldest first.
  function openLoans(entries) {
    return loanStatus(entries)
      .filter((l) => l.outstanding > 0.004)
      .sort((a, b) => a.date.localeCompare(b.date) || a.ts - b.ts);
  }

  // Split a returned amount over the chosen loans, in the order given.
  // Whatever is left after paying them off is "extra" and simply joins the budget.
  function allocate(amount, chosenLoans) {
    let rest = round2(amount);
    const allocations = [];
    for (const l of chosenLoans) {
      if (rest <= 0) break;
      const a = round2(Math.min(rest, l.outstanding));
      if (a > 0) {
        allocations.push({ loanId: l.id, amount: a });
        rest = round2(rest - a);
      }
    }
    return { allocations, toLoans: round2(amount - rest), extra: rest };
  }

  // Loans to tick automatically: oldest first until the amount is covered.
  function autoSelect(amount, loans) {
    const ids = [];
    let covered = 0;
    for (const l of loans) {
      if (covered >= amount - 0.004) break;
      ids.push(l.id);
      covered += l.outstanding;
    }
    return ids;
  }

  /* ---------- the plan for a period ---------- */

  /*
   * For each day from start to end (both included): its limit, what went out, what came in.
   *
   * A past day's (or today's) limit is
   *     (income + money in up to and including that day − money out before that day)
   *     ÷ days left from that day to the end of the period.
   * Every day after today gets the same projected limit: what is left now,
   * spread evenly over the remaining days. So overspending lowers every later
   * day a little, and spending less raises them.
   */
  function periodPlan(start, end, income, entries, todayStr) {
    const N = daysBetween(start, end) + 1;
    const outBy = new Array(N + 1).fill(0);
    const inBy = new Array(N + 1).fill(0);
    for (const e of entries) {
      if (e.date < start || e.date > end) continue;
      const d = daysBetween(start, e.date) + 1;
      if (OUT[e.type]) outBy[d] += e.amount;
      else if (IN[e.type]) inBy[d] += e.amount;
    }

    // T = today's place in the period (1 = first day); 0 if it hasn't started, N+1 if it is over.
    const T = todayStr < start ? 0 : todayStr > end ? N + 1 : daysBetween(start, todayStr) + 1;
    const lastKnown = Math.min(T, N);

    const days = [];
    let inSum = 0;
    let outSum = 0;
    for (let d = 1; d <= lastKnown; d++) {
      inSum += inBy[d];
      const allow = (income + inSum - outSum) / (N - d + 1);
      outSum += outBy[d];
      days.push(dayRecord(addDays(start, d - 1), d, allow, outBy[d], inBy[d], T));
    }
    const left = income + inSum - outSum; // after everything up to today
    const future = T < N ? left / (N - Math.max(T, 0)) : null;
    for (let d = lastKnown + 1; d <= N; d++) days.push(dayRecord(addDays(start, d - 1), d, future, 0, 0, T));

    const today = T >= 1 && T <= N ? days[T - 1] : null;
    return {
      start,
      end,
      income,
      length: N,
      daysInMonth: N,
      todayIndex: T,
      days,
      today,
      left: round2(left),
      moneyIn: round2(inSum),
      spent: round2(outSum),
      daysLeft: T >= 1 && T <= N ? N - T + 1 : T === 0 ? N : 0,
      tomorrow: future === null ? null : round2(future),
      evenSplit: round2(income / N),
    };
  }

  // A calendar month as a period (1st to last day).
  function monthPlan(key, income, entries, todayStr) {
    return { key, ...periodPlan(key + '-01', lastOfMonth(key), income, entries, todayStr) };
  }

  function dayRecord(date, i, allow, out, inn, T) {
    return {
      day: Number(date.slice(8, 10)),
      index: i,
      date,
      allow,
      spent: round2(out),
      moneyIn: round2(inn),
      left: allow - out,
      over: out > allow + 0.004,
      past: i < T,
      isToday: i === T,
      future: i > T,
    };
  }

  const api = {
    ymd, parseYmd, monthKeyOf, daysInMonth, previousMonthKey, lastOfMonth, addDays, daysBetween, round2,
    loanStatus, openLoans, allocate, autoSelect, monthPlan, periodPlan,
    paydayIn, periodFrom, periodContaining,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Budget = api;
})(typeof window !== 'undefined' ? window : globalThis);
