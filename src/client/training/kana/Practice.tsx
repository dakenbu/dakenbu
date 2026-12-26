import { useLayoutEffect, useMemo } from "react";
import course from "virtual:kana-training";
import { guideLocked, taughtLabels } from "../../../shared/kana-training";
import { blanks, Diagram, keyHint, spoken } from "./Guide";
import { Settings, StartButton, type RequestStart, type SaveSettings } from "./Controls";
import { type BoardActions, useBoard } from "./useBoard";
import { characterPart, type KanaRun } from "./run";

interface Props extends BoardActions {
  run: KanaRun;
  start: RequestStart;
  save: SaveSettings;
  stopped: boolean;
  reload: boolean;
}

function Prompt({ run }: { run: KanaRun }) {
  const { index, state, plan, settings, wrong } = run;
  const { display, reading, movement } = plan.words[index];
  const next = plan.words[index + 1];
  const { typed, remaining, kanaIndex: i } = state;
  const partial = characterPart(state) === 2;
  return <>
    <div className="kana-prompt">
      <span className="sr-only" id="kana-word" aria-live="polite" aria-atomic="true">
        第{index + 1}問　{spoken(plan.words[index])}
      </span>
      <span className="sr-only" id="kana-cursor" aria-live={settings.guide ? "off" : "polite"} aria-atomic="true">
        {i + 1}文字目「{reading[i] === " " ? "空白" : reading[i]}」{partial && "　1/2打"}
      </span>
      {display !== reading && <p aria-hidden className="kana-display">{blanks(display)}</p>}
      <p aria-hidden className="kana-reading">
        <span className="text-pine">{blanks(reading.slice(0, i))}</span>
        <span className={"drill-cursor" + (wrong ? " wrong" : "")}>{blanks(reading[i])}</span>
        <span className="text-ink-muted">{blanks(reading.slice(i + 1))}</span>
      </p>
      {partial && <span aria-hidden className="kana-part">1/2打</span>}
      {settings.guide && <div className="kana-strokes" role="group" aria-label="打つ順番">
        {[...typed, ...remaining].map(({ label }, at) =>
          <span key={at} className={at === typed.length ? "drill-cursor" : at < typed.length ? "text-pine" : "text-ink-muted"}
            data-pair={movement?.includes(at) || undefined}>{blanks(label)}</span>)}
      </div>}
      {(reading.includes(" ") || next?.reading.includes(" ")) && <p className="text-xs text-ink-muted">␣ は空白です</p>}
    </div>
    <p className="kana-next">{next && <>次　<span className="sr-only">{spoken(next)}</span>
      <span aria-hidden>{blanks(next.display)}</span>
      {next.reading !== next.display && <span aria-hidden>（{blanks(next.reading)}）</span>}</>}</p>
  </>;
}

export function Practice(props: Props) {
  const { run, start, save, stopped, reload } = props;
  const { task, settings, index, correct, wrong, misses } = run;
  const { guide, cheer } = settings;
  const { ref, paused, ime, cue, resume, exit, settingsChanged } = useBoard(run, props);
  const labels = useMemo(() => guide ? taughtLabels(course, task) : new Set<string>(), [guide, task]);
  useLayoutEffect(() => { if (guide) run.guided = true; }, [guide, run]);
  if (run.complete) return null;
  const expected = run.state.remaining[0];
  const title = course[task.stage].label + "　" + task.title;
  const active = paused === null;
  const resumeHint = "練習盤をクリックするか、Tab で戻ると続けられます。";
  const tip = guide && task.stage === 9 && task.kind === "lesson" ? "0と「わ」は同じ位置です。「を」は Shift を添えます。"
    : guide && task.stage === 0 ? "F と J の突起に左右の人差し指を置きます。" : undefined;
  return <section className="drill-sheet drill-practice kana-practice">
    <div className="drill-heading">
      <h2 className="font-bold">{title}</h2>
      <Settings values={settings} locked={guideLocked(task)} stopped={stopped} save={patch => {
        run.settings = { ...run.settings, ...patch };
        settingsChanged(patch.cheer !== undefined);
        save(patch);
      }} />
    </div>
    <div className="mt-2 flex flex-wrap justify-between gap-1 text-sm">
      <span>{index + 1} / {run.plan.words.length} 問</span>
      <span>正打 {correct} / {run.plan.hits}　<span className={misses ? "text-shu" : ""}>ミス {misses}</span></span>
    </div>
    <progress className="my-2 block h-1 w-full" aria-label="正打数" value={correct} max={run.plan.hits} />
    <div ref={ref} className="kana-board text-center" tabIndex={0} role="group" aria-label="かな入力の練習盤"
      aria-describedby={"kana-word kana-cursor kana-state" + (guide ? " kana-hint" : "")} data-active={active}>
      <Prompt run={run} />
      {guide && <>
        <p id="kana-hint" className={"kana-hint " + (wrong ? "text-shu" : "text-pine")} aria-live="polite" aria-atomic="true">
          {wrong && <span className="sr-only">ミス {misses}回。</span>}{keyHint(expected, wrong)}
        </p>
        <Diagram expected={expected} labels={labels} wrong={wrong} paused={!active} correct={correct} />
      </>}
    </div>
    <div className="kana-status" data-pause={"一時停止中　" + resumeHint} data-tip={tip}>
      <div id="kana-state" role="status">
        {paused ? <>
          <strong>一時停止中</strong>　{paused === "inactive"
            ? <button type="button" className="drill-link" onClick={resume}>再開</button>
            : resumeHint}
        </> : ime ? "変換中です。英数の直接入力に切り替えてください。"
          : wrong && !guide ? "ミス " + misses + "回。今の文字から続けてください。" : tip}
      </div>
    </div>
    {cheer && <div className="drill-cheer" aria-live="polite">
      {cue && <span key={cue.number}>{cue.text}</span>}
    </div>}
    <div className="drill-controls mt-3 justify-between border-t border-rule pt-3">
      <button type="button" onClick={exit}>中断して一覧へ</button>
      <span className="text-ink-muted">練習中は Esc でも中断</span>
      <StartButton className="kana-restart" start={start} entry={run.plan.entry} disabled={reload}>やり直す</StartButton>
    </div>
  </section>;
}
