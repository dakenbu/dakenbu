# 打鍵部 Microsoft Teams アプリ 構築・配布手順

打鍵部の通知 Bot を Microsoft Teams アプリとして動かすための管理者向け手順です。
以下の `<APP_URL>` には、[公開先の設定](../README.md#公開先と公式xを設定する)と同じ URL を使います。
まずは**カスタムアプリ（ZIP アップロード）**で自組織・研究室向けにすぐ動かせます。Microsoft Teams ストア（AppSource）への一般公開は、同じパッケージとエンドポイントのまま後から進められます。

## 1. Azure Bot を作成する（Single-Tenant・無料枠 F0 で可）

1. Azure Portal で **Azure Bot** を新規作成します。
   - **価格レベル**: `F0`（無料枠・標準チャネル無制限）
   - **アプリの種類**: `シングル テナント`（Single-Tenant）
   - **作成タイプ**: `新しい Microsoft アプリ ID を作成する`
2. 作成後、リソースの **構成（Configuration）** を開きます。
   - **メッセージング エンドポイント**: `<APP_URL>/api/integrations/teams/messages`
   - **Microsoft アプリ ID**（`TEAMS_BOT_APP_ID`）と **アプリ テナント ID**（`TEAMS_BOT_TENANT_ID`）を控えます。
   - **パスワードの管理**（Entra ID の証明書とシークレット）から新しいクライアントシークレットを作成し、**値**（`TEAMS_BOT_APP_PASSWORD`）を控えます。
3. 左メニューの **チャネル（Channels）** から **Microsoft Teams** を追加し、保存します。

## 2. D1 マイグレーションと Cloudflare Secrets を設定する

> **注意**: 既存の `WEBHOOK_ENCRYPTION_KEY` は絶対に上書きしないでください（保存済み Slack / Discord / Workflows URL が復号できなくなります）。新規キーのみ追加します。

```bash
# D1 マイグレーション適用（本番）
npm run db:migrate:remote

# Teams Bot 用の新規シークレットのみ登録
npx wrangler secret put TEAMS_BOT_APP_ID
npx wrangler secret put TEAMS_BOT_APP_PASSWORD
npx wrangler secret put TEAMS_BOT_TENANT_ID
```

デプロイ後、打鍵部の管理画面「通知設定 → Teams に追加」を開くと、自動的に **Teams アプリ連携モード**（ワンタイム連携コード発行）へ切り替わります。

## 3. Teams アプリパッケージ（ZIP）を作成する

環境変数または `.env.production.local` の `APP_URL` から、アプリのリンクと許可ドメインを生成します。

```bash
TEAMS_BOT_APP_ID="<手順1のアプリID>" npm run teams:pack
```

`dist/dakenbu-teams-app.zip`（`manifest.json`・`color.png`・`outline.png`）が生成されます。

## 4. Teams にインストールして連携する（自組織・カスタムアプリ）

1. Microsoft Teams 左メニューの **アプリ** → **アプリを管理** → **アプリをアップロード** → **カスタム アプリをアップロード**（または組織のアプリ カタログに提出）から `dist/dakenbu-teams-app.zip` を読み込みます。
2. 通知したいチームに「打鍵部」を追加します。
3. 打鍵部の管理画面「通知設定 → Teams に追加」で連携コマンド（例：`@打鍵部 link DKB-123456`）をコピーし、対象チャネルに投稿します。
4. Bot から「連携が完了しました」と返信が届いたら、管理画面の「テスト送信」で動作確認します。

## 5. （将来）Teams ストア（AppSource）へ一般公開する場合

- `POST /api/integrations/teams/messages` は AppSource 審査要件（個人チャットでのウェルカムメッセージ、`help` コマンド、未知コマンド時のフォールバック返信、2秒以内応答）に対応済みです。
- Microsoft Partner Center で開発者アカウント（個人または法人）を登録し、`dist/dakenbu-teams-app.zip` と審査用テストアカウント情報を提出します。
- ストア公開後に AppSource のカタログ ID が発行された場合は、必要に応じて `TEAMS_APP_CATALOG_ID` を設定すると、打鍵部側の「Teams で打鍵部を開く」ボタンが公開ストアページへ直接遷移します。
