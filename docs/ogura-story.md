# 物語で学ぶ百人一首　第17番「二本の指」

「自主練」→「百人一首」→「物語で学ぶ百人一首」から「第17番　二本の指」を選びます。`/practice/hyakunin-isshu/17/story` からも登録せずに読めます。以前のURL `/practice/hyakunin-isshu/17` は第17番の一首通しです。練習の操作欄にある「物語『二本の指』」から開けます。

## 読み方と打ち方

入力方式が「かな入力（JIS）」のときは、表紙で「英字・ローマ字」を選んでください。キーボードを英数に切り替え、打つ量を選びます。「始める」ボタンが画面に収まっていれば、スペースキーで物語を始められます。どの量でも、全42区間を同じ順に読みます。

| 打つ量 | 打つ区間 | かな・句読点 |
| --- | ---: | ---: |
| 短め | 14 | 99字 |
| ふつう（初期設定） | 24 | 171字 |
| 全文 | 42 | 549字 |

読むところはスペースキーか「次へ」で一区間ずつ進みます。ローマ字が出たらガイドに沿って打ち、間違えたら同じところを打ち直します。スペースキーで打つところを飛ばすことはできません。縦書きと横書きは途中でも切り替えられます。挿絵はかなや句読点が確定すると動きます。端末で動きを減らす設定にすると、各場面の初めと終わりの絵だけを表示します。

最後の歌は一句ずつ打ちます。第四句を打ったらスペースキーか「最後の句へ」で進みます。物語を始めるときも、読み進めるときも、スペースキーの代わりに Enter を使えます。ボタンやリンク、打つ量の選択肢などにフォーカスがある間は、その操作が優先されます。

読み終えると五句と作者が残り、「歌のあとで」と「出典・利用条件」を開けます。第17番の[解説が登録・照合済み](../data/classics/ogura-commentary/README.md)なら、この二つの間に一人練習と同じ4項目が並びます。「歌のあとで」を開かずに好きな項目を読めます。打つ量にかかわらず、表紙に戻ると解説は閉じます。読了後はスペースキーでページをスクロールできます。「表紙に戻る」を押すと打つ量と書字方向はそのままです。ページを再読み込みすると「ふつう」の横書きで表紙に戻ります。

読了後に別のページへ移動し、ブラウザーの履歴キャッシュから戻ると、解説4項目があった場合は、開いたかどうかにかかわらず打つ量と書字方向を保って表紙に戻ります。解説が未登録または表示できなかった場合は読了画面のままです。読み途中なら、入力中の文字や第四句の後の待ち位置もそのままです。

物語の入力、進捗、成績は保存も送信もしません。一人練習の記録や番付にも反映しません。

## 本文と絵

在原業平朝臣の歌は、一人練習と同じ[第17番の教材版1](../data/classics/ogura.json)です。日本語版 Wikisource 投稿者『小倉百人一首』[固定版240235](https://ja.wikisource.org/w/index.php?oldid=240235)の本文と訓を五句に分け、入力用の読みを現代化しました。打鍵部で創作した物語と解説を合わせ、教材部分を [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.ja) で共有します。無保証です。プログラムには MIT ライセンスを適用します。

[制作手順 v0.4](hyakunin-isshu-production-v0.4.md) に沿った試作から、採用した[本文・読み・参考文献6件](../data/classics/ogura-story-17/manuscript.json)、[打つ区間・区切り・解説・クレジット](../data/classics/ogura-story-17/choices.json)、[挿絵の進行](../data/classics/ogura-story-17/scenes.json)を公開用に分けました。区間番号は1から数えます。挿絵には試作用に生成したオリジナルの絵のうち、採用した[6枚のWebP](../src/client/practice/ogura-story-17/)だけを使います。

## 確認

```sh
npm run practice:check -- data/classics/ogura-story-17/manuscript.json
npm run typecheck
npm test -- src/client/practice/ogura-story.test.ts src/client/practice/catalog.test.ts src/client/practice/classics.test.ts src/client/lib/seo.test.ts src/worker/lib/ogp.test.ts src/worker/lib/seo.test.ts src/worker/lib/page-html.test.ts
npm run build
npm run test:ogura-story
node scripts/check-seo.mjs
```

共有画像を作り直すときは、ビルドの前に `node scripts/generate-open-og.mjs --ogura-17-only` で第17番の画像だけを生成します。
