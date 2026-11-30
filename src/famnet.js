/* 家族ゲーム共通: 合言葉→家族キー、Firebase RTDB の REST/SSE クライアント、木の操作、参加中の一覧。
 * 家族ホールデム（../../ポーカー/src/net.js, commit 9980293）から共通部分だけを取り出したもの。元は短歌（../../ゲーム/src/core.js）。
 * 新しいゲームには tools/new_game.cjs が src/famnet.js として写す。ブラウザでは window.FAMNET、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;

  // ---- 合言葉 → 家族キー（全ゲーム共通。データは {家族キー}/{ゲームの id} 以下） ----
  const FAMILY_SALT = 'tsunagiuta-v1:';
  const enc = (s) => new TextEncoder().encode(s);
  const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  async function familyKey(pass) {
    return 'f_' + hex(await root.crypto.subtle.digest('SHA-256', enc(FAMILY_SALT + String(pass).normalize('NFC').trim()))).slice(0, 32);
  }

  // ---- 木の操作（SSE の put / patch） ----
  function splitPath(path) { return String(path || '/').split('/').filter(Boolean); }
  const isEmpty = (v) => v == null || (typeof v === 'object' && Object.keys(v).length === 0);
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  function prune(node) {
    if (!node || typeof node !== 'object') return node;
    for (const k of Object.keys(node)) { node[k] = prune(node[k]); if (isEmpty(node[k])) delete node[k]; }
    return isEmpty(node) ? null : node;
  }
  function applyPut(tree, path, data) {
    const parts = splitPath(path);
    if (parts.length === 0) return data == null ? null : clone(data);
    tree = tree && typeof tree === 'object' ? tree : {};
    let node = tree;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node[parts[i]] || typeof node[parts[i]] !== 'object') node[parts[i]] = {};
      node = node[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (data == null) delete node[last]; else node[last] = clone(data);
    return prune(tree);
  }
  function applyPatch(tree, path, data) {
    for (const k of Object.keys(data || {})) tree = applyPut(tree, (path === '/' ? '' : path) + '/' + k, data[k]);
    return tree;
  }
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (!v || typeof v !== 'object') return [];
    const out = [];
    for (const k of Object.keys(v)) if (/^\d+$/.test(k)) out[Number(k)] = v[k];
    return out;
  }

  /** 番号つきキー（h0, h1… / a0, a1…）を数値順に、0 から最初の欠番の手前まで */
  function seq(obj, prefix) {
    const out = [];
    if (!obj || typeof obj !== 'object') return out;
    for (let i = 0; ; i++) { const v = obj[prefix + i]; if (v == null) break; out.push(v); }
    return out;
  }


  /** 参加中（45秒以内に presence を書いた人）。名前順 */
  function onlinePlayers(tree, now, offset) {
    const ps = (tree && tree.presence) || {};
    const t = now + (offset || 0);
    return Object.keys(ps)
      .filter((pid) => ps[pid] && typeof ps[pid].lastSeen === 'number' && t - ps[pid].lastSeen < 45000)
      .map((pid) => ({ pid, name: String(ps[pid].name || ''), icon: ps[pid].icon || null }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ja') || a.pid.localeCompare(b.pid));
  }

  // ---- REST / SSE クライアント（短歌の写し） ----
  class DeniedError extends Error {}
  class DbClient {
    constructor(baseUrl, key, opts) {
      opts = opts || {};
      this.base = String(baseUrl).replace(/\/+$/, '') + '/' + key;
      this.fetch = opts.fetch || root.fetch.bind(root);
      this.ES = opts.EventSource || root.EventSource;
      this.tree = null; this.es = null; this.ready = false;
    }
    url(path) { return this.base + (path ? '/' + splitPath(path).join('/') : '') + '.json'; }
    listen(onChange, onStatus) {
      this.onChange = onChange; this.onStatus = onStatus || function () {};
      if (this.es) this.es.close();
      const es = new this.ES(this.url(''));
      this.es = es;
      this.lastEvent = Date.now();
      const alive = () => { this.lastEvent = Date.now(); };
      const handle = (type) => (ev) => {
        if (es !== this.es) return;
        alive();
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { this.onStatus('error', 'bad event: ' + ev.data); return; }
        if (!msg) return;
        this.tree = type === 'put' ? applyPut(this.tree, msg.path, msg.data) : applyPatch(this.tree, msg.path, msg.data);
        const first = type === 'put' && msg.path === '/';
        if (first) this.ready = true;
        onChange(this.tree);
        if (first) this.onStatus('connected');
      };
      es.addEventListener('put', handle('put'));
      es.addEventListener('patch', handle('patch'));
      es.addEventListener('keep-alive', alive);
      es.addEventListener('cancel', () => { es.close(); this.onStatus('denied'); });
      es.addEventListener('auth_revoked', () => { es.close(); this.onStatus('denied'); });
      es.onerror = () => {
        if (es !== this.es) return;
        if (es.readyState !== 2) { this.onStatus('reconnecting'); return; }
        this.get('').then(
          () => { this.onStatus('reconnecting'); setTimeout(() => this.ensureOpen(), 3000); },
          (e) => {
            if (e instanceof DeniedError) this.onStatus('denied');
            else { this.onStatus('reconnecting', e.message); setTimeout(() => this.ensureOpen(), 5000); }
          });
      };
    }
    close() { if (this.es) this.es.close(); this.onChange = null; }
    ensureOpen(maxSilenceMs) {
      if (!this.es || !this.onChange) return;
      const silent = maxSilenceMs && Date.now() - this.lastEvent > maxSilenceMs;
      if (this.es.readyState === 2 || silent) this.listen(this.onChange, this.onStatus);
    }
    async send(method, path, value) {
      const res = await this.fetch(this.url(path), { method, body: value === undefined ? undefined : JSON.stringify(value) });
      if (res.status === 401 || res.status === 403) throw new DeniedError(method + ' ' + path + ' denied');
      if (!res.ok) throw new Error(method + ' ' + path + ' → ' + res.status + ' ' + (await res.text()));
      return res.json();
    }
    get(path) { return this.send('GET', path); }
    put(path, value) { return this.send('PUT', path, value); }
    patch(path, value) { return this.send('PATCH', path, value); }
    remove(path) { return this.send('DELETE', path); }
  }

  // ---- 操作の道具 ----
  const SERVER_TIME = { '.sv': 'timestamp' };
  const ignoreDenied = (e) => { if (!(e instanceof DeniedError)) throw e; return false; };
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  const api = { FAMILY_SALT, SERVER_TIME, familyKey, applyPut, applyPatch, asArray, seq, onlinePlayers, DbClient, DeniedError, ignoreDenied, newId };
  if (isNode) module.exports = api;
  else root.FAMNET = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
