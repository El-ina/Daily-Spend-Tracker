/*
 * Daily spend: the interface.
 * Reads and writes data through Store, does the maths through Budget,
 * and turns Revolut payments into entries through Revolut.
 */
(function () {
  'use strict';

  const B = window.Budget;
  const R = window.Revolut;
  const $ = (id) => document.getElementById(id);
  const desktop = window.matchMedia('(min-width: 900px)');

  const state = {
    data: Store.load(),
    today: B.ymd(new Date()),
    view: null,             // the pay period on screen (its key)
    selected: null,         // the day shown in the list and opened in the calendar
    entryType: 'expense',
    returnTouched: false,   // has the person ticked loans by hand?
    chosenLoans: new Set(),
    setupMode: 'new',
    setupPeriod: null,      // { start, end } the setup screen is about
    wrapKey: null,          // the period being closed
    arrival: null,          // the day the new salary arrived
    pendingClose: null,     // what to do with the old period, saved when the new one starts
    paydayMode: 'first',
    paydayFrom: 'app',
    draftPayday: null,
    carryChoice: 'yes',
    reviewChoices: {},      // group key → chosen option
    reviewOpen: {},         // group key → its payments are listed
    reviewApart: {},        // payment id → decided on its own, outside its group
    syncing: false,
    lastSyncTry: 0,
  };
  /*
   * Pay periods live in data.months. Older ones are calendar months keyed "YYYY-MM";
   * newer ones are keyed by the day the salary arrived ("YYYY-MM-DD") and carry
   * start and end. A period ends the day before the next one starts. The newest
   * one ends the day before the next expected payday, and if the salary is late
   * it stretches a couple of days at a time until it arrives.
   */
  const GRACE = 2;
  const isMonthKey = (k) => /^\d{4}-\d{2}$/.test(k);
  const monthOf = (key) => (key ? state.data.months[key] : undefined);
  function startOf(key) {
    const m = monthOf(key);
    return (m && m.start) || (isMonthKey(key) ? key + '-01' : key);
  }
  function setupKeys() {
    return Object.keys(state.data.months)
      .filter((k) => state.data.months[k] && state.data.months[k].income > 0)
      .sort((a, b) => startOf(a).localeCompare(startOf(b)));
  }
  function currentKey() {
    const keys = setupKeys().filter((k) => startOf(k) <= state.today);
    return keys.length ? keys[keys.length - 1] : null;
  }
  function nextKeyOf(key) {
    const keys = setupKeys();
    const i = keys.indexOf(key);
    return i >= 0 && startOf(keys[i + 1] || '9999') <= state.today ? keys[i + 1] || null : null;
  }
  function prevKeyOf(key) {
    const keys = setupKeys();
    const i = keys.indexOf(key);
    return i > 0 ? keys[i - 1] : null;
  }
  // The payday rule, or a stand-in until one is set: the day the newest period began.
  function payRule() {
    const p = state.data.payday;
    if (p && p.day) return p;
    const keys = setupKeys();
    return { day: keys.length ? Number(startOf(keys[keys.length - 1]).slice(8, 10)) : 1, weekend: 'same' };
  }
  function plannedEnd(key) {
    const m = monthOf(key);
    return (m && m.end) || (isMonthKey(key) ? B.lastOfMonth(key) : B.periodFrom(startOf(key), payRule()).end);
  }
  function endOf(key) {
    const next = nextKeyOf(key);
    if (next) return B.addDays(startOf(next), -1);
    const planned = plannedEnd(key);
    if (state.today <= planned) return planned;
    const late = B.addDays(planned, GRACE + ((monthOf(key) && monthOf(key).wait) || 0));
    return late > state.today ? late : state.today;
  }
  const isLate = (key) => !nextKeyOf(key) && state.today > plannedEnd(key);
  // Savings come off the top: the app plans only with what's left to spend.
  function savedOf(m) {
    if (!m || !m.save || !(m.save.value > 0)) return 0;
    const v = m.save.mode === 'amt' ? m.save.value : (m.income * m.save.value) / 100;
    return B.round2(Math.min(v, m.income));
  }
  const budgetOf = (m) => m.income - savedOf(m) + (m.carry || 0);
  const isPast = () => state.view !== currentKey();
  const isFullMonth = (s, e) => s.slice(8) === '01' && e === B.lastOfMonth(s.slice(0, 7));
  function rangeLabel(s, e, withYear) {
    if (isFullMonth(s, e)) return monthName(s.slice(0, 7), withYear ? { month: 'long', year: 'numeric' } : { month: 'long' });
    const y = withYear && e.slice(0, 4) !== state.today.slice(0, 4) ? ' ' + e.slice(0, 4) : '';
    return shortDate(s) + ' – ' + shortDate(e) + y;
  }
  const periodLabel = (key, withYear) => rangeLabel(startOf(key), endOf(key), withYear);
  const navLabel = (key) => (isFullMonth(startOf(key), endOf(key)) ? monthShort(startOf(key).slice(0, 7)) : shortDate(startOf(key)));
  const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
  const dayDate = (s) => B.parseYmd(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const rev = () => R.revolutState(state.data);

  /* ---------- formatting ---------- */

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function currency() {
    const m = monthOf(state.view) || monthOf(currentKey()) || monthOf(setupKeys().slice(-1)[0]);
    return (m && m.currency) || 'EUR';
  }
  function money(n, digits = 2, cur = currency()) {
    try {
      return new Intl.NumberFormat('en-IE', {
        style: 'currency', currency: cur, minimumFractionDigits: digits, maximumFractionDigits: digits,
      }).format(n);
    } catch (e) {
      return n.toFixed(digits) + ' ' + cur;
    }
  }
  const moneyShort = (n) => money(Math.round(n), 0);
  const signed = (n) => (n < -0.004 ? '−' : '') + money(Math.abs(n));

  // Glide a money figure from what it showed to its new value.
  function countTo(el, value, from) {
    const start = from !== undefined ? from : el.dataset.v !== undefined ? Number(el.dataset.v) : value;
    el.dataset.v = String(value);
    cancelAnimationFrame(el._raf || 0);
    if (calm.matches || Math.abs(start - value) < 0.005) { el.textContent = signed(value); return; }
    const t0 = performance.now();
    const ms = 450;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = signed(start + (value - start) * e);
      if (k < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }
  const moneyTidy = (n) => money(n, Math.abs(n % 1) > 0.004 ? 2 : 0);

  function parseAmount(text) {
    const cleaned = String(text).replace(/[^\d.,-]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? B.round2(n) : NaN;
  }

  function monthName(key, opts = { month: 'long', year: 'numeric' }) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-GB', opts);
  }
  const monthShort = (key) => monthName(key, { month: 'short' });
  const shortDate = (s) => B.parseYmd(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const longDate = (s) => B.parseYmd(s).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  function timeOf(iso) {
    if (!iso) return '–';
    const d = new Date(iso);
    const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return B.ymd(d) === state.today ? t : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + t;
  }
  function persist() {
    if (!Store.save(state.data)) toast('This browser is not saving data. Export a backup before closing.');
    if (syncOn()) deviceSync.later();
  }

  // Removing an entry leaves a note of when, so other devices delete it too.
  function forget(id) {
    state.data.entries = state.data.entries.filter((e) => e.id !== id);
    state.data.deleted = state.data.deleted || {};
    state.data.deleted[id] = Date.now();
  }

  function planOf(key, extraEntries = [], end = endOf(key)) {
    return B.periodPlan(startOf(key), end, budgetOf(monthOf(key)), state.data.entries.concat(extraEntries), state.today);
  }
  const plan = (extraEntries = [], key = state.view) => planOf(key, extraEntries);

  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  function showScreen(id) {
    const changed = $(id).hidden;
    for (const s of ['welcome', 'join', 'payday', 'wrapup', 'setup', 'revolutScreen', 'app']) $(s).hidden = s !== id;
    // A soft rise when the screen changes; nothing when it is already showing.
    if (changed) {
      const el = $(id);
      el.classList.remove('entering');
      void el.offsetWidth;
      el.classList.add('entering');
      setTimeout(() => el.classList.remove('entering'), 400);
    }
    window.scrollTo(0, 0);
  }

  /* ---------- first visit and payday ---------- */

  // Step bars fill (or empty) from left to right as you move between steps.
  function fillSteps(bar, from, to) {
    const spans = [...bar.children];
    bar.classList.add('instant');
    spans.forEach((s, i) => s.classList.toggle('on', i < from));
    void bar.offsetWidth;
    bar.classList.remove('instant');
    setTimeout(() => spans.forEach((s, i) => s.classList.toggle('on', i < to)), 60);
  }

  function showWelcome() {
    state.lastStep = 0;
    showScreen('welcome');
  }
  $('startFresh').addEventListener('click', () => { state.draftPayday = null; showPayday('first'); });
  $('otherDevice').addEventListener('click', () => { $('joinError').textContent = ''; showScreen('join'); });
  $('joinBack').addEventListener('click', showWelcome);
  $('joinImport').addEventListener('click', () => { $('joinError').textContent = ''; $('importFile').click(); });

  function showPayday(mode, from = 'app') {
    state.paydayMode = mode;
    state.paydayFrom = from;
    if (!state.draftPayday || mode !== 'first') {
      const r = state.data.payday || { day: 1, weekend: 'after' };
      state.draftPayday = { day: r.day, weekend: r.weekend || 'same' };
    }
    $('paydayStep').hidden = mode !== 'first';
    $('paydaySteps').hidden = mode !== 'first';
    $('paydayNext').textContent = mode === 'first' ? 'Next' : 'Save';
    $('paydayError').textContent = '';
    renderPayday();
    showScreen('payday');
    if (mode === 'first') { fillSteps($('paydaySteps'), state.lastStep === 2 ? 2 : 0, 1); state.lastStep = 1; }
  }

  function nextPaydayAfter(today, rule) {
    const t = B.parseYmd(today);
    for (let k = 0; k <= 2; k++) {
      const first = new Date(t.getFullYear(), t.getMonth() + k, 1);
      const p = B.paydayIn(first.getFullYear(), first.getMonth() + 1, rule);
      if (p > today) return p;
    }
    return null;
  }

  function ruleText(r) {
    const when = r.day >= 29 ? ordinal(r.day) + ' (or the last day)' : ordinal(r.day);
    return 'The ' + when + (r.weekend === 'after' ? ', or the Monday after a weekend' : r.weekend === 'before' ? ', or the Friday before a weekend' : '');
  }

  function renderPayday() {
    const r = state.draftPayday;
    let html = '';
    for (let n = 1; n <= 31; n++) html += '<button type="button" data-day="' + n + '" aria-pressed="' + (n === r.day) + '">' + n + '</button>';
    $('paydayGrid').innerHTML = html;
    for (const b of document.querySelectorAll('[data-weekend]')) b.setAttribute('aria-pressed', String(b.dataset.weekend === r.weekend));
    const runs = r.day === 1 ? '1st → end of the month' : ordinal(r.day) + ' → ' + ordinal(r.day - 1);
    const next = nextPaydayAfter(state.today, r);
    $('paydaySummary').textContent = 'On the ' + ordinal(r.day) + ' · periods run ' + runs;
    $('paydayNextOne').textContent = next ? 'Next one: ' + dayDate(next) + '.' : '';
  }
  $('paydayGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-day]');
    if (!b) return;
    state.draftPayday.day = Number(b.dataset.day);
    renderPayday();
  });
  for (const b of document.querySelectorAll('[data-weekend]')) {
    b.addEventListener('click', () => { state.draftPayday.weekend = b.dataset.weekend; renderPayday(); });
  }
  $('paydayBack').addEventListener('click', () => {
    if (state.paydayMode === 'first') showWelcome();
    else if (state.paydayFrom === 'setup') showSetup('edit');
    else showApp();
  });
  $('paydayNext').addEventListener('click', () => {
    if (state.paydayMode === 'first') { showSetup('first'); return; }
    state.data.payday = { ...state.draftPayday, u: Date.now() };
    // The open period now ends the day before the next payday under the new rule.
    const key = currentKey();
    if (key && !nextKeyOf(key)) {
      const m = monthOf(key);
      m.end = B.periodFrom(startOf(key), state.data.payday).end;
      m.wait = 0;
      m.u = Date.now();
    }
    persist();
    toast('Payday saved');
    if (state.paydayFrom === 'setup') showSetup('edit');
    else showApp();
  });
  $('paydaySet').addEventListener('click', () => showPayday('edit', 'app'));
  $('paydayChange').addEventListener('click', () => showPayday('edit', 'setup'));

  /* ---------- salary arrived: close the period ---------- */

  function salaryArrived() {
    const key = currentKey();
    if (!key) return;
    if (startOf(key) >= state.today) { toast('This period only started today. Edit it instead.'); return; }
    state.arrival = state.today;
    state.carryChoice = 'yes';
    showWrapUp(key);
  }
  document.addEventListener('click', (e) => { if (e.target.closest('[data-salary]')) salaryArrived(); });

  $('waitMore').addEventListener('click', () => {
    const m = monthOf(currentKey());
    if (!m) return;
    m.wait = (m.wait || 0) + 2;
    m.u = Date.now();
    persist();
    render();
    toast('Spread over 2 more days', () => { m.wait = Math.max(0, m.wait - 2); m.u = Date.now(); persist(); render(); });
  });

  function showWrapUp(key) {
    state.wrapKey = key;
    const min = B.addDays(startOf(key), 1);
    $('arrivedInput').min = min;
    $('arrivedInput').max = state.today;
    if (!state.arrival || state.arrival < min || state.arrival > state.today) state.arrival = state.today;
    $('arrivedInput').value = state.arrival;
    renderWrapUp();
    showScreen('wrapup');
  }

  function renderWrapUp() {
    const key = state.wrapKey;
    const m = monthOf(key);
    const end = B.addDays(state.arrival, -1);
    const p = planOf(key, [], end);
    const left = p.left;
    const label = rangeLabel(startOf(key), end);
    $('wrapKicker').textContent = label + ' is over';
    countTo($('wrapAmount'), Math.abs(left), $('wrapup').hidden ? 0 : undefined);
    $('wrapAmount').classList.toggle('over', left < 0);
    $('wrapLabel').textContent = left < 0 ? 'over budget' : 'left over';

    const overDays = p.days.filter((d) => d.over).length;
    const available = budgetOf(m) + p.moneyIn;
    const pct = available > 0 ? Math.min(100, (p.spent / available) * 100) : 100;
    $('wrapStats').innerHTML =
      statRow('Income', money(m.income)) +
      (savedOf(m) ? statRow('To savings' + (m.save.mode === 'pct' ? ' (' + m.save.value + '%)' : ''), '−' + money(savedOf(m))) : '') +
      (m.carry ? statRow('From the period before', (m.carry > 0 ? '+' : '−') + money(Math.abs(m.carry))) : '') +
      statRow('Money in and returned', money(p.moneyIn)) +
      statRow('Spent and lent', money(p.spent)) +
      '<div class="bar' + (left < 0 ? ' over' : '') + '"><span style="width:' + pct.toFixed(0) + '%"></span></div>' +
      '<div class="muted small">Over the daily limit on ' + overDays + ' of ' + p.length + ' days</div>';

    const hasChoice = Math.abs(left) >= 0.01;
    $('wrapQuestion').parentElement.hidden = !hasChoice;
    $('wrapQuestion').textContent = left < 0 ? 'How to cover the ' + money(-left) + '?' : 'What to do with the ' + money(left) + '?';
    $('carryYes').textContent = 'Carry over';
    $('carryNo').textContent = left < 0 ? 'Start fresh' : 'Add to savings';
    state.wrapSaved = savedOf(m);
    state.wrapLeft = left;
    state.wrapName = label;
    setCarry(state.carryChoice);

    const loans = B.openLoans(state.data.entries);
    $('wrapOwed').hidden = !loans.length;
    $('wrapOwed').textContent = '';
    if (loans.length) {
      const lbl = document.createElement('div');
      lbl.className = 'muted small';
      lbl.textContent = 'Still owed to you, moves to the new period';
      const names = document.createElement('div');
      names.textContent = loans.map((l) => (l.who || 'Someone') + ' ' + moneyTidy(l.outstanding)).join(' · ');
      const total = document.createElement('div');
      total.className = 'owed-amount';
      total.textContent = moneyTidy(loans.reduce((s, l) => s + l.outstanding, 0));
      const text = document.createElement('div');
      text.append(lbl, names);
      $('wrapOwed').append(text, total);
    }
    $('wrapNext').textContent = 'Next: your new salary';
  }
  const statRow = (a, b) => '<div class="stat"><span class="muted">' + esc(a) + '</span><b>' + esc(b) + '</b></div>';

  function setCarry(v) {
    state.carryChoice = v;
    $('carryYes').setAttribute('aria-pressed', String(v === 'yes'));
    $('carryNo').setAttribute('aria-pressed', String(v === 'no'));
    const saved = (state.wrapSaved || 0) + (v === 'no' && state.wrapLeft > 0 ? state.wrapLeft : 0);
    $('wrapSaved').hidden = !(saved > 0);
    $('wrapSaved').innerHTML = '<span class="muted">Saved in ' + esc(state.wrapName || '') + '</span><b class="gold">' + esc(money(saved)) + '</b>';
  }
  $('carryYes').addEventListener('click', () => setCarry('yes'));
  $('carryNo').addEventListener('click', () => setCarry('no'));
  $('arrivedInput').addEventListener('change', () => {
    const v = $('arrivedInput').value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v) && v >= $('arrivedInput').min && v <= state.today) state.arrival = v;
    renderWrapUp();
  });
  $('wrapBack').addEventListener('click', () => { state.pendingClose = null; showApp(); });
  $('wrapNext').addEventListener('click', () => {
    const key = state.wrapKey;
    const m = monthOf(key);
    const left = B.round2(planOf(key, [], B.addDays(state.arrival, -1)).left);
    // Saved for real only when the new period starts, so "Back" leaves everything as it was.
    state.pendingClose = {
      key,
      arrival: state.arrival,
      label: state.wrapName,
      left,
      carry: state.carryChoice === 'yes' ? left : 0,
      saved: B.round2(savedOf(m) + (state.carryChoice === 'no' && left > 0 ? left : 0)),
    };
    showSetup('new');
  });

  /* ---------- salary and savings: first start, a new period, or "Edit period" ---------- */

  function carryInto() {
    if (state.setupMode === 'edit') {
      const key = currentKey();
      const m = monthOf(key);
      const prev = prevKeyOf(key);
      return { amount: (m && m.carry) || 0, label: prev ? rangeLabel(startOf(prev), B.addDays(startOf(key), -1)) : 'last period' };
    }
    if (state.setupMode === 'new' && state.pendingClose) return { amount: state.pendingClose.carry || 0, label: state.pendingClose.label };
    return { amount: 0, label: '' };
  }

  function showSetup(mode) {
    state.setupMode = mode;
    const key = currentKey();
    const per = mode === 'first' ? B.periodContaining(state.today, state.draftPayday)
      : mode === 'new' ? B.periodFrom(state.pendingClose.arrival, payRule())
      : { start: startOf(key), end: endOf(key) };
    state.setupPeriod = per;
    const prev = mode === 'new' ? state.pendingClose.key : null;
    const base = (mode === 'edit' && monthOf(key)) || (prev && monthOf(prev)) || {};
    const span = rangeLabel(per.start, per.end, true);
    $('setupSteps').hidden = mode !== 'first';
    // New-user steps share one column with the payday step, so nothing jumps between them.
    document.querySelector('#setup .setup-body').classList.toggle('onboard', mode === 'first');
    $('setupTitle').classList.toggle('step-title', mode === 'first');
    document.querySelector('#setup .topbar').hidden = mode === 'first';
    $('setupKicker').hidden = mode === 'first';
    $('setupKicker').textContent = mode === 'edit' ? 'Edit period' : 'New pay period';
    $('setupTitle').textContent = mode === 'first' ? 'How much is your salary?' : span;
    $('setupLead').textContent = mode === 'first' ? 'Net, after tax.'
      : mode === 'new' ? 'Salary arrived ' + (per.start === state.today ? 'today' : 'on ' + shortDate(per.start)) + ' · next one expected around ' + shortDate(B.addDays(per.end, 1)) + '.'
      : 'Your net salary for this period.';
    $('setupSubmit').textContent = mode === 'edit' ? 'Save' : mode === 'new' ? 'Start new period' : 'Start';
    $('setupCancel').hidden = mode === 'first';
    $('setupCancel').textContent = mode === 'new' ? 'Back' : 'Cancel';
    $('incomeInput').value = base.income ? base.income.toFixed(2) : '';
    $('currencyInput').value = base.currency || 'EUR';
    setSaveMode((base.save && base.save.mode) || 'pct');
    $('saveInput').value = base.save && base.save.value > 0 ? String(base.save.value) : '';
    $('incomeHint').hidden = !(mode === 'new' && base.income);
    $('incomeHint').textContent = 'Same as last time · change it if it differs';
    $('paydayRow').hidden = mode !== 'edit';
    $('paydayText').textContent = state.data.payday ? ruleText(state.data.payday) : 'Not set yet';
    $('periodLine').hidden = mode === 'edit';
    $('periodLineLabel').textContent = mode === 'first' ? 'Your current period' : 'This period';
    const n = B.daysBetween(per.start, per.end) + 1;
    $('periodLineText').textContent = rangeLabel(per.start, per.end) + ' · ' + n + ' days';
    $('setupNote').hidden = !(mode === 'first' && per.start < state.today);
    $('setupNote').textContent = 'Spent something since ' + shortDate(per.start) + '? Add it on the calendar after you start.';
    $('setupError').textContent = '';
    showScreen('setup');
    renderPreview();
    if (mode === 'first') { fillSteps($('setupStepBar'), 1, 2); state.lastStep = 2; }
  }
  $('setupBack').addEventListener('click', () => showPayday('first'));

  // Size a field to exactly fit what's in it (or its grey hint), so the unit sits right beside it.
  const measure = document.createElement('canvas').getContext('2d');
  function fitToText(input) {
    const cs = getComputedStyle(input);
    measure.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const text = input.value || input.placeholder || '0';
    input.style.width = Math.ceil(measure.measureText(text).width) + 6 + 'px';
  }

  function setSaveMode(mode) {
    state.saveMode = mode;
    for (const b of document.querySelectorAll('[data-save]')) b.setAttribute('aria-pressed', String(b.dataset.save === mode));
    $('saveBefore').hidden = mode !== 'amt';
    $('saveAfter').hidden = mode !== 'pct';
    $('saveInput').placeholder = mode === 'pct' ? '0' : '0.00';
    fitToText($('saveInput'));
  }
  function draftSave() {
    const raw = $('saveInput').value.trim();
    const value = raw ? parseAmount(raw) : 0;
    return { mode: state.saveMode, value: Number.isFinite(value) && value > 0 ? value : 0 };
  }

  function renderPreview() {
    const per = state.setupPeriod;
    if (!per) return;
    const N = B.daysBetween(per.start, per.end) + 1;
    const carry = carryInto();
    const income = parseAmount($('incomeInput').value);
    const cur = $('currencyInput').value;
    fitToText($('saveInput'));
    const save = draftSave();
    const saved = income > 0 ? savedOf({ income, save }) : 0;
    const daily = income > 0 ? (income - saved + carry.amount) / N : 0;

    try { $('saveBefore').textContent = (0).toLocaleString('en-IE', { style: 'currency', currency: cur }).replace(/[\d.,\s]/g, '') || cur; } catch (e) { $('saveBefore').textContent = cur; }
    $('saveEq').textContent = !(income > 0) || !save.value ? ''
      : save.mode === 'pct' ? '= ' + money(saved, 2, cur)
      : '= ' + Math.round((saved / income) * 100) + '% of your income';
    $('previewSplit').hidden = !(saved > 0);
    if (saved > 0) {
      $('pvSave').textContent = money(saved, 2, cur);
      $('pvSpend').textContent = money(income - saved, 2, cur);
    }

    $('carryRow').hidden = !carry.amount;
    if (carry.amount) {
      $('carryRow').innerHTML = '<span class="muted">' + esc(carry.amount > 0 ? 'Left over from ' : 'Taken from ') + esc(carry.label || 'last period') +
        '</span><b>' + esc((carry.amount > 0 ? '+' : '−') + money(Math.abs(carry.amount), 2, cur)) + '</b>';
    }
    const text = money(daily, 2, cur);
    $('previewDaily').textContent = text;
    const lead = (B.parseYmd(per.start).getDay() + 6) % 7;
    const dows = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => '<span class="dow">' + d + '</span>').join('');
    let cells = '<span class="blank"></span>'.repeat(lead);
    for (let i = 0; i < N; i++) {
      const date = B.addDays(per.start, i);
      const d = Number(date.slice(8, 10));
      const mon = d === 1 && i > 0 ? '<i>' + esc(monthShort(date.slice(0, 7))) + '</i>&nbsp;' : '';
      cells += '<span class="pday' + (date === state.today ? ' now' : '') + '"><b>' + mon + d + '</b><em>' + esc(text) + '</em></span>';
    }
    $('previewGrid').innerHTML = dows + cells;
  }

  $('incomeInput').addEventListener('input', renderPreview);
  $('saveInput').addEventListener('input', () => { state.saveTyped = {}; renderPreview(); });
  for (const b of document.querySelectorAll('[data-save]')) {
    b.addEventListener('click', () => {
      if (b.dataset.save === state.saveMode) return;
      // Keep the same money when switching: 10% of €2,000 becomes €200, and back.
      const income = parseAmount($('incomeInput').value);
      const saved = income > 0 ? savedOf({ income, save: draftSave() }) : 0;
      const target = b.dataset.save;
      // Remember exactly what was typed, so switching back and forth never drifts by a rounding cent.
      state.saveTyped = state.saveTyped || {};
      state.saveTyped[state.saveMode] = $('saveInput').value;
      setSaveMode(target);
      const earlier = state.saveTyped[target];
      const earlierSaved = earlier ? savedOf({ income, save: { mode: target, value: parseAmount(earlier) } }) : null;
      if (earlier && earlierSaved !== null && Math.abs(earlierSaved - saved) <= income * 0.0001 + 0.01) $('saveInput').value = earlier;
      else if (saved > 0) $('saveInput').value = target === 'amt' ? saved.toFixed(2) : String(B.round2((saved / income) * 100));
      renderPreview();
    });
  }
  $('currencyInput').addEventListener('change', renderPreview);
  $('setupCancel').addEventListener('click', () => {
    if (state.setupMode === 'new') showWrapUp(state.pendingClose.key);
    else showApp();
  });

  $('setupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const income = parseAmount($('incomeInput').value);
    if (!(income > 0)) {
      $('setupError').textContent = 'Enter your net salary.';
      $('incomeInput').focus();
      return;
    }
    const save = draftSave();
    if (save.mode === 'pct' && save.value > 100) { $('setupError').textContent = 'Savings can be at most 100% of your income.'; $('saveInput').focus(); return; }
    if (save.mode === 'amt' && save.value > income) { $('setupError').textContent = 'Savings can’t be more than your income.'; $('saveInput').focus(); return; }
    const now = Date.now();
    const cur = $('currencyInput').value;
    const per = state.setupPeriod;
    let key;
    if (state.setupMode === 'edit') {
      key = currentKey();
      state.data.months[key] = { ...monthOf(key), income, save, currency: cur, u: now };
    } else {
      if (state.setupMode === 'first') state.data.payday = { ...state.draftPayday, u: now };
      let carry = 0;
      if (state.setupMode === 'new') {
        const pc = state.pendingClose;
        const old = monthOf(pc.key);
        old.closed = { left: pc.left, carry: pc.carry, saved: pc.saved, arrival: pc.arrival };
        old.u = now;
        carry = pc.carry;
        state.pendingClose = null;
      }
      key = per.start;
      state.data.months[key] = { start: per.start, end: per.end, income, save, currency: cur, carry, u: now };
    }
    persist();
    state.view = key;
    state.selected = null;
    showApp();
    syncAll(false);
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
  $('importBtn').addEventListener('click', () => { $('backupError').textContent = ''; $('importFile').click(); });
  $('importFile').addEventListener('change', async () => {
    const file = $('importFile').files[0];
    $('importFile').value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Store.valid(data)) throw new Error('not a backup');
      // Only ask when there is something here to lose.
      const hasData = setupKeys().length > 0 || state.data.entries.length > 0;
      if (hasData && !window.confirm('Replace everything saved in this browser with this backup?')) return;
      state.data = data;
      persist();
      state.view = null;
      state.selected = null;
      start();
      if (!$('app').hidden) toast('Backup imported');
    } catch (err) {
      $(!$('join').hidden ? 'joinError' : 'backupError').textContent = 'That file is not a Daily spend backup.';
    }
  });

  /* ---------- main view ---------- */

  function showApp() {
    if ($('app').hidden) state.filledView = null;
    if (!state.view || !monthOf(state.view)) state.view = currentKey();
    showScreen('app');
    pickDefaultDay();
    resetEntryForm();
    render();
  }

  function pickDefaultDay() {
    const s = startOf(state.view);
    const e = endOf(state.view);
    if (state.selected && state.selected >= s && state.selected <= e) return;
    state.selected = isPast() ? e : state.today;
  }

  $('editMonthBtn').addEventListener('click', () => showSetup('edit'));
  $('prevMonth').addEventListener('click', () => goMonth(-1));
  $('nextMonth').addEventListener('click', () => goMonth(1));
  function goMonth(step) {
    const keys = setupKeys().filter((k) => startOf(k) <= state.today);
    const i = keys.indexOf(state.view);
    const target = keys[i + step];
    if (!target) return;
    state.view = target;
    state.selected = null;
    pickDefaultDay();
    closeSheet();
    render();
  }

  function render() {
    const p = plan();
    const past = isPast();
    const loans = B.openLoans(state.data.entries);
    const inbox = rev().inbox;
    document.body.classList.toggle('past-view', past);
    document.body.classList.toggle('has-loans', loans.length > 0);
    document.body.classList.toggle('has-review', inbox.length > 0 && !past);

    $('monthTitle').textContent = periodLabel(state.view, true);
    const keys = setupKeys().filter((k) => startOf(k) <= state.today);
    const i = keys.indexOf(state.view);
    $('prevMonth').hidden = i <= 0;
    $('nextMonth').hidden = i < 0 || i >= keys.length - 1;
    if (i > 0) $('prevMonth').textContent = '‹ ' + navLabel(keys[i - 1]);
    if (i >= 0 && i < keys.length - 1) $('nextMonth').textContent = navLabel(keys[i + 1]) + ' ›';
    $('monthLeft').innerHTML = past
      ? 'Period closed'
      : '<span class="d-only">Left <b>' + esc(money(p.left, 0)) + '</b> for </span>' +
        p.daysLeft + (p.daysLeft === 1 ? ' day' : ' days') + '<span class="m-only"> left</span>';

    const m = monthOf(state.view);
    const saved = savedOf(m);
    $('splitChips').hidden = !(saved > 0);
    if (saved > 0) {
      $('splitChips').innerHTML = '<span class="chip gold">' + esc(moneyTidy(saved)) + ' to savings</span>' +
        '<span class="chip">' + esc(moneyTidy(m.income - saved)) + ' to spend</span>';
    }

    const late = !past && isLate(state.view);
    $('lateCard').hidden = !late;
    if (late) {
      const expected = B.addDays(plannedEnd(state.view), 1);
      $('lateText').textContent = 'It was expected ' + (expected === state.today ? 'today' : 'on ' + dayDate(expected)) + '. Until it arrives, the ' +
        money(Math.max(p.left, 0)) + ' left is spread over ' + p.daysLeft + (p.daysLeft === 1 ? ' day' : ' days') + '.';
    }
    $('paydayCard').hidden = past || !!state.data.payday;
    $('salaryLink').hidden = past || late || startOf(state.view) >= state.today;
    $('salaryLink').textContent = state.today < B.addDays(plannedEnd(state.view), 1) ? 'Salary arrived early' : 'Salary arrived';

    renderCalendar(p);
    renderToday(p);
    renderDay();
    renderOwed(loans);
    renderRevolutLink();
    renderBanner(inbox);
    renderReview();
    if (!past) {
      renderEntryPreview();
      renderReturn(loans);
    }
  }

  function renderCalendar(p) {
    const lead = (B.parseYmd(startOf(state.view)).getDay() + 6) % 7;
    const cells = new Array(lead).fill(null).concat(p.days);
    while (cells.length % 7) cells.push(null);

    let html = '';
    for (let i = 0; i < cells.length; i += 7) {
      const week = cells.slice(i, i + 7);
      const open = week.some((c) => c && c.date === state.selected);
      const first = (week.find((c) => c) || {}).date;
      // Animate a week only when it opens, not every time the calendar redraws.
      const opening = open && first !== state.openWeek;
      if (open) state.openWeek = first;
      html += '<div class="week' + (open ? ' open' : '') + (opening ? ' opening' : '') + '">' + week.map(dayCell).join('') + '</div>';
    }
    $('calendar').innerHTML = html;
    // The day bars fill once when a period comes into view, not on every redraw.
    const fill = state.filledView !== state.view;
    state.filledView = state.view;
    $('calendar').classList.toggle('filling', fill);
    if (fill) setTimeout(() => $('calendar').classList.remove('filling'), 1200);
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
      '<span class="n">' + (c.day === 1 && c.index > 1 ? '<i>' + esc(monthShort(c.date.slice(0, 7))) + '</i> ' : '') + c.day + '</span>' +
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
    if (!isPast() && state.selected <= state.today) $('dateInput').value = state.selected;
    render();
  });

  function renderToday(p) {
    const card = $('todayCard');
    card.classList.remove('over');
    if (isPast()) {
      $('todayLabel').textContent = 'Left at the end';
      countTo($('todayAmount'), p.left);
      $('todaySub').textContent = 'of ' + money(budgetOf(monthOf(state.view)) + p.moneyIn);
      card.classList.toggle('over', p.left < 0);
      return;
    }
    $('todayLabel').textContent = 'Left today';
    const t = p.today;
    if (!t) return;
    if (t.allow <= 0) {
      countTo($('todayAmount'), 0);
      $('todaySub').textContent = 'Budget used up: ' + money(-p.left) + ' over';
      card.classList.add('over');
    } else if (t.left >= 0) {
      countTo($('todayAmount'), t.left);
      $('todaySub').textContent = 'of ' + money(t.allow);
    } else {
      countTo($('todayAmount'), t.left);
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
      if (e.id === state.fresh) li.className = 'new';
      const text = document.createElement('div');
      text.className = 'what';
      const t = document.createElement('span');
      t.textContent = title;
      if (e.rid) {
        const badge = document.createElement('span');
        badge.className = 'src';
        badge.textContent = ' · Revolut';
        t.appendChild(badge);
      }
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
    state.fresh = null;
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
    forget(id);
    state.chosenLoans.delete(id);
    persist();
    render();
    toast('Deleted ' + money(entry.amount), () => {
      entry.u = Date.now();
      if (state.data.deleted) delete state.data.deleted[id];
      state.data.entries.splice(Math.min(index, state.data.entries.length), 0, entry);
      persist();
      render();
    });
  }

  function renderOwed(loans) {
    const total = loans.reduce((s, l) => s + l.outstanding, 0);
    $('owedAmount').textContent = moneyTidy(total);
    $('owedNote').textContent = moneyTidy(total) + ' owed';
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
    const from = currentKey() ? startOf(currentKey()) : state.today;
    $('dateInput').min = from;
    $('dateInput').max = state.today;
    $('dateInput').value = state.selected && state.selected >= from && state.selected <= state.today ? state.selected : state.today;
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
    $('entrySubmit').textContent = state.entryType === 'loan' && e.amount > 0 ? 'Add loan of ' + money(e.amount) : TYPES[state.entryType].submit;
    const out = $('entryPreview');
    if (isPast() || !monthOf(currentKey()) || !(e.amount > 0) || !validDate(e.date)) { out.textContent = ''; return; }
    const before = plan([], currentKey());
    const after = plan([e], currentKey());
    if (before.tomorrow !== null) {
      out.innerHTML = 'From tomorrow: <b>' + esc(money(Math.max(before.tomorrow, 0))) + '</b> → <b>' + esc(money(Math.max(after.tomorrow, 0))) + '</b> a day';
    } else {
      out.innerHTML = 'Left today: <b>' + esc(money(before.today.left)) + '</b> → <b>' + esc(money(after.today.left)) + '</b>';
    }
  }

  function validDate(d) {
    return /^\d{4}-\d{2}-\d{2}$/.test(d) && !!currentKey() && d >= startOf(currentKey()) && d <= state.today;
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
    if (!validDate(e.date)) { err.textContent = 'Pick a day from ' + shortDate(startOf(currentKey())) + ' up to today.'; $('dateInput').focus(); return; }
    err.textContent = '';
    state.data.entries.push(e);
    persist();
    state.selected = e.date;
    state.fresh = e.id;
    closeSheet();
    $('amountInput').value = '';
    $('noteInput').value = '';
    render();
    toast('Added ' + money(e.amount), () => {
      forget(e.id);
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
    if (!(amount > 0) || !monthOf(currentKey())) {
      summary.innerHTML = '';
      submit.textContent = 'Confirm';
      return;
    }
    const r = B.allocate(amount, loans.filter((l) => state.chosenLoans.has(l.id)));
    const before = plan([], currentKey());
    const after = plan([{ type: 'return', date: state.today, amount, allocations: r.allocations }], currentKey());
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
      forget(e.id);
      persist();
      render();
    });
  });

  /* ---------- Revolut: review ---------- */

  function reviewGroups() {
    const r = rev();
    const suggestions = R.suggestAll(r.inbox, { entries: state.data.entries, rules: r.rules, money });
    const txById = {};
    for (const t of r.inbox) txById[t.id] = t;
    return { groups: R.group(r.inbox, suggestions, state.reviewApart), txById };
  }

  function renderBanner(inbox) {
    const show = inbox.length > 0 && !isPast();
    $('revBanner').hidden = !show;
    if (!show) return;
    $('revBannerTitle').textContent = inbox.length + ' new from Revolut';
    $('revBannerSub').textContent = rev().status && rev().status.lastSync ? 'Synced at ' + timeOf(rev().status.lastSync) : '';
  }

  function renderReview() {
    const list = $('reviewList');
    if (!rev().inbox.length || isPast()) { list.textContent = ''; return; }
    const { groups, txById } = reviewGroups();
    list.textContent = '';
    let added = 0;
    let skipped = 0;
    for (const g of groups) {
      const pick = g.options.includes(state.reviewChoices[g.key]) ? state.reviewChoices[g.key] : g.pick;
      if (pick === 'ignore' || pick === 'own' || pick === 'same') skipped += g.ids.length; else added += g.ids.length;

      const item = document.createElement('div');
      item.className = 'rev-item';
      const head = document.createElement('div');
      head.className = 'rev-item-head';
      const left = document.createElement('div');
      const name = document.createElement('div');
      name.className = 'strong';
      name.textContent = g.name;
      const meta = document.createElement('div');
      meta.className = 'muted small';
      const when = g.first === g.last ? shortDate(g.first) : shortDate(g.first) + ' – ' + shortDate(g.last);
      meta.textContent = g.ids.length > 1 ? g.ids.length + ' payments · ' + when : when;
      left.append(name, meta);
      const amt = document.createElement('div');
      amt.className = 'amt' + (g.dir === 'in' ? ' plus' : '');
      amt.textContent = (g.dir === 'in' ? '+' : '') + money(g.total);
      head.append(left, amt);
      item.appendChild(head);
      if (g.note) {
        const note = document.createElement('div');
        note.className = 'rev-note';
        note.textContent = g.note;
        item.appendChild(note);
      }
      const seg = document.createElement('div');
      seg.className = 'seg small-seg';
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'What is ' + g.name + '?');
      for (const o of g.options) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = R.LABELS[o];
        b.setAttribute('aria-pressed', String(o === pick));
        b.addEventListener('click', () => { state.reviewChoices[g.key] = o; renderReview(); });
        seg.appendChild(b);
      }
      item.appendChild(seg);

      // A group can be opened to see each payment, and any of them taken out to decide on its own.
      if (g.ids.length > 1) {
        const open = !!state.reviewOpen[g.key];
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'btn link rev-toggle';
        toggle.setAttribute('aria-expanded', String(open));
        toggle.textContent = (open ? 'Hide ' : 'Show ') + g.ids.length + ' payments';
        toggle.addEventListener('click', () => { state.reviewOpen[g.key] = !open; renderReview(); });
        item.appendChild(toggle);
        if (open) {
          const ul = document.createElement('ul');
          ul.className = 'rev-payments';
          for (const id of g.ids.slice().sort((a, b) => (txById[a].date < txById[b].date ? -1 : 1))) {
            const tx = txById[id];
            const li = document.createElement('li');
            const info = document.createElement('div');
            const top = document.createElement('div');
            top.textContent = shortDate(tx.date);
            const desc = (tx.text || '').trim();
            info.appendChild(top);
            if (desc && desc.toLowerCase() !== (tx.name || '').toLowerCase()) {
              const d = document.createElement('div');
              d.className = 'muted small';
              d.textContent = desc;
              info.appendChild(d);
            }
            const apart = document.createElement('button');
            apart.type = 'button';
            apart.className = 'btn link small';
            apart.textContent = 'Choose separately';
            apart.addEventListener('click', () => { state.reviewApart[id] = true; renderReview(); });
            info.appendChild(apart);
            const a = document.createElement('div');
            a.className = 'amt';
            a.textContent = (tx.dir === 'in' ? '+' : '') + money(tx.amount);
            li.append(info, a);
            ul.appendChild(li);
          }
          item.appendChild(ul);
        }
      }
      list.appendChild(item);
    }
    $('reviewSub').textContent = groups.length < rev().inbox.length ? 'Grouped by place' : 'Choose what each one is';
    $('reviewSave').textContent = 'Save · ' + added + ' added, ' + skipped + ' skipped';
  }

  $('reviewSave').addEventListener('click', () => {
    const { groups } = reviewGroups();
    const choices = {};
    for (const g of groups) {
      const pick = g.options.includes(state.reviewChoices[g.key]) ? state.reviewChoices[g.key] : g.pick;
      for (const id of g.ids) choices[id] = pick;
    }
    const result = R.apply(state.data, choices, { money, newId: Store.newId });
    state.reviewChoices = {};
    state.reviewOpen = {};
    state.reviewApart = {};
    persist();
    closeSheet();
    render();
    toast('Saved: ' + result.added + ' added, ' + result.skipped + ' skipped');
  });

  /* ---------- the cloud function: Revolut and device sync ---------- */

  function configured() { return !!(rev().url && Store.getSecret()); }
  var cryptoOk = !!(window.crypto && window.crypto.subtle);
  const friendly = (err) => err.message === 'Failed to fetch' ? 'Could not reach the cloud function. Check the address.' : err.message;

  async function api(path, method = 'GET', body) {
    const base = (rev().url || '').replace(/\/+$/, '');
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: 'Bearer ' + Store.getSecret(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'The cloud function answered ' + res.status + '.');
    return data;
  }

  /* Device sync */

  const PASS_KEY = 'daily-spend:sync-pass';
  const DEVICE_KEY = 'daily-spend:device';
  const SALT_KEY = 'daily-spend:sync-salt';
  function deviceId() {
    let id = Store.getLocal(DEVICE_KEY);
    if (!/^[a-z0-9]{8,40}$/.test(id)) {
      id = (Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).replace(/[^a-z0-9]/g, '').slice(0, 24);
      Store.setLocal(DEVICE_KEY, id);
    }
    return id;
  }
  function deviceSalt() {
    let s = Store.getLocal(SALT_KEY);
    if (!s) {
      const bytes = cryptoOk ? window.crypto.getRandomValues(new Uint8Array(16)) : new Uint8Array(16);
      s = btoa(String.fromCharCode.apply(null, bytes));
      Store.setLocal(SALT_KEY, s);
    }
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  }
  function syncOn() { return cryptoOk && configured() && !!Store.getLocal(PASS_KEY); }

  const deviceSync = window.Sync.createClient({
    api,
    deviceId: deviceId(),
    salt: deviceSalt(),
    passphrase: () => Store.getLocal(PASS_KEY),
    getData: () => state.data,
    setData: (d) => { state.data = d; Store.save(d); },
    onChange: (st) => {
      if (st.wrongPassphrase) Store.setLocal(PASS_KEY, '');
      // Another device may have set up a period already.
      const starting = !$('welcome').hidden || !$('join').hidden || (!$('payday').hidden && state.paydayMode === 'first') || (!$('setup').hidden && state.setupMode === 'first');
      if (starting && !state.joining) { if (currentKey()) chooseScreen(); }
      else if (!$('app').hidden && !st.syncing) render();
      renderRevolutLink();
      if (!$('revolutScreen').hidden) renderSettings();
    },
  });

  function syncDevices() {
    return syncOn() ? deviceSync.syncNow() : Promise.resolve();
  }
  function syncAll(forceRevolut) {
    return syncDevices().then(() => syncRevolut(forceRevolut)).then(() => { if (syncOn()) deviceSync.later(500); });
  }

  /* Revolut */

  async function syncRevolut(force) {
    if (!configured() || state.syncing || !monthOf(currentKey())) return;
    const r = rev();
    if (r.status && r.status.connected === false && !force) return;
    state.syncing = true;
    state.lastSyncTry = Date.now();
    renderRevolutLink();
    try {
      const res = await api('/sync', 'POST', { since: r.start || startOf(currentKey()), force: !!force });
      r.status = res.status;
      r.localError = null;
      const n = R.ingest(state.data, res.transactions || [], { start: r.start, today: state.today, currency: monthOf(currentKey()).currency });
      persist();
      if (n && !$('app').hidden) toast(n + ' new from Revolut');
    } catch (err) {
      r.localError = friendly(err);
      Store.save(state.data);
    } finally {
      state.syncing = false;
      if (!$('app').hidden) render();
      if (!$('revolutScreen').hidden) renderSettings();
    }
  }

  function needsAttention() {
    const s = rev().status;
    if (rev().localError || (s && s.lastError)) return true;
    if (syncOn() && deviceSync.status.error) return true;
    return !!(s && s.connected && s.validUntil && Date.parse(s.validUntil) - Date.now() < 14 * 86400000);
  }

  function renderRevolutLink() {
    const link = $('revolutLink');
    const s = rev().status;
    const revOn = configured() && s && s.connected;
    const busy = state.syncing || deviceSync.status.syncing;
    if (!revOn && !syncOn()) link.textContent = 'Sync & Revolut';
    else if (busy) link.textContent = 'Syncing…';
    else if (needsAttention()) link.textContent = (revOn ? 'Revolut' : 'Sync') + ' · needs attention';
    else if (revOn) link.textContent = 'Revolut · synced ' + timeOf(s.lastSync);
    else link.textContent = 'Synced ' + timeOf(deviceSync.status.lastSync);
    link.classList.toggle('attention', (revOn || syncOn()) && needsAttention());
  }

  function showSettings() {
    const r = rev();
    $('revUrl').value = r.url || '';
    $('revCode').value = Store.getSecret();
    $('revStart').value = r.start || (currentKey() ? startOf(currentKey()) : state.today);
    $('revStart').max = state.today;
    $('syncPass').value = '';
    for (const id of ['cfError', 'syncError', 'backupError']) $(id).textContent = '';
    showScreen('revolutScreen');
    renderSettings();
    if (configured()) {
      api('/status').then((s) => { rev().status = s; rev().localError = null; Store.save(state.data); renderSettings(); })
        .catch((err) => { rev().localError = friendly(err); renderSettings(); });
    }
  }

  function renderSettings() {
    const r = rev();
    const s = r.status || {};
    const ready = configured();
    const joining = !!state.joining && !syncOn();
    $('joinNote').hidden = !joining;
    $('revStatusCard').hidden = joining;
    $('backupCard').hidden = joining;
    if (joining) { $('revRenewCard').hidden = true; $('revDisconnect').hidden = true; }
    $('cfState').textContent = ready ? 'Saved on this device.' : 'Needed for both device sync and Revolut.';

    // Device sync
    const on = syncOn();
    const st = deviceSync.status;
    $('syncForm').hidden = on;
    $('syncOnBox').hidden = !on;
    $('syncDot').classList.toggle('on', on && !st.error);
    $('syncState').textContent = !cryptoOk ? 'Needs the app to be opened over https'
      : on ? (st.syncing ? 'Syncing…' : 'On' + (st.devices ? ' · ' + st.devices + (st.devices === 1 ? ' device' : ' devices') : ''))
      : 'Off';
    $('syncLast').textContent = st.syncing ? 'Syncing…' : timeOf(st.lastSync);
    $('syncOnError').textContent = st.error || (st.unreadable ? st.unreadable + ' device copy could not be read (different passphrase).' : '');
    $('syncOn').disabled = !ready || !cryptoOk;
    if (!ready) $('syncError').textContent = $('syncError').textContent || 'Save the cloud function address and access code first.';
    else if ($('syncError').textContent === 'Save the cloud function address and access code first.') $('syncError').textContent = '';

    // Revolut
    const connected = ready && s.connected;
    $('revState').textContent = connected ? '· connected' : '· not connected';
    $('revDot').classList.toggle('on', !!connected);
    const acc = (s.accounts || []).map((a) => a.currency).filter(Boolean);
    $('revAccount').textContent = connected ? 'Personal account' + (acc.length ? ' · ' + [...new Set(acc)].join(', ') : '') : '';
    $('revLastSync').textContent = connected ? (state.syncing ? 'Checking…' : timeOf(s.lastSync)) : '–';
    $('revError').textContent = r.localError || s.lastError || '';
    $('revSyncNow').hidden = !connected;
    $('revSyncNow').disabled = state.syncing;
    $('revConnect').disabled = !ready;
    $('revConnect').textContent = connected ? 'Reconnect Revolut' : 'Connect Revolut';
    $('revConnect').classList.toggle('primary', !connected);
    $('revConnect').classList.toggle('ghost', !!connected);
    $('revDisconnect').hidden = joining || !connected;

    const until = s.validUntil ? Date.parse(s.validUntil) : null;
    const daysLeft = until ? Math.ceil((until - Date.now()) / 86400000) : null;
    const ending = connected && daysLeft !== null && daysLeft < 14;
    const refused = connected && /renew|refused|ended/i.test(s.lastError || '');
    $('revRenewCard').hidden = joining || !(ending || refused);
    $('revRenewTitle').textContent = (daysLeft !== null && daysLeft <= 0) || refused ? 'Access has ended' : 'Access ends in ' + daysLeft + (daysLeft === 1 ? ' day' : ' days');
  }

  async function startConnect() {
    const startDate = $('revStart').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || startDate > state.today) { $('revError').textContent = 'Pick the first day to import, up to today.'; return; }
    rev().start = startDate;
    persist();
    $('revError').textContent = '';
    $('revConnect').disabled = true;
    $('revRenew').disabled = true;
    try {
      const res = await api('/connect', 'POST', { start: startDate });
      if (!res.url) throw new Error('No approval link came back.');
      window.location.href = res.url;
    } catch (err) {
      $('revError').textContent = friendly(err);
      $('revConnect').disabled = false;
      $('revRenew').disabled = false;
    }
  }

  $('revolutLink').addEventListener('click', showSettings);
  $('joinSync').addEventListener('click', () => { state.joining = true; showSettings(); });
  $('revBack').addEventListener('click', () => {
    if (state.joining) { state.joining = false; showScreen('join'); return; }
    chooseScreen();
  });

  $('cfForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('revUrl').value.trim();
    const code = $('revCode').value.trim();
    if (!/^https:\/\/[^\s/]+/.test(url)) { $('cfError').textContent = 'Enter the address, starting with https://'; return; }
    if (code.length < 16) { $('cfError').textContent = 'The access code should be at least 16 characters.'; return; }
    rev().url = url.replace(/\/+$/, '');
    Store.setSecret(code);
    persist();
    $('cfError').textContent = '';
    try {
      rev().status = await api('/status');
      rev().localError = null;
      Store.save(state.data);
      $('cfState').textContent = 'Saved and working.';
      toast('Cloud function saved');
    } catch (err) {
      $('cfError').textContent = friendly(err);
    }
    renderSettings();
  });

  $('syncForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = $('syncPass').value;
    if (pass.length < 12) { $('syncError').textContent = 'Use at least 12 characters. A few random words work well.'; return; }
    $('syncError').textContent = '';
    Store.setLocal(PASS_KEY, pass);
    $('syncPass').value = '';
    $('syncOn').disabled = true;
    const st = await deviceSync.syncNow();
    $('syncOn').disabled = false;
    if (st && st.wrongPassphrase) {
      $('syncError').textContent = st.error;
    } else if (st && st.error) {
      $('syncError').textContent = st.error;
      Store.setLocal(PASS_KEY, '');
    } else if (state.joining) {
      state.joining = false;
      const ready = chooseScreen();
      toast(ready ? 'Synced from your other device' : st.devices > 1 ? 'Sync on · set up your salary to start' : 'Sync on · no other device has synced yet');
      return;
    } else {
      toast(st && st.devices > 1 ? 'Sync on · merged with your other devices' : 'Sync on');
    }
    renderSettings();
  });
  $('syncNowBtn').addEventListener('click', () => deviceSync.syncNow());
  $('syncOff').addEventListener('click', () => {
    if (!window.confirm('Turn off sync on this device? Your data stays here and on your other devices.')) return;
    Store.setLocal(PASS_KEY, '');
    deviceSync.status.lastSync = null;
    deviceSync.status.error = null;
    renderSettings();
    renderRevolutLink();
  });

  $('revSyncNow').addEventListener('click', () => syncRevolut(true));
  $('revConnect').addEventListener('click', startConnect);
  $('revRenew').addEventListener('click', startConnect);
  $('revDisconnect').addEventListener('click', async () => {
    if (!window.confirm('Disconnect Revolut? Entries already imported stay.')) return;
    try {
      await api('/disconnect', 'POST');
    } catch (err) { /* forget it locally anyway */ }
    const r = rev();
    r.status = { connected: false };
    r.inbox = [];
    r.localError = null;
    persist();
    renderSettings();
    toast('Revolut disconnected');
  });

  // Coming back from approving access in Revolut.
  function handleReturnFromBank() {
    const h = window.location.hash;
    if (!/^#revolut-/.test(h)) return false;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    if (h === '#revolut-connected') {
      toast('Revolut connected');
      rev().status = Object.assign({}, rev().status, { connected: true });
      return 'connected';
    }
    const reason = decodeURIComponent(h.split('=')[1] || '');
    rev().localError = reason === 'expired'
      ? 'The approval took too long or was already used. Try connecting again.'
      : 'Revolut access was not approved (' + reason + ').';
    Store.save(state.data);
    return 'error';
  }

  /* ---------- sheets (phones) ---------- */

  let sheetOpen = null;
  function openSheet(which, type) {
    const sheet = which === 'return' ? $('returnSheet') : which === 'review' ? $('reviewSheet') : $('entrySheet');
    if (which === 'entry') setType(type || state.entryType);
    if (!desktop.matches) {
      closeSheet();
      sheet.classList.add('open');
      $('backdrop').hidden = false;
      document.body.classList.add('locked');
      sheetOpen = sheet;
    } else {
      sheet.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    const focus = which === 'return' ? $('returnAmount') : which === 'review' ? $('reviewSave') : $('amountInput');
    focus.focus({ preventScroll: !desktop.matches });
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
    if (opener) {
      const t = opener.dataset.open;
      openSheet(t === 'return' || t === 'review' ? t : 'entry', t);
    }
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

  // Pick the right screen for today's data. Returns true when a period is ready to use.
  function chooseScreen() {
    const key = currentKey();
    if (!key) { showWelcome(); return false; }
    const m = monthOf(key);
    // Closed on an older version of the app before the next month was set up.
    if (m.closed && !nextKeyOf(key)) {
      const arrival = m.closed.arrival || (state.today > startOf(key) ? state.today : B.addDays(startOf(key), 1));
      state.pendingClose = { key, arrival, label: rangeLabel(startOf(key), B.addDays(arrival, -1)), left: m.closed.left, carry: m.closed.carry, saved: m.closed.saved };
      showSetup('new');
      return false;
    }
    state.view = key;
    showApp();
    return true;
  }

  function start() {
    state.today = B.ymd(new Date());
    const back = handleReturnFromBank();
    if (back === 'error') { showSettings(); return; }
    if (chooseScreen()) syncAll(false);
    else syncDevices();
  }

  setInterval(() => {
    const now = B.ymd(new Date());
    if (now === state.today) return;
    const wasToday = state.selected === state.today;
    const wasCurrent = state.view === currentKey();
    state.today = now;
    if (!currentKey()) { start(); return; }
    if (wasToday) state.selected = now;
    if (wasCurrent) state.view = currentKey();
    pickDefaultDay();
    if (!$('app').hidden) { $('dateInput').max = now; render(); }
  }, 60 * 1000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - state.lastSyncTry > 5 * 60 * 1000) { state.lastSyncTry = Date.now(); syncAll(false); }
  });

  start();
})();
