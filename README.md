# 面白い事をyeah

家族ゲームの1つ（https://ekamakura.github.io/yeah/ ）。ホーム: https://ekamakura.github.io/

- 仕様: `docs/01_spec.md`。公開と設定: `docs/02_setup.md`。進み具合: `progress.md`。
- 編集するのは `src/`（`app.html` 画面、`game.js` ゲーム本体と Firebase ルール）。`public/index.html` は `node build.cjs` の生成物。
- `src/famnet.js`（通信・家族キー）は `../ゲーム仕様書/common/famnet.js` の写し、`src/icons.js` と `tests/mock_rtdb.cjs` はポーカーの写し。
- 合格判定: `.\verify.ps1`。公開: `.\deploy.ps1 "説明"`。
- 土台（ルーム作成・同期・デプロイ）は `../ゲーム仕様書/共通構成.md` に従う。
