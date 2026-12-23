/*
 * Daily spend: turning Revolut transactions into entries.
 * Pure functions, no DOM. Works in the browser (window.Revolut) and in the tests.
 *
 * A transaction from the cloud function looks like:
 *   { id, date: 'YYYY-MM-DD', amount: 12.5, dir: 'out' | 'in', name, text, code, currency }
 *
 * Every transaction is shown for review with a suggested choice:
 *   out: expense | loan | ignore            (or same | new | ignore when it matches a manual entry)
 *   in:  income  | return | ignore          (or income | own | ignore for top-ups from your card)
 */
(function (root) {
  'use strict';

  const B = root.Budget || (typeof require === 'function' ? require('./budget.js') : null);

  const LABELS = {
    expense: 'Expense', loan: 'Lent', ignore: 'Ignore',
    income: 'Money in', return: 'Returned', own: 'Own money',
    same: 'Same one', new: 'Add as new',
  };
  // Choices that add nothing to the budget.
  const SKIPS = { ignore: true, own: true, same: true };
  // Choices worth remembering for the next payment from the same place.
  const REMEMBER = { expense: true, ignore: true, own: true, income: true };

  // Moves to and from your Revolut savings (Flexible Cash Funds) never affect spending,
  // so they are skipped automatically and never shown for review.
  const SAVINGS_MOVE = /flexible\s*(cash\s*)?funds?|flexible\s*account/i;
  const isSavingsMove = (tx) => SAVINGS_MOVE.test([tx.name, tx.text, tx.code].join(' '));

  const RX = {
    topup: /top[\s-]?up|from card|card top|added money|money added|deposit from|apple pay top|google pay top/i,
    internal: /vault|savings|pocket|exchang|own account|between accounts|to (eur|usd|gbp|bgn)\b|from (eur|usd|gbp|bgn)\b/i,
    refund: /refund|reversal|cashback|chargeback/i,
  };

  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const keyOf = (tx) => tx.dir + '|' + norm(tx.name);
  const dayDiff = (a, b) => Math.round((B.parseYmd(a) - B.parseYmd(b)) / 86400000);

  /* ---------- matching ---------- */

  // Open loans that belong to the person named in a payment ("Ivan Petrov" ↔ loan to "Ivan").
  function loansFor(name, loans) {
    const words = norm(name).split(' ').filter((w) => w.length > 1);
    return loans.filter((l) => {
      const who = norm(l.who).split(' ').filter((w) => w.length > 1);
      return who.length && who.every((w) => words.includes(w));
    });
  }

  // A manual entry (no Revolut id yet) with the same amount within a day.
  function manualMatch(tx, entries, claimed) {
    const type = tx.dir === 'out' ? ['expense', 'loan'] : ['income'];
    return entries.find((e) =>
      !e.rid && !claimed.has(e.id) && type.includes(e.type) &&
      Math.abs(e.amount - tx.amount) < 0.005 && Math.abs(dayDiff(e.date, tx.date)) <= 1) || null;
  }

  /* ---------- suggestions ---------- */

  /*
   * ctx: { entries, rules, money(n) }
   * Returns { options, pick, note, matchId? }.
   */
  function suggest(tx, ctx, claimed = new Set()) {
    const hay = [tx.name, tx.text, tx.code].join(' ');
    const rule = ctx.rules ? ctx.rules[keyOf(tx)] : null;
    const money = ctx.money || ((n) => n.toFixed(2));

    if (tx.dir === 'out') {
      const match = manualMatch(tx, ctx.entries, claimed);
      if (match) {
        claimed.add(match.id);
        return {
          options: ['same', 'new', 'ignore'], pick: 'same', matchId: match.id,
          note: 'You already logged “' + (match.note || match.who || 'Expense') + ' ' + money(match.amount) + '”.',
        };
      }
      const options = ['expense', 'loan', 'ignore'];
      if (rule && options.includes(rule)) return { options, pick: rule, note: 'Same as last time.' };
      if (RX.internal.test(hay)) return { options, pick: 'ignore', note: 'Money moved within Revolut, not spent.' };
      return { options, pick: 'expense', note: '' };
    }

    // Money coming in
    if (RX.topup.test(hay)) {
      return {
        options: ['income', 'own', 'ignore'], pick: rule === 'income' ? 'income' : 'own',
        note: 'Your own money moving in. Your income already counts it.',
      };
    }
    const loans = B.openLoans(ctx.entries);
    const theirs = loansFor(tx.name, loans);
    const options = loans.length ? ['income', 'return', 'ignore'] : ['income', 'own', 'ignore'];
    if (theirs.length) {
      const owed = theirs.reduce((s, l) => s + l.outstanding, 0);
      return { options, pick: 'return', note: theirs[0].who + ' owes you ' + money(owed) + '.' };
    }
    if (rule && options.includes(rule)) return { options, pick: rule, note: 'Same as last time.' };
    if (RX.internal.test(hay)) return { options, pick: 'ignore', note: 'Money moved within Revolut.' };
    if (RX.refund.test(hay)) return { options, pick: 'income', note: 'Looks like a refund.' };
    return { options, pick: 'income', note: '' };
  }

  // Suggestions for the whole review list, so two payments never claim the same manual entry.
  function suggestAll(inbox, ctx) {
    const claimed = new Set();
    const out = {};
    for (const tx of inbox) out[tx.id] = suggest(tx, ctx, claimed);
    return out;
  }

  /*
   * Group payments from the same place with the same suggestion,
   * so a first sync of a whole month doesn't mean deciding fifty times.
   */
  // `apart` holds ids the person chose to decide on separately.
  function group(inbox, suggestions, apart = {}) {
    const groups = [];
    const byKey = {};
    for (const tx of inbox) {
      const s = suggestions[tx.id];
      const single = s.pick === 'same' || s.pick === 'return' || s.matchId || apart[tx.id];
      const k = single ? 'single:' + tx.id : keyOf(tx) + '|' + s.pick;
      if (!byKey[k]) {
        byKey[k] = { key: k, name: tx.name, dir: tx.dir, ids: [], total: 0, first: tx.date, last: tx.date, options: s.options, pick: s.pick, note: s.note };
        groups.push(byKey[k]);
      }
      const g = byKey[k];
      g.ids.push(tx.id);
      g.total = B.round2(g.total + tx.amount);
      if (tx.date < g.first) g.first = tx.date;
      if (tx.date > g.last) g.last = tx.date;
    }
    return groups;
  }

  /* ---------- bringing transactions in ---------- */

  function revolutState(data) {
    if (!data.revolut) data.revolut = {};
    const r = data.revolut;
    r.seen = r.seen || {};
    r.rules = r.rules || {};
    r.inbox = r.inbox || [];
    return r;
  }

  // Add new transactions to the review list. Returns how many were added.
  function ingest(data, txs, opts) {
    const r = revolutState(data);
    const known = new Set(r.inbox.map((t) => t.id));
    for (const e of data.entries) if (e.rid) known.add(e.rid);
    let added = 0;
    // Clear out any already waiting for review from before this rule existed.
    r.inbox = r.inbox.filter((t) => {
      if (!isSavingsMove(t)) return true;
      r.seen[t.id] = 'ignore';
      return false;
    });
    for (const tx of txs) {
      if (!tx || !tx.id || r.seen[tx.id] || known.has(tx.id)) continue;
      if (isSavingsMove(tx)) { r.seen[tx.id] = 'ignore'; continue; }
      if (!(tx.amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(tx.date || '')) continue;
      if (opts.start && tx.date < opts.start) continue;
      if (opts.today && tx.date > opts.today) continue;
      if (opts.currency && tx.currency && tx.currency !== opts.currency) continue;
      r.inbox.push(tx);
      known.add(tx.id);
      added++;
    }
    r.inbox.sort((a, b) => b.date.localeCompare(a.date));
    return added;
  }

  /*
   * Apply the chosen option for each transaction in the review list.
   * choices: { [txId]: option }. Returns { added, skipped }.
   */
  function apply(data, choices, ctx) {
    const r = revolutState(data);
    const suggestions = suggestAll(r.inbox, { ...ctx, entries: data.entries, rules: r.rules });
    const newId = ctx.newId;
    let added = 0;
    let skipped = 0;
    let ts = Date.now();
    const done = new Set();

    // Oldest first, so returns pay off loans in order.
    const queue = [...r.inbox].sort((a, b) => a.date.localeCompare(b.date));
    for (const tx of queue) {
      const choice = choices[tx.id] || suggestions[tx.id].pick;
      const base = { id: newId(), date: tx.date, amount: B.round2(tx.amount), rid: tx.id, ts: ts++ };
      if (choice === 'same') {
        const match = data.entries.find((e) => e.id === suggestions[tx.id].matchId);
        if (match) { match.rid = tx.id; match.u = Date.now(); }
        skipped++;
      } else if (choice === 'expense' || choice === 'new') {
        data.entries.push({ ...base, type: 'expense', note: tx.name });
        added++;
      } else if (choice === 'loan') {
        data.entries.push({ ...base, type: 'loan', who: tx.name });
        added++;
      } else if (choice === 'income') {
        data.entries.push({ ...base, type: 'income', note: tx.name });
        added++;
      } else if (choice === 'return') {
        const loans = B.openLoans(data.entries);
        const theirs = loansFor(tx.name, loans);
        const { allocations } = B.allocate(tx.amount, theirs.length ? theirs : loans);
        data.entries.push({ ...base, type: 'return', allocations });
        added++;
      } else {
        skipped++;
      }
      r.seen[tx.id] = choice;
      if (REMEMBER[choice]) r.rules[keyOf(tx)] = choice;
      done.add(tx.id);
    }
    r.inbox = r.inbox.filter((t) => !done.has(t.id));
    return { added, skipped };
  }

  // How many of the current choices add something, and how many are skipped.
  function count(choices) {
    let added = 0;
    let skipped = 0;
    for (const c of Object.values(choices)) if (SKIPS[c]) skipped++; else added++;
    return { added, skipped };
  }

  const api = { LABELS, isSavingsMove, keyOf, loansFor, suggest, suggestAll, group, ingest, apply, count, revolutState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Revolut = api;
})(typeof window !== 'undefined' ? window : globalThis);
