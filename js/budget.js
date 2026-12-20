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

  /* ---------- the month plan ---------- */

  /*
   * For each day of the month: its limit, what went out, what came in.
   *
   * A past day's (or today's) limit is
   *     (income + money in up to and including that day − money out before that day)
   *     ÷ days left from that day to the end of the month.
   * Every day after today gets the same projected limit: what is left now,
   * spread evenly over the remaining days. So overspending lowers every later
   * day a little, and spending less raises them.
   */
  function monthPlan(key, income, entries, todayStr) {
    const N = daysInMonth(key);
    const outBy = new Array(N + 1).fill(0);
    const inBy = new Array(N + 1).fill(0);
    for (const e of entries) {
      if (monthKeyOf(e.date) !== key) continue;
      const d = Number(e.date.slice(8, 10));
      if (OUT[e.type]) outBy[d] += e.amount;
      else if (IN[e.type]) inBy[d] += e.amount;
    }

    const todayKey = monthKeyOf(todayStr);
    // T = today's day number; 0 if the month hasn't started, N+1 if it is over.
    const T = todayKey === key ? Number(todayStr.slice(8, 10)) : todayKey > key ? N + 1 : 0;
    const lastKnown = Math.min(T, N);

    const days = [];
    let inSum = 0;
    let outSum = 0;
    for (let d = 1; d <= lastKnown; d++) {
      inSum += inBy[d];
      const allow = (income + inSum - outSum) / (N - d + 1);
      outSum += outBy[d];
      days.push(dayRecord(key, d, allow, outBy[d], inBy[d], T));
    }
    const left = income + inSum - outSum; // after everything up to today
    const future = T < N ? left / (N - Math.max(T, 0)) : null;
    for (let d = lastKnown + 1; d <= N; d++) days.push(dayRecord(key, d, future, 0, 0, T));

    const today = T >= 1 && T <= N ? days[T - 1] : null;
    return {
      key,
      income,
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

  function dayRecord(key, d, allow, out, inn, T) {
    return {
      day: d,
      date: key + '-' + pad(d),
      allow,
      spent: round2(out),
      moneyIn: round2(inn),
      left: allow - out,
      over: out > allow + 0.004,
      past: d < T,
      isToday: d === T,
      future: d > T,
    };
  }

  const api = {
    ymd, parseYmd, monthKeyOf, daysInMonth, previousMonthKey, round2,
    loanStatus, openLoans, allocate, autoSelect, monthPlan,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Budget = api;
})(typeof window !== 'undefined' ? window : globalThis);
