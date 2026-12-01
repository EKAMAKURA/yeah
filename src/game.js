/* 面白い事をyeah: Firebase ルール・記録の読み書き・進行の当番（仕様 docs/01_spec.md §3〜§4）
 * 進行の計算は engine.js、お題のくじは odai.js、通信の部品は famnet.js。ブラウザでは window.GAME、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const F = isNode ? require('./famnet.js') : root.FAMNET;
  const E = isNode ? require('./engine.js') : root.YEN;
  const O = isNode ? require('./odai.js') : root.YOD;
  const ID = 'yeah'; // Firebase 上の置き場所 {家族キー}/yeah （台帳 games.json の id と同じ）
  const MODES = ['normal', 'koto', 'mix'];
  const MAX_GUESTS = 10, MAX_CUSTOM = 40;

  /** Firebase ルール（{家族キー}/yeah の部分）。共通の道具（ゲーム仕様書/tools/make_rules.cjs）が全ゲーム分にまとめる */
  function rules(fk) {
    const base = fk + '/' + ID;
    const cur = "root.child('" + base + "/current').val() === $tid";
    const open = "!root.child('" + base + "/tables/' + $tid + '/after').exists()";
    const once = (extra) => '!data.exists() && ' + cur + ' && ' + open + (extra ? ' && ' + extra : '');
    const tNow = "newData.child('t').val() === now";
    const str = (p, max) => "newData.child('" + p + "').isString() && newData.child('" + p + "').val().length <= " + max;
    const optStr = (p, max) => "(!newData.child('" + p + "').exists() || (" + str(p, max) + '))';
    const enumOf = (p, vals) => '(' + vals.map((v) => "newData.child('" + p + "').val() === " + JSON.stringify(v)).join(' || ') + ')';
    const rOk = "($r === '0' || $r === '1')";
    const vOk = '$v.matches(/^v[0-9][0-9]?$/)'; // 版は v0〜v99（RTDB の正規表現で {n,m} を使わない）
    /** 決まった子だけを許す（ほかの子は拒否。仕様 §4「決まっていない場所は拒否」） */
    const only = (names, extra) => { const o = {}; for (const n of names) o[n] = { '.validate': true }; o.$other = { '.validate': false }; return Object.assign(o, extra || {}); };
    return {
      presence: { $pid: Object.assign({ '.write': true, '.validate': "newData.hasChildren(['name','lastSeen']) && " + str('name', 12) + " && newData.child('lastSeen').isNumber() && " + optStr('icon', 20) }, only(['name', 'lastSeen', 'icon'])) },
      settings: {
        '.write': true,
        '.validate': "newData.hasChildren(['mode','family']) && " + enumOf('mode', MODES) + " && newData.child('family').isBoolean()",
        mode: { '.validate': true }, family: { '.validate': true },
        untimed: { '.validate': 'newData.isBoolean()' }, // 時間制限なし（U1）
        guests: { $i: { '.validate': "newData.isString() && newData.val().length <= 24 && $i.matches(/^[0-9]$/)" } },
        $other: { '.validate': false },
      },
      current: {
        '.write': '!data.exists() || !newData.exists()',
        '.validate': "newData.isString() && root.child('" + base + "/tables/' + newData.val() + '/meta').exists()",
      },
      // 家族が追加したお題（作る・消すだけ。上書き不可）
      custom: {
        $id: Object.assign({
          '.write': '!data.exists() || !newData.exists()',
          '.validate': "$id.matches(/^[a-z0-9]+$/) && $id.length >= 4 && $id.length <= 30 && newData.hasChildren(['text','by','name','t']) && " + str('text', 80) + " && newData.child('text').val().length >= 1 && " + str('by', 40) + ' && ' + str('name', 24) + ' && ' + tNow,
        }, only(['text', 'by', 'name', 't'])),
      },
      // 殿堂（作るのは current のゲームの分だけ。消すのは自由）
      hall: {
        $key: Object.assign({
          '.write': '!data.exists() || !newData.exists()',
          '.validate': "$key.matches(/^[a-z0-9_]+$/) && $key.length >= 4 && $key.length <= 80 && newData.hasChildren(['tid','r','odai','answer','name','by','zabuton','votes','t']) && root.child('" + base + "/current').val() === newData.child('tid').val() && " +
            str('tid', 40) + ' && ' + enumOf('r', [0, 1]) + ' && ' + str('odai', 200) + ' && ' + str('answer', 80) + ' && ' + str('name', 24) + ' && ' + str('by', 40) +
            " && newData.child('zabuton').isNumber() && newData.child('votes').isNumber() && " + optStr('original', 60) + ' && ' + optStr('meaning', 200) + ' && ' + tNow,
        }, only(['tid', 'r', 'odai', 'answer', 'name', 'by', 'zabuton', 'votes', 'original', 'meaning', 't'])),
      },
      tables: {
        $tid: {
          '.write': '!newData.exists()', // テーブルごと消す（中止・片付け）だけ
          meta: Object.assign({
            '.write': '!data.exists()',
            '.validate': "newData.hasChildren(['players','names','host','mode','parents','rounds','ver','createdAt']) && newData.child('players/2').exists() && !newData.child('players/" + E.MAX_PLAYERS + "').exists() && newData.child('host').isString() && " + enumOf('mode', MODES) + " && newData.child('rounds/1').exists() && !newData.child('rounds/2').exists() && newData.child('parents/1').exists() && newData.child('ver').isNumber() && newData.child('createdAt').val() === now",
          }, only(['players', 'names', 'icons', 'host', 'mode', 'parents', 'rounds', 'quiz', 'ver', 'createdAt'], { untimed: { '.validate': 'newData.isBoolean()' } })),
          join: { $pid: Object.assign({ '.write': once(), '.validate': "newData.hasChildren(['name','t']) && " + str('name', 24) + ' && ' + optStr('icon', 20) + ' && ' + tNow }, only(['name', 'icon', 't'])) },
          answers: {
            $r: {
              $pid: {
                $v: Object.assign({
                  '.write': once(rOk + ' && ' + vOk),
                  '.validate': "newData.hasChildren(['a','t']) && " + tNow + " && newData.child('a/0').isString() && newData.child('a/0').val().length <= 40 && (!newData.child('a/1').exists() || (newData.child('a/1').isString() && newData.child('a/1').val().length <= 40))",
                }, only(['t'], { a: only(['0', '1']) })),
              },
            },
          },
          votes: { $r: { $pid: Object.assign({ '.write': once(rOk), '.validate': "newData.hasChildren(['first','t']) && " + str('first', 40) + ' && ' + optStr('second', 40) + ' && ' + tNow }, only(['first', 'second', 't'])) } },
          quiz: { $pid: { $v: Object.assign({ '.write': once(vOk), '.validate': "newData.hasChildren(['c','t']) && " + enumOf('c', [0, 1, 2, 3]) + ' && ' + tNow }, only(['c', 't'])) } },
          stamps: { $r: { $author: { $pid: Object.assign({ '.write': once(rOk), '.validate': "newData.hasChildren(['s','t']) && " + enumOf('s', [0, 1, 2, 3]) + ' && ' + tNow }, only(['s', 't'])) } } },
          // 殿堂入り！（本人以外・1回）と、殿堂に書いた印。after のあとも current のあいだは書ける
          hallVotes: { $r: { $author: { $pid: Object.assign({ '.write': '!data.exists() && ' + cur + ' && ' + rOk + ' && $pid !== $author', '.validate': "newData.hasChildren(['t']) && " + tNow }, only(['t'])) } } },
          hallMade: { $r: { $author: Object.assign({ '.write': '!data.exists() && ' + cur + ' && ' + rOk, '.validate': "newData.hasChildren(['t']) && " + tNow }, only(['t'])) } },
          log: {
            $i: Object.assign({
              '.write': once('$i.matches(/^a[0-9]+$/)'),
              '.validate': "newData.hasChildren(['p','k','f','t']) && " + tNow + ' && ' + str('p', 40) + ' && ' + enumOf('k', E.KINDS) + ' && ' + str('f', 20),
            }, only(['p', 'k', 'f', 't'])),
          },
          after: Object.assign({
            '.write': '!data.exists() && ' + cur,
            '.validate': "newData.hasChildren(['k','by','t']) && " + tNow + ' && ' + enumOf('k', ['lobby', 'again']) + " && newData.child('by').isString()",
          }, only(['k', 'by', 't'])),
          $other: { '.validate': false },
        },
      },
      $other: { '.validate': false },
    };
  }

  // ---- 木を読む ----
  const arr = (v) => F.asArray(v);
  /** DB の tables/{tid} を整える（RTDB は配列を {0:…} で返すことがあるので、どちらでも読めるようにする）。meta が無ければ null */
  function parseTable(tid, raw) {
    if (!raw || !raw.meta) return null;
    const m = raw.meta;
    const meta = {
      players: arr(m.players), names: m.names || {}, icons: m.icons || {}, host: m.host, mode: m.mode,
      parents: arr(m.parents), rounds: arr(m.rounds).map((r) => Object.assign({}, r, { parts: arr(r && r.parts) })),
      ver: m.ver, createdAt: m.createdAt,
    };
    if (m.untimed === true) meta.untimed = true; // 時間制限なし（U1）
    if (m.quiz) meta.quiz = Object.assign({}, m.quiz, { choices: arr(m.quiz.choices) });
    const byRound = (o) => { const out = {}; if (o && typeof o === 'object') for (const k of Object.keys(o)) if (/^[01]$/.test(k) && o[k]) out[Number(k)] = o[k]; return out; };
    return {
      id: tid, meta, log: F.seq(raw.log, 'a'), join: raw.join || {}, answers: byRound(raw.answers), votes: byRound(raw.votes), quiz: raw.quiz || {},
      stamps: byRound(raw.stamps), hallVotes: byRound(raw.hallVotes), hallMade: byRound(raw.hallMade), after: raw.after || null,
    };
  }
  /** 木から今のテーブルと状態。table が null なら待合室 */
  function derive(tree) {
    const tid = tree && tree.current;
    const table = tid && tree.tables ? parseTable(tid, tree.tables[tid]) : null;
    if (!table) return { table: null, st: null, verMismatch: false };
    if (table.meta.ver !== E.ENGINE_VER) return { table, st: null, verMismatch: true };
    return { table, st: E.replay(table.meta, table), verMismatch: false };
  }
  function cleanSettings(s) {
    s = s || {};
    const guests = arr(s.guests).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 12)).slice(0, MAX_GUESTS);
    return { mode: MODES.includes(s.mode) ? s.mode : 'normal', family: s.family !== false, guests, untimed: s.untimed === true };
  }
  /** お題に入る家族の名前（既定の5つ＋ゲスト） */
  const familyNames = (settings) => O.FAMILY_DEFAULT.concat(cleanSettings(settings).guests);
  /** 文字（コードポイント）で切る。絵文字を途中で割らない */
  const cut = (s, n) => Array.from(String(s)).slice(0, n).join('');
  /** 殿堂に残す1件 */
  function hallEntry(D, table, st, r, author) {
    const round = table.meta.rounds[r], res = st.rounds[r];
    const hv = (table.hallVotes[r] && table.hallVotes[r][author]) || {};
    const e = {
      tid: table.id, r, odai: round.kind === 'koto' ? round.parts.map((p) => p.s).join('') : round.text,
      answer: cut(O.answerText(round, res.answers[author]), 40), name: cut(st.names[author] || '', 12), by: author,
      zabuton: res.zab[author] || 0, votes: E.hallStatus(st, r, author, hv).count, t: F.SERVER_TIME,
    };
    if (round.kind === 'koto' && D) { const it = D.kotowaza.items[round.koto]; e.original = it.original; e.meaning = it.meaning; }
    return e;
  }

  // ---- 書く（拒否＝他の人が先に書いた → false） ----
  const tryPut = async (db, path, v) => { try { await db.put(path, v); return true; } catch (e) { return F.ignoreDenied(e); } };
  const Actions = {
    presence(db, pid, name, icon) {
      const v = { name: String(name).slice(0, 12), lastSeen: F.SERVER_TIME };
      if (icon) v.icon = String(icon).slice(0, 20);
      return db.put('presence/' + pid, v);
    },
    /** 設定を変えた項目だけ書く（無ければ全体） */
    patchSettings(db, raw, patch) {
      const merged = cleanSettings(Object.assign({}, raw, patch));
      if (!raw || raw.mode == null || raw.family == null) return db.put('settings', merged);
      const only = {}; for (const k of Object.keys(patch)) only[k] = merged[k];
      return db.patch('settings', only);
    },
    /**
     * はじめる。online: 参加者 [{pid,name,icon}]。D: お題データ。rnd: 乱数。now: サーバー時刻（片付けの基準）
     * 戻り値: tid（自分が始めた）/ false（先に始められた）
     */
    async start(db, tree, online, pid, D, rnd, now) {
      const n = online.length;
      if (n < E.MIN_PLAYERS || n > E.MAX_PLAYERS) throw new Error(E.MIN_PLAYERS + '〜' + E.MAX_PLAYERS + '人で遊べます（いま' + n + '人）');
      const cur = tree && tree.current;
      for (const [old, tv] of Object.entries((tree && tree.tables) || {})) {
        const made = tv && tv.meta && typeof tv.meta.createdAt === 'number' ? tv.meta.createdAt : 0;
        if (old !== cur && (now == null || made < now - 60000)) await db.remove('tables/' + old).catch(F.ignoreDenied);
      }
      const st = cleanSettings(tree && tree.settings);
      const customs = Object.values((tree && tree.custom) || {}).filter((c) => c && typeof c.text === 'string');
      const rounds = O.drawRounds(D, st.mode, { family: st.family, names: familyNames(st), customs }, rnd);
      const players = online.map((p) => p.pid);
      const host = Math.max(0, players.indexOf(pid));
      let p2 = Math.floor(rnd() * (n - 1)); if (p2 >= host) p2++;
      const kotos = rounds.filter((r) => r.kind === 'koto').map((r) => r.koto);
      const names = {}, icons = {};
      for (const p of online) { names[p.pid] = p.name; if (p.icon) icons[p.pid] = p.icon; }
      const meta = { players, names, icons, host: pid, mode: st.mode, parents: [host, p2], rounds, ver: E.ENGINE_VER, createdAt: F.SERVER_TIME };
      if (st.untimed) meta.untimed = true; // 時間制限なし（U1）
      if (kotos.length) meta.quiz = O.drawQuiz(D, kotos, rnd);
      const tid = F.newId();
      await db.put('tables/' + tid + '/meta', meta);
      let ok = false;
      try { await db.put('current', tid); ok = true; } catch (e) { F.ignoreDenied(e); }
      if (!ok) {
        try {
          const c2 = await db.get('current');
          if (c2 && c2 !== tid && !(await db.get('tables/' + c2 + '/meta'))) { await db.remove('current'); await db.put('current', tid); ok = true; }
        } catch (e) { F.ignoreDenied(e); }
      }
      if (!ok) { await db.remove('tables/' + tid).catch(F.ignoreDenied); return false; }
      return tid;
    },
    join: (db, tid, pid, name, icon) => tryPut(db, 'tables/' + tid + '/join/' + pid, Object.assign({ name: String(name).slice(0, 12), t: F.SERVER_TIME }, icon ? { icon: String(icon).slice(0, 20) } : {})),
    /** 回答（版 n に）。書き直しは n+1 */
    answer: (db, tid, r, pid, n, a) => tryPut(db, 'tables/' + tid + '/answers/' + r + '/' + pid + '/v' + n, { a, t: F.SERVER_TIME }),
    vote: (db, tid, r, pid, first, second) => tryPut(db, 'tables/' + tid + '/votes/' + r + '/' + pid, Object.assign({ first, t: F.SERVER_TIME }, second ? { second } : {})),
    quiz: (db, tid, pid, n, c) => tryPut(db, 'tables/' + tid + '/quiz/' + pid + '/v' + n, { c, t: F.SERVER_TIME }),
    stamp: (db, tid, r, author, pid, s) => tryPut(db, 'tables/' + tid + '/stamps/' + r + '/' + author + '/' + pid, { s, t: F.SERVER_TIME }),
    hallVote: (db, tid, r, author, pid) => tryPut(db, 'tables/' + tid + '/hallVotes/' + r + '/' + author + '/' + pid, { t: F.SERVER_TIME }),
    /** 殿堂に書く（hall → hallMade の順。hall が先にあれば拒否されるが、印は書く） */
    async writeHall(db, tid, r, author, entry) {
      const a = await tryPut(db, 'hall/' + tid + '_' + r + '_' + author, entry);
      const b = await tryPut(db, 'tables/' + tid + '/hallMade/' + r + '/' + author, { t: F.SERVER_TIME });
      return a || b;
    },
    removeHall: (db, key) => db.remove('hall/' + key),
    addCustom: (db, text, pid, name) => db.put('custom/' + F.newId(), { text: cut(String(text).trim(), MAX_CUSTOM), by: pid, name: cut(name, 12), t: F.SERVER_TIME }),
    removeCustom: (db, id) => db.remove('custom/' + id),
    /** 記録（next・to）を i 番に書く */
    act: (db, tid, i, a) => tryPut(db, 'tables/' + tid + '/log/a' + i, { p: a.p, k: a.k, f: a.f, t: F.SERVER_TIME }),
    /** 最終結果のあと: k='lobby'／'again'。先に after を書けた1人だけが実行（演技派と同じ） */
    async after(db, tree, tid, k, pid, online, D, rnd, now) {
      if (!(await tryPut(db, 'tables/' + tid + '/after', { k, by: pid, t: F.SERVER_TIME }))) return false;
      if ((await db.get('current')) === tid) await db.remove('current');
      if (k === 'lobby') return 'lobby';
      return Actions.start(db, Object.assign({}, tree, { current: null }), online, pid, D, rnd, now);
    },
    async cleanup(db, tid) {
      if ((await db.get('current')) !== tid) return false;
      await db.remove('current').catch(F.ignoreDenied);
      return true;
    },
    async abort(db, tid) {
      if ((await db.get('current')) !== tid) return false;
      await db.remove('current').catch(F.ignoreDenied);
      await db.remove('tables/' + tid).catch(F.ignoreDenied);
      return true;
    },
  };

  /**
   * この端末が今書くべき進行の記録（誰が書いてもよい）。now はサーバー時刻
   * { kind:'to', i, f, deadline } / { kind:'hall', r, author } / { kind:'cleanup' } / null
   */
  const TO_GRACE = 1500, AFTER_STALL = 8000;
  function duty(tree, table, st, now) {
    if (!table || !st || st.stopped) return null;
    if (table.after) return typeof table.after.t === 'number' && now >= table.after.t + AFTER_STALL ? { kind: 'cleanup' } : null;
    // 時間切れを先に（殿堂の書き込みがうまくいかなくても、進行は止めない）。時間制限なしの回答・投票は deadline が null なので書かない（U1）
    if (st.deadline != null && now >= st.deadline + TO_GRACE) return { kind: 'to', i: table.log.length, f: st.mark, deadline: st.deadline };
    // 殿堂の条件を満たしたのに、まだ書かれていない回答
    for (let r = 0; r < st.rounds.length; r++) {
      const res = st.rounds[r]; if (!res) continue;
      for (const author of res.order) {
        if (table.hallMade[r] && table.hallMade[r][author]) continue;
        if (E.hallStatus(st, r, author, (table.hallVotes[r] || {})[author]).made) return { kind: 'hall', r, author };
      }
    }
    return null;
  }

  const api = { ID, MODES, MAX_GUESTS, MAX_CUSTOM, TO_GRACE, AFTER_STALL, rules, parseTable, derive, cleanSettings, familyNames, hallEntry, Actions, duty };
  if (isNode) module.exports = api;
  else root.GAME = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
