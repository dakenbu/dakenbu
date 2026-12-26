# 基礎練習の運指ガイド

手の3Dモデルから235通りの姿勢を描き、キーの位置ごとに7枚のWebPにまとめています。
ブラウザはガイドを表示するときに、待機姿勢とその練習で使う段の画像を読み込みます。
左右で展開済みの画像を共有し、打鍵中は左右の Canvas に必要なコマだけを描きます。別の段の画像が届くまで、英字・ローマ字は直前のコマを残します。かな入力では、濁点など次の打鍵に使う指を誤って示さないよう、必要なコマが届くまでその手を隠します。
右手は左右反転して表示します。ホーム段以外はキーの列が左右対称でないので、左右それぞれのキーに指先の位置を合わせています。
通常の開発やビルドには生成済みの画像を使えます。

| 画像 | 対象 | コマ数 | 列 × 行 |
| --- | --- | --- | --- |
| [hands.webp](../../src/client/training/hands.webp) | ホーム段と待機姿勢 | 25 | 5 × 5 |
| [hands-upper.webp](../../src/client/training/hands-upper.webp) | Q から P | 50 | 10 × 5 |
| [hands-lower.webp](../../src/client/training/hands-lower.webp) | Z から / | 50 | 10 × 5 |
| [hands-numbers.webp](../../src/client/training/hands-numbers.webp) | 数字とその右の記号 | 60 | 10 × 6 |
| [hands-controls.webp](../../src/client/training/hands-controls.webp) | Space、左 Shift、右 Shift | 15 | 3 × 5 |
| [hands-symbols.webp](../../src/client/training/hands-symbols.webp) | P・セミコロン・スラッシュの右の記号キーと「ろ」の右の Shift | 30 | 6 × 5 |
| [hands-yen.webp](../../src/client/training/hands-yen.webp) | JIS の数字段の右端にある長音「ー」（IntlYen） | 5 | 1 × 5 |

## 画像を作り直す

Node.js と [cwebp](https://developers.google.com/speed/webp/docs/cwebp) を使います。
リポジトリのルートで次のコマンドを実行します。生成時に確認した環境は Node.js 26.13.1 と cwebp 1.6.0 です。

```sh
node scripts/training-hands/generate.mjs
npm test -- src/client/training/hand-frames.test.ts src/client/training/hand-canvas.test.ts
```

1枚だけ作り直す場合は `node scripts/training-hands/generate.mjs hands-lower` のように拡張子を除いた名前を指定します。

1. [reach.mjs](reach.mjs) で[キーの配置と指の分担](../../src/shared/training-keyboard.ts)から、指を伸ばす向きと距離を計算します。
2. [rig.mjs](rig.mjs) で指の骨の長さを保ちながら、指先をキーに合わせます。座標の単位は mm で、A の中心が原点です。
3. [generate.mjs](generate.mjs) で骨の長さと指の位置を検査します。押し込んだ指の最低点が目標位置から縦・横ともに 2 mm 未満で、ほかの指がキーの表面より下に入らないことを確認します。
4. [render.mjs](render.mjs) で輪郭、陰影、爪、関節を描きます。

## コマの並びと動作確認

各画像の左上を 0 とし、右に向かって数えます。ホーム段の画像は次の順です。

| コマ | 姿勢 |
| --- | --- |
| 0 | ホームポジションで待機 |
| 1〜15 | A・S・D・F・G の順に、構え・押す途中・打鍵の各3コマ |
| 16〜20 | 人差し指を F から G へ伸ばす。F へ戻るときは逆順 |
| 21〜24 | 次に別の指を使うため、強調色を消して G から F へ戻す |

ほかの5枚は `reachKeys` の順に1キー5コマずつです。構え、押す途中、打鍵、ホームからの移動の3分の1、3分の2の順で収めています。
コマの並びや分割を変えたら [hand-frames.ts](../../src/client/training/hand-frames.ts) も更新します。
`npm run dev` で起動し、`/training` の4級「人差し指で G と H」で、`fgfgf` → `gas` → `fgfgf` → `lag` → `flag` と打ちます。左の人差し指が2往復ずつ動き、`lag` の G から `flag` の F に戻ることを確認します。右の人差し指は `jhjhj` → `had` → `jhjhj` → `ash` → `jhjfgf` で確認します。
3級では `eidk` で左右の中指が上の段から戻る動き、`dcdcd` で左の中指が下の段に移る動き、`jmjnj` で右の人差し指が M と N を打ち分ける動きを確認します。
1級では数字と空白、反対の手で Shift を押す動きを確認します。
四段では JIS と US の配列を切り替え、引用符、角括弧、波括弧、アンダースコアを確認します。JIS で「ろ」を含む課題では右 Shift も1キー分右に移ります。
次に押すキーは深緑、担当する指は指先が杏色（基準色 `#EFA15F`）で、付け根に向かって肌色に戻ります。
指先でキーの文字が隠れないこと、単独のキーを打つときに両手が同時に杏色にならないことも確かめます。

## モデルと参考資料

モデルは [WebXR Input Profiles の generic-hand/left.glb](https://github.com/immersive-web/webxr-input-profiles/tree/main/packages/assets/profiles/generic-hand) です。
[ライセンス表記](../../public/licenses/webxr-hand.txt) を配布物に含めています。
モデルの関節順とデータ配置に依存するため、読み込み時にファイルのハッシュを照合します。

構えは [PFU の写真](https://happyhackingkb.com/jp/life/hhkb_life18.html) と [横から見た指の図](https://note.com/muranokajiya/n/n4627d0c988b1) で、G・H の運指と戻り方は [ARTypist の教材](https://www.artypist.com/en/course/typing-tutor/learn/introducing-g-and-h/working-with-both-hands) で確認しました。
上下の段と数字の担当は[指の分担](https://touch-typing.com/practice-home-position/)を参考に、C は左中指、B は左人差し指、6 は右人差し指としました。
記号は [JIS・US 配列の対応表](https://www.aandd.co.jp/pdf_storage/tech_doc/balance/t_gc_jis_us_keybord.pdf)と[記号の打ち方](https://typingpark.nonip.net/articles/symbols/)を参考に、配列ごとに押すキーと Shift の有無を決めています。
