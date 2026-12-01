// 画面コードの通し試験（ブラウザ無しで実行するため、最小限の DOM 代役を使う。仕様 §6-7）
// public/index.html の script をそのまま 3 人分の独立した環境で動かす。時間切れは試験が模擬サーバーの時計を進めて書く。
// DOM 代役は短歌・ポーカー・演技派の試験と同じもの。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../src/famnet.js');
const G = require('../src/game.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));

// ---- DOM 代役 ----
class Text { constructor(t) { this.nodeType = 3; this.data = String(t); this.parent = null; } get textContent() { return this.data; } }
class El {
  constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = {}; this.children = []; this.parent = null; this.ls = {}; this.style = {}; this.value = ''; this.checked = false; this.disabled = false; this._cls = new Set(); }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get classList() { const s = this._cls; return { toggle: (c, on) => (on ?? !s.has(c)) ? s.add(c) : s.delete(c), add: (c) => s.add(c), contains: (c) => s.has(c) }; }
  get id() { return this.attrs.id; }
  set id(v) { this.attrs.id = v; }
  set innerHTML(v) { this.children = []; this.html = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { if (k === 'value') this.value = v; else if (k === 'disabled') this.disabled = true; else if (k === 'class') this.className = v; this.attrs[k] = String(v); }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new Text(v)); }
  append(...xs) { for (const x of xs) { const n = (x == null || typeof x !== 'object') ? new Text(String(x)) : x; n.parent = this; this.children.push(n); } }
  replaceChildren(...xs) { this.children = []; this.append(...xs); }
  addEventListener(t, f) { (this.ls[t] = this.ls[t] || []).push(f); }
  fire(t, ev) { for (const f of this.ls[t] || []) f(Object.assign({ type: t, target: this, preventDefault() {}, isComposing: false }, ev)); }
  all() { const out = []; const rec = (n) => { for (const c of n.children) if (c.nodeType === 1) { out.push(c); rec(c); } }; rec(this); return out; }
}
const isLocalUrl = (u) => { const h = new URL(String(u)).hostname; return h === '127.0.0.1' || h === 'localhost'; };
const localOnlyFetch = (u, o) => { if (!isLocalUrl(u)) throw new Error('試験で外部に接続しようとしました: ' + u); return globalThis.fetch(u, o); };
class LocalOnlyEventSource extends globalThis.EventSource {
  constructor(u, o) { if (!isLocalUrl(u)) throw new Error('試験で外部に接続しようとしました: ' + u); super(u, o); }
}
function makeEnv(origin, errors, label) {
  const store = new Map();
  const body = new El('body');
  const appEl = new El('div'); appEl.attrs.id = 'app';
  const toastEl = new El('div'); toastEl.attrs.id = 'toast';
  body.append(appEl, toastEl);
  const timers = [];
  const u = new URL(origin);
  const loc = { hash: u.hash, search: u.search, pathname: u.pathname, origin: u.origin, hostname: u.hostname, href: u.href, reload() {} };
  const ctx = {
    console: { log() {}, warn() {}, error: (...a) => errors.push(label + ': ' + a.map((x) => (x && x.stack) || x).join(' ')) },
    document: {
      createElement: (t) => new El(t), createTextNode: (t) => new Text(t),
      getElementById: (id) => body.all().find((e) => e.id === id) || null,
      addEventListener() {}, visibilityState: 'visible', body,
    },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    location: loc,
    history: { replaceState: () => { loc.hash = ''; } },
    navigator: {},
    confirm: () => true, prompt: () => {},
    setTimeout, clearTimeout, clearInterval,
    setInterval: (f, ms) => { const t = setInterval(f, ms); timers.push(t); return t; },
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto: globalThis.crypto, atob, btoa, fetch: localOnlyFetch, EventSource: LocalOnlyEventSource,
    addEventListener() {},
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, appEl, toastEl, store, stop: () => timers.forEach(clearInterval) };
}

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
async function until(fn, label, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error('timeout: ' + label);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const btn = (env, re) => env.appEl.all().find((e) => e.tagName === 'BUTTON' && re.test(e.textContent) && !e.disabled && e.style.display !== 'none');
const has = (env, re) => re.test(env.appEl.textContent);
const noJunk = (users, where) => users.forEach((u) => assert.ok(!/null|undefined|NaN|\[object/.test(u.appEl.textContent), where + ': ' + u.name + ' の画面に null/undefined/NaN: ' + u.appEl.textContent.slice(0, 300)));

test('画面: 3人で 入口→待合室（まぜこぜ・ゲスト）→お題→回答→待ち（クイズ）→発表（スタンプ）→投票→結果（殿堂入り）→2ラウンド→意味当て→最終結果→もう一度→中止', { timeout: 120000 }, async () => {
  const PASS = 'ui-yeah-pass-0123456789';
  const fk = await F.familyKey(PASS);
  let NOW = Date.now();
  const mock = createMock(combinedRules(fk), { clock: () => NOW });
  const dbPort = await mock.listen();
  const db = encodeURIComponent('http://127.0.0.1:' + dbPort);
  const errors = [];
  const names = ['はは', 'ちち', 'むすめ'];
  // くじの乱数を固定して、ふつうのラウンドが必ず「しばり型」になる種を選ぶ（画面は localhost の ?seed= で乱数を固定できる）
  const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'odai.json'), 'utf8'));
  const O = require('../src/odai.js'), E = require('../src/engine.js');
  let SEED = 0;
  for (let s = 1; s < 5000 && !SEED; s++) if (O.drawRounds(D, 'mix', { family: true, names: O.FAMILY_DEFAULT.concat(['まさお']), customs: [] }, E.lcg(s)).some((r) => r.kind === 'shibari')) SEED = s;
  assert.ok(SEED, 'しばり型になる種');
  const users = names.map((name) => {
    const env = makeEnv('http://127.0.0.1:8080/yeah/?db=' + db + '&seed=' + SEED + '#' + encodeURIComponent(PASS), errors, name);
    env.name = name;
    for (const s of scripts) vm.runInContext(s, env.ctx, { filename: 'index.html' });
    return env;
  });
  const onUnhandled = (e) => errors.push('unhandled: ' + (e && e.stack || e));
  process.on('unhandledRejection', onUnhandled);
  const server = () => mock.tree()[fk][G.ID];
  const view = () => G.derive(server());
  const pidOf = (u) => u.store.get('tu.pid');
  const userOf = (pid) => users.find((u) => pidOf(u) === pid);
  /** 時間切れを試験から書く（時計を締め切りまで進めて、to を書く） */
  async function timeUp() {
    const { table, st } = view();
    NOW = Math.max(NOW, st.deadline + 1);
    const r = await fetch('http://127.0.0.1:' + dbPort + '/' + fk + '/' + G.ID + '/tables/' + table.id + '/log/a' + table.log.length + '.json', { method: 'PUT', body: JSON.stringify({ p: 'bot', k: 'to', f: st.mark, t: { '.sv': 'timestamp' } }) });
    assert.equal(r.status, 200, '時間切れを書けた');
  }
  const typeIn = (el, v) => { el.value = v; el.fire('input'); };
  try {
    // 入口
    for (const [k, u] of users.entries()) {
      assert.ok(has(u, /家族でわらう大喜利/) && has(u, /部屋に入る/), '入口');
      typeIn(u.appEl.all().find((e) => e.tagName === 'INPUT'), u.name);
      u.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.parent && e.parent.className === 'icons')[k].fire('click');
      btn(u, /部屋に入る/).fire('click');
    }
    await until(() => users.every((u) => btn(u, /はじめる（3人/)), '待合室に3人');
    noJunk(users, '待合室');
    assert.ok(users[0].appEl.all().some((e) => e.tagName === 'A' && e.className.includes('home') && e.getAttribute('href') === '/'), '🏠');
    // きまりごと: まぜこぜ・ゲストを足す
    btn(users[1], /^まぜこぜ$/).fire('click');
    await until(() => users.every((u) => { const b = btn(u, /^まぜこぜ$/); return b && b.classList.contains('on'); }), 'モードの共有');
    assert.ok(has(users[0], /おとんぴん/) && has(users[0], /ちょーなん/), '既定の家族の名前');
    typeIn(users[0].appEl.all().find((e) => e.tagName === 'INPUT' && e.getAttribute('placeholder') === 'ゲストの名前'), 'まさお');
    btn(users[0], /^足す$/).fire('click');
    await until(() => users.every((u) => has(u, /まさお/)), 'ゲストの共有');
    // 時間制限（U1）: 切り替えが全員に共有され、ほかの設定（モード・ゲスト）は消えない。戻して今までどおりの時間ありで遊ぶ
    assert.ok(users.every((u) => btn(u, /^時間制限: あり$/)), '既定は時間制限あり');
    btn(users[0], /^時間制限: あり$/).fire('click');
    await until(() => users.every((u) => has(u, /時間制限: なし（ゆっくり）/) && btn(u, /はじめる（3人・まぜこぜ・ゆっくり）/)), '時間制限なしの共有');
    assert.ok(users.every((u) => has(u, /まさお/) && btn(u, /^まぜこぜ$/).classList.contains('on')), '時間制限を切り替えてもモード・ゲストはそのまま');
    btn(users[1], /^時間制限: なし/).fire('click');
    await until(() => users.every((u) => btn(u, /^時間制限: あり$/)), '時間制限ありに戻す');
    btn(users[2], /はじめる（3人・まぜこぜ）/).fire('click');

    const t1 = await until(() => view().table, '開始');
    assert.equal(t1.meta.mode, 'mix');
    assert.equal(t1.meta.untimed, undefined, '時間制限ありなら meta に untimed は入らない');
    assert.ok(t1.meta.rounds.some((r) => r.kind === 'shibari'), 'しばり型のラウンドがある（種の固定が効いている）');
    let shibariChecked = false;
    for (let r = 0; r < 2; r++) {
      const round = view().table.meta.rounds[r];
      // お題発表
      await until(() => users.every((u) => (round.kind === 'koto' ? has(u, /もとのことば/) : has(u, /お題/) && has(u, /まもなく回答がはじまります|文字ちょうどで答えます/))), (r + 1) + 'ラウンド目のお題');
      noJunk(users, 'お題');
      await timeUp();
      // 回答
      await until(() => users.every((u) => has(u, /これで出す/)), '回答の画面');
      for (const [k, u] of users.entries()) {
        const fields = u.appEl.all().filter((e) => (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.className.includes('ans'));
        if (round.kind === 'koto') {
          assert.equal(fields.length, round.blanks);
          fields.forEach((f, i) => typeIn(f, 'いまどき' + k + i));
          assert.ok(has(u, /できあがり/) && has(u, new RegExp('いまどき' + k + '0')), 'できあがりに入力が出る');
        } else {
          if (round.kind === 'shibari') {
            typeIn(fields[0], 'あ'.repeat(round.n + 1));
            assert.ok(!btn(u, /これで出す/), 'しばりの文字数が違うと送れない'); shibariChecked = true;
            assert.ok(has(u, /ちょうど/));
            typeIn(fields[0], 'あいうえおかき'.slice(0, round.n - 1) + String(k));
          } else typeIn(fields[0], 'おもしろ回答' + k);
        }
        btn(u, /これで出す/).fire('click');
        if (k === 0) {
          await until(() => has(u, /みんなを待っています/) && has(u, /待ち時間の(漢字|計算|単位)クイズ/), '回答後の待ちとクイズ');
          const qb = u.appEl.all().find((e) => e.tagName === 'BUTTON' && e.parent && /qo/.test(e.parent.className));
          qb.fire('click');
          assert.ok(has(u, /正解！|ざんねん/), '待ち時間のクイズが解ける');
        }
      }
      // 発表（全員出したので早締め）
      const order = await until(() => { const v = view(); return v.st.phase === 'reveal' && v.st.round === r && v.st.cur.order; }, '発表へ');
      for (let i = 0; i < order.length; i++) {
        await until(() => users.every((u) => has(u, new RegExp((i + 1) + ' / ' + order.length + ' 番目'))), (i + 1) + '番目の発表');
        noJunk(users, '発表');
        const author = userOf(order[i]);
        // 投票の前に作者は出さない（発表の札の中に作者の名前が無い）
        for (const u of users) { const stage = u.appEl.all().find((e) => e.className === 'stage'); assert.ok(stage && !stage.textContent.includes(author.name), '作者が出ない'); }
        if (i === 0) {
          btn(users[1], /^わらった/).fire('click');
          await until(() => users.every((u) => has(u, /わらった×1/)), 'スタンプが全員に');
        }
        const parent = userOf(view().st.parents[r]);
        const others = users.filter((u) => u !== parent);
        assert.ok(others.every((u) => !btn(u, /次の回答へ|投票へ/)) && others.every((u) => has(u, /がめくります/)), '親だけがめくる');
        btn(parent, i + 1 < order.length ? /次の回答へ/ : /投票へ/).fire('click');
      }
      // 投票（3人なので1つだけ）
      await until(() => users.every((u) => has(u, /座布団をわたす回答をえらぼう/)), '投票の画面');
      for (const u of users) {
        const opts = u.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.className.includes('opt'));
        assert.equal(opts.length, 2, '自分の回答は出ない');
        assert.ok(!opts.some((o) => o.textContent.includes('おもしろ回答' + users.indexOf(u)) || o.textContent.includes('いまどき' + users.indexOf(u) + '0')), '自分の回答は出ない');
        opts[0].fire('click');
        btn(u, /座布団をわたす$/).fire('click');
      }
      // 結果発表・殿堂入り
      await until(() => users.every((u) => has(u, /結果発表/) && has(u, /殿堂入り/)), '結果発表');
      noJunk(users, '結果発表');
      const st = view().st;
      const target = st.rounds[r].order.find((a) => a !== pidOf(users[0]));
      const hb = users[0].appEl.all().filter((e) => e.tagName === 'BUTTON' && e.className.includes('hb'));
      assert.equal(hb.length, 2, '自分以外の回答にだけ殿堂入りボタン');
      const row = hb.find((b) => b.parent && b.parent.textContent.includes(realNameOf(st, target)));
      row.fire('click');
      await until(() => server().hall && Object.values(server().hall).some((x) => x.r === r && x.by === target), '殿堂に書かれる（3人: 2人中1人で決定）');
      await timeUp();
    }
    assert.ok(shibariChecked, 'しばりの文字数の確認が走った');
    // 意味当てクイズ（まぜこぜなので出る）
    await until(() => users.every((u) => has(u, /さいごに1問/)), '意味当てクイズ');
    const q = view().table.meta.quiz;
    for (const [k, u] of users.entries()) {
      const qb = u.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.parent && e.parent.className === 'qopts');
      assert.equal(qb.length, 4);
      qb[k === 0 ? q.answer : (q.answer + 1) % 4].fire('click');
    }
    await until(() => Object.keys(server().tables[view().table.id].quiz || {}).length === 3, '意味当ての答え');
    await timeUp();
    // 最終結果
    await until(() => users.every((u) => has(u, /本日の優勝/) && has(u, /今日の殿堂入り/) && has(u, /意味当てクイズの答え/)), '最終結果');
    noJunk(users, '最終結果');
    assert.ok(has(users[0], /あなた ⭕/), '意味当ての正誤');
    await until(() => users.every((u) => u.appEl.all().some((e) => e.className === 'hallcard')), '今日の殿堂入りのカード');
    // もう一度（2人同時でも1つ）
    const oldTid = view().table.id;
    btn(users[0], /^もう一度$/).fire('click');
    btn(users[2], /^もう一度$/).fire('click');
    await until(() => server().current && server().current !== oldTid, '2ゲーム目');
    await until(() => users.every((u) => has(u, /ラウンド 1 \/ 2/)), '2ゲーム目の画面');
    // 中止 → 待合室
    users[1].appEl.all().find((e) => e.tagName === 'BUTTON' && /ゲームを中止して待合室に戻す/.test(e.textContent)).fire('click');
    await until(() => users.every((u) => has(u, /あつまった人/)), '中止で待合室へ');
    // 時間制限なし（U1）: 回答の画面に締め切りが無く、1時間たっても送れる。抜けた人がいても「ゲームを中止」で戻れる
    btn(users[0], /^時間制限: あり$/).fire('click');
    await until(() => users.every((u) => btn(u, /はじめる（3人・まぜこぜ・ゆっくり）/)), '時間制限なしの共有（2回目）');
    btn(users[0], /はじめる（3人・まぜこぜ・ゆっくり）/).fire('click');
    await until(() => view().table && view().table.meta.untimed === true, '時間制限なしで開始');
    await timeUp(); // お題発表は時間で進む
    await until(() => users.every((u) => has(u, /これで出す/) && has(u, /時間制限なし/)), '時間制限なしの回答の画面');
    NOW += 3600e3;
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(view().st.phase, 'answer', '1時間たっても回答の場面のまま');
    noJunk(users, '時間制限なしの回答');
    const f0 = users[0].appEl.all().find((e) => (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.className.includes('ans'));
    const rd = view().table.meta.rounds[0];
    typeIn(f0, rd.kind === 'shibari' ? 'あ'.repeat(rd.n) : 'ゆっくり');
    btn(users[0], /これで出す/).fire('click');
    await until(() => has(users[0], /みんなを待っています/), '1時間後でも回答を出せる');
    assert.equal(view().st.answered[pidOf(users[0])], true);
    users[2].appEl.all().find((e) => e.tagName === 'BUTTON' && /ゲームを中止して待合室に戻す/.test(e.textContent)).fire('click');
    await until(() => users.every((u) => has(u, /あつまった人/)), '時間制限なしでも中止で待合室へ');
    btn(users[0], /^時間制限: なし/).fire('click');
    await until(() => users.every((u) => btn(u, /^時間制限: あり$/)), '時間制限ありに戻す（2回目）');
    // お題を追加
    users[0].appEl.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'お題を追加').fire('click');
    await until(() => has(users[0], /登録したお題/), 'お題を追加の画面');
    typeIn(users[0].appEl.all().find((e) => e.tagName === 'TEXTAREA'), 'うちの冷蔵庫が急にしゃべった。何と言った？');
    btn(users[0], /^追加する$/).fire('click');
    await until(() => has(users[0], /うちの冷蔵庫が急にしゃべった/) && users[0].appEl.all().some((e) => e.tagName === 'BUTTON' && e.textContent === '消す'), '登録したお題に出る');
    btn(users[0], /^もどる$/).fire('click');
    // 殿堂のページ
    users[2].appEl.all().find((e) => e.tagName === 'BUTTON' && e.textContent === '殿堂を見る').fire('click');
    await until(() => has(users[2], /新しい順/) && users[2].appEl.all().filter((e) => e.className === 'hallcard').length === 2, '殿堂に2つ');
    btn(users[2], /^人気順$/).fire('click');
    noJunk(users, 'おしまい');
    await sleep(300);
    assert.deepEqual(errors, [], '実行時エラーが無い');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    users.forEach((u) => { u.stop(); u.ctx.__closed = true; });
    mock.close();
  }
});
const realNameOf = (st, p) => String(st.names[p] || '');

test('画面: DB の URL が届かなくても止まらず、つないでいます を出す', async () => {
  const errors = [];
  const env = makeEnv('http://127.0.0.1:8080/yeah/?db=' + encodeURIComponent('http://127.0.0.1:1') + '#' + encodeURIComponent('ui-yeah-pass-0123456789'), errors, 'x');
  env.store.set('tu.name', 'ばば');
  for (const s of scripts) vm.runInContext(s, env.ctx, { filename: 'index.html' });
  await until(() => has(env, /つないでいます/), 'つないでいます');
  env.stop();
});
