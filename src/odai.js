/* 面白い事をyeah: お題のくじ（純粋な計算。乱数は呼び出し側から。仕様 docs/01_spec.md §2、原本 §5・§5.1）
 * D は data/odai.json の中身。ブラウザでは window.YOD、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;

  const FAMILY_DEFAULT = ['おとんぴん', 'おかんぴん', 'ちょーじょ', 'じーじょ', 'ちょーなん']; // ユーザー決定 Q3（偽名）
  const P_SHIBARI = 1 / 4, P_FAMILY = 1 / 3, P_CUSTOM = 1 / 5; // D1
  const MAX_ANSWER = 20;

  const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length)];
  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  /** 文字の数（入力した文字の数。前後の空白は除く。漢字・小さい字・ー も1文字） */
  const countChars = (s) => Array.from(String(s == null ? '' : s).trim()).length;
  const join = (parts) => parts.map((p) => p.s).join('');

  /**
   * 文の {A}{X}{N} を部品に分ける。vals = {A, X, N}。くじで決まった部品には lot（1, 2）をつける（画面で枠を付ける）
   */
  function toParts(text, vals) {
    const out = []; let lot = 0;
    for (const seg of String(text).split(/(\{[AXN]\})/)) {
      if (!seg) continue;
      const m = /^\{([AXN])\}$/.exec(seg);
      if (m) out.push({ s: String(vals[m[1]]), lot: ++lot });
      else out.push({ s: seg });
    }
    return out;
  }

  /** 「人」のくじに入れる言葉（人・偉人）。家族の名前はオンのとき 1/3 */
  function pickWord(D, slot, opts, rnd) {
    if (slot === 'hito') {
      const fam = opts.family ? (opts.names || []) : [];
      if (fam.length && rnd() < P_FAMILY) return pick(fam, rnd);
      return pick(D.words.hito.concat(D.words.ijin || []), rnd);
    }
    return pick(D.words[slot], rnd);
  }

  /**
   * ふつうのお題を1つ。opts = { family, names[], customs[{text}], used: Set(文) }
   * 戻り値 { kind:'normal'|'shibari'|'custom', text, parts, n? }
   */
  function drawNormal(D, opts, rnd) {
    opts = opts || {};
    const used = opts.used || new Set();
    const excl = new Set((D.exclude || []).map(String));
    const ok = (text) => !used.has(text) && !excl.has(text);
    const customs = (opts.customs || []).filter((c) => c && c.text && ok(String(c.text)));
    for (let tries = 0; tries < 500; tries++) {
      if (customs.length && rnd() < P_CUSTOM) {
        const c = pick(customs, rnd);
        return { kind: 'custom', text: String(c.text), parts: [{ s: String(c.text) }] };
      }
      if (rnd() < P_SHIBARI) {
        const t = pick(D.shibari.templates, rnd);
        const n = D.shibari.nMin + Math.floor(rnd() * (D.shibari.nMax - D.shibari.nMin + 1));
        const parts = toParts(t, { N: n });
        const text = join(parts);
        if (ok(text)) return { kind: 'shibari', text, parts, n };
        continue;
      }
      const t = pick(D.templates, rnd);
      const slot = pick(t.slots, rnd);
      const X = pickWord(D, slot, opts, rnd);
      let A = '';
      if (t.text.includes('{A}')) {
        const fronts = D.front.filter((f) => f.fits.includes(slot));
        if (!fronts.length) continue;
        A = pick(fronts, rnd).text;
      }
      const parts = toParts(t.text, { A, X });
      const text = join(parts);
      if (ok(text)) return { kind: 'normal', text, parts, type: t.type };
    }
    throw new Error('お題を作れませんでした');
  }

  /** ことわざのお題を1つ。usedKoto: 出た番号の Set */
  function drawKoto(D, usedKoto, rnd) {
    const items = D.kotowaza.items;
    const pool = items.map((_, i) => i).filter((i) => !(usedKoto && usedKoto.has(i)));
    const i = pick(pool.length ? pool : items.map((_, k) => k), rnd);
    const it = items[i];
    const parts = []; let hole = 0;
    for (const seg of it.text.split(/(\{X\})/)) { if (!seg) continue; if (seg === '{X}') parts.push({ s: '〇〇', hole: hole++ }); else parts.push({ s: seg }); }
    return { kind: 'koto', koto: i, text: it.text, parts, blanks: it.blanks };
  }

  /**
   * 2ラウンドのお題。mode: 'normal'|'koto'|'mix'。まぜこぜは1つずつ、順はくじ
   * 各ラウンドに発表順の種 seed（0〜2^31）をつける
   */
  function drawRounds(D, mode, opts, rnd) {
    const kinds = mode === 'koto' ? ['koto', 'koto'] : mode === 'mix' ? shuffle(['normal', 'koto'], rnd) : ['normal', 'normal'];
    const used = new Set(), usedKoto = new Set();
    return kinds.map((k) => {
      const r = k === 'koto' ? drawKoto(D, usedKoto, rnd) : drawNormal(D, Object.assign({}, opts, { used }), rnd);
      if (r.kind === 'koto') usedKoto.add(r.koto); else used.add(r.text);
      r.seed = Math.floor(rnd() * 2147483647);
      return r;
    });
  }

  /** 意味当てクイズ。kotoIdxs: その日のことわざの番号。同じ kind から、similar が同じものは入れない */
  function drawQuiz(D, kotoIdxs, rnd) {
    if (!kotoIdxs.length) return null;
    const items = D.kotowaza.items;
    const k = pick(kotoIdxs, rnd), it = items[k];
    const pool = shuffle(items.map((_, i) => i).filter((i) => i !== k && items[i].kind === it.kind && !(it.similar && items[i].similar === it.similar)), rnd);
    const wrong = [];
    for (const i of pool) {
      if (items[i].similar && wrong.some((w) => items[w].similar === items[i].similar)) continue; // 選択肢どうしも重ならない
      wrong.push(i);
      if (wrong.length === 3) break;
    }
    if (wrong.length < 3) throw new Error('クイズの選択肢を作れませんでした');
    const choices = shuffle([k].concat(wrong), rnd);
    return { koto: k, choices, answer: choices.indexOf(k) };
  }

  /** 回答の形が正しいか（ラウンドのお題に対して）。a: 穴ごとの文字の配列 */
  function validAnswer(D, round, a) {
    if (!Array.isArray(a)) return false;
    if (round.kind === 'koto') {
      const max = D.kotowaza.maxLenPerBlank, b = round.blanks || 1;
      return a.length === b && a.every((x) => typeof x === 'string' && countChars(x) >= 1 && countChars(x) <= max);
    }
    if (a.length !== 1 || typeof a[0] !== 'string') return false;
    const c = countChars(a[0]);
    if (round.kind === 'shibari') return c === round.n;
    return c >= 1 && c <= MAX_ANSWER;
  }
  /** 回答を、発表で見せる形に（ことわざは穴を埋めた形） */
  function answerText(round, a) {
    if (round.kind !== 'koto') return String(a[0]).trim();
    let i = 0;
    return round.parts.map((p) => (p.hole != null ? String(a[i++] || '').trim() : p.s)).join('');
  }

  const api = { FAMILY_DEFAULT, P_SHIBARI, P_FAMILY, P_CUSTOM, MAX_ANSWER, pick, shuffle, countChars, toParts, drawNormal, drawKoto, drawRounds, drawQuiz, validAnswer, answerText };
  if (isNode) module.exports = api;
  else root.YOD = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
