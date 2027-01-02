# 百人一首の解説を登録する

ここには公開が決まった一首一ファイルだけを置く。原稿の採否と表示の検証は別に記録する。[採用表](approved.json) には第1番から第100番までの解説を登録している。表にない歌には解説欄も予告も出ない。

## 登録と改訂

1. [教材](../../../src/shared/ogura.ts)の固定ID、歌番号、教材版を確認する。採用済みのファイルをこのディレクトリに置く。第17番ならファイル名は `ogura-017.json`。作者・五句・読みは教材を使う。
2. リポジトリ直下で次のコマンドを実行し、最終ファイルの SHA-256 を求める。

   ```sh
   shasum -a 256 data/classics/ogura-commentary/ogura-017.json
   ```

3. `approved.json` の配列に一件加える。下の例では `sha256` の値を出力先頭の小文字64桁に置き換える。改訂時は同じIDの行を更新する。解説の改訂で教材版や百首通しの再開位置を変えない。

   ```json
   { "id": "ogura-017", "poemRevision": 1, "revision": 4, "sha256": "ここに計算結果を入れる" }
   ```

4. 開発サーバーを再起動するか、再ビルドする。次の確認では有効な登録を解説版、無効な登録を `null` で示す。表示されたIDと件数を採用記録と照合する。一覧が読めない場合やIDを特定できない行は表示されない。

   ```sh
   node --input-type=module -e 'import {loadCommentary} from "./scripts/ogura-commentary.ts"; for (const [id, body] of Object.entries(loadCommentary())) console.log(id, body?.revision ?? null)'
   ```

## 原稿の形式

| 項目 | 値 |
| --- | --- |
| `id`, `number`, `poemRevision` | ファイル名の拡張子を除いたID、歌番号、教材の `revision` |
| `revision` | 解説の版。初稿は整数の1 |
| `title`, `translation`, `commentary` | 歌の解説の見出し、現代語訳、鑑賞の段落を読む順に並べた文字列配列 |
| `words` | `term` と `meaning`、任意の `reading` を持つ語の配列 |
| `background` | 背景の段落を順に並べた文字列配列 |
| `references`, `poemSource` | 文献の配列と五句の出典一件。各件に `title` と `locator`、任意の `url` を書く。リンクは認証情報を含まない絶対 HTTPS URL |
| `story` | 任意。配信用の解説から除く。第17番の物語には既存の原稿を使う |

必須欄、配列、任意欄を記入するときの値は空にしない。重複キーや上記以外の欄は使わない。メモや未採用の物語は公開ソースにも置かない。

[ビルド時の照合](../../../scripts/ogura-commentary.ts)では一覧にあるIDからファイル名を決め、バイト列のハッシュ、形式、歌番号と両方の版を確認する。登録の重複、ファイルの欠落、不一致などがある歌は完了後に解説を表示できない旨だけを伝える。表示中の追加通信や開閉の保存はない。

ビルド後に `npm run test:classics` と `npm run test:ogura-story` で確認する。登録ありの確認には公開用と分けたローカル環境で架空のファイルを使える。第17・18・100番を含め、練習の前後、百首通しの移動と完走、物語の読了後で確認する。
