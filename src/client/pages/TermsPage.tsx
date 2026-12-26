import { Link, restoreArticlePosition } from "../lib/router";

export default function TermsPage() {
  return (
    <article ref={restoreArticlePosition} className="mx-auto max-w-3xl px-5 py-12 sm:px-6">
      <Link to="/" className="text-xs font-medium text-[#58605A] hover:text-[#202622]">
        ← トップへ戻る
      </Link>

      <header className="mt-4 border-b-2 border-[#202622] pb-4">
        <h1 className="text-2xl font-bold text-[#202622]">利用規約</h1>
        <p className="mt-1 font-mono text-xs text-ink-muted">最終更新日：2026年12月13日</p>
      </header>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-[#202622]">
        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">1. 本サービスについて</h2>
          <p className="mt-2.5 text-[#58605A]">
            「打鍵部」（以下「本サービス」）は、研究室・開発チーム等のメンバー間でタイピングの記録を競い、Slack・Discord・Teams・Google Chat 等のチャットツールへ通知できるWebサービスです。本サービスを利用することで、本規約に同意したものとみなします。
          </p>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">2. ルーム管理者の責任</h2>
          <ul className="mt-2.5 space-y-1.5 text-[#58605A]">
            <li>・ルーム管理者は、招待URL・合言葉・Webhook URL を適切に管理するものとします。</li>
            <li>・登録する Slack / Discord / Teams / Google Chat の Webhook URL は、自身が投稿権限を持つチャンネル・スペースのものに限ります。</li>
            <li>・カスタム問題集に登録する用語・文章について、第三者の権利を侵害しない内容とする責任は登録者が負います。</li>
          </ul>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">3. 禁止事項</h2>
          <ul className="mt-2.5 space-y-1.5 text-[#58605A]">
            <li>・スクリプトやツール等を用いた不正なスコア送信、ランキングの改ざん行為</li>
            <li>・他者が管理する Webhook URL を無断登録する行為、またはスパム通知を発生させる行為</li>
            <li>・法令または公序良俗に反する文言・差別的表現・個人情報をカスタム問題集やニックネームに登録する行為</li>
            <li>・本サービスのサーバーやネットワークに過度な負荷をかける行為、脆弱性を悪用する行為</li>
          </ul>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">4. サービスの変更・停止・免責</h2>
          <p className="mt-2.5 text-[#58605A]">
            本サービスは現状有姿で提供されます。予告なく機能の変更・一時中断・終了を行う場合があり、本サービスの利用または利用不能によって生じた損害について、運営者は故意または重過失がある場合を除き責任を負いません。
          </p>
        </section>

        <section>
          <h2 className="border-l-4 border-[#176448] pl-3 text-base font-bold">5. アカウントおよびデータの削除</h2>
          <p className="mt-2.5 text-[#58605A]">
            ルーム管理者は、管理画面からいつでもルームまたはアカウントを削除できます。アカウントを削除した場合、管理しているすべてのルーム・カスタム問題集・スコア履歴・Webhook設定も削除されます。
          </p>
        </section>
      </div>
    </article>
  );
}
