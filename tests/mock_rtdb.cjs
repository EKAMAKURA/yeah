// Firebase Realtime Database REST/SSE の模擬サーバー（テスト専用・依存なし）
// 短歌ゲーム（../ゲーム/tests/mock_rtdb.cjs, commit ec96eec）の写しに、ルールの now を足したもの
// 再現するもの: GET / PUT / PATCH / DELETE、SSE(put, patch)、CORS、
//   セキュリティルール（.read/.write のカスケード、.validate、$変数）を rules JSON から評価、
//   サーバー時刻 {".sv":"timestamp"}、数字キーの配列化（出力時）
// 再現しないもの: ルール文法の厳密な検査（式は JS として評価する）、クエリ、認証
const http = require('node:http');

// ---- 木の操作 ----
const isObj = (v) => v && typeof v === 'object';
function clean(v, now) { // 入力の正規化: 配列→オブジェクト、null 除去、サーバー時刻解決
  if (Array.isArray(v)) v = Object.assign({}, v);
  if (!isObj(v)) return v;
  if (v['.sv'] === 'timestamp') return now;
  const o = {};
  for (const k of Object.keys(v)) { const c = clean(v[k], now); if (c != null && !(isObj(c) && !Object.keys(c).length)) o[k] = c; }
  return Object.keys(o).length ? o : null;
}
function getAt(tree, parts) { return parts.reduce((n, k) => (isObj(n) ? n[k] : undefined), tree) ?? null; }
function setAt(tree, parts, val) {
  if (parts.length === 0) return val;
  const root = isObj(tree) ? structuredClone(tree) : {};
  let n = root;
  for (let i = 0; i < parts.length - 1; i++) { if (!isObj(n[parts[i]])) n[parts[i]] = {}; n = n[parts[i]]; }
  if (val == null) delete n[parts[parts.length - 1]]; else n[parts[parts.length - 1]] = val;
  return clean(root, 0);
}
function toFirebase(v) { // 出力: Firebase と同じく数字キー中心のオブジェクトは配列で返す
  if (!isObj(v)) return v;
  const keys = Object.keys(v);
  const out = {};
  for (const k of keys) out[k] = toFirebase(v[k]);
  if (keys.length && keys.every((k) => /^(0|[1-9]\d*)$/.test(k))) {
    const max = Math.max(...keys.map(Number));
    if (max < 2 * keys.length) { const a = new Array(max + 1).fill(null); for (const k of keys) a[Number(k)] = out[k]; return a; }
  }
  return out;
}

// ---- ルール評価 ----
class Snap {
  constructor(tree, parts) { this.t = tree; this.p = parts; }
  val() { return getAt(this.t, this.p); }
  exists() { return this.val() != null; }
  child(path) { return new Snap(this.t, this.p.concat(String(path).split('/').filter(Boolean))); }
  hasChildren(names) { const v = this.val(); return isObj(v) && (names || []).every((k) => v[k] != null); }
  isString() { return typeof this.val() === 'string'; }
  isNumber() { return typeof this.val() === 'number'; }
  isBoolean() { return typeof this.val() === 'boolean'; }
}
function evalRule(expr, ctx) {
  if (typeof expr === 'boolean') return expr;
  const names = Object.keys(ctx);
  // eslint-disable-next-line no-new-func
  return !!new Function(...names, 'return (' + expr + ');')(...names.map((k) => ctx[k]));
}
/** rules のノードを parts に沿ってたどる。[{node, vars, depth}] */
function walk(rules, parts) {
  const out = [];
  let node = rules, vars = {};
  out.push({ node, vars: { ...vars }, depth: 0 });
  for (let i = 0; i < parts.length; i++) {
    if (!isObj(node)) { node = null; break; }
    let next = node[parts[i]];
    if (next === undefined) {
      const w = Object.keys(node).find((k) => k.startsWith('$'));
      if (w) { next = node[w]; vars[w] = parts[i]; }
    }
    node = next;
    if (node === undefined) node = null;
    out.push({ node, vars: { ...vars }, depth: i + 1 });
  }
  return out;
}
let NOW = 0; // ルール評価中のサーバー時刻
// ルールの $変数.matches(/re/)（Firebase の文字列メソッド）を JS で評価できるようにする（試験の中だけ）
if (!String.prototype.matches) Object.defineProperty(String.prototype, 'matches', { value(re) { return re.test(String(this)); } });
function canRead(rules, oldTree, parts) {
  return walk(rules, parts).some(({ node, vars, depth }) => isObj(node) && '.read' in node &&
    evalRule(node['.read'], { ...vars, now: NOW, root: new Snap(oldTree, []), data: new Snap(oldTree, parts.slice(0, depth)) }));
}
function canWrite(rules, oldTree, newTree, parts) {
  const steps = walk(rules, parts);
  const ok = steps.some(({ node, vars, depth }) => {
    if (!isObj(node) || !('.write' in node)) return false;
    const p = parts.slice(0, depth);
    return evalRule(node['.write'], { ...vars, now: NOW, root: new Snap(oldTree, []), data: new Snap(oldTree, p), newData: new Snap(newTree, p) });
  });
  if (!ok) return false;
  // .validate: 祖先と、書き込んだ部分木の全ノード（新しい値が null の所は除く）
  const check = (node, vars, p) => {
    if (!isObj(node) || !('.validate' in node)) return true;
    if (getAt(newTree, p) == null) return true;
    return evalRule(node['.validate'], { ...vars, now: NOW, root: new Snap(oldTree, []), data: new Snap(oldTree, p), newData: new Snap(newTree, p) });
  };
  for (const { node, vars, depth } of steps) if (!check(node, vars, parts.slice(0, depth))) return false;
  const last = steps[steps.length - 1];
  const rec = (node, vars, p) => {
    const v = getAt(newTree, p);
    if (!isObj(v) || !isObj(node)) return true;
    for (const k of Object.keys(v)) {
      let child = node[k], cv = vars;
      if (child === undefined) { const w = Object.keys(node).find((x) => x.startsWith('$')); if (w) { child = node[w]; cv = { ...vars, [w]: k }; } }
      if (child === undefined) continue;
      if (!check(child, cv, p.concat(k)) || !rec(child, cv, p.concat(k))) return false;
    }
    return true;
  };
  return rec(last.node, last.vars, parts);
}

