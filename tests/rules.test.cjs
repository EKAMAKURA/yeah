// 実ルール（台帳の全ゲーム分）を模擬 RTDB で評価し、ロビーの読み書きと、他のゲームの場所を壊さないことを確かめる
// 実行: node --experimental-eventsource --test tests/rules.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const F = require('../src/famnet.js');
const G = require('../src/game.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));

const PASS = 'yeah試験の合言葉-0123456789';
let mock, base, fk;
test.before(async () => {
  fk = await F.familyKey(PASS);
  mock = createMock(combinedRules(fk), { clock: () => 1_000_000 });
  base = 'http://127.0.0.1:' + (await mock.listen());
});
test.after(() => mock.close());

test('ルールに自分の場所がある', () => {
  const r = combinedRules(fk);
  assert.ok(r.rules[fk][G.ID], '台帳 games.json に rules が登録されていない');
});

test('ロビー: presence を書いて、SSE で届く', async () => {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  let tree = null;
  db.listen((t) => { tree = t; }, () => {});
  await db.put('presence/p1', { name: 'はは', lastSeen: F.SERVER_TIME });
  const t0 = Date.now();
  while (!(tree && tree.presence && tree.presence.p1) && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 10));
  assert.equal(F.onlinePlayers(tree, 1_000_000).length, 1);
  db.close();
});

test('決まっていない場所・形の違う presence は拒否', async () => {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  await assert.rejects(db.put('junk', 1), F.DeniedError);
  await assert.rejects(db.put('presence/p2', { name: 'x'.repeat(13), lastSeen: 1 }), F.DeniedError);
});
