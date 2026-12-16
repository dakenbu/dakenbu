import { Link } from "../lib/router";

export function PrivacyPage() {
  return (
    <article className="mx-auto max-w-3xl px-5 py-12 sm:px-6">
      <Link to="/" className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
        ← トップへ戻る
      </Link>

      <header className="mt-4 border-b-2 border-[#202622] pb-4">
        <h1 className="text-2xl font-bold text-[#202622]">プライバシーポリシー</h1>
        <p className="mt-1 font-mono text-xs text-[#7E857F]">最終更新日　2026年12月15日</p>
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
              <strong className="text-[#202622]">公開問題（/open/）の番付登録情報：</strong>
              完走後に公開番付への登録を選択した場合に限り、入力されたニックネーム、ブラウザに保存されるランダムな匿名トークン、およびスコア・速度・正確率等のプレイ記録を保存・公開します（登録しない場合はスコアを保存しません）
            </li>
            <li>
              <strong className="text-[#202622]">Webhook 設定情報：</strong>
              登録された Slack / Discord / Teams / Google Chat の Incoming Webhook URL（サーバー側で AES-256-GCM 方式により暗号化して保存します）
            </li>
            <li>
              <strong className="text-[#202622]">トップページ・デモ・特別問題の利用状況</strong>
              <p>
                表示したページの種類（トップ・量子力学・物理あるある）、表示時刻、端末の区分、リンク元の区分、30分以内に開始・完走したかを、表示ごとに発行するランダムな番号で記録します。
                打鍵部が案内したリンクから訪れた場合は、どの案内からプレイにつながったかを集計するため、リンクごとに共通の識別子も記録します。同じリンクを使う人には同じ識別子が付きます。
                特別問題は番付への登録にかかわらず集計します。この集計にはアカウント情報、IPアドレス、リンク元のURL、入力した文字や得点を保存しません。
                表示から30日を過ぎた記録は定期処理で消去します。
              </p>
            </li>
          </ul>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">2. 利用目的</h2>
          <ul className="mt-2.5 space-y-1.5 text-[#58605A]">
            <li>・管理者認証およびルーム・カスタム問題集の管理機能の提供</li>
            <li>・ルーム内の週間ランキング・歴代記録・伸び幅賞の集計および表示</li>
            <li>・管理者が設定した条件に基づく Slack / Discord / Teams / Google Chat への通知送信</li>
            <li>・デモ、特別問題、ルーム参加、継続利用の状況を集計し、サービスを改善するため</li>
            <li>・不正なスコア送信やレート超過などの防止およびシステム障害の調査</li>
          </ul>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">3. 第三者提供および外部サービス連携</h2>
          <p className="mt-2.5 text-[#58605A]">
            法令に基づく場合を除き、取得した個人情報を本人の同意なく第三者へ提供しません。ただし、管理者が登録した Slack / Discord / Teams / Google Chat Webhook 宛てに、ルーム内のニックネーム・スコア・順位等の通知メッセージが自動送信されます。また、本サービスのインフラとして Cloudflare（Workers / D1）を利用しています。
          </p>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">4. Cookie および LocalStorage の利用</h2>
          <p className="mt-2.5 text-[#58605A]">
            本サービスでは、管理者のログインセッション維持のために HttpOnly Cookie を使用します。また、参加者のニックネーム復元および打鍵音の ON/OFF 設定保存のためにブラウザの LocalStorage を使用します。広告トラッキング目的の Cookie は使用していません。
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
