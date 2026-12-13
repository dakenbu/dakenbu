import { Link } from "../lib/router";

export function GoogleChatGuidePage() {
  return (
    <article className="mx-auto max-w-3xl px-5 py-12 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link to="/dashboard" className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
          ← 管理画面へ戻る
        </Link>
        <Link to="/" className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
          トップページ
        </Link>
      </div>

      <header className="mt-4 border-b-2 border-[#202622] pb-4">
        <h1 className="text-2xl font-bold text-[#202622]">Google Chat 連携ガイド</h1>
        <p className="mt-1 text-xs leading-relaxed text-[#58605A]">
          打鍵部の通知（王座交代・自己ベスト更新・新問題集・週次まとめ）を Google Chat のスペースへ届ける手順です。
        </p>
      </header>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-[#202622]">
        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            Google Chat に通知する手順（全3ステップ）
          </h2>
          <p className="mt-2.5 text-xs leading-relaxed text-[#58605A]">
            Google Workspace アカウントで作成されたスペースの管理者（または Webhook 管理権限のあるメンバー）が設定してください。
          </p>

          <ol className="mt-4 list-decimal space-y-3.5 border border-[#D6D3C7] bg-[#FCFBF7] px-6 py-4 pl-10 text-xs leading-6 text-[#202622] marker:font-bold marker:text-[#176448]">
            <li>
              <strong>Google Chat で Webhook URL を作成する</strong>
              <br />
              通知を送りたいスペースを開き、上部のスペース名をクリックして「アプリと統合」→「Webhook を追加」を選びます。
              名前に「打鍵部」などを入力して保存し、発行された URL（
              <code className="font-mono text-[#176448]">https://chat.googleapis.com/v1/spaces/...</code>
              ）をコピーしてください。
            </li>
            <li>
              <strong>打鍵部で Webhook URL を登録する</strong>
              <br />
              打鍵部のルーム管理画面「通知設定」で「Google Chat に追加」を押し、コピーした URL を貼り付けて「Google Chat に連携する」を押します。
              受け取りたい通知イベントを確認し、「通知設定を保存」を押してください。
            </li>
            <li>
              <strong>テスト送信で受信を確認する</strong>
              <br />
              画面上部に「連携済み（Google Chat）」と表示されたら「テスト送信」を押します。
              選んだスペースに「打鍵部｜接続テスト」のカードが届けば設定完了です。
            </li>
          </ol>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            設定できないときの確認ポイント
          </h2>
          <div className="mt-3 border border-[#D6D3C7] bg-[#FCFBF7] px-5 py-4 text-xs leading-6 text-[#58605A]">
            <ul className="space-y-2">
              <li>
                ・<strong className="text-[#202622]">「Webhook を追加」が表示されない：</strong>
                個人の無料 Google アカウント（@gmail.com）では Incoming Webhook を利用できません。大学・企業の Google Workspace アカウントのスペースで設定してください。
              </li>
              <li>
                ・<strong className="text-[#202622]">組織の制限で作成できない：</strong>
                Google Workspace 管理コンソールで Google Chat アプリ／Webhook の利用が許可されているか管理者に確認してください。
              </li>
              <li>
                ・<strong className="text-[#202622]">URL の取り扱いに注意：</strong>
                発行された Webhook URL には認証トークンが含まれます。第三者に共有したりチャットに貼り付けたりしないでください。誤って公開した場合は Google Chat 側で Webhook を削除し、新しく作り直してください。
              </li>
            </ul>
          </div>
        </section>
      </div>
    </article>
  );
}
