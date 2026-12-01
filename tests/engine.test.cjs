// 進行の再生（仕様 §3、受け入れ基準 §6-4・§6-5）
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');

const T0 = 1_000_000;
const L = E.LIMIT;
function meta(n, opts) {
  opts = opts || {};
  const players = Array.from({ length: n }, (_, i) => 'p' + i);
  const normal = (i) => ({ kind: 'normal', text: 'お題' + i, parts: [{ s: 'お題' + i }], seed: 11 + i });
  const koto = { kind: 'koto', koto: 0, text: '{X}の上にも三年', parts: [{ s: '〇〇', hole: 0 }, { s: 'の上にも三年' }], blanks: 1, seed: 7 };
  const rounds = opts.rounds || [opts.r0 || normal(0), opts.r1 || normal(1)];
  const m = { players, names: Object.fromEntries(players.map((p) => [p, 'な' + p])), parents: opts.parents || [0, 1], rounds, ver: 1, createdAt: T0 };
  if (rounds.some((r) => r.kind === 'koto')) m.quiz = opts.quiz || { koto: 0, choices: [0, 5, 9, 12], answer: 0 };
  if (opts.koto) m.rounds = [koto, normal(1)], m.quiz = { koto: 0, choices: [3, 0, 9, 12], answer: 1 };
  return m;
}
/** 記録を作る道具 */
function rec() {
  const r = { log: [], join: {}, answers: {}, votes: {}, quiz: {} };
  r.to = (f, t) => { r.log.push({ p: 'x', k: 'to', f, t }); return r; };
  r.next = (p, f, t) => { r.log.push({ p, k: 'next', f, t }); return r; };
  r.ans = (round, p, a, t) => { const o = ((r.answers[round] = r.answers[round] || {})[p] = r.answers[round][p] || {}); o['v' + Object.keys(o).length] = { a: Array.isArray(a) ? a : [a], t }; return r; };
  r.vote = (round, p, first, second, t) => { (r.votes[round] = r.votes[round] || {})[p] = Object.assign({ first, t }, second ? { second } : {}); return r; };
  return r;
}
const play = (m, r) => E.replay(m, r);
/** お題発表を飛ばして回答の場面にする（odai の to）。戻り値: 回答の開始時刻 */
function toAnswer(r, m, round, t) { const lim = m.rounds[round].kind === 'koto' ? L.odaiKoto : L.odai; r.to('odai:' + round, t + lim); return t + lim; }

