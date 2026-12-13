import { Link } from "../lib/router";

export function TeamsGuidePage() {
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
        <h1 className="text-2xl font-bold text-[#202622]">Microsoft Teams 連携ガイド</h1>
        <p className="mt-1 text-xs leading-relaxed text-[#58605A]">
          打鍵部の通知（王座交代・自己ベスト更新・新問題集・週次まとめ）を Microsoft Teams のチャネルへ届ける手順です。
        </p>
      </header>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-[#202622]">
        <section id="workflows">
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            Workflows（Webhook URL）で通知する手順（全5ステップ）
          </h2>
          <p className="mt-2.5 text-xs leading-relaxed text-[#58605A]">
            通知先のチャネルに投稿でき、Teams でワークフロー（Workflows）を作成できる方が設定してください。
            ニックネームやスコアを共有してよいチャネルを選びましょう。
          </p>

          <ol className="mt-4 list-decimal space-y-3.5 border border-[#D6D3C7] bg-[#FCFBF7] px-6 py-4 pl-10 text-xs leading-6 text-[#202622] marker:font-bold marker:text-[#176448]">
            <li>
              <strong>Teams で通知先を開く</strong>
              <br />
              チャネル名の横の「…」から「ワークフロー（Workflows）」を開きます。
              見つからない場合は Teams の「アプリ」で Workflows を検索してください。
            </li>
            <li>
              <strong>チャネル用のテンプレートを選ぶ</strong>
              <br />
              「Webhook」で検索し、「Webhook アラートをチャネルに送信する」を選びます。
              送信元は「Anyone（誰でも）」を使います。組織内や特定のユーザーに限定すると、打鍵部から送信できません。
            </li>
            <li>
              <strong>保存して URL をコピーする</strong>
              <br />
              必要に応じてサインインし、チームとチャネルを確認して保存します。
              詳細画面の「Webhook URL」を末尾までコピーしてください。URL を知る人は投稿できるので、チャットには貼らないでください。
            </li>
            <li>
              <strong>打鍵部で Webhook URL を保存する</strong>
              <br />
              ルームの「通知設定」から「Teams に追加」（または「Webhook URL を手動で入力する」）を開き、コピーした URL を貼り付けて保存します。
              受け取りたい通知イベントを確認し、「通知設定を保存」を押します。
            </li>
            <li>
              <strong>Teams で受信を確認する</strong>
              <br />
              画面上部に「連携済み（Microsoft Teams）」と表示されたら「テスト送信」を押します。
              選んだチャネルに「打鍵部｜接続テスト」とルーム名が届けば完了です。
            </li>
          </ol>
        </section>

        <section id="troubleshooting">
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            設定できないとき・引き継ぎの注意点
          </h2>
          <div className="mt-3 border border-[#D6D3C7] bg-[#FCFBF7] px-5 py-4 text-xs leading-6 text-[#58605A]">
            <ul className="space-y-2">
              <li>
                ・<strong className="text-[#202622]">Workflows や Anyone が見つからない：</strong>
                組織の Microsoft 365 管理者に、Workflows の利用と外部からの Webhook 受信が許可されているか確認してください。
              </li>
              <li>
                ・<strong className="text-[#202622]">URL が拒否される：</strong>
                ワークフローの詳細から末尾までコピーし直してください。チャネルの共有リンクや旧コネクタの URL は使えません。
              </li>
              <li>
                ・<strong className="text-[#202622]">受け付け後も届かない：</strong>
                Workflows で実行履歴を開き、投稿先と Teams 接続のサインイン状態を確認してください。
              </li>
              <li>
                ・<strong className="text-[#202622]">担当者の卒業・異動に備える：</strong>
                Power Automate の「マイ フロー」から対象フローを開き、後任を共同所有者に追加しておくと安心です。
              </li>
            </ul>
            <p className="mt-3 pt-2 border-t border-[#D6D3C7]">
              <a
                className="font-bold text-[#176448] underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://support.microsoft.com/ja-jp/workflows/send-messages-in-teams-using-incoming-webhooks"
              >
                Microsoft の図解付き手順を開く（別タブ）
              </a>
            </p>
          </div>
        </section>
      </div>
    </article>
  );
}
