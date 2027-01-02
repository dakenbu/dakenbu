import { type FormEvent, useLayoutEffect, useState } from "react";
import { fixedFormat, modes, startLimit } from "../live/exchange";
import { RelayFormat } from "../live/ExchangeSetup";
import { FIXED_RELAY_DEFAULTS } from "../../shared/fixed-relay";
import { CUP_SIZES, type CupSize } from "../../shared/cup";
import { TEMP_PACKS } from "../../shared/room-live";
import { roomPhrase, validPhrase, INVALID_PHRASE } from "../../shared/temporary-entry";
import { enabledForTournament, DRAFT_LIFETIME, type MatchInput, type TournamentDetail, type TournamentInput, type TournamentMatch } from "../../shared/tournament";
import { Alert, buttons, Deadlines, field, formatJst, Key, packTitle, panel } from "./parts";

type FormProps<T> = { onSave: (value: T) => void; onCancel: () => void; busy: boolean };

function scheduleInput(time: number | null) {
  return time === null ? "" : new Date(time + 9 * 3600000).toISOString().slice(0, 16);
}
export function scheduledAt(input: string) {
  return input ? Date.parse(input + ":00+09:00") : null;
}

export function TournamentForm({ original, now, busy, onSave, onCancel }: FormProps<TournamentInput> & {
  original?: TournamentDetail; now: number;
}) {
  const [schedule, setSchedule] = useState(scheduleInput(original?.scheduledAt ?? null));
  const [error, setError] = useState("");
  const time = scheduledAt(schedule);
  const expiresAt = original?.expiresAt ?? now + DRAFT_LIFETIME;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name")).trim();
    const organizerName = String(fields.get("organizerName")).trim();
    if (!name || !organizerName) return setError("大会名と運営者の表示名を入力してください。");
    if (time !== null && (!Number.isFinite(time) || time < 0)) return setError("予定日時を確認してください。");
    setError("");
    onSave({ name, organizerName, loginRequired: fields.get("participation") === "login", scheduledAt: time });
  };
  return <form onSubmit={submit} className={panel} autoComplete="off">
    <h2 className="text-lg font-bold">{original ? "大会の設定を編集" : "大会を作る"}</h2>
    <div className="grid grid-cols-1 gap-4 font-bold sm:grid-cols-2">
      <label>大会名<input name="name" required maxLength={80} className={field} defaultValue={original?.name} placeholder="春の研究室対抗戦"/></label>
      <label>運営者の表示名<input name="organizerName" required maxLength={40} className={field} defaultValue={original?.organizerName} placeholder="選手に知らせる名前"/></label>
      <label>予定日時（任意・日本時間）<input type="datetime-local" value={schedule} className={field} onChange={e => setSchedule(e.target.value)}/></label>
      <label>参加条件<select name="participation" className={field} defaultValue={original?.loginRequired ? "login" : "guest"}>
        <option value="guest">ゲスト参加可</option><option value="login">ログイン必須</option>
      </select></label>
    </div>
    <p>予定日時になっても自動では開室しません。最初の開室まで、この設定を変更できます。</p>
    <p>下書きの期限は作成から90日後です。初めて開室すると、そこから24時間は開催でき、31日後まで結果を閲覧できます。</p>
    {time !== null && time >= expiresAt && <p role="alert" className="font-bold text-shu">予定日時より先に下書きの期限を迎えます。{formatJst(expiresAt)}（日本時間）より前に開室してください。</p>}
    <Alert text={error}/>
    <div className={buttons}>
      <Key type="submit" primary disabled={busy}>{original ? "設定を保存" : "下書きを作成"}</Key>
      <Key onClick={onCancel} disabled={busy}>キャンセル</Key>
    </div>
  </form>;
}

export function matchFields(original?: MatchInput) {
  const config = original?.config;
  return {
    name:original?.name ?? "", packId:original?.packId ?? TEMP_PACKS[0].id, passcodeRequired:original?.passcodeRequired ?? false,
    mode:config?.mode ?? "total", cupSize:config?.mode === "cup" ? config.size : 4 as CupSize,
    reply:String(config?.mode === "cup" ? config.replySeconds : 60),
    teamCount:config?.mode === "relay" ? config.teamCount ?? 2 : 2,
    // Derive untouched defaults from the selected format. Toggling the
    // format never overwrites an explicit choice or the original match.
    size: config && config.mode !== "cup" ? config.teamSize : undefined,
    minutes: config ? String(config.signupMinutes) : undefined,
    fixed: config?.mode === "relay" && config.wordsPerLeg !== undefined,
    wordsPerLeg: config?.mode === "relay" && config.wordsPerLeg !== undefined
      ? config.wordsPerLeg : FIXED_RELAY_DEFAULTS.wordsPerLeg,
  };
}

