import { useEffect } from "react";
import { ROOM_PACK_LIMITS } from "../../shared/csv-import";
import { ROOM_IP_RATE } from "../../shared/room-limits";
import { Link } from "../lib/router";

export const roomGuidePath = "/guide/room";
export const roomGuideTitle = "ルーム設定ガイド";

const link = "font-bold text-pine underline underline-offset-4";
const section = "scroll-mt-28 border-t border-rule pt-6";
const heading = "mb-4 text-lg font-bold text-pine";

export function RoomGuideLink() {
  return (
    <a href={roomGuidePath} target="_blank" rel="noopener" className={`text-sm ${link}`}>
      {roomGuideTitle}<span aria-hidden="true"> ↗</span><span className="sr-only">（新しいタブで開く）</span>
    </a>
  );
}

export function RoomGuidePage() {
  useEffect(() => {
    if (window.location.hash === "#large-groups") document.getElementById("large-groups")?.scrollIntoView();
  }, []);

  return (
    <article className="mx-auto max-w-3xl px-5 py-10 text-sm leading-7 text-ink sm:px-6 sm:text-base sm:leading-8">
      <Link to="/dashboard" className={`text-sm ${link}`}>管理ルーム一覧へ</Link>
      <h1 className="mt-4 border-b-2 border-ink pb-4 text-2xl font-bold">{roomGuideTitle}</h1>
      <p className="mt-5">
        まずはルーム名を決めて、メンバーに招待URLを送りましょう。
        通知を設定したり、問題集を作ったりしなくても、標準の問題集ですぐに練習できます。
      </p>
      <nav aria-label="ガイドの目次" className="my-6 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <a className={link} href="#invite">作成と招待</a>
        <a className={link} href="#large-groups">操作回数の制限</a>
        <a className={link} href="#notifications">通知設定</a>
        <a className={link} href="#packs">問題集</a>
        <a className={link} href="#settings">基本設定</a>
      </nav>
      <div className="space-y-8">
        <section id="invite" className={section}>
          <h2 className={heading}>作成と招待</h2>
          <ol className="list-decimal space-y-3 pl-6 marker:font-bold marker:text-pine">
            <li>管理画面で「新しいルームを作る」を押し、研究室名やチーム名を入力します。</li>
            <li>参加者を絞りたいときは合言葉を決めます。空欄なら、招待URLを開いてニックネームを入力するだけで参加できます。</li>
            <li>「作成してメンバーを招待」を押し、「招待文をコピー」でコピーした文をチャットに貼り付けます。合言葉は招待文に含まれないので、参加する人に別途伝えてください。</li>
          </ol>
          <p className="mt-4 border-l-4 border-pine bg-paper-white px-4 py-3">
            合言葉が必要なのは入室時です。ルームのURLを知っている人は、入室前でも番付を閲覧できます。
          </p>
          <p className="mt-4">あとから招待するときは、管理ルーム一覧で「設定・お題管理」を開き、ルーム名の下の「招待URLをコピー」を押します。「通知設定」「問題集」「基本設定」のタブもこの画面にあります。</p>
        </section>
        <section id="large-groups" className={section}>
          <h2 className={heading}>操作回数の制限</h2>
          <p>ルームに定員はありません。操作回数は、同じグローバルIPアドレスを使うすべての端末について、ルームをまたいで操作ごとに集計します。</p>
          <table className="my-4 w-full text-left text-sm">
            <caption className="pb-2 text-left font-bold">同じIPアドレスからの操作回数の上限</caption>
            <thead className="border-y border-rule bg-paper-sub">
              <tr><th scope="col" className="px-3 py-2">操作</th><th scope="col" className="px-3 py-2">上限</th></tr>
            </thead>
            <tbody className="bg-paper-white">
              {["入室", "プレイ開始", "スコア送信"].map(action => (
                <tr key={action} className="border-b border-rule">
                  <th scope="row" className="px-3 py-2 font-medium">{action}</th>
                  <td className="px-3 py-2">{ROOM_IP_RATE.windowMs / 1000}秒間に{ROOM_IP_RATE.limit}回</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section id="notifications" className={section}>
          <h2 className={heading}>通知設定</h2>
          <p>Slack、Discord、<Link className={link} to="/guide/teams">Teams</Link>、<Link className={link} to="/guide/google-chat">Google Chat</Link> から通知先を1か所選びます。新しい通知先を連携すると、以前の通知先には届かなくなります。</p>
          <p className="mt-3">「テスト送信」で送り先を確認し、「通知するイベント」で知らせたい項目を選んで「通知設定を保存」を押します。</p>
          <p className="mt-3">例えば、週に一度だけ結果を共有したいときは「週次まとめ」だけをオンにします。毎週金曜の17時（日本時間）に今週の上位3人などが届きます。</p>
        </section>
        <section id="packs" className={section}>
          <h2 className={heading}>問題集</h2>
          <p>チームの用語で練習するには「カスタム問題集を作る」を押し、タイトルと{ROOM_PACK_LIMITS.min}〜{ROOM_PACK_LIMITS.max}問のお題を入力します。「CSV / AI出力から一括取込」でまとめて登録することもできます。</p>
          <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 bg-paper-white px-4 py-3 text-sm">
            <dt className="font-bold">表示</dt><dd>勾配降下法</dd>
            <dt className="font-bold">読み</dt><dd>こうばいこうかほう</dd>
            <dt className="font-bold">メモ・解説</dt><dd>関数の値が小さくなる方向へ少しずつ進む方法。</dd>
          </dl>
          <p>読みはひらがなと英数字で入力します。メモはプレイ後の記録票に表示されます。下書きにしたいときは「プレイ画面に表示する」をオフにして「問題集を保存」を押します。</p>
        </section>
        <section id="settings" className={section}>
          <h2 className={heading}>基本設定</h2>
          <h3 className="font-bold">ルーム名と合言葉</h3>
          <p>名前だけを変えるときは、合言葉の欄を空欄のまま「基本設定を保存」を押します。合言葉を変えるときは新しい言葉を入力して保存し、不要になったら「合言葉を解除」を押します。</p>
          <h3 className="mt-4 font-bold">番付API</h3>
          <p>研究室のサイトなどに番付を載せるために、外部のプログラムから順位・ニックネーム・得点を読み取る機能です。打鍵部で番付を見るだけなら、無効のままで構いません。</p>
          <p className="mt-2">利用する場合は入室用の合言葉とは別に、専用キーを発行します。<Link className={link} to="/docs/api">番付APIの使い方</Link></p>
          <h3 className="mt-4 font-bold">ルームの削除</h3>
          <p>ルームを削除すると、専用の問題集、参加者、スコア履歴、通知先の設定もすべて削除されます。</p>
        </section>
      </div>
    </article>
  );
}
