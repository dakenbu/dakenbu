import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { exchangeTeamNames, exchangeTeams } from "../../shared/exchange";
import { TEMP_LIFETIME } from "../../shared/room-live";
import { INVALID_PHRASE, roomPhrase, validLiveName, validPhrase } from "../../shared/temporary-entry";
import { FixedRelayRules } from "../live/ExchangeSetup";
import { enabledForTournament, TOURNAMENT_NOTICE_VERSION, type TournamentSession } from "../../shared/tournament";
import type { Reception as Proof, RoomInfo } from "../../shared/tournament/live";
import type { Reception } from "./admission";
import { description } from "./forms";
import { Alert, buttons, field, formatJst, Key, panel } from "./parts";
import { sameRoom, SeatAccess } from "./seat-access";
import { type Disconnect, disconnectReason, live, refusal } from "./transport";
import { useOperation } from "./use-operation";
import { anonymous, type Identity, reportSessionChange } from "./use-session";

type Props = {
  proof: Proof;
  identity?: Identity;
  reception?: Reception;
  organizer?: ReturnType<typeof useOperation> & { recover?: (access: SeatAccess) => void };
  onSeated: (access: SeatAccess) => void;
  onCancel?: () => void;
  onDirectorEnd?: (cause: Disconnect) => void;
};

