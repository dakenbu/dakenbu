import { Link, restoreArticlePosition } from "../lib/router";
import { siteOrigin } from "../lib/site";

export default function RankingApiPage() {
  return (
    <article ref={restoreArticlePosition} className="mx-auto max-w-3xl wrap-anywhere px-5 py-12 text-sm leading-7 text-ink sm:px-6">
      <Link to="/" className="text-xs text-pine underline">打鍵部トップへ</Link>
      <h1 className="mt-4 border-b-2 border-ink pb-4 text-2xl font-bold">番付APIの使い方</h1>
      <p className="mt-5">ルームの週間・歴代番付を、サーバーやコマンドラインから無料で取得できます。
        取得できるのは各参加者の順位・ニックネーム・得点です。スコアの登録には使えません。</p>
      <h2 className="mt-8 border-l-4 border-pine pl-3 text-lg font-bold">1. 管理者がキーを発行する</h2>
      <p className="mt-3">ルームの管理者が「設定・お題管理」→「基本設定」→「番付API」から
        「有効にしてキーを発行」を選びます。初期状態は無効です。公開問題やデモは対象外です。</p>
      <p className="mt-3">キーは発行時に一度だけ表示します。ルームごとに有効なキーは1つです。
        キーの再発行またはAPIの無効化で以前のキーは失効します。
        変更結果が「未確認」なら「もう一度試す」で設定を確認してください。新しいキーが有効で、手元にないときは再発行してください。
        入室用の合言葉と専用キーは別です。合言葉を設定・変更・解除してもキーは引き続き使えます。
        画面上の番付はキーなしで引き続き閲覧できます。</p>
      <h2 className="mt-8 border-l-4 border-pine pl-3 text-lg font-bold">2. 番付を取得する</h2>
      <p className="mt-3">キーを環境変数 <code>DAKENBU_RANKING_KEY</code> に保存し、
        例の <code>sample</code> を招待URLの <code>/r/</code> に続く文字列に置き換えてください。
        取得先URLは管理画面にも表示されます。</p>
      <pre role="region" aria-label="番付を取得するコマンド例" tabIndex={0}
        className="mt-3 overflow-x-auto border border-rule bg-paper-white p-4 font-mono text-xs leading-6 focus-visible:outline-2 focus-visible:outline-pine"><code>{`curl -H "Authorization: Bearer $DAKENBU_RANKING_KEY" \\
  "${siteOrigin()}/api/v1/rooms/sample/ranking?scope=weekly"`}</code></pre>
      <p className="mt-3 font-bold">キーはURL、公開するコード、ブラウザで動くスクリプトに含めないでください。</p>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 border-y border-rule py-4">
        <dt className="font-mono font-bold">scope</dt>
        <dd><code>weekly</code>（既定）は今週、<code>all</code> は歴代です。週は日本時間の月曜0時に切り替わります。</dd>
        <dt className="font-mono font-bold">packId</dt>
        <dd>問題集のIDです。省略すると番付画面の先頭の問題集を選びます。
          問題集を選んでプレイ画面から番付を開き、URLの <code>packId</code> を確認してください。</dd>
      </dl>
      <h2 className="mt-8 border-l-4 border-pine pl-3 text-lg font-bold">3. JSONの読み方</h2>
      <pre role="region" aria-label="番付の応答例" tabIndex={0}
        className="mt-3 overflow-x-auto border border-rule bg-paper-white p-4 font-mono text-xs leading-6 focus-visible:outline-2 focus-visible:outline-pine"><code>{`{
  "scope": "weekly",
  "packId": "pack-1",
  "week": "2026-W51",
  "ranking": [
    { "rank": 1, "nickname": "部員A", "score": 3250 }
  ]
}`}</code></pre>
      <p className="mt-3">参加者ごとの最高得点を高い順に全件返します。同点なら先に達成した人が上位で、同時刻でも別の順位になります。
        記録がなければ <code>ranking</code> は空の配列です。歴代には <code>week</code> が付きません。</p>
      <h2 className="mt-8 border-l-4 border-pine pl-3 text-lg font-bold">取得制限とエラー</h2>
      <p className="mt-3">同じIPアドレスからの取得は全ルームを通じて60秒間に60回までです。失敗したリクエストも数えます。</p>
      <ul className="mt-3 space-y-1">
        <li><code>400</code>　パラメーターの値、重複、指定できない項目を確認してください。</li>
        <li><code>401</code>　ルームのURL、APIの有効状態、専用キーを確認してください。</li>
        <li><code>404</code>　指定した問題集が見つからないか、有効な問題集がありません。</li>
        <li><code>429</code>　取得上限に達しました。<code>Retry-After</code> に示された秒数だけ待ってください。</li>
      </ul>
    </article>
  );
}
