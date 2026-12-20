/*
 * Daily spend: saving data in this browser (localStorage).
 * Shape: { version: 1, months: { "2026-12": { income, currency } }, entries: [...] }
 */
(function (root) {
  'use strict';

  const KEY = 'daily-spend:v1';
  let memory = null; // used if localStorage is blocked (e.g. private mode)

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

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  root.Store = { load, save, valid, newId };
})(window);