export function Application({identity, proof, reception, organizer: shared, onSeated, onCancel, onDirectorEnd}: Props) {
  const organizer = !!shared;
  const owner = identity?.session;
  const verifyOwner = identity?.verify;
  const invalidateLogin = identity?.invalidateLogin;
  const isCurrent = identity?.isCurrent;
  const receptionSignal = useRef<AbortSignal | undefined>(undefined);
  // Owner refreshes must not reissue the notice or reset the form.
  const directorEnd = useRef(onDirectorEnd);
  directorEnd.current = onDirectorEnd;
  const [details, setDetails] = useState<{info:RoomInfo; login:TournamentSession}>();
  const [consent, setConsent] = useState(false);
  const [stopped, setStopped] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [warning, setWarning] = useState(false);
  const local = useOperation();
  const request = shared ?? local;
  const mounted = useRef(false);
  const applying = useRef(false);
  const {tournamentId, matchId, generation, receipt, screenProof} = proof;

  useLayoutEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const signal = controller.signal;
    const stale = () => setStopped(organizer ? "受付をやり直してください。" : "元の招待リンクをもう一度開いてください。");
    receptionSignal.current = signal;
    const current = () => !signal.aborted && owner && isCurrent?.(owner);
    const load = async () => {
      // A receipt belongs to the login that acquired control. Never bind
      // an already authorized notice to the next login observed in this tab.
      if (organizer && (!owner || !await verifyOwner?.(owner, signal) || !current())) return;
      const result = await live({ action: "info", tournamentId, matchId, generation, receipt, screenProof }, signal);
      if (signal.aborted) return;
      if (organizer && owner && result.status === "denied" &&
          (result.reason === "login-required" || result.reason === "wrong-user")) {
        return invalidateLogin?.(owner);
      }
      if (organizer && (!owner || !await verifyOwner?.(owner, signal) || !current())) return;
      if (result.status !== "info") {
        const cause = disconnectReason(result);
        if (cause && directorEnd.current) return directorEnd.current(cause);
        return setStopped(refusal(result));
      }
      const {info} = result;
      if (!sameRoom({tournamentId, matchId, generation}, info) || info.noticeVersion !== TOURNAMENT_NOTICE_VERSION ||
        !enabledForTournament(info.match.config)) return stale();
      let auth = owner;
      if (!organizer && info.tournament.loginRequired) {
        auth = await reception?.identify();
        if (signal.aborted) return;
        if (!auth) return stale();
        if (!await reception?.verify(auth, signal)) return;
        if (signal.aborted) return;
        if (!auth.userId) return directorEnd.current ? directorEnd.current("signed-out") : stale();
        reportSessionChange();
      } else if (!organizer && info.tournament.loginRequired === false) {
        reception?.confirmGuest(receipt);
      }
      setDetails({info, login: auth ?? anonymous});
    };
    const failed = () => { if (!signal.aborted) stale(); };
    void load().catch(failed);
    // The owner already checks focus, storage and logout events.
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [tournamentId, matchId, generation, receipt, screenProof, organizer, reception, owner, verifyOwner, invalidateLogin, isCurrent]);

  if (stopped) return <div className={panel}><Alert text={stopped}/>{onCancel && <Key onClick={onCancel}>進行に戻る</Key>}</div>;
  if (!details) return <p role="status">参加条件を確認しています。</p>;

  const {info, login} = details;
  const { tournament, match } = info;
  const required = organizer || tournament.loginRequired;
  const cup = match.config.mode === "cup";
  const race = match.config.mode === "relay" ? match.config : undefined;
  const teams = exchangeTeams(race?.teamCount);
  const busy = verifying || request.busy;
  const apply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!consent || applying.current || request.busy) return;
    if (!organizer && required && !reception?.accepts(login)) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const team = teams.find(t => form.get("team") === t);
    const affiliation = String(form.get("affiliation") ?? "").trim();
    const passcode = roomPhrase(String(form.get("passcode") ?? ""));
    if (!validLiveName(name)) return request.setError("表示名は1〜24文字で入力してください。");
    if (!cup && !team) return request.setError("チームを選んでください。");
    if ([...affiliation].length > 80 || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(affiliation)) {
      return request.setError("所属は80文字以内で入力してください。");
    }
    if (match.passcodeRequired && !validPhrase(passcode)) return request.setError(INVALID_PHRASE);
    const phrase = event.currentTarget.elements.namedItem("passcode") as HTMLInputElement | null;
    if (phrase) phrase.value = "";
    applying.current = true;
    if (organizer) {
      const signal = receptionSignal.current;
      setVerifying(true);
      const verified = signal && await verifyOwner?.(login, signal);
      if (signal?.aborted) return;
      setVerifying(false);
      if (!verified || !isCurrent?.(login)) {
        applying.current = false;
        return;
      }
    }
    const expiresAt = Date.now() + TEMP_LIFETIME;
    const access = SeatAccess.issue(info, required, expiresAt, proof.screenProof, organizer, login.userId ?? undefined);
    setWarning(!access.canReload);
    const command = {
      ...proof, action:"apply" as const, operationId:crypto.randomUUID(), returnProof:access.applicationProof!,
      noticeVersion:info.noticeVersion, accepted:true as const, name, ...(!cup && {team}), ...(race && {leg:Number(form.get("leg"))}),
      ...(affiliation && { affiliation }), ...(match.passcodeRequired && { passcode }),
    };
    if (reception && !organizer && required) reception.pendingApplication = {access, expiresAt};
    void request.run(command, reply => {
      if (!organizer && required && !reception?.accepts(login)) return;
      if (organizer && !access.currentApplication()) return;
      if (organizer && !isCurrent?.(login)) return shared.recover?.(access);
      if (reply.status !== "seated" || !access.seated(reply, login)) {
        access.forget();
        const message = "申込を確認できません。元の画面から入り直してください。";
        if (mounted.current) setStopped(message);
        else request.setError(message);
        return;
      }
      onSeated(access);
    }, (reply, queried) => {
      const cause = disconnectReason(reply);
      if (organizer && !access.currentApplication()) return true;
      // A refused lookup does not settle the original application.
      if (reception && !organizer) {
        if (queried && reply.status === "denied" &&
            (reply.reason === "owner" || (required && (reply.reason === "login-required" || reply.reason === "wrong-user")))) {
          // A logout may already have retired this request and kept its proof.
          if (required && !reception.accepts(login)) return true;
          if (!required) reception.pendingApplication = {access, expiresAt};
          // A renewed session for the same applicant also yields login-required.
          const differentUser = required && (reply.reason === "wrong-user" || reply.reason === "owner");
          reception.invalidate(differentUser ? "relogin" : "invalid");
          return true;
        }
        reception.pendingApplication = undefined;
      }
      // Losing login or control during a lookup says nothing about the
      // original application. Only an authenticated return may grant a seat.
      if (organizer && queried && (cause === "signed-out" || cause === "wrong-user" || cause === "replaced")) {
        shared.recover?.(access);
      } else access.forget();
      // The combined application outlives the reception after a handoff.
      // Only a denial of this login applies beyond the original director.
      if (shared?.onLoginDenied && reply.status === "denied" &&
          (reply.reason === "login-required" || reply.reason === "wrong-user")) {
        shared.onLoginDenied();
        return true;
      }
      if (!mounted.current) return;
      if (cause && directorEnd.current) {
        directorEnd.current(cause);
        return true;
      }
      if (reply.status === "denied" && reply.reason === "throttled") {
        setStopped("申込の回数が制限されています。少し待ってから" +
          (organizer ? "「自分も打つ」で受付をやり直してください。" : "招待リンクをもう一度開いてください。"));
        return true;
      }
      if (reply.status === "closed" || (reply.status === "denied" &&
        ["wrong-user", "expired", "invalid", "login-required", "replaced", "owner"].includes(reply.reason))) {
        setStopped(refusal(reply) + (organizer ? "" : " 招待リンクをもう一度開いてください。"));
        return true;
      }
    }, () => access.forget(), organizer ? async signal => {
      // The operation (including a status lookup) can outlive the director.
      // Keep its proof for an authenticated return if confirmation fails.
      if (!access.currentApplication()) return false;
      if (await verifyOwner?.(login, signal) && isCurrent?.(login)) return true;
      if (!signal.aborted && access.currentApplication()) shared.recover?.(access);
      return false;
    } : required && reception ? (signal, checking) => reception.verify(login, signal, {checking}) : undefined)
      .finally(() => { if (mounted.current) applying.current = false; });
  };
  return <section className={panel}>
    <div>
      <p className="font-bold text-pine">大会記録あり</p>
      <h2 className="mt-1 text-xl font-bold">{tournament.name}</h2>
      <p className="mt-1 font-bold">{match.name} ／ 運営者　{tournament.organizerName}さん</p>
      <p className="mt-2">{description(match)}。{required ? "ログインが必要です。" : "ゲストとして参加します。"}</p>
      <p>開始期限は{formatJst(info.startBy)}（日本時間）です。申し込んだらこのタブで接続をお待ちください。最初の30秒で接続できないと席が空きます。</p>
    </div>
    <div className="space-y-2 border-y border-rule py-4">
      <h3 className="font-bold">申し込む前にご確認ください</h3>
      <p>表示名{!cup && "とチーム"}は運営者と申込中の選手に見えます。{required && "重複した申込を防ぎ、同じ席に戻れるように、ログインしたアカウントと席を照合します。"}所属の申告は運営者が確認し、閉室時に破棄します。参加資格は運営者にご確認ください。</p>
      {match.config.mode==="series" ? <>
        <p>同じ選手で60秒ずつ3戦します。2回の休憩は各5分です。休憩のたびに全員が参加の返答と準備をする必要があります。</p>
        <p>完了後に表示名、試合内の番号とチーム、各戦の得点、提出状況、累計、勝敗、表彰結果を保存します。途中で中止した場合や、全3戦で両チームに記録がない場合、選手の記録も表彰も残りません。</p>
        <p>各戦の個人得点表は進行専任の運営者とその試合に出場した選手に発表します。全3戦の出場者にMVPと殊勲賞を発表し、受賞者の得点も表示します。兼任者の管理画面では閉室までチームの結果と公開済みの表彰だけが見えます。閉室後の閲覧は運営者に限ります。</p>
      </> : cup ? <>
        <p>1対1で各回60秒打ちます。途中の同点はくじで次の組を決め、最後の回は同順位です。</p>
        <p>途中発表後は締切前に「次も参加する」を押して準備してください。辞退も締切前に限ります。全員の返答と参加者の準備がそろえば早めに始められます。空席は詰めません。</p>
        <p>締切後に準備し直せるのは、締切時に準備と接続がそろっていた人だけです。再読み込みしたら、運営者が開始ボタンを押す前にもう一度準備してください。合図の時点でも準備と接続が必要です。</p>
        <p>完了すると試合内の番号、表示名、各回の得点・提出状況、対戦表と抽選結果、各組の判定、最終順位を保存します。全員に順位が付かずに終わることもあります。途中で中止すると個人成績は残りません。</p>
        <p>対戦表・判定と順位は全員に、個人得点表はその回に打つ選手と進行専任の運営者に発表します。不戦の回の個人得点表は見られません。兼任者が全員の記録を確認できるのは閉室後です。閉室後の閲覧は運営者に限ります。</p>
      </> : race?.wordsPerLeg !== undefined ? <>
        <p><FixedRelayRules wordsPerLeg={race.wordsPerLeg} teamCount={race.teamCount ?? 2}/></p>
        <p>出番の合図まで準備と接続を保ってください。打鍵できるのは合図を受けた画面だけです。通信が切れても、同じ画面で打ち続けられます。再読み込みで入力は失われます。</p>
        <p>試合が成立すると、試合内の番号、表示名、チーム、打順、提出状況、区間タイム、補正時間、公式累計と順位を保存します。中止・不成立では選手の記録は残りません。番付や通知には使いません。</p>
        <p>個人記録は進行専任の運営者が全区間、選手は自分の出場区間だけを見られます。兼任する運営者が全員の記録を確認できるのは閉室後です。閉室後に閲覧できるのは運営者だけです。</p>
      </> : race ? <>
        <p>申込時にチームと打順を選びます。1人60秒ずつ打ち、3秒で交代します。全区間の合計得点を競います。</p>
        <p>第2区以降の選手も含め、全員が名簿を確認して準備を済ませ、接続を保った状態で、進行役が開始ボタンを押します。開始ボタンが押される前に再読み込みや切断があった場合は、もう一度名簿を確認して準備してください。第1区の選手は、開始の合図の時点でも準備と接続が必要です。</p>
        <p>開始ボタンが押された後も、第2区以降の選手は接続を保ってください。通信が切れても、元の入力画面に戻って準備済みなら、そのまま待てます。再読み込みなどで準備が解除されたら、直前の区間が終わる前にもう一度準備してください。直前の区間が終わる時点で準備と接続がそろわないと欠場です。打てるのは出番が決まったときの入力画面だけです。</p>
        <p>打順と表示名を選手と運営者に知らせます。出番以外はチームの速報から個人得点を推測できます。自分のカウントダウンから打ち終わるまでは速報を表示しません。</p>
        <p>完了後は試合内の番号、表示名、チーム、打順、各区間の得点と提出状況、累計、勝敗や順位を保存します。中止・不成立では選手記録は残りません。</p>
        <p>個人得点表を見られるのは進行専任の運営者とその区間の出場者です。運営者も出場する場合、閉室まで管理画面の保存結果はチームの集計と勝敗・順位に限ります。閉室後は運営者だけが閲覧できます。</p>
      </> : <>
      <p>青と白の2チームで同時に60秒間打ちます。{match.config.mode === "wins" ?
        "運営者と選手全員が名簿を確認してから、抽選で対戦相手を決めます。1対1で勝った組の数を競います。" :
        "チームごとに全員の得点を合計して競います。"}</p>
      <p>試合が完了すると、表示名、試合内の番号とチーム、得点、提出状況、{match.config.mode === "wins" ? "対戦表、各組の判定、チームの勝ち数と勝敗" : "チームの合計得点と勝敗"}を保存します。中止・不成立では選手の記録を残しません。</p>
      <p>チームの結果と個人番付を運営者と出場者に発表します。運営者が出場する場合、閉室まで進行画面と大会ページには{match.config.mode === "wins" ? "対戦表と各組の判定、チームの勝ち数と勝敗" : "チームの結果"}だけを表示し、個人番付は選手席に表示します。閉室後に閲覧できるのは運営者だけです。</p>
      </>}
      <p>閲覧は<strong>{formatJst(info.viewUntil)}</strong>まで、消去は{formatJst(info.eraseBy)}までです（日本時間）。運営者の削除や退会で早く終了する場合があります。選手が退会しても表示名と成績は残ります。</p>
      <p>記録は閲覧期限から24時間以内に消去します。障害で消去を確認できない間は、再確認に必要な大会の識別情報が残り、消去期限に間に合わない場合があります。その場合も閲覧期限後は記録を見られません。</p>
      <p>削除のご相談は運営者の{tournament.organizerName}さんへ、招待を受けたときと同じ方法でご連絡ください。削除は大会単位です。</p>
    </div>
    <form onSubmit={apply} autoComplete="off" className="space-y-4">
      <label className="flex min-h-11 items-start gap-2 font-bold">
        <input className="mt-0.5 size-5 shrink-0 accent-pine" type="checkbox" checked={consent} required disabled={busy}
          onChange={e => setConsent(e.target.checked)}/>記録の保存・閲覧に同意します
      </label>
      <fieldset disabled={!consent || busy} className="grid min-w-0 grid-cols-1 gap-4 font-bold sm:grid-cols-2">
        <label>表示名（1〜24文字）<input className={field} name="name" required/></label>
        {!cup && <label>チーム<select className={field} name="team" required defaultValue="">
          <option value="" disabled>選択してください</option>{teams.map(t => <option value={t} key={t}>{exchangeTeamNames[t]}</option>)}
        </select></label>}
        {race && <label>打順<select className={field} name="leg" required defaultValue="">
          <option value="" disabled>選択してください</option>
          {Array.from({length:race.teamSize}, (_,i) => <option key={i} value={i+1}>第{i+1}区</option>)}
        </select></label>}
        <label>所属（任意・80文字以内）<input className={field} name="affiliation"/></label>
        {match.passcodeRequired && <label>合言葉<input className={field} name="passcode" type="text" required autoComplete="off"/></label>}
      </fieldset>
      {warning && <p>この端末では、再読み込みすると席に戻れません。</p>}
      {request.checking && <p role="status">申込を確認中です。このタブを開いたままお待ちください。</p>}
      <Alert text={request.error}/>
      <div className={buttons}>
        <Key primary type="submit" disabled={!consent || busy}>参加を申し込む</Key>
        {onCancel && <Key disabled={busy} onClick={onCancel}>キャンセル</Key>}
      </div>
    </form>
  </section>;
}
