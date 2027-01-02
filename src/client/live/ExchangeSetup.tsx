import { EXCHANGE_TEAMS, exchangeTeams, type ExchangeConfig, type ExchangeLobby, type ExchangeTeam } from "../../shared/exchange";
import {
  FIXED_RELAY_DEFAULTS, FIXED_RELAY_MAX_CORRECTION, FIXED_RELAY_MIN_SAMPLES, FIXED_RELAY_SAMPLE_WINDOW,
} from "../../shared/fixed-relay";
import { LIVE_CAPACITY } from "../../shared/room-live";
import { entryField } from "./EntrySteps";
import { fixedFormat, maxTeamSize, modes, relayDuration, startLimit, teamNames } from "./exchange";
import { TeamLabel } from "./TeamLabel";

const explanations = {
  total: "各チームで全員の得点を合計します。総得点が同じなら引き分けです。",
  series: "同じメンバーで60秒ずつ3戦し、チーム総得点の累計で競います。2連勝しても第3戦まで行い、累計が同点なら引き分けです。",
  wins: "くじで相手を決め、各組で得点が高い方に1勝。同点の組には勝ちを付けません。チームの勝ち数が同じなら引き分けです。",
  relay: "両チームから1人ずつ60秒打ち、3秒で次の打者に交代します。全区間の合計得点で競い、同点なら引き分けです。",
};
const fieldRelay = "各チームから1人ずつ60秒打ち、3秒で次の打者に交代します。全区間の合計得点で競い、首位が同点なら同時優勝です。";

export function RelayFormat({ fixed, onChange }: { fixed: boolean; onChange: (fixed: boolean) => void }) {
  return <fieldset className="mt-4">
    <legend className="font-bold">リレーの方式</legend>
    <div className="flex flex-wrap gap-x-6">
      <label className="flex min-h-11 cursor-pointer items-center gap-2">
        <input type="radio" name="relayFormat" value="timed" className="size-4 accent-pine" checked={!fixed}
          onChange={() => onChange(false)} />
        60秒制（合計得点）
      </label>
      <label className="flex min-h-11 cursor-pointer items-center gap-2">
        <input type="radio" name="relayFormat" value="fixed" className="size-4 accent-pine" checked={fixed}
          onChange={() => onChange(true)} />
        固定題数（タイム）
      </label>
    </div>
  </fieldset>;
}

