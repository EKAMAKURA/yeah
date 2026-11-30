// お題データとくじ（仕様 §6-2・§6-3）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const O = require('../src/odai.js');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'odai.json'), 'utf8'));
function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }

test('データ: 件数・穴の数・similar の形', () => {
  assert.equal(D.shibari.templates.length, 20);
  assert.ok(D.shibari.templates.every((t) => t.includes('{N}')));
  assert.equal(D.templates.length, 38);
  assert.equal(D.front.length, 30);
  for (const t of D.templates) for (const s of t.slots) assert.ok(D.words[s] && D.words[s].length, t.text + ' の ' + s);
  assert.equal(D.kotowaza.items.length, 100);
  for (const it of D.kotowaza.items) {
    assert.equal(it.text.split('{X}').length - 1, it.blanks, it.original);
    assert.ok(['kotowaza', 'kanyoku'].includes(it.kind));
    assert.ok(it.original && it.reading && it.meaning);
    if (it.similar != null) assert.equal(typeof it.similar, 'string');
  }
});

test('原本と同じ内容', () => {
  const cands = ['02_実装中', '03_公開済み'].map((d) => path.join(__dirname, '..', '..', 'ゲーム仕様書', d, '面白い事をyeah_20261130', 'data', 'odai.json'));
  const orig = cands.find((p) => fs.existsSync(p));
  assert.ok(orig, '原本の odai.json が見つかりません');
  assert.deepEqual(JSON.parse(fs.readFileSync(orig, 'utf8')), D);
});

test('くじ: slots と fits に合う組み合わせだけ。しばりの N は 3〜7。出やすさはおおむね提案どおり', () => {
  const rnd = seeded(1);
  const hito = new Set(D.words.hito.concat(D.words.ijin));
  let shibari = 0, fam = 0, hitoN = 0;
  const N = 3000;
  for (let i = 0; i < N; i++) {
    const r = O.drawNormal(D, { family: true, names: O.FAMILY_DEFAULT }, rnd);
    assert.equal(r.parts.map((p) => p.s).join(''), r.text);
    if (r.kind === 'shibari') { shibari++; assert.ok(r.n >= 3 && r.n <= 7); assert.ok(r.text.startsWith(r.n + '文字')); continue; }
    const t = D.templates.find((x) => x.type === r.type && (() => { // 文の形がどれかのテンプレートに合う
      const re = new RegExp('^' + x.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{A\\\}|\\\{X\\\}/g, '(.+?)') + '$');
      return re.test(r.text);
    })());
    assert.ok(t, '元のテンプレートが見つからない: ' + r.text);
    const lots = r.parts.filter((p) => p.lot);
    const X = lots[lots.length - 1].s;
    const kinds = Object.keys(D.words).filter((k) => D.words[k].includes(X)).map((k) => (k === 'ijin' ? 'hito' : k));
    if (O.FAMILY_DEFAULT.includes(X)) kinds.push('hito');
    assert.ok(kinds.some((k) => t.slots.includes(k)), X + ' は ' + t.text + ' の種類に合わない');
    if (t.text.includes('{A}')) {
      const A = lots[0].s, f = D.front.find((x) => x.text === A);
      assert.ok(f && kinds.some((k) => f.fits.includes(k)), A + X + ' は合わない');
    }
    if (hito.has(X) || O.FAMILY_DEFAULT.includes(X)) { hitoN++; if (O.FAMILY_DEFAULT.includes(X)) fam++; }
  }
  assert.ok(Math.abs(shibari / N - 0.25) < 0.04, 'しばり型 ' + shibari / N);
  assert.ok(Math.abs(fam / hitoN - 1 / 3) < 0.06, '家族の名前 ' + fam / hitoN);
});

