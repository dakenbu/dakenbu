import { useEffect, useRef, useState, type FormEvent } from "react";
import { exchangeTeamNames, exchangeTeams } from "../../shared/exchange";
import { TEMP_LIFETIME } from "../../shared/room-live";
import { INVALID_PHRASE, roomPhrase, validLiveName, validPhrase } from "../../shared/temporary-entry";
import { enabledForTournament, TOURNAMENT_NOTICE_VERSION, type TournamentSession } from "../../shared/tournament";
import type { Reception, RoomInfo } from "../../shared/tournament/live";
import { description } from "./forms";
import { Alert, buttons, field, formatJst, Key, panel } from "./parts";
import { sameRoom, SeatAccess } from "./seat-access";
import { type Disconnect, disconnectReason, live, refusal, sameLogin, tournamentSession } from "./transport";
import { useOperation } from "./use-operation";
import { anonymous, reportSessionChange } from "./use-session";

type Props = {
  proof: Reception;
  organizer?: ReturnType<typeof useOperation>;
  onSeated: (access: SeatAccess) => void;
  onGuest?: (receipt: string) => void;
  onCancel?: () => void;
  onDirectorEnd?: (cause: Disconnect) => void;
};

export function Application({proof, organizer: shared, onSeated, onGuest, onCancel, onDirectorEnd}: Props) {
  const organizer = !!shared;
  // Owner refreshes must not reissue the notice or reset the form.
  const directorEnd = useRef(onDirectorEnd);
  directorEnd.current = onDirectorEnd;
  const [details, setDetails] = useState<{info:RoomInfo; login:TournamentSession}>();
  const [consent, setConsent] = useState(false);
  const [stopped, setStopped] = useState("");
  const [warning, setWarning] = useState(false);
  const local = useOperation();
  const request = shared ?? local;
  const mounted = useRef(false);
  const applying = useRef(false);
  const {tournamentId, matchId, generation, receipt, screenProof} = proof;

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const signal = controller.signal;
    const stale = () => setStopped(organizer ? "受付をやり直してください。" : "元の招待リンクをもう一度開いてください。");
    const verify = async (login: TournamentSession) => {
      const latest = await tournamentSession(signal);
      if (!sameLogin(login, latest)) {
        if (!signal.aborted) {
          if (directorEnd.current) directorEnd.current(latest.userId && latest.userId !== login.userId ? "wrong-user" : "signed-out");
          else stale();
        }
        return false;
      }
      return true;
    };
    let auth: TournamentSession | undefined;
    const load = async () => {
      const result = await live({ action: "info", tournamentId, matchId, generation, receipt, screenProof }, signal);
      if (signal.aborted) return;
      if (result.status !== "info") {
        const cause = disconnectReason(result);
        if (cause && directorEnd.current) return directorEnd.current(cause);
        return setStopped(refusal(result));
      }
      const {info} = result;
      if (!sameRoom({tournamentId, matchId, generation}, info) || info.noticeVersion !== TOURNAMENT_NOTICE_VERSION ||
        !enabledForTournament(info.match.config)) return stale();
      if (organizer || info.tournament.loginRequired) {
        auth = await tournamentSession(signal);
        if (signal.aborted) return;
        if (!auth.userId) return directorEnd.current ? directorEnd.current("signed-out") : stale();
        reportSessionChange();
      } else if (info.tournament.loginRequired === false) {
        onGuest?.(receipt);
      }
      setDetails({info, login: auth ?? anonymous});
    };
    const failed = () => { if (!signal.aborted) stale(); };
    const focus = () => { if (auth) void verify(auth).catch(failed); };
    const logout = () => { if (auth) stale(); };
    const storage = (e: StorageEvent) => { if (e.key === "dakenbu_logout") logout(); };
    void load().catch(failed);
    window.addEventListener("focus", focus);
    window.addEventListener("dakenbu-logout", logout);
    window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      controller.abort();
      window.removeEventListener("focus", focus);
      window.removeEventListener("dakenbu-logout", logout);
      window.removeEventListener("storage", storage);
    };
  }, [tournamentId, matchId, generation, receipt, screenProof, organizer, onGuest]);

  if (stopped) return <div className={panel}><Alert text={stopped}/>{onCancel && <Key onClick={onCancel}>進行に戻る</Key>}</div>;
  if (!details) return <p role="status">参加条件を確認しています。</p>;

  const {info, login} = details;
  const { tournament, match } = info;
  const required = organizer || tournament.loginRequired;
  const cup = match.config.mode === "cup";
  const race = match.config.mode === "relay" ? match.config : undefined;
  const teams = exchangeTeams(race?.teamCount);
  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!consent || applying.current || request.busy) return;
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
    const access = SeatAccess.issue(info, required, Date.now() + TEMP_LIFETIME, proof.screenProof, organizer);
    setWarning(!access.canReload);
    const command = {
      ...proof, action:"apply" as const, operationId:crypto.randomUUID(), returnProof:access.applicationProof!,
      noticeVersion:info.noticeVersion, accepted:true as const, name, ...(!cup && {team}), ...(race && {leg:Number(form.get("leg"))}),
      ...(affiliation && { affiliation }), ...(match.passcodeRequired && { passcode }),
    };
    void request.run(command, reply => {
      if (reply.status !== "seated" || !access.seated(reply, login)) {
        access.forget();
        const message = "申込を確認できません。元の画面から入り直してください。";
        if (mounted.current) setStopped(message);
        else request.setError(message);
        return;
      }
      onSeated(access);
    }, reply => {
      access.forget();
      if (!mounted.current) return;
      const cause = disconnectReason(reply);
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
    }, () => access.forget()).finally(() => { if (mounted.current) applying.current = false; });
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
        <p>1対1で各回60秒打ちます。途中の同点はくじで次の組を決め、最後の回は同順位です。次の回には毎回、発表から回答期限までに参加の返答と準備が必要です。</p>
        <p>完了すると試合内の番号、表示名、各回の得点・提出状況、対戦表と抽選結果、各組の判定、最終順位を保存します。全員に順位が付かずに終わることもあります。途中で中止すると個人成績は残りません。</p>
        <p>対戦表・判定と順位は全員に、個人得点表はその回に打つ選手と進行専任の運営者に発表します。不戦の回の個人得点表は見られません。兼任者が全員の記録を確認できるのは閉室後です。閉室後の閲覧は運営者に限ります。</p>
      </> : race ? <>
        <p>打順と表示名を選手と運営者に知らせます。出番以外はチームの速報から個人得点を推測できます。出場中は速報を表示しません。</p>
        <p>完了後は試合内の番号、表示名、チーム、打順、各区間の得点と提出状況、累計、勝敗や順位を保存します。中止・不成立では選手記録は残りません。</p>
        <p>個人得点表を見られるのは進行専任の運営者とその区間の出場者です。運営者も出場する場合、閉室まで管理画面の保存結果はチームの集計と勝敗・順位に限ります。閉室後は運営者だけが閲覧できます。</p>
      </> : <>
      <p>試合が完了すると、表示名、試合内の番号とチーム、得点、提出状況、{match.config.mode === "wins" ? "対戦表、各組の判定、チームの勝ち数と勝敗" : "チームの合計得点と勝敗"}を保存します。中止・不成立では選手の記録を残しません。</p>
      <p>チームの結果と個人番付を運営者と出場者に発表します。運営者が出場する場合、閉室まで進行画面と大会ページには{match.config.mode === "wins" ? "対戦表と各組の判定、チームの勝ち数と勝敗" : "チームの結果"}だけを表示し、個人番付は選手席に表示します。閉室後に閲覧できるのは運営者だけです。</p>
      </>}
      <p>閲覧は<strong>{formatJst(info.viewUntil)}</strong>まで、消去は{formatJst(info.eraseBy)}までです（日本時間）。運営者の削除や退会で早く終了する場合があります。選手が退会しても表示名と成績は残ります。</p>
      <p>削除のご相談は運営者の{tournament.organizerName}さんへ、招待を受けたときと同じ方法でご連絡ください。削除は大会単位です。</p>
    </div>
    <form onSubmit={apply} autoComplete="off" className="space-y-4">
      <label className="flex min-h-11 items-start gap-2 font-bold">
        <input className="mt-0.5 size-5 shrink-0 accent-pine" type="checkbox" checked={consent} required disabled={request.busy}
          onChange={e => setConsent(e.target.checked)}/>記録の保存・閲覧に同意します
      </label>
      <fieldset disabled={!consent || request.busy} className="grid min-w-0 grid-cols-1 gap-4 font-bold sm:grid-cols-2">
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
        <Key primary type="submit" disabled={!consent || request.busy}>参加を申し込む</Key>
        {onCancel && <Key disabled={request.busy} onClick={onCancel}>キャンセル</Key>}
      </div>
    </form>
  </section>;
}
