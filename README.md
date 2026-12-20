# 打鍵部（Dakenbu）

[![CI](https://github.com/dakenbu/dakenbu/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dakenbu/dakenbu/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-176448)](LICENSE)
[![Release](https://img.shields.io/github/v/release/dakenbu/dakenbu?color=176448)](https://github.com/dakenbu/dakenbu/releases/latest)

[打鍵部](https://dakenbu.com)は、研究室や開発チームで使える日本語タイピング練習アプリです。
普段使っている専門用語をお題にして、仲間と週間番付を競えます。
以下のプレイ用リンクは公式サイトに移動します。自分の環境で運用する場合は[公開先と公式Xを設定する](#公開先と公式xを設定する)を参照してください。

## ひとりで遊ぶ

ログインせずに、PC やスマホから挑戦できます。各コースに解説メモが付いています。制限時間は1回60秒です。

| 公開コース | お題の例 |
| --- | --- |
| [量子力学タイピング](https://dakenbu.com/open/quantum) | 波動関数、量子もつれなど、量子力学の用語 |
| [物理学者なら打てるタイピング](https://dakenbu.com/open/often) | 「あとは自明である」など、講義やゼミで耳にするひと言 |

PC ではスペースキー、スマホでは「スタート」で始めます。
半角英字で入力し、長音「ー」にはハイフン `-` を使います。
「し」は `shi` と `si`、「つ」は `tsu` と `tu` のどちらでも入力できます。

歯車の「設定」で、打鍵音を「メカニカル」「パンタグラフ」「静電容量式」から選べます。
ミス音の初期設定は「ブッ」です。「低い打鍵音」「ポン」「なし」にも変更できます。打鍵音がオンのときは、音を選ぶたびに試聴できます。
音の設定はログインなしでブラウザに保存され、基礎練習やルームでも使えます。スピーカーのボタンでいつでも消音できます。
プレイ中に設定を開いても制限時間は進みます。

プレイ後、希望する人はニックネームを入力して公開番付（週間・歴代）にスコアを登録できます。

### 基礎練習

[基礎練習](https://dakenbu.com/training)では、F と J に指を置くところから、時間制限なしで練習できます。
5級から1級まで順に「力だめし」に合格すると、初段に進めます。以前に1級に合格した人もそのまま挑戦できます。

初段は日本語の短文、二段は英文、三段は測定値と数式、四段は Python のコード、五段は日本語に英数字や記号を交えた研究室の文章です。
通常練習ではキーと指のガイドを使えます。段位の力だめしはガイドなしで受けます。合格に必要な正確率は初段の95%から五段の98%まで上がります。速度は参考値です。

## チームで遊ぶ

1. 管理者が[ログイン](https://dakenbu.com/login)し、[ダッシュボード](https://dakenbu.com/dashboard)でルームを作ります。必要に応じて合言葉を設定します。
2. メンバーにルームの URL と、設定した場合は合言葉を共有します。参加者はアカウント登録不要で、ニックネームを入力して遊べます。
3. ルームの番付で、今週の順位や歴代ベストを確認します。週間番付は毎週月曜に切り替わり、前週からのスコアの伸びも競えます。

スコアは `正しく打ったキー数 × 正確率² × 10` を四捨五入した値です。
たとえば、正しく打ったキーが270回、ミスが30回なら、正確率は90%で、スコアは `270 × 0.9² × 10 = 2,187` 点です。

### 専門用語をお題にする

標準の問題集は「日常」「論文・レポート」「情報科学・AI」の3種類です。
独自の問題集を作るには、ルームの「設定・お題管理」でプロンプトをコピーし、ChatGPT などに渡します。
UTF-8 の CSV ファイルを選ぶか、CSV、TSV、Markdown 表を貼り付けます。取り込み前にお題と読みを確認します。

### ルームで基礎練習をする

招待URLを開き、ニックネームと必要な場合は合言葉を入力します。「基礎練習をする」を選ぶと、その名前で合格した級・段位をルームに記録します。
基礎練習のリンクから開いた場合は、名前や合言葉を入力して Enter を押すと、そのまま基礎練習に進みます。
すでに入室している場合は「基礎練習へ」を選びます。管理画面からは「ルームを開く」で同じルームに進めます。
合格記録は級・段位ごとに1件です。同じ級に後からガイドなしで合格すると記録を更新し、再通知はしません。
通信が途切れた場合は同じタブで練習一覧を開き、「もう一度保存する」から合格した順に保存できます。
練習から戻ると、選んでいた問題集が開きます。基礎練習の成績は番付や週間打鍵数に加えません。
入室前の「個人練習（通知なし）」やトップページから開く個人練習は、ルームと記録が別です。個人練習で合格してもチームには通知されません。
同じブラウザで個人練習を複数のタブに開くと、合格と練習済みの印が各タブに反映されます。ルーム内では同じメンバーのタブ同士で反映されます。

開始画面のスライダーで日本語配列（JIS）と英語配列（US）を切り替えられます。迷ったら半角英数で Shift + 2 を押すと、入力された記号から配列を選びます。
初期設定は JIS です。Space で練習を始められます。
基礎練習の一覧にある「練習設定」や練習中の歯車から、配列、キーと指のガイド、応援の声を変更できます。設定を閉じると、打ったところから続けられます。

### 番付や昇級・昇段をチャットに通知する

「設定・お題管理」から「通知設定」を開き、ルームごとに通知先を1か所選びます。
通知先を変更すると、以前の通知先への送信は止まります。

| 通知先 | 設定方法 |
| --- | --- |
| Slack / Discord | 「Slack に追加」「Discord に追加」から連携するか、Webhook URL を登録 |
| Microsoft Teams | [ワークフローで Webhook URL を発行](docs/teams.md)して登録 |
| Google Chat | [スペースで Webhook URL を発行](https://dakenbu.com/guide/google-chat)して登録 |

今週の1位交代、自己ベスト更新、基礎練習の昇級・昇段、問題集の追加、週次まとめを個別にオン・オフできます。
週次まとめだけを選ぶと、毎週金曜の17時（日本時間）に番付が届きます。

管理者が「基礎練習の昇級・昇段」を有効にすると、参加者は練習一覧で昇級と昇段の通知を別々に選べます。どちらも初期設定はオフです。本人が選んだ場合だけ、各級・各段の初合格を1回ずつ通知します。
合格は参加者のブラウザが申告する打数に基づきます。研究室のチャットに通知するルームには、参加者だけに共有する合言葉の設定をおすすめします。
合格画面の「Xで共有」は参加者が自分で使う機能です。投稿案にルーム名、招待URL、ニックネームは含めません。

## ローカル開発

フロントエンドは React 19、TypeScript 7、Vite 8、Tailwind CSS v4、API は Cloudflare Workers 上の Hono で構築しています。
データベースには Cloudflare D1（SQLite）と Drizzle ORM を使っています。

Node.js 24 系（24.22.0 以降）と npm を推奨します。リポジトリのルートで以下を実行してください。

```bash
npm ci
cp -n .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

[http://localhost:5173](http://localhost:5173) を開きます。
別のポートを使う場合は、`.dev.vars` の `APP_URL` も開発サーバーの URL に合わせてください。
ローカル用の Worker の秘密情報は `.dev.vars` に置き、Git にコミットしないでください。
公式Xのリンクを開発サーバーで試す場合は `.env.development.local` に `VITE_X_ACCOUNT` を設定します。

| パス | 画面 |
| --- | --- |
| `/`、`/demo` | トップページとお試しプレイ |
| `/open/quantum`、`/open/often` | 物理の公開コース |
| `/login`、`/dashboard` | 管理者の登録・ログインとルーム管理 |
| `/r/<slug>`、`/r/<slug>/ranking` | ルームでのプレイと番付 |

公開コースだけをサーバーなしで試すには、`npm ci` の後に `node scripts/pack-physics.mjs` を実行します。
`dist/physics-preview/` に出力された HTML ファイルをブラウザで直接開けます。

### テストとビルド

```bash
npm run typecheck       # TypeScript の型チェック
npm test                # 入力判定・採点・問題集の取り込み・Worker API などのテスト
npm run build           # クライアントと Worker の本番ビルド
npm run test:training-layout  # ビルド後にローカルの Chrome で基礎練習の小画面表示を確認
npm run deploy:dry-run  # デプロイせずにビルドとパッケージングを確認
```

`wrangler.jsonc` のバインディングを変更したときは、`npm run cf-typegen` で型定義を再生成します。

## 公開先と公式Xを設定する

[.env.example](.env.example) を `.env.production.local` にコピーし、公開先に合わせて編集します。
ビルドを実行する環境に同名の変数があれば、その値を優先します。変更後は再ビルドしてください。

| 環境変数 | 設定内容 |
| --- | --- |
| `APP_URL` | 公開時に使うサイトの URL。例として `https://typing.example.org` のようにパスなしで指定します。 |
| `VITE_X_ACCOUNT` | 任意の公式Xアカウント名。先頭の `@` は省略できます。未設定・空欄・形式が不正な場合はフッターに表示しません。 |
| `EMAIL_FROM` | 任意の確認メール送信元。省略時は `noreply@<公開先のホスト名>` を使います。 |
| `D1_DATABASE_ID` | 既存の D1 を ID で指定する場合に設定します。省略時は `wrangler.jsonc` の DB 名を使います。 |

`APP_URL` は Cloudflare のカスタムドメイン、招待・成績共有リンク、SNS プレビュー、認証、通知、Teams の配布ファイルで共通です。
`*.workers.dev` とローカル開発用の URL はカスタムドメインに登録しません。
未設定でもビルドはでき、ブラウザでは表示中のサイトを使います。週次通知や Teams アプリの作成には公開先の指定が必要です。

公式Xを設定しなくても、プレイヤーは自分の成績を X で共有できます。
`VITE_` で始まる値はブラウザに配布されます。API キーやトークンは入れないでください。

**既存の環境を引き継ぐ場合**は、以前の `database_id` を `.env.local` の `D1_DATABASE_ID` に設定してください。
ローカルの SQLite ファイルの選択にも同じ ID が使われます。開発用と本番用を分けたい場合は `.env.development.local` と `.env.production.local` にそれぞれ設定します。
`.env*.local` は Git 管理外です。

## 基礎練習の教材を追加する

[`data/training.json`](data/training.json) に級・段位の順序、練習内容、力だめしの合格条件を、[`data/training.csv`](data/training.csv) にお題を書きます。
練習一覧、実績の解除条件、次の練習へのリンクはこの2ファイルから組み立てます。
詳しくは[基礎練習の教材と合格条件](docs/training-course.md)をご覧ください。

### 応援の声を追加する

基礎練習で「応援」をオンにすると、[台本](data/training-cheers.csv)の300種類から、連続正解やミスからの立て直しなど、場面に合う掛け声が出ます。
同じページで練習を続ける間は、課題を変えても直近20件を避け、まだ出ていない台詞を優先します。
「文字のみ」と各話者は練習中に切り替えられます。選んだ話者が収録していない台詞は文字だけで表示します。
Fish Audio で未収録分をまとめて生成する方法は、[話者の追加と試聴の手順](src/client/audio/cheers/README.md)をご覧ください。

## 公開コースを追加する

例として、統計力学を `/open/statmech` で公開する場合は、次の2か所を編集します。

1. [科目一覧](src/shared/challenges.ts)の `catalog` に次の項目を追加します。記載順がトップページと切り替えメニューの表示順です。

   ```ts
   statmech: {
     title: "統計力学タイピング",
     label: "統計力学",
     intro: "分配関数から相転移まで。60秒で何語打てる？",
     path: "/open/statmech",
     sample: "分配関数 ／ 相転移",
     wordCount: 3,
   },
   ```

2. `data/challenges/statmech.csv` を UTF-8 で保存します。1行目は下記の見出しです。2行目から表示、ひらがなの読み、解説の順で1行に1問ずつ書き、問題数を `wordCount` に合わせます。

   ```csv
   display,reading,hint
   分配関数,ぶんぱいかんすう,各状態のボルツマン因子を足し合わせる。
   相転移,そうてんい,温度などを変えると物質の相が変わる。
   自由エネルギー,じゆうえねるぎー,温度と体積が一定のとき平衡状態で最小になる。
   ```

半角カンマや `"` が入る欄は全体を `"` で囲み、欄内の `"` は `""` と書きます。

ルームの問題集でも同じ CSV を使えます。一括取込でファイルを選び、内容を確認して保存します（1つの問題集につき3〜200問）。ルームには独立したコピーが D1 に保存されます。公開コースはビルド時に CSV を読み込むため、ルームでの編集は公開コースには反映されません。

科目 ID は半角英小文字で始め、英小文字・数字・ハイフンの48文字以内で指定します。ファイル名と ID をそろえ、公開後は番付や訪問記録に使う ID を変更しないでください。問題 ID は並び順で決まるので、新しい問題は末尾に追加します。
個別の `og` を指定しなければ共有画像には打鍵部の標準画像を使います。

初回は `npm run db:migrate:local` で未適用のマイグレーションをすべて適用します。以降、科目ごとの DB 変更は不要です。
`npm run typecheck`、`npm test`、`npm run build`、`node scripts/pack-physics.mjs` を実行し、公開ページとオフライン版で出題と科目切り替えを確認します。

## Cloudflare へのデプロイ

[cloudflare.config.ts](cloudflare.config.ts) が `wrangler.jsonc` と環境変数から設定を読み取り、Vite と Cloudflare CLI（`cf`）に渡します。
バインディングを追加する場合は両方の設定を更新してください。
D1 のマイグレーションと型生成には Wrangler を使います。DB の ID を反映するには、下記の `npm run db:migrate:*` を使ってください。
開発サーバーと Wrangler はローカル D1 の保存先 `.wrangler/state` を共有します。
ルームへの入室時に合格記録を読み込むため、基礎練習に対応した Worker を公開する前に [0011_room_training.sql](drizzle/0011_room_training.sql) が対象の D1 に適用済みか確認してください。
未適用の間もルームに入室できますが、合格の保存と昇級・昇段の通知は利用できません。適用後は同じタブの練習一覧から「もう一度保存する」を選べます。停止中の合格は後から通知しません。

`npm run deploy:dry-run` はビルド後に `.cloudflare/output` の内容を検証します。
`npm run deploy` はビルド後に `cf deploy --prebuilt` で公開します。

### 新しい環境を作る

1. `npx wrangler login` でログインし、`npx cf whoami` でデプロイ先のアカウントを確認します。`npx wrangler d1 create dakenbu-db` で D1 を作成します。
2. [公開先と公式Xの設定](#公開先と公式xを設定する)に沿って、`.env.production.local` に `APP_URL` と作成した D1 の `D1_DATABASE_ID` を設定します。
3. メールアドレスでの管理者登録には、確認メールを送る `EMAIL` バインディングが必要です。送信元として利用できるアドレスを `EMAIL_FROM` に設定します。
4. 初回のみ、以下のコマンドでそれぞれ異なるランダムな32文字以上の値を登録します。

```bash
npx wrangler secret put SESSION_SECRET
npx wrangler secret put WEBHOOK_ENCRYPTION_KEY
```

**既存環境では `WEBHOOK_ENCRYPTION_KEY` を再設定しないでください。**
保存済みの Webhook URL の復号や、この鍵を使ってハッシュ化したパスワード・合言葉の検証に必要です。

### 任意の連携を有効にする

必要な連携の認証情報だけを `npx wrangler secret put <変数名>` で追加します。
OAuth アプリには、本番の `APP_URL` に次のパスを付けた URL を登録します。

| 機能 | シークレット | コールバックパス |
| --- | --- | --- |
| Google ログイン | `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | `/api/auth/google/callback` |
| Slack（`incoming-webhook`） | `SLACK_CLIENT_ID`、`SLACK_CLIENT_SECRET` | `/api/integrations/slack/callback` |
| Discord（`webhook.incoming`） | `DISCORD_CLIENT_ID`、`DISCORD_CLIENT_SECRET` | `/api/integrations/discord/callback` |

Teams のワークフローを使う場合、Teams 用のアプリ認証情報は不要です。
Bot として配布する場合は [Teams アプリの構築・配布手順](docs/teams-app.md)を参照してください。

### 本番へ反映する

**検証 → コミット → push → リモートとの一致確認 → デプロイ** の順で進めます。

1. `npm run typecheck`、`npm test`、`npm run build` を実行します。変更とテストを機能ごとにコミットし、公開対象のブランチに push します。
2. 本番の D1 更新やデプロイに進む前に、ビルドに含める各リポジトリで次のコマンドを実行します。最初の出力が空で、残りの2つのコミット ID が一致することを確認します。コマンドが失敗した場合や、未コミット・未 push の変更がある場合は中断します。公開対象が別のブランチなら `main` を読み替えてください。

```bash
git status --porcelain --untracked-files=all
git rev-parse HEAD
git ls-remote --exit-code origin refs/heads/main
```

3. 必須の CI が通ったことを確認し、そのコミットから本番設定で再検証して `npm run deploy:dry-run` を実行します。対象の Cloudflare アカウント、D1、ドメイン、未適用のマイグレーション、本番との差分を確認します。本番に反映する変更がなければ、ここで終了します。
4. 反映直前に手順2を再確認します。本体の DB 更新が必要な場合だけ `npm run db:migrate:remote` を実行し、Worker や配信ファイルの更新が必要なら `npm run deploy` を実行します。
5. デプロイ後は本番のデモと変更した機能を確認し、各コミット ID と Cloudflare のバージョン ID を記録します。

## ライセンス

[MIT License](LICENSE)
