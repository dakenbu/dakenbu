import { useState, type MouseEvent, type ReactNode } from "react";
import { kimariji, ogura, type OguraPoem } from "../../shared/ogura";
import { memoryMode, modes, type Mode } from "./classics";
import { OguraSettings, type OguraAudio } from "./OguraAudio";
import { entry, selectPoems, statuses, todayPoem, type Filters, type Progress } from "./ogura-progress";

interface Props {
  progress: Progress;
  disabled: boolean;
  playing: boolean;
  initialMode?: Mode;
  refresh: () => void;
  begin: (item: OguraPoem, mode: Exclude<Mode, "hundred">, filters?: Filters) => void;
  beginHundred: (restart?: Progress) => void;
  audio?: OguraAudio;
  children: ReactNode;
}

export const kimariNote = "全100首の入力用の読みから求めた決まり字です。競技用ではありません。";

// Refreshing a stale menu can put a different start button under the pointer.
function startOnce(begin: () => void) {
  return (event: MouseEvent) => { if (event.detail <= 1) begin(); };
}

export function HundredStart({ progress, disabled, beginHundred }: Pick<Props, "progress" | "disabled" | "beginHundred">) {
  const finished = progress.completed === ogura.length;
  return <div className="flex flex-wrap items-center gap-3">
    <p>{finished ? "百首通しを完走しました" : `${progress.completed} / 100首 完了`}</p>
    {/* A held click or Space on "resume" must never activate "restart". */}
    <button key={finished ? "restart-" + (progress.lap ?? 1) : "resume"} type="button" className="btn-keycap min-h-11 px-3 py-2"
      disabled={disabled} onClick={startOnce(() => beginHundred(finished ? progress : undefined))}>
      {finished ? "新しい回を始める" : `第${progress.completed + 1}番から始める`}
    </button>
    {finished && <p className="w-full text-sm">再開できるのは新しい回だけです。歌ごとの記録と「苦手な歌」は残ります。</p>}
  </div>;
}

export function OguraMenu({ progress, disabled, playing, initialMode = "full", refresh, begin, beginHundred, audio, children }: Props) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [filters, setFilters] = useState<Filters>({});
  const [page, setPage] = useState(0);
  if (playing) return null;

  function change(next: Filters) {
    refresh();
    setFilters(next);
    setPage(0);
  }
  const memory = memoryMode(mode);
  const solo = ogura.filter(item => entry(progress, item, mode)?.status === "solo").length;
  const matches = selectPoems(progress, mode, filters);
  const pages = Math.ceil(matches.length / 10);
  const current = Math.max(0, Math.min(page, pages - 1));

  return <div className="ogura-menu">
    <div role="group" aria-label="練習の種類" className="flex flex-wrap gap-2">
      {(Object.keys(modes) as Mode[]).map(value =>
        <button type="button" key={value} aria-pressed={mode === value}
          className={mode === value ? "btn-scissor" : "btn-scissor-light"}
          onClick={() => { setMode(value); change({}); }}><span>{modes[value]}</span></button>)}
    </div>
    <div className="flex max-w-full flex-wrap items-center gap-x-5 gap-y-1">
      <button type="button" className={mode === "hundred" ? "action-link disabled:opacity-50" : "btn-keycap-light min-h-11 px-3 py-2"}
        disabled={disabled} onClick={startOnce(() => begin(todayPoem(), "full"))}><span>今日の一首</span></button>
      {audio && <OguraSettings audio={audio} memory={memory} />}
    </div>
    {mode === "hundred" ? <HundredStart progress={progress} disabled={disabled} beginHundred={beginHundred} /> : <>
      {mode === "kimari" && <p>{kimariNote}</p>}
      {memory && <p>ヒントなしで正解　{solo} / 100首</p>}
      <div className="ogura-filters">
        <label>歌番号<input inputMode="numeric" value={filters.number ?? ""}
          onChange={e => change({ ...filters, number: e.target.value })} /></label>
        {mode !== "author" && mode !== "kimari" &&
          <label>作者名・読み<input value={filters.author ?? ""}
            onChange={e => change({ ...filters, author: e.target.value })} /></label>}
        {mode !== "kimari" && <label>上の句・読み<input value={filters.upper ?? ""}
          onChange={e => change({ ...filters, upper: e.target.value })} /></label>}
        <label>状況<select value={filters.status ?? ""}
          onChange={e => change({ ...filters, status: e.target.value as Filters["status"] })}>
          <option value="">すべて</option>
          {Object.entries(statuses).map(([key, label]) => (memory || key !== "solo") &&
            <option key={key} value={key}>{label}</option>)}
        </select></label>
        {memory && <label className="flex items-center gap-2"><input type="checkbox" checked={!!filters.weak}
          onChange={e => change({ ...filters, weak: e.target.checked })} />苦手な歌</label>}
      </div>
      {!matches.length && <p role="status">条件に合う歌はありません。</p>}
      <ol>{matches.slice(current * 10, current * 10 + 10).map(item => {
        const last = entry(progress, item, mode);
        return <li key={item.id}>
          <button type="button" disabled={disabled} onClick={startOnce(() => begin(item, mode, filters))}>
            <span className="font-bold">第{item.number}番</span>
            <span>{mode === "kimari" ? kimariji(item.number) : <>
              {mode !== "author" && <span className="block text-sm text-pine">{item.author}</span>}
              {item.segments.slice(0, 3).map(part => part.text).join("　")}
            </>}</span>
            <span className="text-sm text-ink-muted">{statuses[last?.status ?? "fresh"]}</span>
          </button>
        </li>;
      })}</ol>
      {pages > 1 && <div className="flex items-center justify-center gap-3">
        <button type="button" disabled={!current} className="btn-scissor-light"
          onClick={() => { refresh(); setPage(current - 1); }}><span>前の10首</span></button>
        {current + 1} / {pages}
        <button type="button" disabled={current + 1 === pages} className="btn-scissor-light"
          onClick={() => { refresh(); setPage(current + 1); }}><span>次の10首</span></button>
      </div>}
    </>}
    {children}
  </div>;
}
