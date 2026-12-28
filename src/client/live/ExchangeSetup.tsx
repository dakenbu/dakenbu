import type { ExchangeConfig, ExchangeLobby, ExchangeMode, ExchangeTeam } from "../../shared/exchange";
import { entryField } from "./EntrySteps";
import { modes, relayDuration, startLimit, teamNames, teams } from "./exchange";
import { TeamLabel } from "./TeamLabel";

const explanations = {
  total: "各チームで全員の得点を合計します。総得点が同じなら引き分けです。",
  wins: "くじで相手を決め、各組で得点が高い方に1勝。同点の組には勝ちを付けません。チームの勝ち数が同じなら引き分けです。",
  relay: "両チームから1人ずつ60秒打ち、3秒で次の打者に交代します。全区間の合計得点で競い、同点なら引き分けです。",
};

export function ExchangeSettings({ config, disabled, change }: {
  config: ExchangeConfig; disabled: boolean; change: (config: ExchangeConfig) => void;
}) {
  return <fieldset disabled={disabled} className="mt-4 min-w-0 border-b border-rule pb-5 text-sm">
    <legend className="font-bold">勝敗の決め方</legend>
    <div className="mt-2 grid gap-2 sm:grid-cols-3">
      {(["total", "wins", "relay"] as const).map(mode =>
        <label key={mode} className={`flex min-h-12 cursor-pointer items-center gap-2.5 rounded border px-3 py-2 font-bold
          ${config.mode === mode ? "border-pine bg-pine-tint text-pine" : "border-rule hover:border-rule-strong"}`}>
          <input type="radio" name="mode" value={mode} checked={config.mode === mode} className="size-4 accent-pine"
            onChange={() => change({ ...config, mode })} aria-describedby="exchange-mode" />{modes[mode]}
        </label>)}
    </div>
    <p id="exchange-mode" className="mt-2 leading-6 text-ink-muted" aria-live="polite">{explanations[config.mode]}</p>
    <div className="mt-4 grid grid-cols-2 gap-3 font-bold">
      <label>各チームの人数
        <select className={entryField} name="teamSize" value={config.teamSize}
          onChange={e => change({ ...config, teamSize: Number(e.target.value) })}>
          {Array.from({ length: 9 }, (_, i) => <option key={i} value={i + 2}>{i + 2}人</option>)}
        </select>
      </label>
      <label>開始期限
        <span className="flex items-center gap-2 font-medium">
          <input className={entryField} type="number" name="signupMinutes" min={1} max={60} required
            aria-label="開始期限" aria-describedby="exchange-time" inputMode="numeric" value={config.signupMinutes || ""}
            onChange={e => change({ ...config, signupMinutes: Number(e.target.value) })} />
          <span className="mt-2 shrink-0">分後</span>
        </span>
      </label>
    </div>
    <p className="mt-3 font-bold leading-7">
      <TeamLabel team="blue" />・<TeamLabel team="white" />の計{config.teamSize * 2}人で、
      {config.mode === "relay" ? `全${config.teamSize}区間を${relayDuration(config.teamSize)}でつなぎます。` : "一斉に60秒打ちます。"}
    </p>
    <p id="exchange-time" className="mt-1 text-xs leading-5 text-ink-muted">
      開始期限はルームを作ってから1〜60分です。{config.mode === "relay" && config.signupMinutes > 0 &&
        startLimit(config) !== config.signupMinutes + "分" && <strong>アンカーが作成から60分以内に打ち始められるよう、今回は作成から{startLimit(config)}で締め切ります。</strong>}
      全員の名簿確認と準備が済んだら、主催者が開始します。期限に間に合わないと不成立です。
    </p>
  </fieldset>;
}

