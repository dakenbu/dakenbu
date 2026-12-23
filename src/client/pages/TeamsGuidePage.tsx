import { Link, restoreArticlePosition } from "../lib/router";

export default function TeamsGuidePage() {
  return (
    <article ref={restoreArticlePosition} className="mx-auto max-w-3xl px-5 py-12 sm:px-6">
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
        <p className="mt-2 text-xs text-[#58605A]">
          最終更新　<time dateTime="2026-12-16T08:43+09:00">2026年12月16日 08:43（日本時間）</time>
        </p>
        <p className="mt-4 text-sm leading-7">
          Teams のワークフロー（Workflows）を使って、打鍵部の通知をチャネルに送ります。Teams と打鍵部を別々のタブに開いてください。
        </p>
      </header>

      <div className="mt-8 space-y-8 text-sm leading-7 text-[#202622]">
        <section id="workflows" tabIndex={-1} className="scroll-mt-28">
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            1. Teams で通知先のチャネルを開く
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>
              大学や会社のアカウントで
              <a href="https://teams.microsoft.com/" target="_blank" rel="noopener noreferrer" className="text-[#176448] underline underline-offset-4">Microsoft Teams</a>
              を開きます。
            </li>
            <li>ニックネームやスコアを共有してよいチャネルを開きます。初めて試す場合は「打鍵部テスト」などの名前で標準チャネルを作成します。</li>
            <li>チャネル名の右にある「…」から<strong>「ワークフロー」</strong>を開きます。見つからない場合は、Teams の「アプリ」で「Workflows」を検索します。</li>
          </ol>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            2. ワークフローを作成して Webhook URL をコピーする
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>「Webhook」で検索し、<strong>「Webhook アラートをチャネルに送信する」</strong>を選びます。</li>
            <li>送信元を選ぶ画面が出たら<strong>「Anyone（誰でも）」</strong>を選びます。組織内のユーザーや特定のユーザーに限定すると、打鍵部から通知を送れません。</li>
            <li>サインインを求められたら、通知先のチャネルに投稿できるアカウントでサインインします。</li>
            <li>通知先のチームとチャネルを選び、「保存」を押します。</li>
            <li>ワークフローの詳細画面で<strong>「Webhook URL」</strong>をコピーします。</li>
          </ol>
          <p className="mt-4 border border-[#D6D3C7] bg-[#FCFBF7] px-4 py-3">
            この URL を知っている人はワークフローを実行できます。チャットやスクリーンショットで共有しないでください。
          </p>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            3. 打鍵部で通知先を登録する
          </h2>
          <p className="mt-3">
            通知先は1ルームにつき1か所です。今の通知先を残して試す場合は、テスト用のルームを作成してください。
          </p>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>
              打鍵部の<Link to="/dashboard" className="text-[#176448] underline underline-offset-4">管理画面</Link>で対象ルームの「設定・お題管理」を開きます。
            </li>
            <li>「通知設定」タブで<strong>「Teams に追加」</strong>を押します。</li>
            <li>コピーした URL を「Teams の Webhook URL」に貼り付け、「Teams に連携する」を押します。</li>
            <li>「Webhook 通知を有効にする」がオンになっていることを確認し、「通知するイベント」を選んで「通知設定を保存」を押します。</li>
          </ol>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            4. テスト通知が届いたか確認する
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>「通知設定」の上部にある「連携済み（Microsoft Teams）」の横で<strong>「テスト送信」</strong>を押します。</li>
            <li>Teams に戻ります。選んだチャネルに<strong>「打鍵部｜接続テスト」</strong>とルーム名が表示されたら設定完了です。</li>
          </ol>
        </section>

        <section id="troubleshooting" tabIndex={-1} className="scroll-mt-28 border-t border-[#D6D3C7] pt-5">
          <h2 className="text-base font-bold">設定できないとき・通知が届かないとき</h2>
          <dl className="mt-3 space-y-4">
            <div>
              <dt className="font-bold">ワークフローを作成できない</dt>
              <dd>Microsoft 365 の管理者に、Workflows の利用と組織外からの Webhook の受信が許可されているか確認してください。</dd>
            </div>
            <div>
              <dt className="font-bold">URL を登録できない</dt>
              <dd>ワークフローの詳細画面から Webhook URL を末尾までコピーし直してください。チャネルの共有リンクや旧コネクタの URL は使えません。</dd>
            </div>
            <div>
              <dt className="font-bold">「Teams が送信を受け付けました」と表示されても届かない</dt>
              <dd>受け付けた後に投稿に失敗することがあります。Workflows で対象のワークフローの実行履歴を開き、投稿先と Teams へのサインイン状態を確認してください。</dd>
            </div>
          </dl>
          <a href="https://support.microsoft.com/ja-jp/workflows/send-messages-in-teams-using-incoming-webhooks" target="_blank" rel="noopener noreferrer" className="mt-3 inline-block text-[#176448] underline underline-offset-4">
            Microsoft 公式の図解付き手順を見る
          </a>
        </section>

        <section>
          <h2 className="text-base font-bold">卒業・異動で担当者が変わるとき</h2>
          <p className="mt-2">
            Power Automate の「マイ フロー」で対象のワークフローを開き、後任を共同所有者に追加しておきましょう。
          </p>
        </section>
      </div>
    </article>
  );
}
