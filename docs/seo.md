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
文書の参照元ポリシーを切り替えてよいかは、最初の HTTP 応答で決まる。
既定の方針で返す SPA の HTML には、文字コード指定の直後に `<meta name="referrer" content="no-referrer">` を置く。
これで JS 起動前に「戻る」で招待 URL に移っても参照元を送らない。JS が起動しない場合も制限が続く。
この meta は切り替え可能な文書の目印も兼ねる。ルーターは起動時に現在地に合わせて同じ meta を更新する。
履歴移動を含む SPA 遷移で `/live` またはその配下に入るときは、画面の読み込み前に `no-referrer` を適用する。
離れるときは `strict-origin-when-cross-origin` に戻す。初回の HTTP 応答が `no-referrer` の文書では、その制限を維持する。
検索ロボットが noindex を読めるよう、robots.txt で非公開ページのクロールを禁止しない。
閲覧や操作の権限は引き続きアプリ側で確認する。

固定ページを追加するときは [page-routes.ts](../src/shared/page-routes.ts) の公開対象だけを
`publicFixedPages` に入れ、[共有カードの手順](../README.md#ページごとの共有カード)も確認する。
コースは公開カタログから、長文は `data/practice/` 直下の JSON ファイル名から自動で列挙する。

## JavaScriptが動く前の案内

Worker は公開ページの見出し、説明、関連リンクを `#root` に入れ、React が起動時に置き換える。
[共通の文言](../src/shared/search-copy.ts)と公開カタログを参照し、SPA で移動したときも description を更新する。
検索用の description と初期 HTML の紹介文には共通の文言を使い、OGP と X の説明には従来の共有カードの文言を使う。
基礎練習の説明は検索用の description と初期 HTML に置き、操作用ヘッダーには重ねない。
`/demo` のタイトルと説明は検索用にはトップに合わせ、共有用には専用カードを使う。
長文一覧は公開原稿の題名からリンクを作る。問題の本文、参加情報やクエリは案内に含めない。
チームでの練習は `/guide/start`、交流戦と大会の開き方は `/guide/room` で案内する。
未知のページには HTTP 404 と noindex を返し、トップへのリンクを示す。

## ローカルでの確認

```sh
npm run typecheck
npm test -- src/worker/lib/page-html.test.ts src/worker/lib/ogp.test.ts src/worker/lib/seo.test.ts src/client/lib/seo.test.ts src/worker/routes/tournament-policy.test.ts
npm run build
node scripts/check-seo.mjs
npm run test:typing-layout
```

最後の2つの試験にはローカルの待受権限と Google Chrome が必要。ビルド済み Worker と静的配信を使い、
サイトマップの各URL、404、旧URL、保護ヘッダー、基礎練習の先読み、SPA 遷移時のタグを確認する。
Chrome で JavaScript を無効にして各ページの見出しとリンクを確認し、有効時は代表ページで直接訪問と遷移後の表示を比べる。
各長文の最長の一節が Worker と初期JSに混入していないことも調べる。

## 公開後に Search Console で確認する

1. 公開先の `/robots.txt` と `/sitemap.xml` を開き、Sitemap 行と各 loc が公開先の HTTPS URL を指すことを確認する。
2. Search Console で対象のプロパティを選ぶ。未登録ならプロパティを追加し、案内に従って所有権を確認する。
3. [サイトマップ](https://support.google.com/webmasters/answer/7451001?hl=ja)で公開先の `/sitemap.xml` を送信する。読み込み後にステータスと検出URL数を確認し、エラーがあれば対象URLの応答を調べる。
4. [URL 検査](https://support.google.com/webmasters/answer/9012289?hl=ja)でトップ、練習、公開コース、公開長文の代表例をライブテストする。取得とインデックス登録が許可され、取得したHTMLの canonical が意図したURLか確認する。必要に応じて公開URLのインデックス登録をリクエストする。
5. 登録後は URL 検査で Google が選択した正規URLも確認する。除外の確認には `/live` や `/login` を使い、招待URLや個人情報を含むURLは入力しない。

送信しても検索への登録、表示順位、反映時期は保証されない。


## 公開後の効果の見方

公開日を記録し、Search Console で公開前後の同じ長さの期間（各28日など）を比べる。
トップ、基礎練習、自主練、ガイドごとに表示回数、クリック数、クリック率を確認する。
「打鍵部」を含む検索と練習目的での検索を分け、表示回数が少ない場合は期間を延ばす。
