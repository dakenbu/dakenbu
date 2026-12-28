import { CUP_SIZES, type CupConfig } from "../../shared/cup";
import { entryField } from "./EntrySteps";

export function cupTitle({ size }: CupConfig) {
  return `打鍵杯・${size}人・全${Math.log2(size)}回`;
}

export function CupSettings({ config, disabled, change }: {
  config: CupConfig; disabled: boolean; change: (config: CupConfig) => void;
}) {
  const { size, signupMinutes, replySeconds } = config;
  const rounds = Math.log2(size);
  return <fieldset disabled={disabled} className="mt-4 min-w-0 border-b border-rule pb-5 text-sm">
    <legend className="font-bold">選手の人数</legend>
    <div className="mt-2 grid grid-cols-3 gap-2">
      {CUP_SIZES.map(n => <label key={n} className={`flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded border px-1 font-bold
        ${size === n ? "border-pine bg-pine-tint text-pine" : "border-rule hover:border-rule-strong"}`}>
        <input type="radio" name="size" value={n} checked={size === n} className="size-4 accent-pine"
          onChange={() => change({ ...config, size: n })} aria-describedby="cup-format" />{n}人
      </label>)}
    </div>
    <p id="cup-format" className="mt-3 font-bold leading-6 text-pine" aria-live="polite">
      1回60秒、全{rounds}回。{size / 2}組が一斉に対戦します。
    </p>
    <p className="mt-1 leading-6 text-ink-muted">
      初戦の相手はくじで決まります。負けても順位決定戦に進めます。最終回は決勝と、3位以下を決める試合を同時に行います。
    </p>
    <div className="mt-4 grid grid-cols-2 gap-3 font-bold">
      <label>初戦の開始期限
        <span className="flex items-center gap-2 font-medium">
          <input type="number" className={entryField} name="signupMinutes" min={1} max={60} required
            inputMode="numeric" value={signupMinutes || ""} aria-label="初戦の開始期限" aria-describedby="cup-start"
            onChange={e => change({ ...config, signupMinutes: Number(e.target.value) })} />
          <span className="mt-2 shrink-0">分後</span>
        </span>
      </label>
      <label>次の回の回答時間
        <span className="flex items-center gap-2 font-medium">
          <input type="number" className={entryField} name="replySeconds" min={30} max={300} required
            inputMode="numeric" value={replySeconds || ""} aria-label="次の回の回答時間" aria-describedby="cup-reply"
            onChange={e => change({ ...config, replySeconds: Number(e.target.value) })} />
          <span className="mt-2 shrink-0">秒</span>
        </span>
      </label>
    </div>
    <p id="cup-start" className="mt-2 text-xs leading-5 text-ink-muted">
      初戦はルーム作成から1〜60分後までに開始します。主催者が進行に専念する場合、選手の人数には含めません。
    </p>
    <p id="cup-reply" className="mt-1 text-xs leading-5 text-ink-muted">
      結果発表のたびに、次の回への参加と準備を30〜300秒待ちます。全員の返答と準備がそろえば、すぐに始められます。
    </p>
  </fieldset>;
}

export function CupPolicy({ config }: { config: CupConfig }) {
  return <>
    1対1で60秒打ち、高得点の人が勝ちます。負けた人も順位決定戦に進みます。同点なら途中の回はくじで次の組を決め、最終回は同順位です。
    <span className="mt-1 block">結果発表から{config.replySeconds}秒以内に次の回への参加と準備を済ませてください。相手がいない場合も返答が必要です。1人だけの組は打たずに進みます。</span>
    <span className="mt-1 block">辞退・未回答・準備不足の人、棄権・未提出・正打なしで記録が残らなかった人は、順位が付かず、以降の対戦には戻れません。</span>
    <span className="mt-1 block">名簿と準備状況は主催者と待機中の選手が確認できます。対戦表と最終順位は主催者と初戦の選手に、各回の個人得点表は主催者とその回の出場者だけに表示します。進行を兼ねていない選手は、不戦の回の得点表を見られません。</span>
    <span className="mt-1 block">普段の番付には載せず、閉室時にすべての成績を消します。</span>
  </>;
}
