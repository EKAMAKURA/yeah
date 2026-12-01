// 統合テスト: 模擬 RTDB（台帳の全ゲーム分の実ルール）に複数の端末をつなぐ（仕様 §6-6）
// 実行: node --experimental-eventsource --test tests/integration.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const F = require('../src/famnet.js');
const E = require('../src/engine.js');
const G = require('../src/game.js');
const O = require('../src/odai.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));

const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'odai.json'), 'utf8'));
const PASS = 'yeah試験の合言葉-0123456789';
let mock, base, fk, NOW = 1_000_000;
function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }

test.before(async () => {
  fk = await F.familyKey(PASS);
  mock = createMock(combinedRules(fk), { clock: () => NOW });
  base = 'http://127.0.0.1:' + (await mock.listen());
});
test.after(() => mock.close());

const server = () => { const t = mock.tree(); return (t && t[fk] && t[fk][G.ID]) || {}; };
let opened = [];
function client(pid, name) {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  db.listen(() => {}, () => {});
  const c = { pid, name, db, n: {} };
  opened.push(c);
  return c;
}
async function waitFor(fn, label, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('timeout: ' + label);
}
test.afterEach(async () => {
  for (const c of opened) c.db.close();
  opened = [];
  const tmp = new F.DbClient(base, fk + '/' + G.ID);
  const s = server();
  await tmp.remove('current');
  for (const tid of Object.keys(s.tables || {})) await tmp.remove('tables/' + tid);
  for (const pid of Object.keys(s.presence || {})) await tmp.remove('presence/' + pid);
  for (const k of Object.keys(s.hall || {})) await tmp.remove('hall/' + k);
  for (const k of Object.keys(s.custom || {})) await tmp.remove('custom/' + k);
  await tmp.put('settings', { mode: 'normal', family: true });
});
async function join(cs) {
  for (const c of cs) await G.Actions.presence(c.db, c.pid, c.name);
  await waitFor(() => cs.every((c) => c.db.ready), 'ready');
  return F.onlinePlayers(server(), NOW, 0).filter((p) => cs.some((c) => c.pid === p.pid));
}
const view = (c) => G.derive(c.db.tree);
const sig = (tree) => { const v = G.derive(tree); return v.st ? JSON.stringify([v.table.id, v.st.phase, v.st.round, v.st.step, v.st.answered, v.st.voted, v.table.log.length]) : String(tree && tree.current); };
const synced = (cs) => waitFor(() => cs.every((c) => sig(c.db.tree) === sig(server())), '同期');
/** 答えの例（お題の形に合わせる） */
const answerFor = (round, i) => (round.kind === 'koto' ? Array.from({ length: round.blanks }, (_, k) => 'こたえ' + i + k) : round.kind === 'shibari' ? ['あ'.repeat(round.n)] : ['こたえ' + i + '😀']);

/** 全員が同じ規則で遊ぶ（時間切れは当番が書く。時計は進める） */
async function playThrough(cs, rnd) {
  const stamped = new Set();
  for (let guard = 0; guard < 300; guard++) {
    await synced(cs);
    const { table, st } = view(cs[0]);
    if (st.phase === 'final') return { table, st };
    const r = st.round, P = st.P[r];
    const mine = cs.filter((c) => P.includes(c.pid));
    if (st.phase === 'answer') {
      if (table.meta.untimed) { assert.equal(st.deadline, null, '時間制限なしの回答に締め切りなし'); assert.equal(G.duty(cs[0].db.tree, table, st, NOW + 3600e3), null, '当番は書かない'); }
      await Promise.all(mine.map((c, i) => { c.n[r] = (c.n[r] || 0); return G.Actions.answer(c.db, table.id, r, c.pid, c.n[r]++, answerFor(table.meta.rounds[r], i)); }));
      continue;
    }
    if (st.phase === 'reveal') {
      const author = st.cur.order[st.step];
      if (!stamped.has(r + ':' + author)) { stamped.add(r + ':' + author); await G.Actions.stamp(mine[0].db, table.id, r, author, mine[0].pid, 1); }
      const parent = cs.find((c) => c.pid === st.parents[r]) || mine[0];
      await G.Actions.act(parent.db, table.id, table.log.length, { p: parent.pid, k: 'next', f: st.mark });
      continue;
    }
    if (st.phase === 'vote') {
      if (table.meta.untimed) { assert.equal(st.deadline, null, '時間制限なしの投票に締め切りなし'); assert.equal(G.duty(cs[0].db.tree, table, st, NOW + 3600e3), null, '当番は書かない'); }
      await Promise.all(mine.map((c) => {
        const opts = st.cur.order.filter((a) => a !== c.pid);
        if (!opts.length) return null;
        const a = Math.floor(rnd() * opts.length);
        return G.Actions.vote(c.db, table.id, r, c.pid, opts[a], opts.length >= 2 ? opts[(a + 1) % opts.length] : null);
      }));
      continue;
    }
    // お題・結果・クイズは時間切れで進む: 時計を進めて当番を書く
    if (st.phase === 'quiz') await Promise.all(mine.map((c) => G.Actions.quiz(c.db, table.id, c.pid, 0, 1)));
    NOW = Math.max(NOW, st.deadline + G.TO_GRACE);
    const d = G.duty(cs[0].db.tree, table, st, NOW);
    assert.equal(d.kind, 'to');
    await G.Actions.act(cs[0].db, table.id, d.i, { p: cs[0].pid, k: 'to', f: d.f });
  }
  throw new Error('終わらない');
}

