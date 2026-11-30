/* 家族ゲーム共通: 待ち時間のクイズ（漢字・計算・単位。4択、端末内だけで完結）
 * 短歌（../../ゲーム/src/core.js, commit 1d1e948）から取り出したもの。漢字は kanji_data.js（window.TU_KANJI）が要る。
 * ブラウザでは window.WAITQUIZ、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;

  function normalize(s) {
    let out = '';
    s = String(s == null ? '' : s).replace(/[｡-ﾟ]+/g, (m) => m.normalize('NFKC')); // 半角カナ→全角
    for (const ch of s) {
      const c = ch.codePointAt(0);
      if (ch === ' ' || ch === '　' || ch === '\t' || ch === '\n' || ch === '\r') continue;
      if (c >= 0x30a1 && c <= 0x30f4) out += String.fromCodePoint(c - 0x60); // カタカナ→ひらがな（ヵヶは除く）
      else if (ch === '－' || ch === '-' || ch === '〜' || ch === '～' || ch === 'ｰ') out += 'ー';
      else out += ch;
    }
    return out;
  }

  const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];

  // ---- 漢字クイズ（端末内だけで完結） ----
  const kunShow = (r) => r.replace(/^-|-$/g, '').replace(/\.(.+)$/, '（$1）');
  const readKey = (r) => normalize(r.replace(/[.\-]/g, ''));
  function readingsOf(data, k) {
    const x = data.readings[k] || {};
    const on = (x.on || []).filter((r) => !/^-|-$/.test(r));
    const kun = (x.kun || []).filter((r) => !/^-|-$/.test(r));
    return { on, kun, keys: new Set(on.concat(kun).map(readKey)) };
  }
  function quizPool(data) {
    return [4, 5, 6].map((g) => Array.from((data.grade && data.grade[g]) || '')).reduce((a, b) => a.concat(b), [])
      .filter((k) => { const r = readingsOf(data, k); return r.on.length + r.kun.length > 0; });
  }
  function shuffle(a, rng) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; }

  /**
   * 4択の問題を1つ作る。{ type:'yomi2kanji'|'kanji2yomi', kanji, prompt, choices[4], answer, grade }
   * 読み→漢字: 正解以外は、その読みを持たない字。漢字→読み: 正解以外は、その字の読みではない読み（音なら音、訓なら訓）。
   */
  function makeQuiz(data, rng, pool) {
    rng = rng || Math.random;
    pool = pool || quizPool(data);
    const gradeOf = (k) => [4, 5, 6].find((g) => data.grade[g].indexOf(k) >= 0);
    for (let tries = 0; tries < 50; tries++) {
      const k = pick(pool, rng);
      const R = readingsOf(data, k);
      const useKun = R.kun.length && (!R.on.length || rng() < 0.5);
      const reading = pick(useKun ? R.kun : R.on, rng);
      const show = useKun ? kunShow(reading) : reading;
      if (rng() < 0.5) {
        const key = readKey(reading);
        const others = shuffle(pool.filter((x) => x !== k && !readingsOf(data, x).keys.has(key)), rng).slice(0, 3);
        if (others.length < 3) continue;
        const choices = shuffle([k].concat(others), rng);
        return { type: 'yomi2kanji', kanji: k, reading: show, prompt: '「' + show + '」と読む漢字は？', choices, answer: choices.indexOf(k), grade: gradeOf(k) };
      }
      const cand = [];
      const seen = new Set(R.keys);
      for (const x of shuffle(pool, rng)) {
        if (x === k) continue;
        const rx = readingsOf(data, x);
        const list = useKun ? rx.kun : rx.on;
        if (!list.length) continue;
        const r = pick(list, rng);
        const key = readKey(r);
        if (seen.has(key)) continue;
        seen.add(key); cand.push(useKun ? kunShow(r) : r);
        if (cand.length === 3) break;
      }
      if (cand.length < 3) continue;
      const choices = shuffle([show].concat(cand), rng);
      return { type: 'kanji2yomi', kanji: k, reading: show, prompt: '「' + k + '」の読みは？', choices, answer: choices.indexOf(show), grade: gradeOf(k) };
    }
    throw new Error('クイズを作れませんでした');
  }

  // ---- 算数クイズ（四則演算・単位変換。4択、誤答は間違えやすい答え） ----
  const ri = (rng, a, b) => a + Math.floor(rng() * (b - a + 1));
  const round9 = (x) => Math.round(x * 1e9) / 1e9;
  /** 数の表示（1000以上はカンマ区切り、小数は最大6桁） */
  function fmtNum(x) { return round9(x).toLocaleString('ja-JP', { maximumFractionDigits: 6, useGrouping: Math.abs(x) >= 1000 }); }
  const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));

  /** 正解と誤答候補から4択を作る。候補は正解と値が違い、互いに重ならないものだけ使う */
  function fourChoices(rng, correct, wrongs, fmt, valueOf) {
    const val = valueOf || ((x) => round9(x));
    const cv = val(correct);
    const seen = new Set([String(cv)]);
    const pickd = [];
    for (const w of wrongs) {
      if (w == null || (typeof w === 'number' && (!isFinite(w) || w < 0))) continue;
      const v = String(val(w));
      if (seen.has(v)) continue;
      seen.add(v); pickd.push(w);
      if (pickd.length === 3) break;
    }
    if (pickd.length < 3) return null;
    const all = shuffle([correct].concat(pickd), rng);
    return { choices: all.map(fmt), answer: all.indexOf(correct) };
  }

  const MATH_KINDS = [
    function mul(rng) { // 2けた×2けた
      const a = ri(rng, 12, 98), b = ri(rng, 13, 89);
      if (b % 10 === 0) return null;
      const c = a * b;
      const noShift = a * (b % 10) + a * Math.floor(b / 10); // 十の位の段をずらし忘れ
      return { prompt: a + ' × ' + b + ' = ?', c, w: [noShift, c + 10, c - 10, c + 100, a * (b + 1)] };
    },
    function div(rng) { // 商の途中に0がある割り算
      const d = ri(rng, 3, 9), q = ri(rng, 1, 9) * 100 + ri(rng, 1, 9);
      const n = d * q;
      return { prompt: n + ' ÷ ' + d + ' = ?', c: q, w: [Math.floor(q / 100) * 10 + (q % 10), q + 1, q - 1, q * 10] };
    },
    function order(rng) { // 計算の順序
      const a = ri(rng, 2, 15), b = ri(rng, 2, 9), c2 = ri(rng, 2, 9);
      if (rng() < 0.5) return { prompt: a + ' + ' + b + ' × ' + c2 + ' = ?', c: a + b * c2, w: [(a + b) * c2, a * b + c2, a + b + c2] };
      const x = b * c2 + a; // 引き算版: x − b × c2
      return { prompt: x + ' − ' + b + ' × ' + c2 + ' = ?', c: x - b * c2, w: [(x - b) * c2, x - b - c2, a + b] };
    },
    function sub(rng) { // 繰り下がりのある引き算
      const a = ri(rng, 301, 999), b = ri(rng, 102, a - 1);
      const da = String(a).padStart(3, '0'), db = String(b).padStart(3, '0');
      let borrow = false;
      for (let k = 0; k < 3; k++) if (+da[k] < +db[k]) borrow = true;
      if (!borrow) return null;
      const noBorrow = Number(Array.from(da).map((ch, k) => Math.abs(+ch - +db[k])).join('')); // 各位で大きい方から小さい方を引いた
      const c = a - b;
      return { prompt: a + ' − ' + b + ' = ?', c, w: [noBorrow, c + 10, c - 10, c + 100] };
    },
    function decMul(rng) { // 小数×小数
      const p = ri(rng, 2, 9), q = ri(rng, 2, 9);
      const c = p * q / 100;
      return { prompt: (p / 10) + ' × ' + (q / 10) + ' = ?', c, w: [p * q / 10, p * q / 1000, p * q] };
    },
    function decAdd(rng) { // 位のちがう小数の足し算
      const A = ri(rng, 11, 49), B = ri(rng, 11, 99);
      if (A % 10 === 0 || B % 10 === 0) return null;
      const c = A / 10 + B / 100;
      return { prompt: (A / 10) + ' + ' + (B / 100) + ' = ?', c, w: [(A + B) / 100, (A + B) / 10, c + 0.1, c - 0.1] };
    },
    function fracAdd(rng) { // 分母が同じ分数の足し算
      const d = ri(rng, 5, 13), n1 = ri(rng, 1, d - 2), n2 = ri(rng, 1, d - 1 - n1);
      const n = n1 + n2;
      if (gcd(n, d) !== 1) return null; // 約分のいらない問題だけ
      const F = (a, b) => ({ a, b });
      return { prompt: n1 + '/' + d + ' + ' + n2 + '/' + d + ' = ?', c: F(n, d), w: [F(n, 2 * d), F(n + 1, d), F(n - 1, d), F(n1 * n2, d)], frac: true };
    },
  ];

  function makeMathQuiz(rng) {
    rng = rng || Math.random;
    for (let tries = 0; tries < 200; tries++) {
      const g = pick(MATH_KINDS, rng)(rng);
      if (!g) continue;
      const fmt = g.frac ? (f) => f.a + '/' + f.b : fmtNum;
      const valueOf = g.frac ? (f) => (f.b > 0 && f.a > 0 ? round9(f.a / f.b) : NaN) : (x) => round9(x);
      const wr = g.frac ? g.w.filter((f) => f.a > 0) : g.w;
      const ch = fourChoices(rng, g.c, wr, fmt, valueOf);
      if (!ch) continue;
      return { type: 'math', prompt: g.prompt, choices: ch.choices, answer: ch.answer };
    }
    throw new Error('計算問題を作れませんでした');
  }

  // 単位（基準の単位に対する倍率）
  const UNIT_FAMILIES = [
    { name: '長さ', units: [['mm', 0.001], ['cm', 0.01], ['m', 1], ['km', 1000]], span: 2 },
    { name: '重さ', units: [['g', 1], ['kg', 1000], ['t', 1000000]] },
    { name: 'かさ', units: [['mL', 1], ['dL', 100], ['L', 1000]], span: 2 },
    { name: '面積', units: [['cm²', 0.0001], ['m²', 1], ['a', 100], ['ha', 10000], ['km²', 1000000]], area: true },
    { name: '時間', units: [['秒', 1], ['分', 60], ['時間', 3600]], time: true },
  ];
  const NICE = [0.5, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 12, 15, 25, 30, 45, 60, 90, 120, 150, 180, 240, 250, 300, 350, 500, 750, 1200, 2500, 3000, 4000];
  const decimals = (x) => { const s2 = String(round9(x)); const k = s2.indexOf('.'); return k < 0 ? 0 : s2.length - k - 1; };

  function makeUnitQuiz(rng) {
    rng = rng || Math.random;
    for (let tries = 0; tries < 300; tries++) {
      const fam = pick(UNIT_FAMILIES, rng);
      const i1 = ri(rng, 0, fam.units.length - 1);
      let i2 = ri(rng, 0, fam.units.length - 2); if (i2 >= i1) i2++;
      if (Math.abs(i1 - i2) > (fam.span || 1)) continue; // となりの単位どうし（長さ・かさは2段まで）
      const [u1, f1] = fam.units[i1], [u2, f2] = fam.units[i2];
      const ratio = f1 / f2;
      if (ratio > 1000000 || ratio < 0.000001) continue;
      const v = pick(NICE, rng);
      const c = round9(v * ratio);
      if (c < 0.001 || c > 1000000 || decimals(c) > 3) continue;
      if (fam.time && (v > 300 || c > 18000 || !Number.isInteger(c * 2))) continue; // 時間は現実的な数（答えは整数か0.5きざみ）
      let w;
      if (fam.time) {
        // 60 ではなく 100 で計算してしまう、桁のずれ
        const wrongRatio = ratio > 1 ? Math.pow(100, Math.round(Math.log(ratio) / Math.log(60))) : 1 / Math.pow(100, Math.round(Math.log(1 / ratio) / Math.log(60)));
        w = [v * wrongRatio, c * 10, c / 10, v * wrongRatio / 10, c + (ratio > 1 ? 10 : 0.1)];
      } else {
        w = [c * 10, c / 10, c * 100, c / 100, c * 1000, c / 1000];
        if (fam.area) w.unshift(v * Math.sqrt(ratio) >= 1 ? round9(v * Math.sqrt(ratio)) : null); // 長さの倍率でかけてしまう
      }
      w = w.filter((x) => x != null && x > 0 && decimals(x) <= 4 && x <= 100000000);
      const ch = fourChoices(rng, c, shuffle(w.slice(0, 2), rng).concat(shuffle(w.slice(2), rng)), (x) => fmtNum(x) + ' ' + u2);
      if (!ch) continue;
      return { type: 'unit', prompt: fmtNum(v) + ' ' + u1 + ' は何 ' + u2 + '？', choices: ch.choices, answer: ch.answer, family: fam.name };
    }
    throw new Error('単位の問題を作れませんでした');
  }

  const QUIZ_MODES = [{ id: 'kanji', name: '漢字' }, { id: 'math', name: '計算' }, { id: 'unit', name: '単位' }];

  const api = { normalize, makeQuiz, quizPool, makeMathQuiz, makeUnitQuiz, fmtNum, QUIZ_MODES };
  if (isNode) module.exports = api;
  else root.WAITQUIZ = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