// ---- サーバー ----
function createMock(rulesJson, opts) {
  opts = opts || {};
  const rules = (typeof rulesJson === 'string' ? JSON.parse(rulesJson) : rulesJson).rules;
  let tree = null;
  const listeners = new Set();
  const clock = opts.clock || (() => Date.now());

  const send = (res, ev, obj) => res.write('event: ' + ev + '\ndata: ' + JSON.stringify(obj) + '\n\n');
  const parse = (url) => decodeURIComponent(new URL(url, 'http://x').pathname).replace(/\.json$/, '').split('/').filter(Boolean);

  function notify(writeParts, kind, patchData) {
    for (const l of listeners) {
      const lp = l.parts;
      const inside = writeParts.length >= lp.length && lp.every((k, i) => writeParts[i] === k);
      const ancestor = !inside && writeParts.every((k, i) => lp[i] === k);
      if (inside) {
        const rel = '/' + writeParts.slice(lp.length).join('/');
        if (kind === 'patch') send(l.res, 'patch', { path: rel, data: toFirebase(patchData) });
        else send(l.res, 'put', { path: rel, data: toFirebase(getAt(tree, writeParts)) });
      } else if (ancestor) {
        send(l.res, 'put', { path: '/', data: toFirebase(getAt(tree, lp)) });
      }
    }
  }

  const deny = (res) => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error" : "Permission denied"}'); };

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const parts = parse(req.url);

    if (req.method === 'GET') {
      if (!canRead(rules, tree, parts)) return deny(res);
      if (/text\/event-stream/.test(req.headers.accept || '')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const l = { parts, res };
        listeners.add(l);
        send(res, 'put', { path: '/', data: toFirebase(getAt(tree, parts)) });
        req.on('close', () => listeners.delete(l));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(toFirebase(getAt(tree, parts))));
    }

    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      if (opts.delay) await new Promise((ok) => setTimeout(ok, opts.delay()));
      const now = clock(); NOW = now;
      const raw = body ? JSON.parse(body) : null;
      const writes = req.method === 'PATCH'
        ? Object.keys(raw || {}).map((k) => [parts.concat(k.split('/').filter(Boolean)), clean(raw[k], now)])
        : req.method === 'PUT' ? [[parts, clean(raw, now)]]
          : req.method === 'DELETE' ? [[parts, null]] : null;
      if (!writes) { res.writeHead(405); return res.end(); }
      let next = tree;
      for (const [p, v] of writes) next = setAt(next, p, v);
      for (const [p] of writes) if (!canWrite(rules, tree, next, p)) return deny(res);
      tree = next;
      if (req.method === 'PATCH') notify(parts, 'patch', Object.fromEntries(writes.map(([p, v]) => [p.slice(parts.length).join('/'), v])));
      else notify(parts, 'put');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(toFirebase(writes.length === 1 && req.method !== 'PATCH' ? writes[0][1] : raw)));
    });
  });

  return {
    server,
    tree: () => tree,
    listen: (port) => new Promise((ok) => server.listen(port || 0, '127.0.0.1', () => ok(server.address().port))),
    close: () => { for (const l of listeners) l.res.end(); server.closeAllConnections && server.closeAllConnections(); return new Promise((ok) => server.close(ok)); },
  };
}

module.exports = { createMock, toFirebase };