export function MatchForm({ draft, adding, busy, onSave, onCancel }: FormProps<MatchInput> & {
  draft: React.RefObject<ReturnType<typeof matchFields>>; adding?: boolean;
}) {
  const [fields, setFields] = useState(() => draft.current);
  const change = (patch: Partial<typeof fields>) => setFields(values => ({...values, ...patch}));
  useLayoutEffect(() => { draft.current = fields; }, [draft, fields]);
  const {name, mode, cupSize, reply, teamCount, wordsPerLeg, packId, passcodeRequired} = fields;
  const fixed = mode === "relay" && fields.fixed;
  const size = fields.size ?? (fixed ? FIXED_RELAY_DEFAULTS.teamSize : 2);
  const minutes = fields.minutes ?? String(fixed ? FIXED_RELAY_DEFAULTS.signupMinutes : 10);
  const count = mode === "relay" ? teamCount : 2;
  const max = Math.floor(20 / count);
  const teamSize = Math.min(size, max);
  const [error, setError] = useState("");
  const signupMinutes = Number(minutes);
  const config = mode === "cup" ? {mode, size: cupSize, signupMinutes, replySeconds: Number(reply)}
    : {mode, teamSize, signupMinutes, ...(mode === "relay" && {teamCount: count}), ...(fixed && {wordsPerLeg})};
  const valid = enabledForTournament(config);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || !Number.isInteger(signupMinutes) || signupMinutes < 1 || signupMinutes > 60)
      return setError("試合名と開始期限を確認してください。");
    const replySeconds = Number(reply);
    if (mode === "cup" && (!Number.isInteger(replySeconds) || replySeconds < 30 || replySeconds > 300)) {
      return setError("次の回への回答時間は30〜300秒で指定してください。");
    }
    if (!valid) return setError("人数と試合の設定を確認してください。");
    setError("");
    onSave({ name:name.trim(), passcodeRequired, packId, config });
  };
  return <form onSubmit={submit} className={panel} autoComplete="off">
    <h3 className="text-lg font-bold">{adding ? "試合を追加" : "試合を編集"}</h3>
    <label className="block font-bold">試合方式
      <select name="mode" className={field} value={mode} onChange={e => change({mode:e.target.value as typeof mode})}>
        <option value="total">チーム総得点</option>
        <option value="wins">1対1の勝ち数</option>
        <option value="relay">打鍵リレー</option>
        <option value="cup">打鍵杯（個人戦）</option>
        <option value="series">3戦マッチ</option>
      </select>
    </label>
    {mode === "relay" && <RelayFormat fixed={fixed} onChange={fixed => change({ fixed })}/>}
    {fixed && config.mode === "relay" ? <div className="border-l-4 border-pine bg-pine-tint p-3" aria-live="polite">
      <p className="font-bold text-pine">{fixedFormat(config)}</p>
      <p>各チームの打者が全題を終え、次の打者の出場を確認したら3秒後に交代します。交代時間を含む合計タイムで競います。合計20人までです。</p>
    </div> : mode === "series" ? <p>青と白の同じ選手で60秒ずつ3戦し、累計得点を競います。途中の休憩は各5分です。初戦の開始から最短で約13分半です。</p> :
    mode === "cup" ? <p>1対1で60秒打ち、負けても順位決定戦に進めます。全{Math.log2(cupSize)}回です。次の回ごとに出欠を確認し、運営者が開始します。</p> :
    mode === "relay" ? <p>各チームから1人ずつ60秒打ち、3秒で交代します。合計20人までです。申込時に打順を選びます。</p> :
    <p>青と白の2チームで同時に60秒間打ちます。{mode === "wins" ?
      "名簿の確認後にくじで対戦相手が決まり、勝った組の数を競います。" : "全員の得点をチームごとに合計して競います。"}</p>}
    <div className="grid grid-cols-1 gap-4 font-bold sm:grid-cols-2">
      <label>試合名<input name="name" required maxLength={80} className={field} value={name} onInput={e => change({name:e.currentTarget.value})} placeholder="第1試合"/></label>
      {mode === "relay" && <label>チーム数<select name="teamCount" className={field} value={count}
        onChange={e => change({teamCount:Number(e.target.value)})}>
        {Array.from({length:9}, (_,i) => <option key={i} value={i + 2}>{i + 2}チーム</option>)}
      </select></label>}
      {mode === "cup" ? <>
        <label>出場人数<select name="size" className={field} value={cupSize} onChange={e => change({cupSize:Number(e.target.value) as CupSize})}>
          {CUP_SIZES.map(n => <option key={n} value={n}>{n}人</option>)}
        </select></label>
        <label>次の回への回答時間（30〜300秒）<input name="replySeconds" type="number" min={30} max={300}
          required className={field} value={reply} onChange={e => change({reply:e.target.value})}/></label>
      </> : <label>1チームの人数<select name="teamSize" className={field} value={teamSize} onChange={e => change({size:Number(e.target.value)})}>
        {Array.from({length:max-1}, (_,i) => <option key={i} value={i + 2}>{i + 2}人</option>)}
      </select></label>}
      {fixed && <label>1人の題数<select name="wordsPerLeg" className={field} value={wordsPerLeg}
        onChange={e => change({wordsPerLeg: Number(e.target.value)})}>
        {Array.from({length: 20}, (_, i) => <option key={i} value={i+1}>{i+1}題</option>)}
      </select></label>}
      <label>問題集<select className={field} name="packId" value={packId} onChange={e => change({packId:e.target.value})}>
        {TEMP_PACKS.map(pack => <option key={pack.id} value={pack.id}>{pack.title}</option>)}
      </select></label>
      <label>開始期限（開室から1〜60分）<input name="signupMinutes" className={field} type="number" min={1} max={60} step={1} required value={minutes} onInput={e => change({minutes:e.currentTarget.value})}/></label>
    </div>
    <label className="flex min-h-11 items-center gap-2 font-bold">
      <input name="passcodeRequired" type="checkbox" className="size-5 accent-pine" checked={passcodeRequired} onChange={e => change({passcodeRequired:e.target.checked})}/>
      招待リンクに加えて合言葉を使う
    </label>
    <p>合言葉は開室時に決めます。{valid && <>{mode==="cup" || mode==="series" ? "初戦を" : ""}開始できるのは開室から{config.mode === "cup" ? signupMinutes+"分" : startLimit(config)}後までです。</>}</p>
    <Alert text={error}/>
    <div className={buttons}>
      <Key type="submit" primary disabled={busy}>{adding ? "試合を保存" : "試合の変更を保存"}</Key>
      <Key onClick={onCancel} disabled={busy}>キャンセル</Key>
    </div>
  </form>;
}

