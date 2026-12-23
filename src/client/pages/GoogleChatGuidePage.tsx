import { Link, restoreArticlePosition } from "../lib/router";

export default function GoogleChatGuidePage() {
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
        <h1 className="text-2xl font-bold text-[#202622]">Google Chat 連携ガイド</h1>
        <p className="mt-2 text-xs text-[#58605A]">
          最終更新　<time dateTime="2026-12-16T08:36+09:00">2026年12月16日 08:36（日本時間）</time>
        </p>
        <p className="mt-4 text-sm leading-7">
          パソコンのブラウザで Google Chat と打鍵部を別々のタブに開いてください。
          最後に、選んだスペースにテスト通知が届くことを確認します。
        </p>
      </header>

      <div className="mt-8 space-y-8 text-sm leading-7 text-[#202622]">
        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            1. Google Chat で通知先のスペースを開く
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>
              大学や会社の Google Workspace アカウントで
              <a href="https://chat.google.com/" target="_blank" rel="noopener noreferrer" className="text-[#176448] underline underline-offset-4">Google Chat</a>
              を開きます。
            </li>
            <li>
              通知を受け取りたいスペースを開きます。初めて試す場合は「打鍵部テスト」などの名前でスペースを作成します。
            </li>
          </ol>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            2. Google Chat で Webhook URL をコピーする
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>画面上部のスペース名の横にある「⌄」をクリックします。</li>
            <li>「アプリと統合」（「アプリとインテグレーション」）を開き、<strong>「Webhook を追加」</strong>を選びます。</li>
            <li>名前に「打鍵部」と入力し、「保存」を押します。</li>
            <li>作成した「打鍵部」の右にある「︙」から<strong>「リンクをコピー」</strong>を選びます。</li>
          </ol>
          <p className="mt-4 border border-[#D6D3C7] bg-[#FCFBF7] px-4 py-3">
            このリンクが打鍵部の通知先となる Webhook URL です。URL を知っている人はスペースに投稿できるので、チャットやスクリーンショットで共有しないでください。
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
            <li>「通知設定」タブで<strong>「Google Chat に追加」</strong>を押します。</li>
            <li>コピーした URL を「Google Chat の Webhook URL」に貼り付け、「Google Chat に連携する」を押します。</li>
            <li>「Webhook 通知を有効にする」がオンになっていることを確認し、「通知するイベント」を選んで「通知設定を保存」を押します。</li>
          </ol>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">
            4. テスト通知が届いたか確認する
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 marker:font-bold marker:text-[#176448]">
            <li>「通知設定」の上部にある「連携済み（Google Chat）」の横で<strong>「テスト送信」</strong>を押します。</li>
            <li>Google Chat に戻ります。選んだスペースに<strong>「打鍵部｜接続テスト」</strong>とルーム名が表示されたら設定完了です。</li>
          </ol>
        </section>

        <section className="border-t border-[#D6D3C7] pt-5">
          <h2 className="text-base font-bold">「Webhook を追加」が見つからないとき</h2>
          <p className="mt-2">
            Google Chat のモバイルアプリでは設定できません。パソコンのブラウザで組織のアカウントにログインしているか確認してください。
            それでも追加できない場合は、Google Workspace の管理者に受信 Webhook の利用が許可されているか確認してください。
          </p>
          <a href="https://developers.google.com/workspace/chat/quickstart/webhooks?hl=ja" target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-[#176448] underline underline-offset-4">
            Google 公式の Webhook 設定手順を見る
          </a>
        </section>
      </div>
    </article>
  );
}
