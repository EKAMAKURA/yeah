/* 面白い事をyeah: 進行の再生（純粋な計算。仕様 docs/01_spec.md §2〜§3）
 * 全端末が同じ meta と記録から同じ状態を出す。端末の時刻・presence は見ない。
 * ブラウザでは window.YEN、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const O = isNode ? require('./odai.js') : root.YOD;

  const ENGINE_VER = 2; // 2: 時間制限なし（meta.untimed、仕様 §11 U1）（2026-12-01）
  const MIN_PLAYERS = 3, MAX_PLAYERS = 10, ROUNDS = 2, KOTO_COUNT = 100;
  const LIMIT = { odai: 10000, odaiKoto: 15000, answer: 45000, reveal: 10000, vote: 20000, result: 20000, quiz: 15000 };
  const KINDS = ['next', 'to'];
  /** 時間制限なし（U1）で締め切りを外す場面（人が考える・操作する場面）。お題発表・発表・結果・意味当ては時間で進む */
  const UNTIMED_PHASES = ['answer', 'vote'];
  const DATA = { kotowaza: { maxLenPerBlank: 10 } }; // validAnswer に渡す（ことわざの穴ごとの上限）

  /** 仕様 §3 の乱数（x = x*1664525+1013904223 mod 2^32） */
  function lcg(seed) { let x = seed >>> 0; return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; }; }
  /** 発表の順: pid を文字列順に並べて、seed の乱数で Fisher–Yates（末尾から） */
  function revealOrder(pids, seed) {
    const a = pids.slice().sort(), rnd = lcg(seed);
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  /** meta が正しくなければ理由の文字列 */
  function badMeta(meta) {
    const ps = Array.from(meta.players), n = ps.length; // Array.from で穴あきの配列も検査する
    if (n < MIN_PLAYERS || n > MAX_PLAYERS || new Set(ps).size !== n || !ps.every((p) => typeof p === 'string' && p)) return '参加者';
    const R = meta.rounds;
    if (!Array.isArray(R) || R.length !== ROUNDS) return 'お題';
    for (const r of R) {
      if (!r || !['normal', 'shibari', 'custom', 'koto'].includes(r.kind) || typeof r.text !== 'string' || !Array.isArray(r.parts) || !r.parts.length) return 'お題';
      if (!r.parts.every((p) => p && typeof p.s === 'string')) return 'お題';
      if (r.kind === 'shibari' && !(Number.isInteger(r.n) && r.n >= 3 && r.n <= 7)) return 'お題';
      if (r.kind === 'koto') {
        if (!(Number.isInteger(r.koto) && r.koto >= 0 && r.koto < KOTO_COUNT)) return 'お題';
        const holes = r.parts.filter((p) => p.hole != null).length;
        if (!(holes >= 1 && holes <= 2) || r.blanks !== holes) return 'お題';
      }
      if (!Number.isInteger(r.seed) || r.seed < 0) return 'お題';
    }
    const pa = meta.parents;
    if (!Array.isArray(pa) || pa.length !== ROUNDS || !pa.every((s) => Number.isInteger(s) && s >= 0 && s < n) || pa[0] === pa[1]) return '親';
    const hasKoto = R.some((r) => r.kind === 'koto');
    const q = meta.quiz;
    if (hasKoto !== !!q) return 'クイズ';
    if (q) {
      if (!Array.isArray(q.choices) || q.choices.length !== 4 || new Set(q.choices).size !== 4 || !q.choices.every((c) => Number.isInteger(c) && c >= 0 && c < KOTO_COUNT)) return 'クイズ';
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3 || q.choices[q.answer] !== q.koto) return 'クイズ';
    }
    return null;
  }

  /** 人ごとの版 {v0:{…,t}, v1:…} → [{n, t, …}]（番号 0〜99） */
  function versions(obj) {
    const out = [];
    if (!obj || typeof obj !== 'object') return out;
    for (const k of Object.keys(obj)) {
      const m = /^v(\d{1,2})$/.exec(k), x = obj[k];
      if (m && x && typeof x.t === 'number') out.push(Object.assign({ n: Number(m[1]) }, x));
    }
    return out;
  }
  /** 条件に合う版のうち最後のもの（t が最大、同じなら n が大きい） */
  function latest(vs) { let b = null; for (const v of vs) if (!b || v.t > b.t || (v.t === b.t && v.n > b.n)) b = v; return b; }

  /**
   * 記録から状態を出す。rec = { log[], join{pid:{t,name}}, answers{r:{pid:{vN:{a,t}}}}, votes{r:{pid:{first,second,t}}}, quiz{pid:{vN:{c,t}}} }
   * 戻り値 st（主なもの）:
   *   phase 'odai'|'answer'|'reveal'|'vote'|'result'|'quiz'|'final'、round、step（発表の番号）、start、deadline、mark、stopped
   *   P[r]（ラウンドの参加者 pid）、names（join の名前も含む）、rounds[r]（終わったラウンドの結果）、total{pid}、answered{pid}（今の回答の有無）、voted{pid}
   *   rounds[r] = { answers{pid:a}, order[pid], votes{pid:{first,second}}, zab{pid}, firsts{pid}, seconds{pid} }
   */
  function replay(meta, rec) {
    rec = rec || {};
    const log = rec.log || [], joins = rec.join || {}, ansRec = rec.answers || {}, voteRec = rec.votes || {}, quizRec = rec.quiz || {};
    const st = {
      phase: 'odai', round: 0, step: 0, start: meta.createdAt, stopped: null,
      P: [meta.players.slice()], names: Object.assign({}, meta.names || {}), parents: [], rounds: [], total: {},
      answered: {}, voted: {}, quizResult: null, cur: null, untimed: !!(meta && meta.untimed === true),
    };
    const bad = badMeta(meta);
    if (bad) { st.stopped = bad; return finish(st, meta); }
    st.parents = meta.parents.map((s) => meta.players[s]);
    for (const p of meta.players) st.total[p] = 0;
    const R = meta.rounds;
    let cur = null; // 今のラウンドの途中経過 {answers, order}

    const P = () => st.P[st.round];
    const inP = (pid) => P().includes(pid);
    const begin = (phase, t) => { st.phase = phase; st.start = t; };
    // 回答・投票の締め切り（時間制限なしなら Infinity。U1）
    const LA = st.untimed ? Infinity : LIMIT.answer, LV = st.untimed ? Infinity : LIMIT.vote;

    // ---- 回答 ----
    const validVersions = (pid) => versions(ansRec[st.round] && ansRec[st.round][pid])
      .filter((v) => v.t >= st.start && O.validAnswer(DATA, R[st.round], Array.isArray(v.a) ? v.a : objArr(v.a)))
      .map((v) => Object.assign({}, v, { a: Array.isArray(v.a) ? v.a : objArr(v.a) }));
    /** 早締めの時刻（全員が締め切り前に有効な版を出した）。無ければ null */
    const answerClose = () => {
      let mx = -Infinity;
      for (const p of P()) {
        const vs = validVersions(p).filter((v) => v.t < st.start + LA);
        if (!vs.length) return null;
        mx = Math.max(mx, Math.min(...vs.map((v) => v.t)));
      }
      return mx;
    };
    const finishAnswer = (t, early) => {
      const answers = {};
      for (const p of P()) {
        const vs = validVersions(p).filter((v) => (early ? v.t <= t : v.t < st.start + LA));
        const b = latest(vs);
        if (b) answers[p] = b.a.map((x) => String(x).trim());
      }
      const order = revealOrder(Object.keys(answers), R[st.round].seed);
      cur = { answers, order };
      if (!order.length) { finishVote(t, true); return; }
      st.step = 0; begin('reveal', t);
    };

    // ---- 投票 ----
    const optionsOf = (pid) => cur.order.filter((a) => a !== pid);
    const allowSecond = (pid) => P().length >= 4 && optionsOf(pid).length >= 2;
    /** 有効な票（§2）。無効なら null */
    const voteOf = (pid) => {
      const v = voteRec[st.round] && voteRec[st.round][pid];
      if (!v || typeof v.t !== 'number' || v.t < st.start || v.t >= st.start + LV) return null;
      const opts = optionsOf(pid);
      if (!opts.includes(v.first)) return null;
      const out = { first: v.first, t: v.t };
      if (allowSecond(pid) && v.second != null && v.second !== v.first && opts.includes(v.second)) out.second = v.second;
      return out;
    };
    const voteClose = () => {
      let mx = -Infinity, any = false;
      for (const p of P()) {
        if (!optionsOf(p).length) continue;
        const v = voteOf(p);
        if (!v) return null;
        any = true; mx = Math.max(mx, v.t);
      }
      return any ? mx : null;
    };
    const finishVote = (t, empty) => {
      const votes = {}, zab = {}, firsts = {}, seconds = {};
      for (const a of cur.order) { zab[a] = 0; firsts[a] = 0; seconds[a] = 0; }
      if (!empty) for (const p of P()) {
        const v = voteOf(p); if (!v) continue;
        votes[p] = { first: v.first }; zab[v.first] += 2; firsts[v.first] += 1;
        if (v.second) { votes[p].second = v.second; zab[v.second] += 1; seconds[v.second] += 1; }
      }
      for (const p of P()) { if (!(p in st.total)) st.total[p] = 0; st.total[p] += zab[p] || 0; }
      st.rounds[st.round] = { answers: cur.answers, order: cur.order, votes, zab, firsts, seconds, P: P().slice() };
      begin('result', t);
    };

    // ---- ラウンドの切り替え ----
    const nextRound = (t) => {
      if (st.round + 1 < ROUNDS) {
        // 2ラウンド目の参加者: 1ラウンド目の参加者＋この時刻より前に join した人（t の早い順、同じなら pid 順、10人まで）
        const add = Object.keys(joins).filter((p) => !st.P[0].includes(p) && joins[p] && typeof joins[p].t === 'number' && joins[p].t < t)
          .sort((a, b) => joins[a].t - joins[b].t || (a < b ? -1 : a > b ? 1 : 0));
        const p1 = st.P[0].concat(add).slice(0, MAX_PLAYERS);
        for (const p of p1) if (!st.names[p] && joins[p] && joins[p].name) st.names[p] = String(joins[p].name);
        st.P.push(p1);
        st.round += 1; cur = null; begin('odai', t);
      } else if (meta.quiz) begin('quiz', t);
      else begin('final', t);
    };
    const finishQuiz = () => {
      const res = {};
      for (const p of st.P[ROUNDS - 1]) {
        const b = latest(versions(quizRec[p]).filter((v) => v.t >= st.start && v.t < st.start + LIMIT.quiz && Number.isInteger(v.c) && v.c >= 0 && v.c <= 3));
        res[p] = b ? { c: b.c, ok: b.c === meta.quiz.answer } : null;
      }
      st.quizResult = res;
    };

    /** 時刻 t までに、人ごとの記録で締まる場面を進める */
    const settle = (t) => {
      for (let g = 0; g < 8; g++) {
        let c = null;
        if (st.phase === 'answer') c = answerClose();
        else if (st.phase === 'vote') c = voteClose();
        if (c == null || c > t) return;
        if (st.phase === 'answer') finishAnswer(c, true); else finishVote(c, false);
      }
    };
    const markNow = () => markOf(st);

    for (const a of log) {
      if (!a || typeof a.t !== 'number' || !KINDS.includes(a.k)) continue;
      settle(a.t);
      if (st.phase === 'final') break;
      const m = markNow();
      if (a.k === 'to') {
        const lim = limitOf(st, R);
        if (lim === Infinity) continue; // 時間制限なし（U1）: to は効かない
        if (!lim || a.f !== m || a.t < st.start + lim) continue;
        if (st.phase === 'odai') begin('answer', a.t);
        else if (st.phase === 'answer') finishAnswer(a.t, false);
        else if (st.phase === 'reveal') { if (st.step + 1 < cur.order.length) { st.step += 1; begin('reveal', a.t); } else begin('vote', a.t); }
        else if (st.phase === 'vote') finishVote(a.t, false);
        else if (st.phase === 'result') nextRound(a.t);
        else if (st.phase === 'quiz') { finishQuiz(); begin('final', a.t); }
        continue;
      }
      // next（発表をめくる）: そのラウンドの参加者だけ・印が一致
      if (!inP(a.p) || st.phase !== 'reveal' || a.f !== m) continue;
      if (st.step + 1 < cur.order.length) { st.step += 1; begin('reveal', a.t); } else begin('vote', a.t);
    }
    settle(Infinity);

    // 画面用の途中経過
    if (st.phase === 'answer') for (const p of P()) st.answered[p] = validVersions(p).some((v) => v.t < st.start + LA);
    if (st.phase === 'vote') for (const p of P()) st.voted[p] = !!voteOf(p);
    st.cur = cur;
    if (st.phase === 'final') st.standings = standings(st);
    return finish(st, meta);
  }
  const objArr = (o) => (o && typeof o === 'object' ? Object.keys(o).filter((k) => /^\d+$/.test(k)).sort((a, b) => a - b).map((k) => o[k]) : []);
  /** 今の場面の制限時間（ms）。時間制限なしの回答・投票は Infinity、final は null */
  function limitOf(st, R) {
    if (st.untimed && UNTIMED_PHASES.includes(st.phase)) return Infinity;
    if (st.phase === 'odai') return R[st.round].kind === 'koto' ? LIMIT.odaiKoto : LIMIT.odai;
    return LIMIT[st.phase] || null;
  }
  function markOf(st) {
    if (st.phase === 'reveal') return 'reveal:' + st.round + ':' + st.step;
    if (st.phase === 'quiz' || st.phase === 'final') return st.phase + ':0';
    return st.phase + ':' + st.round;
  }
  function finish(st, meta) {
    st.mark = markOf(st);
    const lim = st.stopped ? null : limitOf(st, meta.rounds || []);
    st.deadline = lim && Number.isFinite(lim) ? st.start + lim : null; // 時間制限なしの場面は null
    return st;
  }

  /** 最終の順位（同じ枚数は同じ順位）。[{pid, total, place}]、winners[pid] */
  function standings(st) {
    const all = st.P[st.P.length - 1];
    const list = all.map((p) => ({ pid: p, total: st.total[p] || 0 })).sort((a, b) => b.total - a.total || (a.pid < b.pid ? -1 : a.pid > b.pid ? 1 : 0));
    let place = 0;
    list.forEach((x, i) => { if (i === 0 || x.total !== list[i - 1].total) place = i + 1; x.place = place; });
    const top = list.length ? list[0].total : 0;
    return { list, winners: list.filter((x) => x.total === top).map((x) => x.pid) };
  }

  /** 殿堂の判定（Q6）。votes: hallVotes/r/author の {pid:{t}}。押せる人＝そのラウンドの参加者のうち author 以外 */
  function hallStatus(st, r, author, votes) {
    const P = (st.P && st.P[r]) || [];
    const eligible = P.filter((p) => p !== author);
    const count = eligible.filter((p) => votes && votes[p]).length;
    return { count, eligible: eligible.length, made: eligible.length > 0 && count * 2 >= eligible.length };
  }

  const api = { ENGINE_VER, MIN_PLAYERS, MAX_PLAYERS, ROUNDS, LIMIT, KINDS, UNTIMED_PHASES, lcg, revealOrder, badMeta, versions, replay, standings, hallStatus };
  if (isNode) module.exports = api;
  else root.YEN = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