test('くじ: 家族の名前はオフなら出ない。ゲストの名前が出る。exclude は出ない。追加したお題が出る', () => {
  const rnd = seeded(2);
  for (let i = 0; i < 800; i++) {
    const r = O.drawNormal(D, { family: false, names: O.FAMILY_DEFAULT }, rnd);
    assert.ok(!O.FAMILY_DEFAULT.some((nm) => r.text.includes(nm)));
  }
  let guest = 0;
  for (let i = 0; i < 800; i++) if (O.drawNormal(D, { family: true, names: ['ゲストのまさお'] }, rnd).text.includes('ゲストのまさお')) guest++;
  assert.ok(guest > 20);
  const target = O.drawNormal(D, {}, seeded(3)).text;
  const D2 = Object.assign({}, D, { exclude: [target] });
  for (let i = 0; i < 400; i++) assert.notEqual(O.drawNormal(D2, {}, seeded(3 + i)).text, target === undefined ? null : target);
  let custom = 0;
  for (let i = 0; i < 500; i++) if (O.drawNormal(D, { customs: [{ text: '家族で考えたお題' }] }, rnd).kind === 'custom') custom++;
  assert.ok(Math.abs(custom / 500 - 0.2) < 0.06, '追加したお題 ' + custom / 500);
});

test('くじ: 2ラウンドで重複なし。まぜこぜは1つずつ。ことわざの穴', () => {
  for (let s = 1; s <= 300; s++) {
    const rnd = seeded(s);
    const n = O.drawRounds(D, 'normal', { family: true, names: O.FAMILY_DEFAULT, customs: [{ text: 'A' }] }, rnd);
    assert.notEqual(n[0].text, n[1].text);
    const k = O.drawRounds(D, 'koto', {}, rnd);
    assert.notEqual(k[0].koto, k[1].koto);
    assert.ok(k.every((r) => r.kind === 'koto' && r.parts.filter((p) => p.hole != null).length === D.kotowaza.items[r.koto].blanks));
    const m = O.drawRounds(D, 'mix', {}, rnd);
    assert.deepEqual(m.map((r) => r.kind === 'koto').sort(), [false, true]);
    for (const r of n.concat(k, m)) assert.ok(Number.isInteger(r.seed) && r.seed >= 0);
  }
});

test('意味当てクイズ: 同じ kind・similar が重ならない・4つ別々・正解が入る', () => {
  const items = D.kotowaza.items;
  for (let s = 1; s <= 500; s++) {
    const rnd = seeded(s);
    const k = [Math.floor(rnd() * 100), Math.floor(rnd() * 100)];
    const q = O.drawQuiz(D, k, rnd);
    assert.ok(k.includes(q.koto));
    assert.equal(new Set(q.choices).size, 4);
    assert.equal(q.choices[q.answer], q.koto);
    assert.ok(q.choices.every((i) => items[i].kind === items[q.koto].kind));
    const sims = q.choices.map((i) => items[i].similar).filter(Boolean);
    assert.equal(new Set(sims).size, sims.length, 'similar が重なる');
  }
  assert.equal(O.drawQuiz(D, [], seeded(1)), null);
});

test('回答の形: 20文字まで・しばりはちょうど・ことわざは穴ごとに10文字・数え方', () => {
  assert.equal(O.countChars(' きょうのそら '), 6, '前後の空白は数えない');
  assert.equal(O.countChars('ちょっとー'), 5, '小さい字・ー も1文字');
  assert.equal(O.countChars('漢字'), 2);
  const normal = { kind: 'normal' }, sh = { kind: 'shibari', n: 4 };
  assert.ok(O.validAnswer(D, normal, ['あ'.repeat(20)]));
  assert.ok(!O.validAnswer(D, normal, ['あ'.repeat(21)]));
  assert.ok(!O.validAnswer(D, normal, ['  ']));
  assert.ok(O.validAnswer(D, sh, ['にんじゃ']));
  assert.ok(!O.validAnswer(D, sh, ['にんじゃだ']));
  const two = D.kotowaza.items.findIndex((x) => x.blanks === 2);
  const r = O.drawKoto(D, new Set(D.kotowaza.items.map((_, i) => i).filter((i) => i !== two)), seeded(1));
  assert.equal(r.koto, two);
  assert.ok(O.validAnswer(D, r, ['ねこ', 'いぬ']));
  assert.ok(!O.validAnswer(D, r, ['ねこ']));
  assert.ok(!O.validAnswer(D, r, ['ねこ', 'あ'.repeat(11)]));
  assert.equal(O.answerText(r, ['ねこ', 'いぬ']).includes('ねこ'), true);
  assert.ok(!O.answerText(r, ['ねこ', 'いぬ']).includes('〇〇'));
});