export function TeamChoice({ exchange, selected, choose, disabled }: {
  exchange: ExchangeLobby; selected?: ExchangeTeam; choose: (team: ExchangeTeam) => void; disabled: boolean;
}) {
  return <fieldset disabled={disabled} className="mt-4 min-w-0 text-sm">
    <legend className="font-bold">所属チーム</legend>
    <div className="mt-2 grid grid-cols-2 gap-2">
      {teams.map(team => {
        const full = exchange.counts[team] >= exchange.teamSize;
        return <label key={team} data-exchange-team={team}
          className={`exchange-choice flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 rounded border border-rule px-2.5 py-2
            ${full ? "bg-paper-sub text-ink-muted" : "cursor-pointer"}`}>
          <span className="flex items-center gap-2 font-bold">
            <input type="radio" name="team" value={team} className="size-4" checked={selected === team}
              disabled={full} required aria-label={teamNames[team]} aria-describedby={`exchange-team-${team}`}
              onChange={() => choose(team)} />
            <TeamLabel team={team} />
          </span>
          <span className="ml-auto text-xs tabular-nums" id={`exchange-team-${team}`}>{full ? "満員" : `${exchange.counts[team]} / ${exchange.teamSize}人`}</span>
        </label>;
      })}
    </div>
    {selected && exchange.counts[selected] >= exchange.teamSize &&
      exchange.counts.blue + exchange.counts.white < exchange.teamSize * 2 && <p role="status" className="mt-2 text-shu">
      {teamNames[selected]}は満員です。空きが出るまでお待ちください。
    </p>}
  </fieldset>;
}

export function LegChoice({ exchange, team, leg, choose, disabled }: {
  exchange: ExchangeLobby; team?: ExchangeTeam; leg?: number; choose: (leg?: number) => void; disabled: boolean;
}) {
  const occupied = team && exchange.occupied?.[team];
  const taken = leg !== undefined && occupied?.includes(leg);
  return <div className="mt-4 text-sm">
    <label className="block font-bold">打順
      <select name="leg" className={entryField} required value={leg ?? ""} disabled={disabled || !occupied}
        onChange={e => choose(Number(e.target.value) || undefined)}>
        <option value="">{team ? "打つ区間を選択" : "先にチームを選択"}</option>
        {Array.from({ length: exchange.teamSize }, (_, i) => {
          const n = i + 1;
          const full = occupied?.includes(n);
          return <option key={n} value={n} disabled={full}>
            第{n}区{n === exchange.teamSize ? "（アンカー）" : ""}{full ? "・受付済み" : ""}
          </option>;
        })}
      </select>
    </label>
    {taken && <p className="mt-2 text-shu" role="status">この区間は埋まりました。空いている区間を選んでください。</p>}
  </div>;
}

export function ExchangePolicy({ mode }: { mode: ExchangeMode }) {
  if (mode === "relay") return <>
    {explanations.relay}
    <span className="mt-1 block">参加時に打順を選び、全員で名簿を確認します。自分のカウントダウンが始まるまでに準備が済んでいなければ欠場です。欠場・棄権・未提出・正打なしは加点されません。</span>
    <span className="mt-1 block">有効記録が片方だけなら0点でも勝ち、双方になければ不成立です。</span>
    <span className="mt-1 block">主催者と選手は、名前と打順を共有し、自分の出番以外は両チームの累計と点差を観戦できます。累計の変化から個人の得点も分かります。速報の得点はミスで下がります。</span>
    <span className="mt-1 block">区間の個人得点表を見られるのは主催者とその区間の出場者だけです。普段の番付や通知には使わず、閉室するとすべての成績が消えます。</span>
  </>;
  return <>
    {explanations[mode]}棄権・未提出・正打なしは集計から外します。
    {mode === "wins" ? "各組で" : "両チームのうち"}一方だけに記録があれば0点でも勝ち、双方に記録がなければ不成立です。
    <span className="mt-1 block">名前・所属・準備状況は主催者と待機中の選手で共有します。
      {mode === "wins" && "全員が名簿を確認すると、開始前に対戦表も共有します。"}
      結果と個人の成績は主催者と出場者だけが見られ、部屋を閉じると消えます。普段の番付には載りません。</span>
  </>;
}
