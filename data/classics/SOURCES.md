# 小倉百人一首 第1〜3番の出典と利用条件

確認日 2026-12-30（日本時間）。対象は [pilot.json](pilot.json) と、`scripts/classics.test.mjs`、`src/client/practice/classics.test.ts` の教材部分。日本語版 Wikisource 投稿者の『小倉百人一首』（[投稿履歴](https://ja.wikisource.org/w/index.php?title=小倉百人一首&action=history)）を使用し、各項に採用した電子版の版番号を記す。全100首の照合結果は[採用記録](OGURA.md)にまとめた。

## 権利と表示

- 古代・中世の原文自体は日本で保護期間満了と判断した（[文化庁の保護期間延長資料](https://www.bunka.go.jp/seisaku/chosakuken/hokaisei/kantaiheiyo_chosakuken/)）。電子版の校訂・翻刻・句読点・読みは別に扱う。
- 電子本文はページ末尾の [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.ja) に従う。百人一首に併記の [CC BY-SA 3.0 第4条b(ii)](https://creativecommons.org/licenses/by-sa/3.0/legalcode.en) も同じ条件の後続版での翻案頒布を認める。
- 打鍵部が各首を五句に分割し、現代仮名の読みとローマ字例を作成した。試験内の転記・異同・反例を含む教材部分を **CC BY-SA 4.0** で提供する。ソフトウェアの MIT ライセンスとは別扱い。画像、外部データセット、現代訳・解説は使用しない。照合先は語形・読み・区切りの確認に限る。
- 公開サイトでは教材から本書と全100首の採用記録へリンクする。公開リポジトリでは教材・試験に両文書を同梱する。いずれも作品名、投稿者と履歴にたどれるリンク、固定版、変更履歴、ライセンス表示とリンク、無保証の旨を保持し、翻案も同条件で共有する。追加の利用制限や技術的制限を課さない。

## 採用記録

### ogura-001 v1

藤原定家撰と伝わる『[小倉百人一首](https://ja.wikisource.org/wiki/小倉百人一首)』[電子版240235](https://ja.wikisource.org/w/index.php?oldid=240235) 第1番 天智天皇「秋の田の」から「露にぬれつつ」まで。[嵯峨嵐山文華館 第1番](https://samac.jp/search/poems_detail.php?id=1) の「苫」を底本の「とま」とする。かりほの庵の＝かりおのいおの、衣手＝ころもで、露＝つゆ。「あらみ」までが第三句。作者は底本「てんちてんわう」、PolygonDrill「てんぢてんのう」、嵯峨嵐山文華館「てんじてんのう」。教材では同館の現代仮名「てんじてんのう」を採る。

### ogura-002 v1

同『[小倉百人一首](https://ja.wikisource.org/wiki/小倉百人一首)』[電子版240235](https://ja.wikisource.org/w/index.php?oldid=240235) 第2番 持統天皇「春過ぎて」から「天の香具山」まで。[嵯峨嵐山文華館 第2番](https://samac.jp/search/poems_detail.php?id=2) の「春すぎて」を底本の「春過ぎて」とする。夏来＝なつき、白妙＝しろたへ→しろたえ、衣＝ころも、てふ→ちょう、天の香具山＝あまのかぐやま。作者はぢとうてんわう→じとうてんのう。

### ogura-003 v1

同『[小倉百人一首](https://ja.wikisource.org/wiki/小倉百人一首)』[電子版240235](https://ja.wikisource.org/w/index.php?oldid=240235) 第3番 柿本人麻呂「足引きの」から「ひとりかもねむ」まで。[嵯峨嵐山文華館 第3番](https://samac.jp/search/poems_detail.php?id=3) の「あしびき」「寝む」は底本の「足引き」「ねむ」。作者表記は底本「柿本人麿」から同館の「柿本人麻呂」に統一し、かきのもとのひとまろと読む。山鳥＝やまどり、尾＝を→お、夜＝よ、助詞の「を」は保持。結びの推量の「む」は「ん」とする。

三首とも番号・作者・上下五句は同館、現代仮名の各句と作者読みは [PolygonDrill 一覧 001〜003](https://polygondrill.com/firstkaruta/list) と照合。底本の空白と改行を五区間の境界に置換し、第三句の後で上下を分ける。歌本文の補字・省略・句読点追加なし。読みは全教材で空白と句読点を除く。

保留は0件。改訂時は教材版を上げて再照合する。疑義が生じたものは本文を収録せず書誌と理由だけを残し、1件でも保留なら段階2へ渡さない。
