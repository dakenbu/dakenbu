# 打鍵部（Dakenbu）

[![CI](https://github.com/dakenbu/dakenbu/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dakenbu/dakenbu/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-176448)](LICENSE)
[![Release](https://img.shields.io/github/v/release/dakenbu/dakenbu?color=176448)](https://github.com/dakenbu/dakenbu/releases/latest)

[打鍵部](https://dakenbu.com)は、研究室や開発チームで使える日本語タイピング練習アプリです。
普段使っている専門用語をお題にして、仲間と週間番付を競えます。

## ひとりで遊ぶ

ログインせずに、PC やスマホから挑戦できます。各コースは解説メモ付きの全200問。制限時間は1回60秒です。

| 公開コース | お題の例 |
| --- | --- |
| [量子力学タイピング](https://dakenbu.com/open/quantum) | 波動関数、量子もつれなど、量子力学の用語 |
| [物理学者なら打てるタイピング](https://dakenbu.com/open/often) | 「あとは自明である」など、講義やゼミで耳にするひと言 |

PC ではスペースキー、スマホでは「スタート」で始めます。
半角英字で入力し、長音「ー」にはハイフン `-` を使います。
「し」は `shi` と `si`、「つ」は `tsu` と `tu` のどちらでも入力できます。

プレイ後、希望する人はニックネームを入力して公開番付（週間・歴代）にスコアを登録できます。

## チームで遊ぶ

1. 管理者が[ログイン](https://dakenbu.com/login)し、[ダッシュボード](https://dakenbu.com/dashboard)でルームを作ります。必要に応じて合言葉を設定します。
2. メンバーにルームの URL と、設定した場合は合言葉を共有します。参加者はアカウント登録不要で、ニックネームを入力して遊べます。
3. ルームの番付で、今週の順位や歴代ベストを確認します。週間番付は毎週月曜に切り替わり、前週からのスコアの伸びも競えます。

スコアは `正しく打ったキー数 × 正確率² × 10` を四捨五入した値です。
たとえば、正しく打ったキーが270回、ミスが30回なら、正確率は90%で、スコアは `270 × 0.9² × 10 = 2,187` 点です。

### 専門用語をお題にする

標準の問題集は「日常」「論文・レポート」「情報科学・AI」の3種類です。
独自の問題集を作るには、ルームの「設定・お題管理」でプロンプトをコピーし、ChatGPT などに渡します。
生成されたお題と読みを CSV、TSV、Markdown 表のいずれかで貼り付け、取り込み前に内容を確認します。

### 番付をチャットに通知する

「設定・お題管理」から「通知設定」を開き、ルームごとに通知先を1か所選びます。
通知先を変更すると、以前の通知先への送信は止まります。

| 通知先 | 設定方法 |
| --- | --- |
| Slack / Discord | 「Slack に追加」「Discord に追加」から連携するか、Webhook URL を登録 |
| Microsoft Teams | [ワークフローで Webhook URL を発行](docs/teams.md)して登録 |
| Google Chat | [スペースで Webhook URL を発行](https://dakenbu.com/guide/google-chat)して登録 |

今週の1位交代、自己ベスト更新、問題集の追加、週次まとめを個別にオン・オフできます。
週次まとめだけを選ぶと、毎週金曜の17時（日本時間）に番付が届きます。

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
ローカル用の設定は `.dev.vars` に置き、Git にコミットしないでください。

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
npm run deploy:dry-run  # デプロイせずにビルドとパッケージングを確認
```

`wrangler.jsonc` のバインディングを変更したときは、`npm run cf-typegen` で型定義を再生成します。

## Cloudflare へのデプロイ

[cloudflare.config.ts](cloudflare.config.ts) が `wrangler.jsonc` から打鍵部の設定を読み取り、Vite と Cloudflare CLI（`cf`）に渡します。
バインディングを追加する場合は両方の設定を更新してください。
D1 のマイグレーションと型生成には引き続き Wrangler を使います。
開発サーバーと Wrangler はローカル D1 の保存先 `.wrangler/state` を共有します。

`npm run deploy:dry-run` はビルド後に `.cloudflare/output` の内容を検証します。
`npm run deploy` はビルド後に `cf deploy --prebuilt` で公開します。

### 新しい環境を作る

1. `npx wrangler login` でログインし、`npx cf whoami` でデプロイ先のアカウントを確認します。`npx wrangler d1 create dakenbu-db` で D1 を作成します。
2. [wrangler.jsonc](wrangler.jsonc) の `d1_databases` の `database_id` を作成した D1 の ID に変更します。`routes` のドメインと `vars.APP_URL` も自分の環境に合わせます。
3. メールアドレスでの管理者登録には、確認メールを送る `EMAIL` バインディングが必要です。[送信元アドレス](src/worker/lib/email.ts)を自分の環境で送信可能なものに変更します。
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

型チェック、テスト、ビルドが通ったら、対象の Cloudflare アカウント、D1、ドメインを確認してから実行します。

```bash
npm run db:migrate:remote
npm run deploy
```

## ライセンス

[MIT License](LICENSE)
