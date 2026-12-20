import { Link } from "../lib/router";
import { officialXAccount } from "../lib/site";
import { CHALLENGES, CHALLENGE_IDS, OPEN_NOTICE_LIMIT } from "../lib/challenges";

export function PrivacyPage() {
  const xAccount = officialXAccount();
  return (
    <article className="mx-auto max-w-3xl px-5 py-12 sm:px-6">
      <Link to="/" className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
        ← トップへ戻る
      </Link>

      <header className="mt-4 border-b-2 border-[#202622] pb-4">
        <h1 className="text-2xl font-bold text-[#202622]">プライバシーポリシー</h1>
        <p className="mt-1 font-mono text-xs text-[#7E857F]">最終更新日　2026年12月20日</p>
      </header>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-[#202622]">
        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">1. 取得する情報</h2>
          <ul className="mt-2.5 space-y-1.5 text-[#58605A]">
            <li>
              <strong className="text-[#202622]">管理者アカウント情報：</strong>
              メールアドレス、管理者名、パスワード（ソルト付きハッシュとして保存）または Google アカウントの識別子
            </li>
            <li>
              <strong className="text-[#202622]">ルーム参加者の情報：</strong>
              入力されたニックネーム、ブラウザに保存されるランダムな匿名トークン、タイピングのスコア・速度・正確率等のプレイ記録
            </li>
            <li>
              <strong className="text-[#202622]">基礎練習の記録</strong>
              <p>個人練習の進捗はこのブラウザだけに保存します。ルームでは参加者ごとに、合格した級・段位とガイドの有無をサーバーにも保存します。合格記録は級・段位ごとに1件です。同じ級に後からガイドなしで合格すると、その級の記録を「ガイドなし」に更新します。</p>
              <p>合格の判定に使う正打数とミス数はサーバーに保存しません。入力した文字、速度、不合格の記録は送信しません。</p>
            </li>
            <li>
              <strong className="text-[#202622]">公開問題（/open/）の番付登録情報：</strong>
              完走後に登録を選んだときだけ、ニックネームとスコア・速度・正確率などのプレイ記録を保存し、番付に公開します。
              同じブラウザからの再挑戦を識別するために保存する匿名トークンは公開しません。
              {xAccount && (
                <p>
                  週間・歴代いずれかの番付で上位{OPEN_NOTICE_LIMIT}件に入ると、公式X（@{xAccount}）でコース名、番付の種類、更新時刻とともにニックネームと得点を公開することがあります。
                  「このページの番付だけに掲載する」を選んだ記録や、登録時に公式Xへの掲載案内がなかった記録は対象外です。
                  個人の順位や匿名トークンは投稿しません。
                </p>
              )}
            </li>
            <li>
              <strong className="text-[#202622]">Webhook 設定情報：</strong>
              登録された Slack / Discord / Teams / Google Chat の Incoming Webhook URL（サーバー側で AES-256-GCM 方式により暗号化して保存します）
            </li>
            <li>
              <strong className="text-[#202622]">トップページ・デモ・特別問題の利用状況</strong>
              <p>
                表示したページの種類（トップ・{CHALLENGE_IDS.map(id => CHALLENGES[id].label).join("・")}）、表示時刻、端末の区分、リンク元の区分、30分以内に開始・完走したかを、表示ごとに発行するランダムな番号で記録します。
                打鍵部が案内したリンクから訪れた場合は、どの案内からプレイにつながったかを集計するため、リンクごとに共通の識別子も記録します。同じリンクを使う人には同じ識別子が付きます。
                特別問題は番付への登録にかかわらず集計します。この集計にはアカウント情報、IPアドレス、リンク元のURL、入力した文字や得点を保存しません。
                表示から30日を過ぎた記録は定期処理で消去します。
              </p>
            </li>
            {xAccount && (
              <li>
                <strong className="text-[#202622]">Xで公開されたプレイ結果</strong>
                <p>
                  公式Xでは、ご本人が「#打鍵部」を付けて公開した定型のプレイ結果を、コメントを付けずに自動でリポストすることがあります。
                  リポスト候補の投稿IDは確認用に最長12時間、重複を防ぐために投稿と投稿者のIDから作る照合用の値は7日間保持します。
                  投稿本文や投稿者名は保存せず、打鍵部の会員情報やプレイ記録とは結び付けません。
                </p>
                <p>
                  リポストの停止や取り消しをご希望の場合は、投稿したアカウントから
                  <a href={`https://x.com/${xAccount}`} target="_blank" rel="noreferrer" className="mx-1 font-bold text-[#176448] underline">
                    @{xAccount}
                  </a>
                  宛てに「リポスト不要」とお知らせください。今後のリポストを防ぐため、投稿者IDから作る停止用の照合値を保持します。
                </p>
              </li>
            )}
          </ul>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">2. 利用目的</h2>
          <ul className="mt-2.5 space-y-1.5 text-[#58605A]">
            <li>・管理者認証およびルーム・カスタム問題集の管理機能の提供</li>
            <li>・ルーム内の週間ランキング・歴代記録・伸び幅賞の集計および表示、番付APIの提供</li>
            <li>・基礎練習の腕前の復元と、同じ級・段位の合格通知の重複防止</li>
            <li>・管理者が設定した条件に基づく Slack / Discord / Teams / Google Chat への通知送信</li>
            <li>・デモ、特別問題、ルーム参加、継続利用の状況を集計し、サービスを改善するため</li>
            {xAccount && <li>・公式Xで公開番付の更新をお知らせするため</li>}
            {xAccount && <li>・Xで公開されたプレイ結果をリポストし、停止や取り消しの依頼に対応するため</li>}
            <li>・不正なスコア送信やレート超過などの防止およびシステム障害の調査</li>
          </ul>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">3. 第三者提供および外部サービス連携</h2>
          <p className="mt-2.5 text-[#58605A]">
            法令に基づく場合を除き、取得した個人情報を本人の同意なく第三者へ提供しません。ただし、管理者が登録した Slack / Discord / Teams / Google Chat Webhook 宛てに、ルーム内のニックネーム・スコア・順位等の通知メッセージが自動送信されます。また、本サービスのインフラとして Cloudflare（Workers / D1）を利用しています。
          </p>
          <p className="mt-2.5 text-[#58605A]">
            ルームのURLを知っている人は、入室前でも番付を閲覧できます。合言葉の有無にかかわらず、管理者が有効にした場合、専用キーを持つ人は
            <Link to="/docs/api" className="font-bold text-pine underline">番付API</Link>
            からも、過去の記録を含む週間・歴代の番付（順位、ニックネーム、得点）をログインなしで取得できます。
            管理者がキーを再発行するかAPIを無効にすると、以前のキーは失効します。すでに取得されたデータは回収できません。
          </p>
          <p className="mt-2.5 text-[#58605A]">基礎練習では、管理者が通知を有効にし、本人が通知を選んだ場合に限り、ルーム名、ニックネーム、初めて合格した級・段位、ルームの練習へのリンクを連携先に送ります。昇級と昇段の通知は練習一覧で別々に選べます。どちらも初期設定はオフです。ガイドなしへの更新は通知しません。</p>
          <p className="mt-2.5 text-[#58605A]">合格画面で「Xで共有」を選ぶと、級・段位、課題の見出し、ガイドの有無、公開の基礎練習ページを含む投稿案をXに渡します。ルーム名、招待URL、ニックネームは含めません。公開するかどうかはXの投稿画面で選べます。</p>
          <p className="mt-2.5 text-[#58605A]">長文打ちの結果画面で「Xで共有」を選ぶと、文章のタイトルとレベル、所要時間、スコア、正確率、その文章の公開URLを含む投稿案をXに渡します。投稿するかどうかはXの画面で選べます。</p>
          <p className="mt-2.5 text-[#58605A]">耐久練習の完走後に「Xで共有」を選ぶと、問題集名、練習時間、スコア、正打数、正確率、耐久練習の公開URLを含む投稿案をXに渡します。投稿するかどうかはXの画面で選べます。</p>
          {xAccount && <p className="mt-2.5 text-[#58605A]">公開番付の更新を公式Xでお知らせする場合は、上記の掲載内容をXに送信します。Xへの掲載を希望しない場合は、登録時に「このページの番付だけに掲載する」を選んでください。</p>}
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">4. Cookie とブラウザ内の保存領域の利用</h2>
          <p className="mt-2.5 text-[#58605A]">
            本サービスでは、管理者のログインセッション維持のために HttpOnly Cookie を使用します。また、参加者のニックネームの復元、打鍵音の設定、基礎練習の進捗・腕前・課題ごとの直近のミス数・通知の選択・ガイドと応援の設定（選んだ話者を含む）・キーボード配列の保存にブラウザの LocalStorage を使用します。基礎練習の記録は同じブラウザを使う人にも見えます。練習一覧からブラウザの練習履歴を消しても、ルームの合格記録は残ります。ルームの削除時にその合格記録も削除します。広告トラッキング目的の Cookie は使用していません。
          </p>
          <p className="mt-2.5 text-[#58605A]">
            耐久練習では、選んだ時間と問題集、応援と残り時間のお知らせの設定、条件ごとの前回の完走記録を、このブラウザの LocalStorage に保存します。完走時には、キーの並びごとに正打数と最初に押し間違えたキーの回数も保存します。正打が続いたときの打鍵間隔は<span className="whitespace-nowrap">10ミリ秒刻み</span>で集計します。入力した文章や1打ごとの時刻は保存しません。
          </p>
          <p className="mt-2.5 text-[#58605A]">
            耐久練習の記録はサーバーに送信しません。同じブラウザを使う人と記録を共有します。耐久練習の「このブラウザに保存する記録」から、練習条件・完走記録・応援と残り時間のお知らせの設定をまとめて消せます。キー別の集計は別に消せます。
          </p>
          <p className="mt-2.5 text-[#58605A]">
            ルームで通信が途切れたときに合格を保存し直せるよう、参加者と課題の識別子、正打数、ミス数、ガイドの有無、選んだ通知先を照合するための情報を、このタブの sessionStorage に一時保存します。保存を確認したときか、このタブで練習履歴を消したときに削除します。
          </p>
          <p className="mt-2.5 text-[#58605A]">
            ブラウザが Do Not Track（DNT）または Global Privacy Control（GPC）の拒否信号を送信している場合は、上記のトップページ・デモ・特別問題の利用状況を記録しません。
          </p>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">5. データの削除・お問い合わせ</h2>
          <p className="mt-2.5 text-[#58605A]">
            管理者は管理画面からいつでもルーム・Webhook URL・アカウントをご自身で削除できます。
            機能に関する一般的な不具合報告やご要望は
            <a
              href="https://github.com/dakenbu/dakenbu/issues"
              target="_blank"
              rel="noreferrer"
              className="mx-1 font-bold text-[#176448] underline underline-offset-2"
            >
              GitHub Issues
            </a>
            にて受け付けています（※公開ページのため、メールアドレス・Webhook URL・個人情報などは記載しないでください）。
          </p>
        </section>
      </div>
    </article>
  );
}