export function ExchangeSettings({ config, disabled, change }: {
  config: ExchangeConfig; disabled: boolean; change: (config: ExchangeConfig) => void;
}) {
  const { mode, teamCount = 2, teamSize, signupMinutes } = config;
  const relay = mode === "relay";
  const fixed = relay && config.wordsPerLeg !== undefined;
  const choices = exchangeTeams(teamCount);
  function resize(count: number) {
    change({ mode, signupMinutes, teamSize: Math.min(teamSize, maxTeamSize(count)),
      ...(count > 2 && { teamCount: count }), ...(fixed && { wordsPerLeg: config.wordsPerLeg }) });
  }
  return <fieldset disabled={disabled} className="mt-4 min-w-0 border-b border-rule pb-5 text-sm">
    <legend className="font-bold">勝敗の決め方</legend>
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      {(["total", "series", "wins", "relay"] as const).map(mode =>
        <label key={mode} className={`flex min-h-12 cursor-pointer items-center gap-2.5 rounded border px-3 py-2 font-bold
          ${config.mode === mode ? "border-pine bg-pine-tint text-pine" : "border-rule hover:border-rule-strong"}`}>
          <input type="radio" name="mode" value={mode} checked={config.mode === mode} className="size-4 accent-pine"
            onChange={() => change({ mode, teamSize, signupMinutes })} aria-describedby="exchange-mode" />{modes[mode]}
        </label>)}
    </div>
    {relay && <RelayFormat fixed={fixed} onChange={enable => change(enable
      ? { ...config, wordsPerLeg: FIXED_RELAY_DEFAULTS.wordsPerLeg }
      : { mode, signupMinutes, teamSize, ...(teamCount > 2 && { teamCount }) })}/>}
    <p id="exchange-mode" className="mt-2 leading-6 text-ink-muted" aria-live="polite">{fixed
      ? "全題を打ち終え、次の打者の出場が確認できたら、3秒後に自動で交代します。各区間の補正後のタイムと交代時間の合計で競います。初めてなら1人5題がおすすめです。"
      : teamCount > 2 ? fieldRelay : explanations[mode]}</p>
    <div className={`mt-4 grid grid-cols-2 gap-3 font-bold ${fixed ? "sm:grid-cols-4" : relay ? "sm:grid-cols-3" : ""}`}>
      {relay && <label>チーム数
        <select className={entryField} name="teamCount" value={teamCount} aria-describedby="relay-size"
          onChange={e => resize(Number(e.target.value))}>
          {Array.from({ length: EXCHANGE_TEAMS.length - 1 }, (_, i) => <option key={i} value={i + 2}>{i + 2}チーム</option>)}
        </select>
      </label>}
      <label>各チームの人数
        <select className={entryField} name="teamSize" value={teamSize} aria-describedby={relay ? "relay-size" : undefined}
          onChange={e => change({ ...config, teamSize: Number(e.target.value) })}>
          {Array.from({ length: maxTeamSize(teamCount) - 1 }, (_, i) => <option key={i} value={i + 2}>{i + 2}人</option>)}
        </select>
      </label>
      {fixed && <label>1人の題数
        <select className={entryField} name="wordsPerLeg" value={config.wordsPerLeg}
          onChange={e => change({ ...config, wordsPerLeg: Number(e.target.value) })}>
          {Array.from({ length: 20 }, (_, i) => <option key={i} value={i + 1}>{i + 1}題</option>)}
        </select>
      </label>}
      <label>{mode === "series" ? "第1戦の開始期限" : "開始期限"}
        <span className="flex items-center gap-2 font-medium">
          <input className={entryField} type="number" name="signupMinutes" min={1} max={60} required
            aria-label={mode === "series" ? "第1戦の開始期限" : "開始期限"} aria-describedby="exchange-time" inputMode="numeric" value={config.signupMinutes || ""}
            onChange={e => change({ ...config, signupMinutes: Number(e.target.value) })} />
          <span className="mt-2 shrink-0">分後</span>
        </span>
      </label>
    </div>
    {relay && <p id="relay-size" className="mt-2 text-xs leading-5 text-ink-muted">
      選手は合計{LIVE_CAPACITY}人まで。{teamCount}チームなら各{maxTeamSize(teamCount) === 2 ? "2" : `2〜${maxTeamSize(teamCount)}`}人です。
    </p>}
    <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 font-bold leading-6" aria-live="polite">
      <span className="inline-flex flex-wrap gap-1">{choices.map(team => <TeamLabel key={team} team={team} />)}</span>
      <span>{teamCount > 2 && `${teamCount}チーム各${teamSize}人、`}計{teamSize * teamCount}人</span>
      <span>{fixed ? fixedFormat(config) : relay ? `全${teamSize}区間を${relayDuration(teamSize)}でつなぎます。` :
        mode === "series" ? "休憩は各5分。全3戦で約13分半です。" : "一斉に60秒打ちます。"}</span>
    </p>
    <p id="exchange-time" className="mt-1 text-xs leading-5 text-ink-muted">
      {fixed ? <>開始期限は作成から1〜60分後を指定できます。
        {fixedFormat(config) && <strong>試合時間を確保するため、今回は作成から{startLimit(config)}後までに開始してください。</strong>}
      </> : mode === "series" ? <>第1戦の開始期限は作成から1〜60分後を指定できます。
        <strong>3戦分の時間を確保するため、最長でも作成から{startLimit({ ...config, signupMinutes: 60 })}後までです。</strong>
      </> : "開始期限はルームを作ってから1〜60分です。"}{relay && !fixed && config.signupMinutes > 0 &&
        startLimit(config) !== config.signupMinutes + "分" && <strong>アンカーが作成から60分以内に打ち始められるよう、今回は作成から{startLimit(config)}で締め切ります。</strong>}
      全員の名簿確認と準備が済んだら、主催者が開始します。期限に間に合わないと不成立です。
    </p>
    {mode === "series" && <p className="mt-2 text-sm leading-6">
      3戦すべてに記録がある人から、個人累計が最高の人にMVP、逆転勝ちに貢献した人に殊勲賞を贈ります。
    </p>}
  </fieldset>;
}

