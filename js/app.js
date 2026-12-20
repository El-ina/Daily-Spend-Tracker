/*
 * Daily spend: the interface.
 * Reads and writes data through Store, does the maths through Budget.
 */
(function () {
  'use strict';

  const B = window.Budget;
  const $ = (id) => document.getElementById(id);
  const desktop = window.matchMedia('(min-width: 900px)');

  const state = {
    data: Store.load(),
    today: B.ymd(new Date()),
    selected: null,      // the day shown in the list and opened in the calendar
    entryType: 'expense',
    returnTouched: false, // has the person ticked loans by hand?
    chosenLoans: new Set(),
    setupMode: 'new',
  };
  const monthKey = () => state.today.slice(0, 7);
  const month = () => state.data.months[monthKey()];

  /* ---------- formatting ---------- */

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function currency() {
    return (month() && month().currency) || latestMonth().currency || 'EUR';
  }
  function money(n, digits = 2) {
    try {
      return new Intl.NumberFormat('en-IE', {
        style: 'currency', currency: currency(),
        minimumFractionDigits: digits, maximumFractionDigits: digits,
      }).format(n);
    } catch (e) {
      return n.toFixed(digits) + ' ' + currency();
    }
  }
  const moneyShort = (n) => money(Math.round(n), 0);

  function parseAmount(text) {
    const cleaned = String(text).replace(/[^\d.,-]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? B.round2(n) : NaN;
  }

  function monthName(key) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  }
  const shortDate = (s) => B.parseYmd(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const longDate = (s) => B.parseYmd(s).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  function latestMonth() {
    const keys = Object.keys(state.data.months).filter((k) => k <= monthKey()).sort();
    return keys.length ? state.data.months[keys[keys.length - 1]] : {};
  }

  function persist() {
    if (!Store.save(state.data)) toast('This browser is not saving data. Export a backup before closing.');
  }

  function plan(extraEntries = []) {
    return B.monthPlan(monthKey(), month().income, state.data.entries.concat(extraEntries), state.today);
  }

  /* ---------- setup ---------- */

  function showSetup(mode) {
    state.setupMode = mode;
    const key = monthKey();
    const current = state.data.months[key];
    const base = current || latestMonth();
    $('setupKicker').textContent = mode === 'edit' ? 'Edit month' : 'New month';
    $('setupTitle').textContent = monthName(key);
    $('setupSubmit').textContent = mode === 'edit' ? 'Save' : 'Start ' + monthName(key).split(' ')[0];
    $('setupCancel').hidden = mode !== 'edit';
    $('backupBox').hidden = false;
    $('incomeInput').value = base.income ? base.income.toFixed(2) : '';
    $('currencyInput').value = base.currency || 'EUR';
    $('setupError').textContent = '';
    $('app').hidden = true;
    $('setup').hidden = false;
    renderPreview();
    $('incomeInput').focus();
  }

  function renderPreview() {
    const key = monthKey();
    const N = B.daysInMonth(key);
    const income = parseAmount($('incomeInput').value);
    const daily = income > 0 ? income / N : 0;
    const cur = $('currencyInput').value;
    let text;
    try { text = new Intl.NumberFormat('en-IE', { style: 'currency', currency: cur }).format(daily); }
    catch (e) { text = daily.toFixed(2) + ' ' + cur; }
    $('previewDaily').textContent = text;
    const lead = (B.parseYmd(key + '-01').getDay() + 6) % 7;
    const dows = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => '<span class="dow">' + d + '</span>').join('');
    let cells = '<span class="blank"></span>'.repeat(lead);
    for (let d = 1; d <= N; d++) cells += '<span class="pday"><b>' + d + '</b><em>' + esc(text) + '</em></span>';
    $('previewGrid').innerHTML = dows + cells;
  }

  $('incomeInput').addEventListener('input', renderPreview);
  $('currencyInput').addEventListener('change', renderPreview);
  $('setupCancel').addEventListener('click', showApp);

  $('setupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const income = parseAmount($('incomeInput').value);
    if (!(income > 0)) {
      $('setupError').textContent = 'Enter your net income for the month.';
      $('incomeInput').focus();
      return;
    }
    state.data.months[monthKey()] = { income, currency: $('currencyInput').value };
    persist();
    showApp();
  });

  /* ---------- backup ---------- */

  $('exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'daily-spend-backup-' + state.today + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async () => {
    const file = $('importFile').files[0];
    $('importFile').value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Store.valid(data)) throw new Error('not a backup');
      if (!window.confirm('Replace everything saved in this browser with this backup?')) return;
      state.data = data;
      persist();
      start();
    } catch (err) {
      $('setupError').textContent = 'That file is not a Daily spend backup.';
    }
  });

  /* ---------- main view ---------- */

  function showApp() {
    $('setup').hidden = true;
    $('app').hidden = false;
    if (!state.selected || state.selected.slice(0, 7) !== monthKey()) state.selected = state.today;
    resetEntryForm();
    render();
  }

  $('editMonthBtn').addEventListener('click', () => showSetup('edit'));

  function render() {
    const p = plan();
    const loans = B.openLoans(state.data.entries);
    document.body.classList.toggle('has-loans', loans.length > 0);

    $('monthTitle').textContent = monthName(monthKey());
    $('monthLeft').innerHTML =
      '<span class="d-only">Left <b>' + esc(money(p.left, 0)) + '</b> for </span>' +
      p.daysLeft + (p.daysLeft === 1 ? ' day' : ' days') + '<span class="m-only"> left</span>';

    renderCalendar(p);
    renderToday(p);
    renderDay();
    renderOwed(loans);
    renderEntryPreview();
    renderReturn(loans);
  }

  function renderCalendar(p) {
    const key = monthKey();
    const lead = (B.parseYmd(key + '-01').getDay() + 6) % 7;
    const cells = new Array(lead).fill(null).concat(p.days);
    while (cells.length % 7) cells.push(null);

    let html = '';
    for (let i = 0; i < cells.length; i += 7) {
      const week = cells.slice(i, i + 7);
      const open = week.some((c) => c && c.date === state.selected);
      html += '<div class="week' + (open ? ' open' : '') + '">' + week.map(dayCell).join('') + '</div>';
    }
    $('calendar').innerHTML = html;
  }

  function dayCell(c) {
    if (!c) return '<span class="day blank"></span>';
    const known = !c.future;
    const pct = known ? (c.allow > 0 ? Math.min(100, (c.spent / c.allow) * 100) : c.spent > 0 ? 100 : 0) : 0;
    const cls = ['day', c.past ? 'past' : c.isToday ? 'is-today' : 'future'];
    if (known && c.over) cls.push('over');
    if (c.date === state.selected) cls.push('sel');
    const amount = known ? moneyShort(c.spent) : moneyShort(Math.max(c.allow, 0));
    const tag = c.isToday ? 'Today' : c.moneyIn > 0 ? '+' + moneyShort(c.moneyIn) : '';
    const label = longDate(c.date) + (known
      ? ': limit ' + money(Math.max(c.allow, 0)) + ', spent ' + money(c.spent) + (c.over ? ', over' : '')
      : ': limit ' + money(Math.max(c.allow, 0)));
    return '<button type="button" class="' + cls.join(' ') + '" data-date="' + c.date + '" aria-label="' + esc(label) + '"' +
      (c.date === state.selected ? ' aria-current="date"' : '') + '>' +
      '<span class="n">' + c.day + '</span>' +
      '<span class="tag">' + esc(tag) + '</span>' +
      '<span class="dot"></span>' +
      '<span class="vbar"><span style="height:' + pct.toFixed(0) + '%"></span></span>' +
      '<span class="amt">' + esc(amount) + '</span>' +
      '<span class="hbar"><span style="width:' + pct.toFixed(0) + '%"></span></span>' +
      '</button>';
  }

  $('calendar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-date]');
    if (!btn) return;
    state.selected = btn.dataset.date;
    if (state.selected <= state.today) $('dateInput').value = state.selected;
    render();
  });

  function renderToday(p) {
    const card = $('todayCard');
    const t = p.today;
    card.classList.remove('over');
    if (!t) return;
    if (t.allow <= 0) {
      $('todayAmount').textContent = money(0);
      $('todaySub').textContent = 'Month budget used up: ' + money(-p.left) + ' over';
      card.classList.add('over');
    } else if (t.left >= 0) {
      $('todayAmount').textContent = money(t.left);
      $('todaySub').textContent = 'of ' + money(t.allow);
    } else {
      $('todayAmount').textContent = '−' + money(-t.left);
      $('todaySub').textContent = 'over today’s ' + money(t.allow);
      card.classList.add('over');
    }
  }

  /* ---------- the selected day's entries ---------- */

  function renderDay() {
    const date = state.selected;
    $('dayTitle').textContent = date === state.today ? 'Today' : longDate(date);
    const status = {};
    for (const l of B.loanStatus(state.data.entries)) status[l.id] = l;
    const byId = {};
    for (const e of state.data.entries) byId[e.id] = e;

    const items = state.data.entries.filter((e) => e.date === date).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    const list = $('dayList');
    list.textContent = '';
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = date > state.today ? 'Limit for this day: ' + money(Math.max(plan().tomorrow || 0, 0)) : 'Nothing logged';
      list.appendChild(li);
      return;
    }
    for (const e of items) {
      let title, sub = '', sign = '';
      if (e.type === 'expense') title = e.note || 'Expense';
      if (e.type === 'income') { title = e.note ? 'From ' + e.note : 'Money in'; sign = '+'; }
      if (e.type === 'loan') {
        const s = status[e.id];
        title = 'Lent to ' + (e.who || 'someone');
        sub = s && s.outstanding <= 0.004 ? 'Paid back' : s && s.repaid > 0 ? money(s.outstanding) + ' still owed' : 'Owed to you';
      }
      if (e.type === 'return') {
        title = 'Money returned';
        const names = (e.allocations || []).map((a) => (byId[a.loanId] && byId[a.loanId].who) || 'loan');
        const toLoans = (e.allocations || []).reduce((s, a) => s + a.amount, 0);
        const extra = B.round2(e.amount - toLoans);
        sub = (names.length ? 'From ' + names.join(', ') : '') + (extra > 0 ? (names.length ? ' · ' : '') + money(extra) + ' extra' : '');
        sign = '+';
      }
      const li = document.createElement('li');
      const text = document.createElement('div');
      text.className = 'what';
      const t = document.createElement('span');
      t.textContent = title;
      text.appendChild(t);
      if (sub) {
        const s = document.createElement('small');
        s.textContent = sub;
        text.appendChild(s);
      }
      const amt = document.createElement('span');
      amt.className = 'amt' + (sign ? ' plus' : '');
      amt.textContent = sign + money(e.amount);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn link del';
      del.textContent = 'Delete';
      del.setAttribute('aria-label', 'Delete ' + title + ', ' + money(e.amount));
      del.addEventListener('click', () => deleteEntry(e.id));
      li.append(text, amt, del);
      list.appendChild(li);
    }
  }

  function deleteEntry(id) {
    const entry = state.data.entries.find((e) => e.id === id);
    if (!entry) return;
    if (entry.type === 'loan') {
      const s = B.loanStatus(state.data.entries).find((l) => l.id === id);
      if (s && s.repaid > 0) {
        toast('Part of this loan was paid back. Delete that “Money returned” entry first.');
        return;
      }
    }
    const index = state.data.entries.indexOf(entry);
    state.data.entries.splice(index, 1);
    state.chosenLoans.delete(id);
    persist();
    render();
    toast('Deleted ' + money(entry.amount), () => {
      state.data.entries.splice(Math.min(index, state.data.entries.length), 0, entry);
      persist();
      render();
    });
  }

  function renderOwed(loans) {
    const total = loans.reduce((s, l) => s + l.outstanding, 0);
    $('owedAmount').textContent = money(total, total % 1 ? 2 : 0);
    $('owedNote').textContent = money(total, total % 1 ? 2 : 0) + ' owed';
  }

  /* ---------- new entry ---------- */

  const TYPES = {
    expense: { label: 'What for', placeholder: 'Groceries, coffee…', submit: 'Add expense' },
    income: { label: 'From', placeholder: 'Gift, refund, side job…', submit: 'Add money in' },
    loan: { label: 'Lent to', placeholder: 'Name', submit: 'Add loan' },
  };

  function setType(type) {
    state.entryType = type;
    for (const b of document.querySelectorAll('#entryForm [data-type]')) b.setAttribute('aria-pressed', String(b.dataset.type === type));
    $('noteLabel').textContent = TYPES[type].label;
    $('noteInput').placeholder = TYPES[type].placeholder;
    $('entryError').textContent = '';
    renderEntryPreview();
  }

  function resetEntryForm() {
    const key = monthKey();
    $('dateInput').min = key + '-01';
    $('dateInput').max = state.today;
    $('dateInput').value = state.selected && state.selected <= state.today ? state.selected : state.today;
    $('amountInput').value = '';
    $('noteInput').value = '';
    setType(state.entryType);
  }

  function draftEntry() {
    const amount = parseAmount($('amountInput').value);
    const note = $('noteInput').value.trim();
    const e = { id: Store.newId(), type: state.entryType, date: $('dateInput').value, amount, ts: Date.now() };
    if (state.entryType === 'loan') e.who = note;
    else if (note) e.note = note;
    return e;
  }

  function renderEntryPreview() {
    const e = draftEntry();
    const submit = $('entrySubmit');
    submit.textContent = state.entryType === 'loan' && e.amount > 0 ? 'Add loan of ' + money(e.amount) : TYPES[state.entryType].submit;
    const out = $('entryPreview');
    if (!month() || !(e.amount > 0) || !validDate(e.date)) { out.textContent = ''; return; }
    const before = plan();
    const after = plan([e]);
    if (before.tomorrow !== null) {
      out.innerHTML = 'From tomorrow: <b>' + esc(money(Math.max(before.tomorrow, 0))) + '</b> → <b>' + esc(money(Math.max(after.tomorrow, 0))) + '</b> a day';
    } else {
      out.innerHTML = 'Left today: <b>' + esc(money(before.today.left)) + '</b> → <b>' + esc(money(after.today.left)) + '</b>';
    }
  }

  function validDate(d) {
    return /^\d{4}-\d{2}-\d{2}$/.test(d) && d.slice(0, 7) === monthKey() && d <= state.today;
  }

  $('entryForm').addEventListener('click', (e) => {
    const b = e.target.closest('[data-type]');
    if (b) setType(b.dataset.type);
  });
  for (const id of ['amountInput', 'noteInput', 'dateInput']) $(id).addEventListener('input', renderEntryPreview);

  $('entryForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const e = draftEntry();
    const err = $('entryError');
    if (!(e.amount > 0)) { err.textContent = 'Enter an amount above zero.'; $('amountInput').focus(); return; }
    if (e.type === 'loan' && !e.who) { err.textContent = 'Who did you lend it to?'; $('noteInput').focus(); return; }
    if (!validDate(e.date)) { err.textContent = 'Pick a day in ' + monthName(monthKey()).split(' ')[0] + ', up to today.'; $('dateInput').focus(); return; }
    err.textContent = '';
    state.data.entries.push(e);
    persist();
    state.selected = e.date;
    closeSheet();
    $('amountInput').value = '';
    $('noteInput').value = '';
    render();
    toast('Added ' + money(e.amount), () => {
      state.data.entries = state.data.entries.filter((x) => x.id !== e.id);
      persist();
      render();
    });
  });

  /* ---------- money returned ---------- */

  function renderReturn(loans) {
    const amount = parseAmount($('returnAmount').value);
    if (!state.returnTouched) state.chosenLoans = new Set(amount > 0 ? B.autoSelect(amount, loans) : []);
    for (const id of [...state.chosenLoans]) if (!loans.some((l) => l.id === id)) state.chosenLoans.delete(id);

    const list = $('loanList');
    list.textContent = '';
    for (const l of loans) {
      const row = document.createElement('label');
      row.className = 'loan';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = state.chosenLoans.has(l.id);
      box.addEventListener('change', () => {
        state.returnTouched = true;
        if (box.checked) state.chosenLoans.add(l.id); else state.chosenLoans.delete(l.id);
        renderReturn(B.openLoans(state.data.entries));
      });
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = l.who || 'Someone';
      const when = document.createElement('small');
      when.textContent = ' · ' + shortDate(l.date) + (l.repaid > 0 ? ' · part paid' : '');
      who.appendChild(when);
      const amt = document.createElement('span');
      amt.className = 'amt';
      amt.textContent = money(l.outstanding);
      row.append(box, who, amt);
      list.appendChild(row);
    }

    const summary = $('returnSummary');
    const submit = $('returnSubmit');
    if (!(amount > 0) || !month()) {
      summary.innerHTML = '';
      submit.textContent = 'Confirm';
      return;
    }
    const r = B.allocate(amount, loans.filter((l) => state.chosenLoans.has(l.id)));
    const before = plan();
    const after = plan([{ type: 'return', date: state.today, amount, allocations: r.allocations }]);
    summary.innerHTML =
      row2('To loans', money(r.toLoans)) +
      row2('Extra to budget', money(r.extra), 'gold') +
      (before.today ? row2('Today’s limit', money(Math.max(before.today.allow, 0)) + ' → ' + money(Math.max(after.today.allow, 0)), 'line') : '');
    submit.textContent = 'Confirm ' + money(amount) + ' returned';
  }
  const row2 = (a, b, cls = '') => '<div class="' + cls + '"><span>' + esc(a) + '</span><b>' + esc(b) + '</b></div>';

  $('returnAmount').addEventListener('input', () => renderReturn(B.openLoans(state.data.entries)));

  $('returnForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const amount = parseAmount($('returnAmount').value);
    if (!(amount > 0)) { $('returnError').textContent = 'Enter the amount you got back.'; $('returnAmount').focus(); return; }
    $('returnError').textContent = '';
    const loans = B.openLoans(state.data.entries);
    const r = B.allocate(amount, loans.filter((l) => state.chosenLoans.has(l.id)));
    const e = { id: Store.newId(), type: 'return', date: state.today, amount, allocations: r.allocations, ts: Date.now() };
    state.data.entries.push(e);
    persist();
    $('returnAmount').value = '';
    state.returnTouched = false;
    state.chosenLoans.clear();
    state.selected = state.today;
    closeSheet();
    render();
    toast(money(amount) + ' added to your budget', () => {
      state.data.entries = state.data.entries.filter((x) => x.id !== e.id);
      persist();
      render();
    });
  });

  /* ---------- sheets (phones) ---------- */

  let sheetOpen = null;
  function openSheet(which, type) {
    const sheet = which === 'return' ? $('returnSheet') : $('entrySheet');
    if (which !== 'return') setType(type || state.entryType);
    if (!desktop.matches) {
      closeSheet();
      sheet.classList.add('open');
      $('backdrop').hidden = false;
      document.body.classList.add('locked');
      sheetOpen = sheet;
    } else {
      sheet.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    (which === 'return' ? $('returnAmount') : $('amountInput')).focus({ preventScroll: !desktop.matches ? true : false });
  }
  function closeSheet() {
    if (!sheetOpen) return;
    sheetOpen.classList.remove('open');
    sheetOpen = null;
    $('backdrop').hidden = true;
    document.body.classList.remove('locked');
  }

  document.addEventListener('click', (e) => {
    const opener = e.target.closest('[data-open]');
    if (opener) openSheet(opener.dataset.open === 'return' ? 'return' : 'entry', opener.dataset.open);
    if (e.target.closest('.close-sheet')) closeSheet();
  });
  $('backdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  desktop.addEventListener('change', closeSheet);

  /* ---------- toast ---------- */

  let toastTimer = null;
  let undoFn = null;
  function toast(text, undo) {
    $('toastText').textContent = text;
    undoFn = undo || null;
    $('toastUndo').hidden = !undo;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; undoFn = null; }, 6000);
  }
  $('toastUndo').addEventListener('click', () => {
    if (undoFn) undoFn();
    undoFn = null;
    $('toast').hidden = true;
  });

  /* ---------- start, and keep "today" current ---------- */

  function start() {
    state.today = B.ymd(new Date());
    if (month()) showApp(); else showSetup('new');
  }

  setInterval(() => {
    const now = B.ymd(new Date());
    if (now === state.today) return;
    const wasSelectedToday = state.selected === state.today;
    state.today = now;
    if (!month()) { showSetup('new'); return; }
    if (wasSelectedToday) state.selected = now;
    if (!$('app').hidden) { $('dateInput').max = now; render(); }
  }, 60 * 1000);

  start();
})();