for (const [n, mode, untimed] of [[3, 'mix'], [10, 'normal'], [4, 'koto'], [5, 'mix', true]]) {
  test(n + '人・' + mode + (untimed ? '・時間制限なし（U1）' : '') + 'で2ラウンド通し（全員同じ状態・座布団の合計・同時投票が全部数えられる・スタンプ）', async () => {
    const cs = Array.from({ length: n }, (_, i) => client('p' + i, '人' + i));
    await cs[0].db.put('settings', { mode: untimed ? 'normal' : mode, family: true, guests: ['ゲストさん'] });
    const online = await join(cs);
    assert.equal(online.length, n);
    if (untimed) {
      await waitFor(() => cs[0].db.tree && cs[0].db.tree.settings, 'settings');
      await G.Actions.patchSettings(cs[0].db, cs[0].db.tree.settings, { untimed: true });
      await waitFor(() => cs[0].db.tree.settings.untimed === true, 'untimed');
      await G.Actions.patchSettings(cs[0].db, cs[0].db.tree.settings, { mode });
    }
    await waitFor(() => cs[0].db.tree && cs[0].db.tree.settings && cs[0].db.tree.settings.mode === mode, 'settings');
    assert.equal(G.cleanSettings(cs[0].db.tree.settings).untimed, !!untimed, 'モードを変えても時間制限の設定は残る');
    assert.deepEqual(G.cleanSettings(cs[0].db.tree.settings).guests, ['ゲストさん'], '時間制限を変えてもゲストは残る');
    const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, cs[0].pid, D, seeded(n), NOW);
    assert.ok(tid);
    await synced(cs);
    assert.equal(view(cs[0]).table.meta.untimed === true, !!untimed, 'meta に時間制限なしが入る（ふつうは入らない）');
    assert.equal(server().tables[tid].meta.untimed, untimed ? true : undefined);
    const { table, st } = await playThrough(cs, seeded(n + 1));
    for (const c of cs) assert.deepEqual(view(c).st.total, st.total, '全員の座布団が同じ');
    for (let r = 0; r < 2; r++) {
      const res = st.rounds[r];
      assert.equal(res.order.length, n, '全員の回答が発表される');
      const voters = res.P.filter((p) => res.order.some((a) => a !== p)).length;
      assert.equal(Object.keys(res.votes).length, voters, '同時に投票しても全員分');
      const sum = Object.values(res.zab).reduce((a, b) => a + b, 0);
      assert.equal(sum, Object.values(res.votes).reduce((a, v) => a + 2 + (v.second ? 1 : 0), 0));
      if (n === 3) assert.ok(Object.values(res.votes).every((v) => !v.second), '3人は1番だけ');
    }
    assert.equal(!!table.meta.quiz, table.meta.rounds.some((r) => r.kind === 'koto'));
    if (mode === 'mix') assert.deepEqual(table.meta.rounds.map((r) => r.kind === 'koto').sort(), [false, true]);
    if (table.meta.quiz) assert.deepEqual(Object.keys(st.quizResult).sort(), st.P[1].slice().sort());
    assert.ok(Object.keys(server().tables[tid].stamps[0]).length >= 1, 'スタンプが書けた');
  });
}

