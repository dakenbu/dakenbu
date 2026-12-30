# 打鍵部の検索対象と確認手順

## 公開URLの決め方

[公開URL一覧と判定](../src/shared/seo.ts)を Worker、サイトマップ、SPA で共有する。
正規URLには `APP_URL` を使い、未設定ならリクエストのオリジンを使う。
クエリとフラグメントは含めず、トップ以外は末尾のスラッシュを外す。

| ページ | 検索向けの応答 |
| --- | --- |
| トップ、練習、案内、規約などの公開固定ページ、公開コース、公開長文 | 正規URLを canonical とサイトマップに掲載 |
| `/demo` | canonical はトップ。サイトマップへの重複掲載は避け、共有用の og:url は `/demo` を維持 |
| 一時ルームと招待、認証、管理、大会、個別ルーム | HTTP の X-Robots-Tag と HTML の robots に noindex を指定し、canonical とサイトマップから除外 |
| 未知のページ、未公開の長文、存在しないファイル | HTTP 404。トップのHTMLは返さない |

個別ルームはURLの形式だけを判定する。不正な招待リンクも既存のエラー画面と保護を維持する。
検索ロボットが noindex を読めるよう、robots.txt で非公開ページのクロールを禁止しない。
閲覧や操作の権限は引き続きアプリ側で確認する。

固定ページを追加するときは [page-routes.ts](../src/shared/page-routes.ts) の公開対象だけを
`publicFixedPages` に入れ、[共有カードの手順](../README.md#ページごとの共有カード)も確認する。
コースは公開カタログから、長文は `data/practice/` 直下の JSON ファイル名から自動で列挙する。

## ローカルでの確認

```sh
npm run typecheck
npm test -- src/worker/lib/ogp.test.ts src/worker/lib/seo.test.ts src/client/lib/seo.test.ts src/worker/routes/tournament-policy.test.ts
npm run build
node scripts/check-seo.mjs
```

最後の試験にはローカルの待受権限と Google Chrome が必要。ビルド済み Worker と静的配信を使い、
サイトマップの各URL、404、旧URL、保護ヘッダー、基礎練習の先読み、SPA 遷移時のタグを確認する。
各長文の最長の一節が Worker と初期JSに混入していないことも調べる。

## 公開後に Search Console で確認する

1. 公開先の `/robots.txt` と `/sitemap.xml` を開き、Sitemap 行と各 loc が公開先の HTTPS URL を指すことを確認する。
2. Search Console で対象のプロパティを選ぶ。未登録ならプロパティを追加し、案内に従って所有権を確認する。
3. [サイトマップ](https://support.google.com/webmasters/answer/7451001?hl=ja)で公開先の `/sitemap.xml` を送信する。読み込み後にステータスと検出URL数を確認し、エラーがあれば対象URLの応答を調べる。
4. [URL 検査](https://support.google.com/webmasters/answer/9012289?hl=ja)でトップ、練習、公開コース、公開長文の代表例をライブテストする。取得とインデックス登録が許可され、取得したHTMLの canonical が意図したURLか確認する。必要に応じて公開URLのインデックス登録をリクエストする。
5. 登録後は URL 検査で Google が選択した正規URLも確認する。除外の確認には `/live` や `/login` を使い、招待URLや個人情報を含むURLは入力しない。

送信しても検索への登録、表示順位、反映時期は保証されない。
