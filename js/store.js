/*
 * Daily spend: saving data in this browser (localStorage).
 * Shape: { version: 1, payday?: { day, weekend, u },
 *          months: { <period key>: { start?, end?, wait?, income, currency, save?, carry?, closed? } },
 *          entries: [...], revolut?: {...} }
 * Period keys are "YYYY-MM" for calendar months made by older versions, and the
 * start date "YYYY-MM-DD" for pay periods.
 * The Revolut access code is kept under its own key so it never ends up in a backup file.
 */
(function (root) {
  'use strict';

  const KEY = 'daily-spend:v1';
  const SECRET_KEY = 'daily-spend:revolut-code';
  let memory = null; // used if localStorage is blocked (e.g. private mode)
  let memorySecret = '';

  function empty() {
    return { version: 1, months: {}, entries: [] };
  }

  function valid(data) {
    return data && typeof data === 'object' && data.months && typeof data.months === 'object' && Array.isArray(data.entries);
  }

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return empty();
      const data = JSON.parse(raw);
      return valid(data) ? data : empty();
    } catch (e) {
      return memory || empty();
    }
  }

  function save(data) {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      memory = data;
      return false;
    }
  }

  function getSecret() {
    try { return localStorage.getItem(SECRET_KEY) || ''; } catch (e) { return memorySecret; }
  }
  function setSecret(value) {
    try {
      if (value) localStorage.setItem(SECRET_KEY, value); else localStorage.removeItem(SECRET_KEY);
    } catch (e) {
      memorySecret = value || '';
    }
  }

  // Small per-device settings that are never synced or backed up.
  const memoryLocal = {};
  function getLocal(key) {
    try { return localStorage.getItem(key) || ''; } catch (e) { return memoryLocal[key] || ''; }
  }
  function setLocal(key, value) {
    try {
      if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
    } catch (e) {
      memoryLocal[key] = value || '';
    }
  }

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  root.Store = { load, save, valid, newId, getSecret, setSecret, getLocal, setLocal };
})(window);