test('途中参加: 1ラウンド目に join した人が2ラウンド目から回答・投票できる。2ラウンド目に来た人は入らない', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const late = client('d', 'おそいひと'), later = client('e', 'もっとおそい');
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, server(), online, 'a', D, seeded(5), NOW);
  NOW += 100;
  assert.equal(await G.Actions.join(late.db, tid, 'd', 'おそいひと'), true);
  assert.equal(await G.Actions.join(late.db, tid, 'd', 'おそいひと'), false, '一度だけ');
  const all = cs.concat([late]);
  // 1ラウンド目を進める（d は参加者でないので回答できない…書けても再生で無視）
  for (let g = 0; g < 100; g++) {
    await synced(all);
    const { table, st } = view(cs[0]);
    if (st.round === 1) break;
    if (st.phase === 'answer') { await Promise.all(cs.map((c, i) => G.Actions.answer(c.db, tid, 0, c.pid, 0, answerFor(table.meta.rounds[0], i)))); await G.Actions.answer(late.db, tid, 0, 'd', 0, answerFor(table.meta.rounds[0], 9)); continue; }
    if (st.phase === 'reveal') { await G.Actions.act(cs[0].db, tid, table.log.length, { p: 'a', k: 'next', f: st.mark }); continue; }
    if (st.phase === 'vote') { await Promise.all(cs.map((c) => G.Actions.vote(c.db, tid, 0, c.pid, st.cur.order.find((x) => x !== c.pid)))); continue; }
    NOW = Math.max(NOW, st.deadline + G.TO_GRACE);
    await G.Actions.act(cs[0].db, tid, table.log.length, { p: 'a', k: 'to', f: st.mark });
  }
  const st1 = view(cs[0]).st;
  assert.equal(st1.round, 1);
  assert.ok(!st1.rounds[0].order.includes('d'), '1ラウンド目の回答には入らない');
  assert.deepEqual(st1.P[1].slice(0, 3).sort(), ['a', 'b', 'c']); assert.equal(st1.P[1][3], 'd', '途中参加は後ろに');
  assert.equal(st1.names.d, 'おそいひと');
  NOW += 10;
  await G.Actions.join(later.db, tid, 'e', 'もっとおそい');
  await synced(all);
  assert.deepEqual(view(cs[0]).st.P[1], st1.P[1], '2ラウンド目に来た人は入らない');
});

test('殿堂: 条件を満たしたら一度だけ書かれる。消しても書き直されない。current でないゲームには書けない', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ'), client('d', 'ばば')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, server(), online, 'a', D, seeded(8), NOW);
  // 1ラウンド目の結果まで
  for (let g = 0; g < 100; g++) {
    await synced(cs);
    const { table, st } = view(cs[0]);
    if (st.phase === 'result') break;
    if (st.phase === 'answer') { await Promise.all(cs.map((c, i) => G.Actions.answer(c.db, tid, 0, c.pid, 0, answerFor(table.meta.rounds[0], i)))); continue; }
    if (st.phase === 'reveal') { await G.Actions.act(cs[0].db, tid, table.log.length, { p: 'a', k: 'next', f: st.mark }); continue; }
    if (st.phase === 'vote') { await Promise.all(cs.map((c) => G.Actions.vote(c.db, tid, 0, c.pid, st.cur.order.find((x) => x !== c.pid)))); continue; }
    NOW = Math.max(NOW, st.deadline + G.TO_GRACE);
    await G.Actions.act(cs[0].db, tid, table.log.length, { p: 'a', k: 'to', f: st.mark });
  }
  assert.equal(await G.Actions.hallVote(cs[0].db, tid, 0, 'a', 'a'), false, '自分の回答には押せない（ルール）');
  assert.equal(await G.Actions.hallVote(cs[1].db, tid, 0, 'a', 'b'), true);
  assert.equal(await G.Actions.hallVote(cs[1].db, tid, 0, 'a', 'b'), false, '一度だけ');
  await waitFor(() => { const t = cs[0].db.tree.tables[tid]; return t.hallVotes && t.hallVotes[0] && t.hallVotes[0].a; }, '殿堂の票が届く');
  let { table, st } = view(cs[0]);
  assert.equal(E.hallStatus(st, 0, 'a', table.hallVotes[0].a).made, false, '4人: 3人中1人ではまだ');
  NOW += 1; // 時間切れの当番より前に殿堂の当番が出るよう、締め切りの手前
  assert.equal(await G.Actions.hallVote(cs[2].db, tid, 0, 'a', 'c'), true);
  await waitFor(() => { const t = cs[0].db.tree.tables[tid]; return t.hallVotes && t.hallVotes[0] && t.hallVotes[0].a && Object.keys(t.hallVotes[0].a).length === 2; }, '殿堂の票が届く');
  ({ table, st } = view(cs[0]));
  const d = G.duty(cs[0].db.tree, table, st, st.start + 1);
  assert.deepEqual(d, { kind: 'hall', r: 0, author: 'a' });
  const entry = G.hallEntry(D, table, st, 0, 'a');
  const res = await Promise.all([G.Actions.writeHall(cs[0].db, tid, 0, 'a', entry), G.Actions.writeHall(cs[3].db, tid, 0, 'a', entry)]);
  assert.ok(res.some(Boolean));
  const key = tid + '_0_a';
  assert.equal(server().hall[key].votes, 2); assert.equal(server().hall[key].name, 'はは');
  await waitFor(() => { const t = cs[0].db.tree.tables[tid]; return t.hallMade && t.hallMade[0] && t.hallMade[0].a; }, 'hallMade が届く');
  ({ table, st } = view(cs[0]));
  assert.equal(G.duty(cs[0].db.tree, table, st, st.start + 1), null, 'hallMade があるので当番なし');
  await G.Actions.removeHall(cs[0].db, key);                     // 本人が消す
  await waitFor(() => !(cs[0].db.tree.hall && cs[0].db.tree.hall[key]), '消えたのが届く');
  ({ table, st } = view(cs[0]));
  assert.equal(G.duty(cs[0].db.tree, table, st, st.start + 1), null, '消しても書き直さない');
  await assert.rejects(cs[0].db.put('hall/zzzz_0_a', Object.assign({}, entry, { tid: 'zzzz', t: F.SERVER_TIME })), F.DeniedError, 'current でないゲームの殿堂');
});

