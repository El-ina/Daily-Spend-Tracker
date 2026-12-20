/*
 * Daily spend: keeping your devices in step.
 *
 * Every device keeps a full copy of your data. To share it, a device encrypts its copy
 * with your sync passphrase and saves it in its own slot on the cloud function.
 * When a device syncs, it downloads every slot, decrypts them and merges them into its copy.
 *
 * Encryption: PBKDF2 (SHA-256, 310,000 rounds) turns the passphrase into a 256-bit key;
 * AES-GCM encrypts the data. The passphrase and the key never leave the device, so the
 * cloud function and Cloudflare only ever see scrambled data.
 *
 * Merging: each entry has an id and a time it last changed. Newer wins, deletions are
 * remembered (as "deleted at" times), and nothing is lost when two devices change
 * different things at the same time.
 */
(function (root) {
  'use strict';

  const ITERATIONS = 310000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const subtle = () => root.crypto.subtle;

  const b64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  /* ---------- encryption ---------- */

  const keys = new Map();
  async function deriveKey(passphrase, salt) {
    const id = passphrase + '\u0000' + b64(salt);
    if (keys.has(id)) return keys.get(id);
    const base = await subtle().importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle().deriveKey(
      { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    keys.set(id, key);
    return key;
  }

  async function encrypt(value, passphrase, salt) {
    const iv = root.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt);
    const data = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value))));
    return JSON.stringify({ v: 1, s: b64(salt), i: b64(iv), c: b64(data) });
  }

  // Throws if the passphrase is wrong or the data was changed.
  async function decrypt(blob, passphrase) {
    const box = JSON.parse(blob);
    if (!box || box.v !== 1) throw new Error('Unknown format');
    const key = await deriveKey(passphrase, unb64(box.s));
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.i) }, key, unb64(box.c));
    return JSON.parse(dec.decode(plain));
  }

  /* ---------- what is shared, and how copies are merged ---------- */

  // Only these parts travel between devices. Revolut connection details stay on each device.
  function shared(data) {
    const r = data.revolut || {};
    return {
      version: 1,
      months: data.months || {},
      payday: data.payday || null,
      entries: data.entries || [],
      deleted: data.deleted || {},
      revolut: { seen: r.seen || {}, rules: r.rules || {} },
    };
  }

  const changedAt = (e) => e.u || e.ts || 0;

  function merge(local, remote) {
    const deleted = { ...(local.deleted || {}) };
    for (const [id, t] of Object.entries(remote.deleted || {})) if (!(deleted[id] >= t)) deleted[id] = t;

    const byId = new Map();
    for (const e of local.entries || []) byId.set(e.id, e);
    for (const e of remote.entries || []) {
      const mine = byId.get(e.id);
      if (!mine || changedAt(e) > changedAt(mine)) byId.set(e.id, e);
    }
    let entries = [...byId.values()].filter((e) => !(deleted[e.id] >= changedAt(e)));

    // Two devices may both have imported the same Revolut payment before syncing: keep one.
    const firstByRid = new Map();
    for (const e of [...entries].sort((a, b) => (a.ts || 0) - (b.ts || 0) || String(a.id).localeCompare(String(b.id)))) {
      if (e.rid && !firstByRid.has(e.rid)) firstByRid.set(e.rid, e.id);
    }
    entries = entries.filter((e) => {
      if (!e.rid || firstByRid.get(e.rid) === e.id) return true;
      deleted[e.id] = Math.max(deleted[e.id] || 0, changedAt(e));
      return false;
    });
    entries.sort((a, b) => (a.ts || 0) - (b.ts || 0));

    const months = { ...(local.months || {}) };
    for (const [k, m] of Object.entries(remote.months || {})) {
      if (!months[k] || (m.u || 0) > (months[k].u || 0)) months[k] = m;
    }

    // Payday: the most recently changed rule wins.
    const lp = local.payday || null;
    const rp = remote.payday || null;
    const payday = !lp ? rp : !rp ? lp : (rp.u || 0) > (lp.u || 0) ? rp : lp;

    const lr = local.revolut || {};
    const rr = remote.revolut || {};
    const revolut = {
      ...lr,
      seen: { ...(rr.seen || {}), ...(lr.seen || {}) },
      rules: { ...(rr.rules || {}), ...(lr.rules || {}) },
    };
    // Anything already reviewed on another device leaves this device's review list.
    const linked = new Set(entries.filter((e) => e.rid).map((e) => e.rid));
    if (revolut.inbox) revolut.inbox = revolut.inbox.filter((t) => !revolut.seen[t.id] && !linked.has(t.id));

    const merged = { ...local, version: 1, months, entries, deleted, revolut };
    if (payday) merged.payday = payday;
    return merged;
  }

  /* ---------- talking to the cloud function ---------- */

  /*
   * opts: {
   *   api(path, method, body)   → Promise of JSON from the cloud function
   *   getData() / setData(data) the app's data
   *   passphrase()              the sync passphrase on this device
   *   deviceId, salt            this device's slot id and key salt (bytes)
   *   onChange(status)          called after every attempt
   * }
   */
  function createClient(opts) {
    const status = { syncing: false, lastSync: null, devices: 0, unreadable: 0, error: null };
    let timer = null;
    let queued = false;
    let running = null;

    async function pull() {
      const res = await opts.api('/vault', 'GET');
      const others = (res.devices || []).filter((d) => d.id !== opts.deviceId);
      let data = opts.getData();
      let readableOthers = 0;
      let unreadable = 0;
      for (const d of res.devices || []) {
        try {
          data = merge(data, await decrypt(d.blob, opts.passphrase()));
          if (d.id !== opts.deviceId) readableOthers++;
        } catch (e) {
          unreadable++;
        }
      }
      // Other devices exist but none can be read: the passphrase is different. Don't save over anything.
      if (others.length && !readableOthers) {
        throw Object.assign(new Error('This passphrase doesn’t match the one on your other devices.'), { wrongPassphrase: true });
      }
      opts.setData(data);
      status.devices = readableOthers + 1;
      status.unreadable = unreadable;
    }

    async function push() {
      const blob = await encrypt(shared(opts.getData()), opts.passphrase(), opts.salt);
      await opts.api('/vault/' + opts.deviceId, 'PUT', { blob });
    }

    // Download and merge everything, then upload this device's merged copy.
    function syncNow() {
      if (running) { queued = true; return running; }
      clearTimeout(timer);
      status.syncing = true;
      opts.onChange(status);
      running = (async () => {
        try {
          await pull();
          await push();
          status.lastSync = new Date().toISOString();
          status.error = null;
          status.wrongPassphrase = false;
        } catch (e) {
          status.error = e.wrongPassphrase ? e.message
            : e.message === 'Failed to fetch' ? 'Could not reach the cloud function.' : e.message;
          status.wrongPassphrase = !!e.wrongPassphrase;
        } finally {
          status.syncing = false;
          running = null;
          opts.onChange(status);
          if (queued) { queued = false; later(); }
        }
        return status;
      })();
      return running;
    }

    // After a change: wait a moment so a burst of edits becomes one upload.
    function later(ms = 2500) {
      clearTimeout(timer);
      timer = setTimeout(syncNow, ms);
    }

    return { status, syncNow, later, pull, push };
  }

  const api = { encrypt, decrypt, shared, merge, createClient, ITERATIONS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sync = api;
})(typeof window !== 'undefined' ? window : globalThis);
