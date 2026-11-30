/* 面白い事をyeah: ゲーム本体（ルール・進行）。tools/new_game.cjs が作った雛形。ここにゲームを書いていく。
 * ブラウザでは window.GAME、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const ID = 'yeah'; // Firebase 上の置き場所 {家族キー}/yeah （台帳 games.json の id と同じ）

  /**
   * Firebase ルール（{家族キー}/yeah の部分）。共通の道具（ゲーム仕様書/tools/make_rules.cjs）が全ゲーム分にまとめる。
   * 雛形はロビー（presence・settings・current・tables）だけ。ゲームの記録を足したら、ここに書き込みの条件を足す。
   */
  function rules(fk) {
    const base = fk + '/' + ID;
    return {
      presence: {
        $pid: {
          '.write': true,
          '.validate': "newData.hasChildren(['name','lastSeen']) && newData.child('name').isString() && newData.child('name').val().length <= 12 && newData.child('lastSeen').isNumber() && (!newData.child('icon').exists() || (newData.child('icon').isString() && newData.child('icon').val().length <= 20))",
        },
      },
      settings: { '.write': true },
      current: {
        '.write': '!data.exists() || !newData.exists()',
        '.validate': "newData.isString() && root.child('" + base + "/tables/' + newData.val() + '/meta').exists()",
      },
      tables: {
        $tid: {
          '.write': '!newData.exists()',
          meta: { '.write': '!data.exists()', '.validate': "newData.hasChildren(['players','createdAt']) && newData.child('createdAt').val() === now" },
          $other: { '.validate': false },
        },
      },
      $other: { '.validate': false },
    };
  }

  const api = { ID, rules };
  if (isNode) module.exports = api;
  else root.GAME = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