test('開演の同時押しで1つ。決まっていない場所・形の違う記録は拒否（絵文字は通る）。中止後は書けない。お題の追加', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const r = await Promise.all(cs.map((c, i) => G.Actions.start(c.db, server(), online, c.pid, D, seeded(20 + i), NOW)));
  assert.equal(r.filter(Boolean).length, 1);
  const tid = r.find(Boolean);
  await waitFor(() => Object.keys(server().tables).length === 1, '負けた側のテーブルが消える');
  const db = cs[0].db, Dn = F.DeniedError, T = 'tables/' + tid, now = F.SERVER_TIME;
  await assert.rejects(db.put('junk', 1), Dn);
  await assert.rejects(db.put(T + '/junk', 1), Dn);
  await assert.rejects(db.put(T + '/meta/mode', 'koto'), Dn, 'meta は書き換えられない');
  await assert.rejects(db.put(T + '/answers/2/a/v0', { a: ['x'], t: now }), Dn, 'ラウンドは 0|1');
  await assert.rejects(db.put(T + '/answers/0/a/v100', { a: ['x'], t: now }), Dn, '版は 0〜99');
  await assert.rejects(db.put(T + '/answers/0/a/v0', { a: ['x', 'y', 'z'], t: now }), Dn, '穴は2つまで');
  await assert.rejects(db.put(T + '/answers/0/a/v0', { a: ['あ'.repeat(41)], t: now }), Dn, '長すぎる');
  await assert.rejects(db.put(T + '/answers/0/a/v0', { a: ['x'], t: 5 }), Dn, '時刻のごまかし');
  assert.equal(await G.Actions.answer(db, tid, 0, 'a', 0, ['🎉'.repeat(20)]), true, '絵文字20文字（UTF-16 では40）は通る');
  assert.equal(await G.Actions.answer(db, tid, 0, 'a', 0, ['ほか']), false, '同じ版は一度だけ');
  await assert.rejects(db.put(T + '/quiz/a/v0', { c: 4, t: now }), Dn);
  await assert.rejects(db.put(T + '/stamps/0/b/a', { s: 7, t: now }), Dn);
  await assert.rejects(db.put(T + '/log/a0', { p: 'a', k: 'next', t: now }), Dn, 'f が要る');
  await assert.rejects(db.put(T + '/log/a0', { p: 'a', k: 'skip', f: 'x', t: now }), Dn, '種類');
  await assert.rejects(db.put('settings', { mode: 'xx', family: true }), Dn);
  // 時間制限なし（U1）は真偽値だけ
  await assert.rejects(db.put('settings', { mode: 'normal', family: true, untimed: 'yes' }), Dn, 'settings.untimed は true/false');
  await assert.rejects(db.put('settings/untimed', 1), Dn, 'settings.untimed は true/false');
  await db.put('settings/untimed', false); await db.put('settings/untimed', true);
  const goodMeta = { players: ['a', 'b', 'c'], names: { a: 'は' }, host: 'a', mode: 'normal', parents: [0, 1], rounds: [{ kind: 'normal' }, { kind: 'normal' }], ver: 2, createdAt: now };
  await assert.rejects(db.put('tables/zzz/meta', Object.assign({}, goodMeta, { untimed: 'yes' })), Dn, 'meta.untimed は true/false');
  await assert.rejects(db.put('tables/zzz/meta', Object.assign({}, goodMeta, { untimed: 1 })), Dn, 'meta.untimed は true/false');
  await db.put('tables/zzy/meta', Object.assign({}, goodMeta, { untimed: true }));
  await db.remove('tables/zzy');
  // 決まっていない子は葉の階層でも拒否（仕様 §4）
  await assert.rejects(db.put(T + '/log/a0', { p: 'a', k: 'next', f: 'reveal:0:0', t: now, junk: 'x' }), Dn, 'log に余計な子');
  await assert.rejects(db.put(T + '/answers/0/b/v0', { a: ['x'], t: now, junk: 'x' }), Dn, '回答に余計な子');
  await assert.rejects(db.put(T + '/answers/0/b/v0', { a: { 0: 'x', foo: 'y' }, t: now }), Dn, '回答の a に余計な子');
  await assert.rejects(db.put(T + '/votes/0/b', { first: 'a', t: now, junk: 1 }), Dn, '票に余計な子');
  await assert.rejects(db.put('presence/a', { name: 'はは', lastSeen: 1, junk: 1 }), Dn, 'presence に余計な子');
  await assert.rejects(db.put('custom/abcd1234', { text: 'x', by: 'a', name: 'は', t: now, junk: 1 }), Dn, 'お題に余計な子');
  assert.equal(await G.Actions.stamp(db, tid, 0, 'b', 'a', 2), true);
  assert.equal(await G.Actions.stamp(db, tid, 0, 'b', 'a', 3), false, 'スタンプは一度だけ');
  // お題の追加（作る・消すだけ）
  await G.Actions.addCustom(db, '家族で考えたお題', 'a', 'はは');
  const id = Object.keys(server().custom)[0];
  await assert.rejects(db.put('custom/' + id + '/text', 'かきかえ'), Dn, '上書きできない');
  await assert.rejects(db.put('custom/' + id, { text: 'かきかえ', by: 'a', name: 'はは', t: now }), Dn);
  await G.Actions.removeCustom(cs[1].db, id);
  assert.equal(server().custom, undefined);
  // 中止
  assert.equal(await G.Actions.abort(db, tid), true);
  await assert.rejects(db.put(T + '/answers/0/b/v0', { a: ['x'], t: now }), Dn);
});

