export function TeamsSetup() {
  return (
    <details className="mt-5 border border-[#D6D3C7] bg-[#FCFBF7] px-4 py-3 text-sm leading-7">
      <summary className="cursor-pointer font-bold text-[#176448]">
        Microsoft Teams に通知する手順（全5ステップ）
      </summary>
      <p className="mt-3">
        通知先のチャネルに投稿でき、Teams でワークフローを作成できる方が設定してください。
        ニックネームやスコアを共有してよいチャネルを選びましょう。
      </p>
      <ol className="mt-3 list-decimal space-y-3 pl-6 marker:font-bold marker:text-[#176448]">
        <li>
          <strong>Teams で通知先を開く</strong><br />
          チャネル名の横の「…」から「ワークフロー（Workflows）」を開きます。
          見つからない場合は Teams の「アプリ」で Workflows を検索してください。
        </li>
        <li>
          <strong>チャネル用のテンプレートを選ぶ</strong><br />
          「Webhook」で検索し、「Webhook アラートをチャネルに送信する」を選びます。
          送信元は「Anyone（誰でも）」を使います。組織内や特定のユーザーに限定すると、打鍵部から送信できません。
        </li>
        <li>
          <strong>保存して URL をコピーする</strong><br />
          必要に応じてサインインし、チームとチャネルを確認して保存します。
          詳細画面の「Webhook URL」をコピーしてください。URL を知る人は投稿できるので、チャットには貼らないでください。
        </li>
        <li>
          <strong>打鍵部で通知を設定する</strong><br />
          下の「Webhook URL」に貼り付け、「Webhook 通知を有効にする」をオンにします。
          通知するイベントを選び、ページ下部の「通知設定を保存」を押します。
        </li>
        <li>
          <strong>Teams で受信を確認する</strong><br />
          この画面の上部に「連携済み（Microsoft Teams）」と表示されたら「テスト送信」を押します。
          選んだチャネルに「打鍵部｜接続テスト」とルーム名が届けば完了です。
        </li>
      </ol>
      <div className="mt-4 border-t border-[#D6D3C7] pt-3 text-xs leading-6">
        <strong>設定できないとき</strong>
        <p>Workflows や Anyone が使えない場合は、組織の Microsoft 365 管理者に利用可否を確認してください。</p>
        <p>URL が拒否されたら、ワークフローの詳細から末尾までコピーし直してください。チャネルの共有リンクや旧コネクタの URL は使えません。</p>
        <p>受け付け後も届かない場合は、Workflows で実行履歴を開き、投稿先と Teams 接続のサインイン状態を確認してください。</p>
        <p>担当者の卒業・異動に備え、ワークフローに共同所有者を追加しておくと安心です。</p>
        <a className="font-bold text-[#176448] underline" target="_blank" rel="noopener noreferrer"
          href="https://support.microsoft.com/ja-jp/workflows/send-messages-in-teams-using-incoming-webhooks">
          Microsoft の図解付き手順を開く（別タブ）
        </a>
      </div>
    </details>
  );
}