test('発表の順: 乱数の定義どおり・決定的', () => {
  // 定義どおりの手計算: x0=seed, x1 = (x0*1664525+1013904223) mod 2^32
  const rnd = E.lcg(1);
  assert.equal(rnd(), ((1 * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const a = E.revealOrder(['c', 'a', 'b', 'd'], 42), b = E.revealOrder(['d', 'b', 'a', 'c'], 42);
  assert.deepEqual(a, b, '入力の順によらない');
  assert.deepEqual(a.slice().sort(), ['a', 'b', 'c', 'd']);
  assert.notDeepEqual(E.revealOrder(['a', 'b', 'c', 'd', 'e', 'f'], 1), E.revealOrder(['a', 'b', 'c', 'd', 'e', 'f'], 2));
});

test('回答: 全員そろえば早締め（t1＝各人の最初の有効な版の最大）。t1 ちょうどの版は有効。形の違う版のあとの正しい版', () => {
  const m = meta(3, { r0: { kind: 'shibari', text: '4文字の…', parts: [{ s: '4', lot: 1 }, { s: '文字の…' }], n: 4, seed: 5 } });
  const r = rec();
  const a0 = toAnswer(r, m, 0, T0);
  r.ans(0, 'p0', 'ちがうながさ', a0 + 1);     // 形が違う（4文字でない）→ 数えない
  r.ans(0, 'p0', 'にんじゃ', a0 + 5);
  r.ans(0, 'p1', 'さむらい', a0 + 3);
  let st = play(m, r);
  assert.equal(st.phase, 'answer'); assert.equal(st.answered.p0, true); assert.equal(st.answered.p2, false);
  r.ans(0, 'p1', 'からあげ', a0 + 9);         // 書き直し（t1 ちょうど）
  r.ans(0, 'p2', 'おにぎり', a0 + 9);         // 最後の1人 → t1 = a0+9
  r.ans(0, 'p0', 'すしやさ', a0 + 10);        // t1 のあと → 数えない
  st = play(m, r);
  assert.equal(st.phase, 'reveal'); assert.equal(st.start, a0 + 9);
  assert.deepEqual(st.cur.answers, { p0: ['にんじゃ'], p1: ['からあげ'], p2: ['おにぎり'] });
  assert.deepEqual(st.cur.order, E.revealOrder(['p0', 'p1', 'p2'], 5));
});

test('回答の時間切れ: 未回答は発表に出ない。締め切り後の版は数えない。回答0なら結果へ', () => {
  const m = meta(4);
  let r = rec();
  let a0 = toAnswer(r, m, 0, T0);
  r.ans(0, 'p0', 'いち', a0 + 1); r.ans(0, 'p1', 'に', a0 + 2);
  r.ans(0, 'p2', 'おそい', a0 + L.answer);    // 締め切りちょうど → 数えない
  r.to('answer:0', a0 + L.answer - 1);        // 締め切り前の to → 無視
  assert.equal(play(m, r).phase, 'answer', '締め切り前の to は無視');
  r.to('answer:0', a0 + L.answer + 1500);
  let st = play(m, r);
  assert.equal(st.phase, 'reveal');
  assert.deepEqual(Object.keys(st.cur.answers).sort(), ['p0', 'p1']);
  r = rec(); a0 = toAnswer(r, m, 0, T0); r.to('answer:0', a0 + L.answer);
  st = play(m, r);
  assert.equal(st.phase, 'result'); assert.deepEqual(st.rounds[0].order, []);
});

test('発表: next は印つきで二重でも1つ、観戦者の next は無視、10秒で自動、最後は投票へ', () => {
  const m = meta(3);
  const r = rec();
  const a0 = toAnswer(r, m, 0, T0);
  r.ans(0, 'p0', 'あ', a0 + 1); r.ans(0, 'p1', 'い', a0 + 2); r.ans(0, 'p2', 'う', a0 + 3);
  r.next('stranger', 'reveal:0:0', a0 + 4);
  assert.equal(play(m, r).step, 0);
  r.next('p0', 'reveal:0:0', a0 + 5); r.next('p1', 'reveal:0:0', a0 + 5);
  let st = play(m, r);
  assert.equal(st.step, 1);
  r.to('reveal:0:0', a0 + 5 + L.reveal);       // 印違い
  assert.equal(play(m, r).step, 1);
  r.to('reveal:0:1', a0 + 5 + L.reveal);
  st = play(m, r);
  assert.equal(st.step, 2);
  r.next('p2', 'reveal:0:2', st.start + 1);
  st = play(m, r);
  assert.equal(st.phase, 'vote');
});

/** 6人のラウンド0を投票の場面まで進める（全員回答） */
function toVote(m, r) {
  const a0 = toAnswer(r, m, 0, T0);
  m.players.forEach((p, i) => r.ans(0, p, 'こたえ' + i, a0 + 1 + i));
  let st = play(m, r);
  for (let i = 0; i < m.players.length; i++) { r.next('p0', 'reveal:0:' + i, st.start + 1); st = play(m, r); }
  assert.equal(st.phase, 'vote');
  return st.start;
}

test('座布団の計算例（6人）: 1番に3人・2番に1人から選ばれた回答は 7枚', () => {
  const m = meta(6); const r = rec();
  const v0 = toVote(m, r);
  r.vote(0, 'p1', 'p0', 'p2', v0 + 1); r.vote(0, 'p2', 'p0', 'p1', v0 + 1); r.vote(0, 'p3', 'p0', 'p1', v0 + 1);
  r.vote(0, 'p4', 'p1', 'p0', v0 + 1); r.vote(0, 'p5', 'p1', 'p2', v0 + 1);
  r.vote(0, 'p0', 'p1', 'p2', v0 + 2);
  const st = play(m, r);
  assert.equal(st.phase, 'result'); assert.equal(st.start, v0 + 2, '全員の票がそろって早締め');
  assert.equal(st.rounds[0].zab.p0, 2 * 3 + 1 * 1);
  assert.equal(st.total.p0, 7);
});

test('投票の形: 自分・回答していない人・二重・first と同じ second・締め切り後・未回答の人も投票できる', () => {
  const m = meta(5); const r = rec();
  const a0 = toAnswer(r, m, 0, T0);
  r.ans(0, 'p0', 'あ', a0 + 1); r.ans(0, 'p1', 'い', a0 + 1); r.ans(0, 'p2', 'う', a0 + 1); // p3,p4 は未回答
  r.to('answer:0', a0 + L.answer);
  let st = play(m, r);
  for (let i = 0; i < 3; i++) { r.next('p3', 'reveal:0:' + i, st.start + 1); st = play(m, r); }
  const v0 = st.start;
  r.vote(0, 'p0', 'p0', 'p1', v0 + 1);         // 自分 → 無効
  r.vote(0, 'p1', 'p3', null, v0 + 1);         // 回答していない人 → 無効
  r.vote(0, 'p2', 'p0', 'p0', v0 + 1);         // second が first と同じ → second だけ捨てる
  r.vote(0, 'p3', 'p1', 'p2', v0 + 1);         // 未回答の人も投票できる
  r.vote(0, 'p4', 'p2', 'p0', v0 + L.vote);    // 締め切りちょうど → 無効
  st = play(m, r);
  assert.equal(st.phase, 'vote');
  r.to('vote:0', v0 + L.vote);
  st = play(m, r);
  assert.deepEqual(st.rounds[0].votes, { p2: { first: 'p0' }, p3: { first: 'p1', second: 'p2' } });
  assert.deepEqual(st.rounds[0].zab, { p0: 2, p1: 2, p2: 1 });
});

test('3人のときは1番だけ（second は捨てる）。4人以上でも選べる回答が1つなら1番だけ', () => {
  let m = meta(3), r = rec();
  let a0 = toAnswer(r, m, 0, T0);
  ['p0', 'p1', 'p2'].forEach((p, i) => r.ans(0, p, 'か' + i, a0 + 1));
  let st = play(m, r);
  for (let i = 0; i < 3; i++) { r.next('p0', 'reveal:0:' + i, st.start + 1); st = play(m, r); }
  let v0 = st.start;
  r.vote(0, 'p0', 'p1', 'p2', v0 + 1); r.vote(0, 'p1', 'p2', 'p0', v0 + 1); r.vote(0, 'p2', 'p0', 'p1', v0 + 1);
  st = play(m, r);
  assert.deepEqual(st.rounds[0].zab, { p0: 2, p1: 2, p2: 2 });
  m = meta(4); r = rec();
  a0 = toAnswer(r, m, 0, T0);
  r.ans(0, 'p0', 'ひとつ', a0 + 1); r.ans(0, 'p1', 'ふたつ', a0 + 1); // p0 から見ると選べるのは p1 だけ
  r.to('answer:0', a0 + L.answer);
  st = play(m, r);
  for (let i = 0; i < 2; i++) { r.next('p0', 'reveal:0:' + i, st.start + 1); st = play(m, r); }
  v0 = st.start;
  r.vote(0, 'p0', 'p1', 'p1', v0 + 1); r.vote(0, 'p1', 'p0', 'p0', v0 + 1);
  r.vote(0, 'p2', 'p0', 'p1', v0 + 1); r.vote(0, 'p3', 'p1', 'p0', v0 + 2);
  st = play(m, r);
  assert.equal(st.phase, 'result');
  assert.deepEqual(st.rounds[0].zab, { p0: 2 + 2 + 1, p1: 2 + 1 + 2 });
});

test('2ラウンド通し: 2ラウンド目の親・result 1 から final（ことわざ無し）／quiz（ことわざあり）・同数の順位', () => {
  for (const withKoto of [false, true]) {
    const m = meta(3, withKoto ? { koto: true } : {}); const r = rec();
    let t = T0;
    for (let round = 0; round < 2; round++) {
      const a0 = toAnswer(r, m, round, t);
      const ans = m.rounds[round].kind === 'koto' ? (i) => ['ねこ' + i] : (i) => 'こたえ' + i;
      m.players.forEach((p, i) => r.ans(round, p, ans(i), a0 + 1));
      let st = play(m, r);
      assert.equal(st.round, round); assert.equal(st.phase, 'reveal');
      for (let i = 0; i < 3; i++) { r.next(st.parents[round], 'reveal:' + round + ':' + i, st.start + 1); st = play(m, r); }
      const v0 = st.start;
      r.vote(round, 'p0', 'p1', null, v0 + 1); r.vote(round, 'p1', 'p0', null, v0 + 1); r.vote(round, 'p2', 'p0', null, v0 + 1);
      st = play(m, r);
      assert.equal(st.phase, 'result');
      t = st.start + L.result;
      r.to('result:' + round, t);
    }
    let st = play(m, r);
    assert.equal(st.parents[1], 'p1'); assert.notEqual(st.parents[0], st.parents[1]);
    assert.deepEqual(st.total, { p0: 8, p1: 4, p2: 0 });
    if (!withKoto) { assert.equal(st.phase, 'final'); }
    else {
      assert.equal(st.phase, 'quiz');
      const q0 = st.start;
      r.quiz.p0 = { v0: { c: 0, t: q0 + 1 }, v1: { c: 1, t: q0 + 2 } };  // 変えた（最後が有効）
      r.quiz.p1 = { v0: { c: 1, t: q0 + L.quiz } };                       // 締め切りちょうど → 無効
      r.to('quiz:0', q0 + L.quiz);
      st = play(m, r);
      assert.equal(st.phase, 'final');
      assert.deepEqual(st.quizResult, { p0: { c: 1, ok: true }, p1: null, p2: null });
    }
    assert.deepEqual(st.standings.list.map((x) => [x.pid, x.place]), [['p0', 1], ['p1', 2], ['p2', 3]]);
    assert.deepEqual(st.standings.winners, ['p0']);
  }
});

test('途中参加: 2ラウンド目の開始前に join した人だけ2ラウンド目から。早い順に10人まで。2ラウンド目の途中は入らない', () => {
  const m = meta(8); const r = rec();
  r.join.late1 = { t: T0 + 5, name: 'おそいひと' };
  r.join.late3 = { t: T0 + 5, name: 'さん' };   // 同じ時刻なら pid 順
  r.join.late2 = { t: T0 + 3, name: 'に' };
  const a0 = toAnswer(r, m, 0, T0);
  r.to('answer:0', a0 + L.answer);              // 回答0 → 結果へ
  let st = play(m, r);
  assert.equal(st.phase, 'result');
  const r1 = st.start + L.result;
  r.join.tooLate = { t: r1 + 1, name: 'まにあわない' };
  r.to('result:0', r1);
  st = play(m, r);
  assert.equal(st.round, 1);
  assert.deepEqual(st.P[1].slice(8), ['late2', 'late1'], '早い順・同時刻は pid 順・10人まで');
  assert.equal(st.P[1].length, 10);
  assert.equal(st.names.late2, 'に');
  // 2ラウンド目の回答は参加者だけ
  const b0 = toAnswer(r, m, 1, r1);
  r.ans(1, 'late2', 'はいれた', b0 + 1); r.ans(1, 'tooLate', 'はいれない', b0 + 1);
  st = play(m, r);
  assert.equal(st.answered.late2, true); assert.equal(st.answered.tooLate, undefined);
});

test('不正な meta で止まる。同じ記録なら同じ状態', () => {
  const ok = meta(3);
  assert.equal(E.badMeta(ok), null);
  const bad = (f) => { const m = JSON.parse(JSON.stringify(ok)); f(m); return E.replay(m, rec()).stopped; };
  assert.equal(bad((m) => { m.players = ['a', 'b']; }), '参加者');
  assert.equal(bad((m) => { m.players = ['a', 'a', 'b']; }), '参加者');
  assert.equal(bad((m) => { m.rounds.pop(); }), 'お題');
  assert.equal(bad((m) => { m.rounds[0] = { kind: 'shibari', text: 'x', parts: [{ s: 'x' }], n: 9, seed: 1 }; }), 'お題');
  assert.equal(bad((m) => { m.rounds[1].seed = -1; }), 'お題');
  assert.equal(bad((m) => { m.parents = [1, 1]; }), '親');
  assert.equal(bad((m) => { m.parents = [0, 3]; }), '親');
  assert.equal(bad((m) => { m.quiz = { koto: 0, choices: [0, 1, 2, 3], answer: 0 }; }), 'クイズ', 'ことわざが無いのにクイズ');
  const k = meta(3, { koto: true });
  assert.equal(E.badMeta(k), null);
  const kb = JSON.parse(JSON.stringify(k)); kb.quiz.choices = [0, 0, 1, 2];
  assert.equal(E.badMeta(kb), 'クイズ');
  const st = E.replay(Object.assign({}, ok, { parents: [0, 0] }), rec());
  assert.equal(st.deadline, null);
  const r = rec(); const a0 = toAnswer(r, ok, 0, T0); r.ans(0, 'p0', 'あ', a0 + 1);
  assert.deepEqual(play(ok, r), play(ok, JSON.parse(JSON.stringify(r))));
});

test('殿堂の条件（本人以外の半数以上）: 3・4・5・10人の境界', () => {
  const st = { P: [] };
  const check = (n, pushes) => { st.P[0] = Array.from({ length: n }, (_, i) => 'p' + i); const v = {}; for (let i = 1; i <= pushes; i++) v['p' + i] = { t: 1 }; return E.hallStatus(st, 0, 'p0', v); };
  assert.deepEqual(check(3, 0), { count: 0, eligible: 2, made: false });
  assert.equal(check(3, 1).made, true, '3人: 2人中1人');
  assert.equal(check(4, 1).made, false); assert.equal(check(4, 2).made, true, '4人: 3人中2人');
  assert.equal(check(5, 1).made, false); assert.equal(check(5, 2).made, true, '5人: 4人中2人');
  assert.equal(check(10, 4).made, false); assert.equal(check(10, 5).made, true, '10人: 9人中5人');
  st.P[0] = ['p0', 'p1', 'p2'];
  assert.equal(E.hallStatus(st, 0, 'p0', { p0: { t: 1 }, x: { t: 1 } }).count, 0, '本人と参加者以外は数えない');
});

test('時間制限なし（U1）: 回答・投票は締め切りなし（to が効かない・当番も書かない）、全員そろえば進む。お題・発表・結果・意味当ては時間で進む。ふつうの meta は今までどおり', () => {
  const G = require('../src/game.js');
  const H = 3600e3;
  const m = Object.assign(meta(3, { koto: true }), { untimed: true });
  const r = rec();
  let st = play(m, r);
  assert.equal(st.untimed, true);
  assert.equal(st.phase, 'odai'); assert.equal(st.deadline, T0 + L.odaiKoto, 'お題発表（ことわざの紹介）は時間で進む');
  const a0 = toAnswer(r, m, 0, T0);
  st = play(m, r);
  assert.equal(st.phase, 'answer'); assert.equal(st.deadline, null, '回答に締め切りなし');
  const tbl = () => ({ log: r.log, after: null, hallMade: {}, hallVotes: {} });
  assert.equal(G.duty(null, tbl(), st, a0 + 10 * H), null, '当番は時間切れを書かない');
  r.to('answer:0', a0 + L.answer + 1500);
  r.ans(0, 'p0', ['ねこ'], a0 + H);             // 45秒をはるかに過ぎても有効
  r.ans(0, 'p1', ['いぬ'], a0 + 2 * H);
  st = play(m, r);
  assert.equal(st.phase, 'answer', 'to は効かない・1人足りないので待つ');
  assert.equal(st.answered.p0, true); assert.equal(st.answered.p2, false);
  r.ans(0, 'p2', ['とり'], a0 + 3 * H);
  st = play(m, r);
  assert.equal(st.phase, 'reveal', '全員そろったら進む'); assert.equal(st.start, a0 + 3 * H);
  assert.deepEqual(Object.keys(st.cur.answers).sort(), ['p0', 'p1', 'p2']);
  assert.equal(st.deadline, st.start + L.reveal, '発表は時間で進む');
  for (let i = 0; i < 3; i++) { r.to('reveal:0:' + i, st.start + L.reveal); st = play(m, r); }
  assert.equal(st.phase, 'vote'); assert.equal(st.deadline, null, '投票に締め切りなし');
  const v0 = st.start;
  assert.equal(G.duty(null, tbl(), st, v0 + 10 * H), null);
  r.to('vote:0', v0 + L.vote + 1500);
  r.vote(0, 'p0', 'p1', null, v0 + H); r.vote(0, 'p1', 'p0', null, v0 + H);
  st = play(m, r);
  assert.equal(st.phase, 'vote', 'to は効かない・1人足りないので待つ');
  r.vote(0, 'p2', 'p0', null, v0 + 2 * H);
  st = play(m, r);
  assert.equal(st.phase, 'result', '全員の票がそろったら進む'); assert.equal(st.rounds[0].zab.p0, 4);
  assert.equal(st.deadline, st.start + L.result, '結果は時間で進む');
  const d = G.duty(null, tbl(), st, st.deadline + G.TO_GRACE);
  assert.equal(d && d.kind, 'to', '結果の時間切れは当番が書く');
  r.to('result:0', st.deadline);
  st = play(m, r); assert.equal(st.round, 1); assert.equal(st.phase, 'odai'); assert.equal(st.deadline, st.start + L.odai);
  // 2ラウンド目: 回答・投票をそろえて quiz へ
  const b0 = toAnswer(r, m, 1, st.start);
  m.players.forEach((p, i) => r.ans(1, p, 'こたえ' + i, b0 + H));
  st = play(m, r);
  for (let i = 0; i < 3; i++) { r.to('reveal:1:' + i, st.start + L.reveal); st = play(m, r); }
  r.vote(1, 'p0', 'p1', null, st.start + H); r.vote(1, 'p1', 'p0', null, st.start + H); r.vote(1, 'p2', 'p0', null, st.start + H);
  st = play(m, r); assert.equal(st.phase, 'result');
  r.to('result:1', st.deadline); st = play(m, r);
  assert.equal(st.phase, 'quiz'); assert.equal(st.deadline, st.start + L.quiz, '意味当ては15秒のまま（おまけ・早締めなし）');
  r.to('quiz:0', st.deadline); st = play(m, r);
  assert.equal(st.phase, 'final');
  // ふつうの meta・true 以外の値は今までどおり
  for (const u of [undefined, false, 'yes', 1]) {
    const m2 = meta(3); if (u !== undefined) m2.untimed = u;
    const r2 = rec(); const c0 = toAnswer(r2, m2, 0, T0);
    let s2 = play(m2, r2);
    assert.equal(s2.untimed, false); assert.equal(s2.deadline, c0 + L.answer, 'untimed=' + u + ' は時間制限あり');
    r2.to('answer:0', c0 + L.answer); s2 = play(m2, r2);
    assert.equal(s2.phase, 'result', 'to が効く');
  }
});
