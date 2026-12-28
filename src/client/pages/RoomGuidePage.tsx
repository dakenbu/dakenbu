import { ROOM_IP_RATE, ROOM_PACK_LIMITS } from "../../shared/room-limits";
import { UsageNotice } from "../components/UsageNotice";
import { Link, restoreArticlePosition } from "../lib/router";
import { roomGuideTitle } from "./room-guide";

const link = "font-bold text-pine underline underline-offset-4";
const section = "scroll-mt-28 border-t border-rule pt-6";
const heading = "mb-4 text-lg font-bold text-pine";

export default function RoomGuidePage() {
  return (
    <article ref={restoreArticlePosition} className="mx-auto max-w-3xl px-5 py-10 text-sm leading-7 text-ink sm:px-6 sm:text-base sm:leading-8">
      <Link to="/dashboard" className={`text-sm ${link}`}>管理ルーム一覧へ</Link>
      <h1 className="mt-4 border-b-2 border-ink pb-4 text-2xl font-bold">{roomGuideTitle}</h1>
      <p className="mt-5">
        まずはルーム名を決めて、メンバーに招待URLを送りましょう。
        通知を設定したり、問題集を作ったりしなくても、標準の問題集ですぐに練習できます。
      </p>
      <nav aria-label="ガイドの目次" className="my-6 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <Link className={link} to="#invite">作成と招待</Link>
        <Link className={link} to="#live">全体練習</Link>
        <Link className={link} to="#tournaments">大会の運営と参加</Link>
        <Link className={link} to="#large-groups">操作回数の制限</Link>
        <Link className={link} to="#notifications">通知設定</Link>
        <Link className={link} to="#packs">問題集</Link>
        <Link className={link} to="#settings">基本設定</Link>
      </nav>
      <div className="space-y-8">
        <section id="invite" tabIndex={-1} className={section}>
          <h2 className={heading}>作成と招待</h2>
          <ol className="list-decimal space-y-3 pl-6 marker:font-bold marker:text-pine">
            <li>管理画面で「新しいルームを作る」を押し、研究室名やチーム名を入力します。</li>
            <li>参加者を絞りたいときは合言葉を決めます。空欄なら、招待URLを開いてニックネームを入力するだけで参加できます。</li>
            <li>「作成してメンバーを招待」を押し、「招待文をコピー」でコピーした文をチャットに貼り付けます。合言葉は招待文に含まれないので、参加する人に別途伝えてください。</li>
          </ol>
          <p className="mt-4 border-l-4 border-pine bg-paper-white px-4 py-3">
            合言葉が必要なのは入室時です。ルームのURLを知っている人は、入室前でも週間・歴代の番付を閲覧できます。
          </p>
          <p className="mt-4">あとから招待するときは、管理ルーム一覧で「設定・お題管理」を開き、ルーム名の下の「招待URLをコピー」を押します。「通知設定」「問題集」「基本設定」のタブもこの画面にあります。</p>
        </section>
        <section id="live" tabIndex={-1} className={section}>
          <h2 className={heading}>全体練習</h2>
          <p>2〜20人で同じお題を60秒間打ち、みんなの正打数と今回の番付を一緒に見られます。パソコンとキーボードで参加してください。</p>
          <h3 className="mt-5 font-bold">一時ルームで集まる</h3>
          <p className="mt-2"><a className={link} href="/live">全体練習を開く</a>と、参加するか、作るかを選べます。どちらも登録は不要です。</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>主催者は「一時ルームを作る」を押して問題集を選び、参加者に伝えるものを選びます。合言葉を使う場合は3〜32文字で決めます。</li>
            <li>部屋番号を聞いた人は「参加する」で番号と合言葉を入力し、「部屋を確認する」を押します。招待リンクを受け取った人はリンクを開きます。</li>
            <li>主催者も打つ場合は「自分も打つ」を選びます。打つ人はニックネームを入力して「参加して待機」を押します。名前の入力中は席を確保しません。</li>
          </ol>
          <p className="mt-2">「部屋番号＋合言葉」と「招待リンク＋合言葉」では、作成後に選んだ方を大きく表示します。3文字の部屋番号と招待リンクはどちらも使えます。リンクに合言葉は含まれないので、別に伝えてください。</p>
          <p className="mt-2">「招待リンクだけ」なら、リンクを知っている人は誰でも合言葉なしで参加できます。部屋番号は発行しません。</p>
          <p className="mt-2">合言葉には日本語、英数字、記号、絵文字が使えます。全角と半角、英字の大文字と小文字は区別します。口頭で伝えるときは「ひらがなで『さくら』」のように、文字の種類も伝えましょう。</p>
          <p className="mt-2">進行画面に「合言葉を表示」がある部屋では、募集中に主催者だけが合言葉を見返せます。表示は最長10秒間で、「隠す」でも消せます。画面を共有している相手にも見えるのでご注意ください。更新前の画面で作った部屋では見返せません。</p>
          <p className="mt-2">初回も再戦も、作成から60分後までスタートできます。一時ルームが終了するまで、同じタブで各回の番付と自己ベストを見返せます。</p>
          <p className="mt-2">通常は作成から60分で終了します。残り2分を切って始めたときだけ、開始から2分後まで延長します。たとえば作成から59分後に始めると61分後に終了します。延長中に次の回は始められません。募集中に主催者との通信が2分間途絶えると、一時ルームは終了します。</p>
          <p className="mt-2">主催者は画面上部の「一時ルームを終了」を押し、確認画面でも「一時ルームを終了」を選ぶと、予定より早く終了できます。一時ルームが終了すると全員の成績が消えます。</p>
          <h3 className="mt-5 font-bold">一時ルームで交流戦を開く</h3>
          <p className="mt-2">各チーム2〜10人の同人数で、選手は合計20人まで。1戦につき1人60秒ずつ打ちます。1回の交流戦ごとに部屋を作り、主催者は進行だけでも、選手を兼ねてもかまいません。</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>「チーム総得点」は青と白の2チームで全員が一斉に打ち、チームごとに得点を足して比べます。</li>
            <li>「3戦マッチ」は同じ2チームで全3戦の総得点を競います。各戦の結果発表から5分ずつ休み、最短で約13分半です。</li>
            <li>「1対1の勝ち数」も2チームで一斉に打ちます。抽選で決まった相手に勝てば点差にかかわらず1勝。勝った組が多いチームの勝ちです。同点の組は引き分けです。</li>
            <li>「打鍵リレー」は2〜10チームで全区間の合計得点を競います。各チームから1人ずつ同時に打ち、3秒で次の打者に交代します。4チーム各5人なら最初の打者が打ち始めてから5分12秒です。</li>
          </ul>
          <p className="mt-2">主催者は「交流戦を開く」で方式と人数、開始期限、問題集を決めて招待します。選手はチームを選んで申し込み、全員がそろったら主催者と選手がそれぞれ名簿を確認します。所属を直すときは一度待機をやめて申し込み直してください。</p>
          <p className="mt-2">リレーでは申込時に打順も選びます。自分のカウントダウンが始まる前に、打つ画面を開いて準備を済ませてください。間に合わないと欠場になります。アンカーが部屋の作成から60分以内に打ち始められるよう、画面に表示される開始期限を確認してください。</p>
          <p className="mt-2">全員の確認と準備が済んだら、主催者が期限までに「交流戦をスタート」（3戦マッチは「第1戦をスタート」）を押します。試合の結果を見られるのは主催者と名簿の選手だけです。通常のルームの番付には載りません。</p>
          <p className="mt-2">3戦マッチでは、休憩中に全員が「次も参加する」を押して準備します。5分たったら、主催者の合図で次の試合が始まります。各戦の開始期限までに全員で始められないと中止になり、総合勝敗と表彰は出ません。</p>
          <p className="mt-2">3戦とも有効な記録がある人から、両チームを通じて個人累計が最高の人にMVPを贈ります。第3戦で逆転勝ちすると、勝ったチームでそれまでの自己最高点を最も伸ばした人に殊勲賞を贈ります。</p>
          <p className="mt-2">リレーでは自分の出番以外に、各チームの累計と点差を見て応援できます。欠場した選手も観戦できます。区間ごとの個人得点表を見られるのは、主催者とその区間の出場者だけです。</p>
          <p className="mt-2">3チーム以上なら、自チームがあと何点ですぐ上のチームに並ぶかも分かります。進行専任の主催者は点差の基準を選べます。点差は同じ秒の記録を比べ、全体順位が出ないときも、比較できる相手の分だけ表示します。集計中は順位も点差も隠します。</p>
          <p className="mt-2">リレーの合計得点が同じなら、2チームでは引き分けです。3チーム以上では同順位とし、首位が並べば同時優勝です。有効な記録のないチームに順位は付かず、全チームに記録がなければ不成立です。</p>
          <p className="mt-2">初戦の開始期限に間に合わなければ不成立となり、部屋は閉じます。試合中に主催者との通信が切れても、結果発表まで進みます。結果発表後に主催者との通信が2分間途絶えると、部屋が閉じて全員の成績が消えます。</p>
          <h3 className="mt-5 font-bold">個人戦の打鍵杯を開く</h3>
          <p className="mt-2">「打鍵杯を開く」で選手の人数と問題集、初戦の開始期限、次の回の回答時間を選びます。主催者と選手全員が名簿を確認すると、くじで初戦の相手が決まります。</p>
          <p className="mt-2">1対1で60秒打ち、得点の高い人が勝ちます。負けても順位決定戦に進めます。4人なら全2回、8人なら全3回、16人なら全4回です。同点なら途中の回はくじで次の組を決めます。最終回は同順位で、決勝なら同時優勝です。</p>
          <p className="mt-2">結果発表のたびに「次も参加する」を押し、期限までに準備を済ませてください。対戦相手がいないときも返答が必要です。1人だけの組は打たずに進みます。辞退や未回答、準備不足、有効な記録が残らなかった場合は順位が付きません。</p>
          <p className="mt-2">対戦表と最終順位は主催者と初戦の選手が、個人得点表は主催者とその回に打つ選手だけが見られます。ルームの作成から60分以内に最終回を始めてください。閉室すると、対戦表と成績は消えます。</p>

          <h3 className="mt-5 font-bold">通常のルームで募集する</h3>
          <ol className="mt-4 list-decimal space-y-3 pl-6 marker:font-bold marker:text-pine">
            <li>管理画面の「全体練習」で問題集を選び、「募集を始める」を押します。招待URLをコピーして参加者に送ってください。合言葉は別に伝えます。</li>
            <li>打つ人は「参加して待機」を押します。管理者も一緒に打てます。開始前に別のタブへ移った人は「待機に戻る」を押してください。</li>
            <li>準備OKが2人以上そろうと、管理者が「準備OKの人でスタート」を押せます。合図から4秒後に始まります。準備中だった人は次の回から参加できます。</li>
            <li>番付を見ながら、続けて打つ人だけが「次も参加する」を押します。問題集を替えるには、管理者が募集を閉じてから選び直します。</li>
          </ol>
          <p className="mt-4">募集は10分間です。開始前に管理者が2分以上不在になると募集を閉じます。開始後は管理者が退出しても発表まで進みます。通信が切れてもページを閉じず、そのまま打ち続けてください。再読み込みすると打ち直せません。</p>
          <p className="mt-3">待機中に通信が切れたら、再接続後に「準備OK」を確認してください。終了時に記録が届いたか分からないときも、元のタブで手元の得点と正打数を確認できます。管理者がログアウトすると、同じログインで開いた進行画面の配信も止まります。</p>
          <p className="mt-3">後から見返すには、募集前に「全体練習の成績を保存する」を選びます。再戦も含めて、ルームを削除するまで「全体練習の履歴」に残ります。次に新しく募集するときはオフに戻ります。一時ルームの成績は引き継げません。</p>
          <UsageNotice page="room" />
          <p className="mt-3">履歴を含め、番付を見られるのはその回の参加者と管理者だけです。保存しなかった回は、発表から10分後、次の開始、募集の終了のうち最も早い時点で再表示できなくなります。週間・歴代の番付、番付API、チャット通知には使いません。</p>
        </section>
        <section id="tournaments" tabIndex={-1} className={section}>
          <h2 className={heading}>大会の運営と参加</h2>
          <p>大会を開くには、ログインして<Link className={link} to="/dashboard?tab=organizer">管理画面の「大会の運営」</Link>から利用目的を送ってください。ルームを持っていなくても申請できます。選手として参加するだけなら申請は不要です。</p>
          <p className="mt-2">打鍵部が承認すると、同じ画面から<Link className={link} to="/dashboard/tournaments">大会一覧</Link>を開けます。複数の試合を準備し、あとから試合ごとに結果を見返せます。試合ごとに「チーム総得点」「1対1の勝ち数」「打鍵リレー」「打鍵杯」「3戦マッチ」を選べます。</p>
          <h3 className="mt-5 font-bold">試合を開く</h3>
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            <li>「大会を作る」で大会名と運営者の表示名を決めます。ゲスト参加可が初期設定です。選手全員にログインを求めることもできます。予定日時に自動では開室しません。</li>
            <li>「試合を追加」で試合方式、人数、問題集、開始期限と合言葉の要否を決めます。開室できるのは一度に1試合です。最初の開室で大会の設定と期限が確定します。</li>
            <li>「開室する」で専用ルームを開きます。招待リンクを選手に送り、合言葉を設定した場合は別に伝えてください。自分も出場する場合は、進行画面で「自分も打つ」を押します。</li>
            <li>参加資格や所属は運営者が確認します。名簿を確認し、全員の準備が済んだら「試合を始める」を押します。運営者が出場する場合は、選手席でも名簿の確認が必要です。「1対1の勝ち数」では全員の確認後に対戦表が出ます。</li>
          </ol>
          <h3 className="mt-5 font-bold">選手として参加する</h3>
          <p className="mt-2">招待リンクから「大会記録あり」の案内を読み、記録の扱いに同意してから申し込みます。ログインが必要なら別のタブで済ませ、元のタブで「ログインを確認する」を押してください。</p>
          <p className="mt-2">申込後30秒以内に接続できないと、席が空きます。募集中に接続が切れたら、10秒たつ前に元のタブで再接続してください。ログインが必要なときは同じアカウントを使います。席が空いたら、もう一度申し込んでください。</p>
          <p className="mt-2">名簿を確認したら、元のタブで合図を待ちます。打鍵中に通信が切れても、そのまま打ち続けてください。ログインし直すときも時計は進みます。カウントダウンから提出までは、再読み込みして席に戻れても打ち直せません。進行を別画面に引き継いでも、選手の入力は元の画面に残ります。</p>
          <p className="mt-2">リレーではチームと打順を選びます。交代は3秒です。出番の前に再読み込みしたら、前の人が打ち終わるまでに準備し直してください。出場中は速報が隠れ、個人得点表は自分の区間だけ見られます。</p>
          <p className="mt-2">打鍵杯は4・8・16人の個人戦です。初戦の抽選後、勝っても負けても順位を決める試合に進めます。次の回は相手が空席でも「次も参加する」で準備してください。返答期限は発表から30〜300秒で、運営者が次の回を始めます。</p>
          <p className="mt-2">3戦マッチでは全員が5分の休憩ごとに「次も参加する」を押します。運営者は休憩中も画面を開いたままにしてください。第3戦まで行い、累計で勝敗を決め、MVPと殊勲賞を発表します。</p>
          <h3 className="mt-5 font-bold">結果を確認して閉じる</h3>
          <p className="mt-2">成績の保存が済むと試合の結果が発表されます。進行専任の運営者は全員の個人得点を、選手は自分が出場した回・区間の得点表を見られます。出場を兼ねる運営者は、閉室までは選手席で個人番付を確認してください。「未保存」の場合は、進行画面で「再試行」か、成績を残さずに「中止して閉室」を選べます。</p>
          <p className="mt-2">閉室すると、結果を見られるのは運営者だけです。再試合には元の設定だけを使います。次の試合は新しい招待リンクを送ってください。大会を終了すると、未開室の試合は「未開催」になります。</p>
          <p className="mt-2">下書きの期限は作成から90日後です。最初の開室から24時間は開催でき、開催終了の62分前まで次の開室ができます。大会記録は最初の開室から31日後に閲覧を終え、24時間以内に消去します。削除については、招待を受けた方法で大会の運営者までご相談ください。</p>
        </section>
        <section id="large-groups" tabIndex={-1} className={section}>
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
        <section id="notifications" tabIndex={-1} className={section}>
          <h2 className={heading}>通知設定</h2>
          <p>Slack、Discord、<Link className={link} to="/guide/teams">Teams</Link>、<Link className={link} to="/guide/google-chat">Google Chat</Link> から通知先を1か所選びます。新しい通知先を連携すると、以前の通知先には届かなくなります。</p>
          <p className="mt-3">「テスト送信」で送り先を確認し、「通知するイベント」で知らせたい項目を選んで「通知設定を保存」を押します。</p>
          <p className="mt-3">例えば、週に一度だけ結果を共有したいときは「週次まとめ」だけをオンにします。毎週金曜の正午（日本時間）に今週の上位3人などが届きます。</p>
        </section>
        <section id="packs" tabIndex={-1} className={section}>
          <h2 className={heading}>問題集</h2>
          <p>チームの用語で練習するには「カスタム問題集を作る」を押し、タイトルと{ROOM_PACK_LIMITS.min}〜{ROOM_PACK_LIMITS.max}問のお題を入力します。「CSV / AI出力から一括取込」でまとめて登録することもできます。</p>
          <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 bg-paper-white px-4 py-3 text-sm">
            <dt className="font-bold">表示</dt><dd>勾配降下法</dd>
            <dt className="font-bold">読み</dt><dd>こうばいこうかほう</dd>
            <dt className="font-bold">メモ・解説</dt><dd>関数の値が小さくなる方向へ少しずつ進む方法。</dd>
          </dl>
          <p>読みはひらがなと英数字で入力します。メモはプレイ後の記録票に表示されます。下書きにしたいときは「プレイ画面に表示する」をオフにして「問題集を保存」を押します。</p>
        </section>
        <section id="settings" tabIndex={-1} className={section}>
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
