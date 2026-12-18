# 基礎練習に応援の声を追加する

[掛け声の台本](../../../../data/training-cheers.csv)の各行に、ファイル名に使う `id` と、画面に表示する `text` があります。
Fish Audio などで話者ごとに音声を作り、同じ台詞にはどの話者でも同じファイル名を付けます。
打鍵部は練習中に音声を生成しません。配信する音声と表示名だけをこのフォルダに置いてください。
参照音声や API キーは公開用のファイルに含めないでください。

## Fish Audio で105件を一括生成する

[Fish Audio の話者ページ](https://fish.audio/)で使いたい声の「Copy Model Id」を選び、下の `VOICE` にその ID を入れます。
配信に使える話者を選んでください。まずリポジトリのルートで、通信もファイル作成もしない予行演習ができます。

```bash
VOICE='コピーしたModel ID'
npm run cheers:generate -- --voice "$VOICE" --speaker aoi --name あおい --dry-run
```

[API キー](https://fish.audio/app/api-keys)を環境変数 `FISH_API_KEY` に設定します。
macOS の zsh では次のように入力すると、キーが画面やコマンド履歴に残りません。

```zsh
read -rs 'FISH_API_KEY?Fish Audio API key: ' && export FISH_API_KEY
echo
```

次のコマンドは台詞ごとに [Fish Audio の音声合成 API](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech) を呼びます。
既定は無料枠の `s3-pro-free` です。スクリプトが自動で有料モデルに切り替えることはありません。
有料モデルを使う場合だけ `--model s3-pro` を追加してください。

```bash
# 任意で試聴用の「最後の一打、決まった！」だけ先に試す
npm run cheers:generate -- --voice "$VOICE" --speaker aoi --name あおい --only done-5

# 未収録分をすべて生成する（初回は105件、試聴後なら104件）
npm run cheers:generate -- --voice "$VOICE" --speaker aoi --name あおい
node scripts/check-cheers.mjs
unset FISH_API_KEY
```

この例では `aoi/name.txt` と `aoi/done-5.mp3` などがこの README と同じ場所にできます。
`--speaker` を省くと Model ID がフォルダ名になり、`--name` を省くと新規話者の表示名にフォルダ名を使います。
別の声を作るときは別のフォルダ名を使い、再開するときは同じ話者とモデルを指定してください。

途中で止まったら同じコマンドを再実行してください。保存済みの MP3 と WAV は飛ばします。
1件だけ録り直すには `--only good-0 --force` のように指定します。
`--force` だけを付けると既存の MP3 をすべて再生成します。WAV は上書きしません。

## 2人の声を試す

1. 「最後の一打、決まった！」（`done-5`）を2人分作ります。この1件だけでも試聴で声や間の取り方を比べられます。
2. この README と同じ場所に、話者ごとのフォルダを作ります。例では `aoi` と `midori` を使います。
3. 各フォルダの `name.txt` に、ボタンに表示する名前を UTF-8 で1行書きます。例では「あおい」と「みどり」です。
4. 音声を次のように置きます。各台詞につき MP3 または WAV のどちらか1つを使います。

```text
src/client/audio/cheers/
├── aoi/
│   ├── name.txt
│   └── done-5.mp3
└── midori/
    ├── name.txt
    └── done-5.wav
```

リポジトリのルートで `node scripts/check-cheers.mjs` を実行すると、話者ごとの収録件数と未収録件数が分かります。
`npm run dev` で開発サーバーを起動し、`/training` の「練習設定」で「応援」をオンにします。
話者を選んで「〇〇を試聴」を押し、もう一人の声と聴き比べてください。
表示名が「男性」で始まる話者は「いいね！」（`good-0`）を試聴します。
それ以外の話者は「最後の一打、決まった！」（`done-5`）を使い、未収録なら「いいね！」を再生します。
該当する音声がない場合は、同じ話者の収録から台本の先頭に最も近い台詞を再生します。

## 収録を続ける

次のコマンドで、みどりの未収録分だけを元の台本と同じ形式で書き出せます。

```bash
node scripts/check-cheers.mjs --missing midori > /tmp/midori-missing.csv
```

話者のフォルダ名が保存用の ID です。先頭は英小文字か数字とし、2文字目以降はハイフンとアンダースコアも使えます。
表示名を変えるときは `name.txt` を編集します。台本の行を並べ替えても台詞の ID は変えず、文言を変えたら対応する音声も更新してください。
配信前に再ビルドすると、追加した音声が反映されます。

## 練習中の動作

- 初期設定では応援はオフです。初めてオンにしたときは「文字のみ」です。打鍵音は別に切り替えられます。
- 表示名と台詞の音声が1件以上そろった話者だけが候補に出ます。候補がなければ話者の選択欄は表示されません。
- 収録していない台詞や再生できなかった台詞は文字だけで表示します。話者を切り替えたり応援をオフにしたりすると再生は止まります。
- 選択は個人練習とルームの参加者ごとにブラウザに保存します。保存した話者がなくなった場合は「文字のみ」に戻ります。
