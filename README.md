# 打鍵部 (Dakenbu)

研究室・開発チームのための **Slack / Discord / Teams Webhook連携・AIカスタムお題対応タイピング競技プラットフォーム**。
Cloudflare Workers (Static Assets + Hono API) + D1 + Drizzle ORM + Vite + React + Tailwind CSS で構築されています。

## 主な機能

- **URL共有だけで即参加**：学生・メンバーはブラウザ拡張やログイン不要で、ニックネーム入力だけでプレイ開始。
- **日本語ローマ字＋英数字パススルー**：`shi/si`・`tsu/tu`・`n/nn`・促音 `っ`・拗音の揺れ吸収に加え、`API連携` などの英数字混在ワードにも対応。打鍵音（Web Audio API）＆IME ON警告つき。
- **AI専門用語カスタムパック**：管理画面から「AIお題生成プロンプト」をワンクリックコピー → ChatGPT / Gemini / Claude の出力（CSV / TSV / Markdown表）をコピペして一括バリデーション取込。
- **通知疲れしない Slack / Discord / Teams Webhook 連携**：
  - Webhook URLはサーバー側で `AES-256-GCM` 暗号化保存＆SSRFホワイトリスト制限。
  - 王座交代・自己ベスト大幅更新（1日1回クールダウン付）・新パック追加・週次ダイジェスト（Cloudflare Cron Triggers：毎週金曜 17:00 JST）を厳選通知。
- **初心者が萎えないランキング**：毎週月曜リセットの週間ランキング・歴代ベスト・今週の成長賞（伸び幅TOP）・ルーム全員の累計打鍵数。
- **サーバー側スコア検証**：ワンタイムセッション＋ワード単位ログ検証＋物理上限速度チェックで改ざんを防止。

---

## Microsoft Teams への通知

[ルーム管理者向けの設定手順](docs/teams.md)に沿って、Teams のワークフローで発行した URL を登録してください。打鍵部に Teams 用のアプリ認証情報を追加する必要はありません。

## ローカル開発の始め方

```bash
# 1. 依存パッケージをインストール
npm install

# 2. ローカルD1データベースへマイグレーション適用
npm run db:migrate:local

# 3. 開発サーバー起動（Vite + Cloudflare Workers ローカル実行）
npm run dev
```

ブラウザで `http://localhost:5173` を開くと利用できます。

- **お試しプレイ**：`/demo`（ログイン不要）
- **管理者ログイン・ルーム作成**：`/login` → `/dashboard`

### 物理の特別問題をローカルで試す

開発サーバーの `/open/quantum` で「量子力学タイピング」、`/open/often` で「物理学者なら打てるタイピング」を遊べます（旧URL `/quantum`・`/physics`・`/open/physics`・`/often` は自動で `/open/*` へリダイレクトされます）。
各コースに200問ずつ用意しています。1回の制限時間は60秒で、ログインせずに遊べます。
完走後はニックネームを入力して、ログイン不要の公開番付（週間・歴代）へ任意でスコアを登録できます。登録しない場合、スコアは保存されません。

PCではスペースキーで開始します。スマホでは「スタート」をタップし、端末のキーボードを半角英字に切り替えて、表示されたローマ字を入力します。長音「ー」はハイフン `-` で入力します。

開発サーバーを使わずに試すには、依存パッケージのインストール後に `node scripts/pack-physics.mjs` を実行します。`dist/physics-preview/` に出力されるHTMLファイルは、それぞれ単体でブラウザから開けます。どちらのファイルでも上部のリンクで問題集を切り替えられます。

---

## Cloudflare 本番デプロイ手順

```bash
# 1. Cloudflareにログイン
npx wrangler login

# 2. 本番用D1データベースを作成し、出力された database_id を wrangler.jsonc に反映
npx wrangler d1 create dakenbu-db

# 3. 本番D1へマイグレーション適用
npm run db:migrate:remote

# 4. 本番用シークレットを設定（ランダムな32文字以上の文字列を設定）
npx wrangler secret put SESSION_SECRET
npx wrangler secret put WEBHOOK_ENCRYPTION_KEY

# （任意）Google OAuth ログインを有効にする場合
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET

# （任意）「Slack に追加」「Discord に追加」ワンクリック連携を有効にする場合
# Slack Redirect URL:   https://<your-domain>/api/integrations/slack/callback   (scope: incoming-webhook)
# Discord Redirect URL: https://<your-domain>/api/integrations/discord/callback (scope: webhook.incoming)
npx wrangler secret put SLACK_CLIENT_ID
npx wrangler secret put SLACK_CLIENT_SECRET
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET

# 5. wrangler.jsonc の vars.APP_URL を本番ドメインへ変更しデプロイ
npm run deploy
```

---

## テスト・チェック

```bash
npm run typecheck   # TypeScript 型チェック
npm test            # ローマ字エンジン・採点・AIインポートパーサー単体テスト
npm run build       # クライアント＋Worker本番ビルド
npm run cf-typegen  # wrangler.jsonc から binding 型を再生成
```

---

## ライセンス

[MIT License](LICENSE)