test('もう一度・待合室への同時押しで1つ。止まった after は8秒後に当番が待合室へ', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  let tid = await G.Actions.start(cs[0].db, server(), online, 'a', D, seeded(30), NOW);
  const res = await Promise.all([
    G.Actions.after(cs[0].db, cs[0].db.tree, tid, 'again', 'a', online, D, seeded(31), NOW),
    G.Actions.after(cs[1].db, cs[1].db.tree, tid, 'lobby', 'b', online, D, seeded(32), NOW),
  ]);
  assert.equal(res.filter(Boolean).length, 1);
  const win = res.find(Boolean);
  if (win !== 'lobby') { assert.equal(server().current, win); tid = win; }
  else tid = await G.Actions.start(cs[0].db, server(), online, 'a', D, seeded(33), NOW);
  // after だけ書かれて止まった
  await cs[2].db.put('tables/' + tid + '/after', { k: 'again', by: 'c', t: F.SERVER_TIME });
  await waitFor(() => cs[1].db.tree && cs[1].db.tree.tables && cs[1].db.tree.tables[tid] && cs[1].db.tree.tables[tid].after, 'after');
  const { table, st } = view(cs[1]);
  assert.equal(G.duty(cs[1].db.tree, table, st, table.after.t + G.AFTER_STALL - 1), null);
  assert.deepEqual(G.duty(cs[1].db.tree, table, st, table.after.t + G.AFTER_STALL), { kind: 'cleanup' });
  await assert.rejects(cs[1].db.put('tables/' + tid + '/answers/0/b/v0', { a: ['x'], t: F.SERVER_TIME }), F.DeniedError, 'after のあとは回答できない');
  assert.equal(await G.Actions.hallVote(cs[0].db, tid, 0, 'b', 'a'), true, 'after のあとも current のあいだは殿堂入り！を押せる');
  assert.equal(await G.Actions.writeHall(cs[0].db, tid, 0, 'b', { tid, r: 0, odai: 'お題', answer: 'こたえ', name: 'ちち', by: 'b', zabuton: 0, votes: 1, t: F.SERVER_TIME }), true, 'after のあとも殿堂は書ける');
  assert.equal(await G.Actions.cleanup(cs[1].db, tid), true);
  assert.equal(server().current, undefined);
});