export function description(match: MatchInput) {
  if (match.config.mode === "cup") return "打鍵杯・"+match.config.size+"人 ／ "+packTitle(match.packId)+
    " ／ 開室から"+match.config.signupMinutes+"分以内に初戦開始 ／ 返答は各回"+match.config.replySeconds+"秒 ／ 合言葉"+(match.passcodeRequired?"あり":"なし");
  if (!enabledForTournament(match.config)) return "この方式は準備中です";
  const fixed = fixedFormat(match.config);
  if (fixed) return "固定題数リレー・" + (match.config.teamCount ?? 2) + "チーム・各" + match.config.teamSize +
    "人 ／ " + fixed + "・交代3秒 ／ " + packTitle(match.packId) + " ／ 開室から" + startLimit(match.config) +
    "以内に開始 ／ 合言葉" + (match.passcodeRequired ? "あり" : "なし");
  return modes[match.config.mode] + (match.config.mode==="series" ? "・休憩各5分" : "") + (match.config.mode === "relay" ? "・" + (match.config.teamCount ?? 2) + "チーム" : "") + "・各" + match.config.teamSize + "人 ／ " + packTitle(match.packId) +
    " ／ 開室から" + startLimit(match.config) + "以内に開始 ／ 合言葉" + (match.passcodeRequired ? "あり" : "なし");
}

export function OpenForm({ tournament, match, now, busy, onSave, onCancel }: FormProps<string | undefined> & {
  tournament: TournamentDetail; match: TournamentMatch; now: number;
}) {
  const [error, setError] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("passcode") as HTMLInputElement | null;
    const passcode = input ? roomPhrase(input.value) : undefined;
    if (input && !validPhrase(passcode ?? "")) return setError(INVALID_PHRASE);
    // Keep the fixed opening entry only in this form. Success, cancel
    // and a change of match or owner all discard the field.
    const fixed = match.config.mode === "relay" && match.config.wordsPerLeg !== undefined;
    if (input && !fixed) input.value = "";
    setError("");
    onSave(passcode);
  };
  return <form className={panel} onSubmit={submit} autoComplete="off">
    <h3 className="text-lg font-bold">「{match.name}」の開室確認</h3>
    <p>{description(match)}。この試合を開けるのは一度だけです。</p>
    {tournament.openedAt === null && <>
      <p className="font-bold text-pine">今開く場合の目安（日本時間）</p>
      <Deadlines createdAt={tournament.createdAt} openedAt={now}/>
      <p>接続テストでも、最初の開室から期限を数えます。後から取り消したり、大会名・運営者の表示名・参加条件を変更したりはできません。</p>
    </>}
    <p>開室した画面で進行します。募集中に進行画面との通信が2分間途切れると閉室します。</p>
    {match.passcodeRequired && <label className="block max-w-md font-bold">この試合の合言葉（3〜32文字）
      <input className={field} name="passcode" type="text" required autoComplete="off"/>
    </label>}
    <Alert text={error}/>
    <div className={buttons}>
      <Key type="submit" primary disabled={busy}>確認して開室</Key>
      <Key onClick={onCancel} disabled={busy}>キャンセル</Key>
    </div>
  </form>;
}