export function TeamChoice({ exchange, selected, choose, disabled }: {
  exchange: ExchangeLobby; selected?: ExchangeTeam; choose: (team: ExchangeTeam) => void; disabled: boolean;
}) {
  const teams = exchangeTeams(exchange.teamCount);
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
      teams.some(team => exchange.counts[team] < exchange.teamSize) && <p role="status" className="mt-2 text-shu">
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

export function FixedRelayRules({teamCount, wordsPerLeg}: {teamCount: number; wordsPerLeg: number}) {
  return <>
    打順を選び、全員で名簿を確認します。第1区は合図の4秒後に開始。同じ区間のお題と順番は全チーム共通です。
    <span className="mt-1 block">ミスはその文字から打ち直せます。{wordsPerLeg}題すべて打ち終えると自動で提出し、次の打者の出場を確認してから3秒後に交代します。相手は待ちません。</span>
    <span className="mt-1 block">各区間のタイムと交代ごとに3秒を足し、合計が短いチームの勝ちです。提出の確認待ちは含みません。同着なら{teamCount === 2 ? "引き分け" : "同順位"}。欠場・棄権・時間切れは未完走です。</span>
    <span className="mt-1 block">各区間から開始通知の遅れを差し引きます。上限は出場が決まるまでに測った往復通信時間の中央値です（直近{FIXED_RELAY_SAMPLE_WINDOW}回まで、最大{FIXED_RELAY_MAX_CORRECTION}ミリ秒）。計測が{FIXED_RELAY_MIN_SAMPLES}回未満の場合や開始通知が届かない場合は補正しません。到着順と順位が変わることがあります。提出は競技締切より前にルームへ届く必要があります。</span>
    <span className="mt-1 block">主催者と選手は名前と打順を共有し、自分の出番以外は観戦できます。進み具合や通過差から個人の速さも分かります。</span>
  </>;
}

export function ExchangePolicy({ mode, teamCount = 2, wordsPerLeg }: Pick<ExchangeConfig, "mode" | "teamCount" | "wordsPerLeg">) {
  if (mode === "relay" && wordsPerLeg) return <>
    <FixedRelayRules teamCount={teamCount} wordsPerLeg={wordsPerLeg}/>
    <span className="mt-1 block">試合成立後、個人記録は進行専任の主催者が全区間、選手が自分の出場区間だけを見られます。番付や通知には使わず、閉室すると消えます。</span>
  </>;
  if (mode === "series") return <>
    {explanations.series}
    <span className="mt-1 block">各戦の発表後は5分休憩です。全員が「次も参加する」を押し、準備を済ませてください。選手交代はできません。期限までに次戦を始められない場合は中止です。</span>
    <span className="mt-1 block">棄権・未提出・正打なしは加点されません。記録があるチームが片方だけなら0点でも勝ち、両方とも全戦記録なしなら不成立です。</span>
    <span className="mt-1 block">3戦とも記録を残した人が表彰の対象です。個人累計が最高の人にMVPを贈ります。第3戦で逆転勝ちした場合は、勝ったチームで前の2戦の自己最高を最も伸ばした人に殊勲賞を贈ります。同点、同じ伸び幅なら共同受賞です。</span>
    <span className="mt-1 block">名簿と準備状況は主催者と待機中の選手で共有します。個人成績と表彰は主催者と出場者だけが見られます。普段の番付や通知には使わず、閉室すると消えます。</span>
  </>;
  if (mode === "relay") return <>
    {teamCount > 2 ? fieldRelay : explanations.relay}
    <span className="mt-1 block">第1区は合図の10秒後に始まります。出番の10秒前から本人の打鍵画面に予告が出ます。</span>
    <span className="mt-1 block">参加時に打順を選び、全員で名簿を確認します。自分のカウントダウンが始まるまでに準備が済んでいなければ欠場です。欠場・棄権・未提出・正打なしは加点されません。</span>
    <span className="mt-1 block">{teamCount > 2
      ? "有効記録があるチームだけに順位を付けます。1チームだけなら0点でも優勝、全チームに記録がなければ不成立です。"
      : "有効記録が片方だけなら0点でも勝ち、双方になければ不成立です。"}</span>
    <span className="mt-1 block">主催者と選手は名前と打順を共有します。自分の出番以外は{teamCount > 2 ? "全チームの累計と順位、自チームからの点差" : "両チームの累計と点差"}を見られます。{teamCount > 2 && "進行専任の主催者は点差の基準を選べます。"}累計の変化から個人の得点も分かります。速報の得点はミスで下がります。</span>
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
