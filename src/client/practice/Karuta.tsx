import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MatchView } from "../../shared/karuta";
import { oguraPath } from "../../shared/page-routes";
import { PracticeMethod, romanReady, type PersonalMethod } from "../components/PracticeMethod";
import { Link } from "../lib/router";
import { connect, type Status } from "./karuta-session";
import { OguraSources } from "./OguraSources";
import "./classics.css";
import "./karuta.css";

function Rules({ choice, begin }: { choice: PersonalMethod; begin: (code?: string) => void }) {
  const [code, setCode] = useState("");
  const disabled = !romanReady(choice);
  const valid = /^[\w-]{22}$/.test(code.trim());
  return <>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <PracticeMethod choice={choice} />
      <p className="text-sm text-ink-muted">英字・ローマ字入力のみ。
        {choice.method === "kana" && "「英字・ローマ字」を選んでください。"}</p>
    </div>
    <div className="space-y-2 text-sm leading-6">
      <p>登録不要。上の句を読み、下の句を先に正しく打った人が札を取ります。</p>
      <p><strong>一時コードは対戦相手一人だけに伝えてください。</strong>
        サーバーが参加を受け付ける時点で試合作成から10分未満なら参加できます。2人が揃うと3秒後に始まります。</p>
      <p>確定した回答は判定のため送信し、入力履歴は保存しません。一人練習の進捗や番付には記録しません。</p>
    </div>
    <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
      <button className="btn-keycap px-4 py-2" disabled={disabled} onClick={() => begin()}>試合を作る</button>
      <form className="min-w-0 flex-[1_1_26rem]" onSubmit={e => { e.preventDefault(); if (!disabled && valid) begin(code.trim()); }}>
        <label>一時コード<input className="min-h-[44px]" autoComplete="off" spellCheck={false} autoCapitalize="off"
          disabled={disabled} value={code} onChange={e => setCode(e.target.value)} /></label>
        <button className="btn-keycap-light px-4 py-2" disabled={disabled || !valid}>参加する</button>
      </form>
    </div>
    <section className="mt-2 space-y-2 border-t border-rule pt-3 text-sm leading-6">
      <h3 className="text-base font-bold text-pine">遊び方</h3>
      <ul className="list-disc space-y-2 pl-5">
        <li>小倉百人一首の第1〜3番をサーバーが並べ替え、順番を伏せて各1回出題します。上の句が1秒ごとに一文字ずつ開きます。</li>
        <li>途中でも下の句をローマ字で確定できます。末尾の「ん」は nn と打ちます。先に正解した人が1枚獲得。サーバーの処理順で決まり、通信の遅れは補正しません。</li>
        <li>誤答は減点・失格なしで何度でも直せます。60秒で時間切れ。5秒後に次の札へ進みます。3枚を終えて獲得枚数が多い人の勝ち、同数は引き分けです。</li>
      </ul>
      <h3 className="pt-1 text-base font-bold text-pine">通信と結果</h3>
      <p>通信が切れても試合は進みます。この画面で自動的に再接続します。画面を閉じたり再読み込みしたりすると戻れません。</p>
      <p>結果を受け取るには、試合終了から1時間が経つ前にサーバーが再取得の要求を処理する必要があります。期限が来たらサーバーから削除します。</p>
    </section>
  </>;
}

function Result({ result, vertical }: { result: MatchView["results"][number]; vertical: boolean }) {
  const { card, winner } = result;
  return <section className="karuta-result">
    <h3 className="font-bold">第{card.number}番　{card.author}　{winner ? `第${winner}席が獲得` : "獲得者なし"}</h3>
    <p className="text-sm text-ink-muted">教材第{card.revision}版</p>
    <div className="classic-paper" data-vertical={vertical}>
      <div className="classic-lines">{card.segments.map((s, i) =>
        <p key={i}><span>{s.text}</span><span className="classic-reading">{s.reading}</span></p>)}</div>
    </div>
  </section>;
}

export default function Karuta({ choice }: { choice: PersonalMethod }) {
  const session = useRef<ReturnType<typeof connect> | undefined>(undefined);
  const [status, setStatus] = useState<Status>();
  const scores = useRef<HTMLParagraphElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const [vertical, setVertical] = useState(false);
  const [input, setInput] = useState("");
  const [wrong, setWrong] = useState(false);
  const { view, busy, message } = status ?? {};
  const finished = view?.phase === "finished";
  const active = !!status && !finished && !status.stopped;
  // Joining from the bottom of the rules can leave the prompt above the
  // viewport. Bring the board into view once per transition, never on polls.
  useLayoutEffect(() => {
    (board.current ?? scores.current)?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [view?.phase, view?.results.length]);
  useEffect(() => () => session.current?.stop(), []);
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    const resume = () => session.current?.reconnect();
    window.addEventListener("beforeunload", warn);
    window.addEventListener("online", resume);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("online", resume);
    };
  }, [active]);

  function begin(code?: string) {
    if (!romanReady(choice) || session.current) return;
    setStatus({ message: "接続中です。" });
    let previousRound = 0;
    session.current = connect(code, next => {
      if (next.view?.phase !== "playing" || previousRound !== next.view.results.length) {
        setInput("");
        setWrong(false);
      } else if (next.view.wrong && !next.busy) setWrong(true);
      previousRound = next.view?.results.length ?? 0;
      setStatus(next);
    });
  }

  function close() {
    if (active && !window.confirm("閉じるとこの試合には戻れません。閉じますか？")) return;
    session.current?.stop();
    session.current = undefined;
    setInput("");
    setWrong(false);
    setStatus(undefined);
  }

  return <article className="classic-sheet karuta">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold text-pine">2人で対戦　3枚勝負</h2>
      <div role="group" aria-label="書字方向" className="flex flex-wrap gap-2">
        {[false, true].map(v => <button key={String(v)} aria-pressed={v === vertical}
          className={v === vertical ? "btn-scissor" : "btn-scissor-light"}
          onClick={() => setVertical(v)}><span>{v ? "縦書き" : "横書き"}</span></button>)}
      </div>
    </header>
    {!status && <Rules choice={choice} begin={begin} />}
    {active && <p className="text-sm text-ink-muted">この画面を離れたり再読み込みしたりすると、試合に戻れません。</p>}
    {message && <p role="status">{message}</p>}
    {message && busy && <button className="btn-keycap-light px-4 py-2"
      onClick={() => session.current?.reconnect()}>今すぐ再接続</button>}
    {view && <>
      <p ref={scores} className="flex scroll-mt-24 flex-wrap gap-x-4">
        <span>あなたは第{view.seat}席</span>
        <span className="font-bold">第1席 {view.scores[0]}枚 ／ 第2席 {view.scores[1]}枚</span>
      </p>
      {view.phase === "waiting" && <p>相手を待っています。残り{view.seconds}秒<br />一時コード　<code>{status?.code}</code></p>}
      {view.phase === "ready" && <p>開始まで{view.seconds}秒</p>}
      {view.phase === "playing" && <div ref={board} className="grid scroll-mt-24 grid-cols-1 gap-3">
        <p>{view.results.length + 1}枚目　残り<span className="font-mono">{view.seconds}</span>秒</p>
        <div className="classic-paper" data-vertical={vertical}>
          <div className="classic-lines karuta-prompt" aria-live="polite">{view.prompt}</div>
        </div>
        <form onSubmit={e => {
          e.preventDefault();
          setWrong(false);
          session.current?.answer(view.results.length + 1, input);
        }}>
          <label>下の句をローマ字で入力<input autoFocus maxLength={128} spellCheck={false} autoComplete="off"
            autoCapitalize="off" readOnly={busy} value={input} onChange={e => { setInput(e.target.value); setWrong(false); }}
            onKeyDown={e => {
              if (e.key === "Enter" && (e.repeat || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) e.preventDefault();
            }} /></label>
          <button className="btn-keycap px-5 py-2" disabled={busy}>確定</button>
        </form>
        <p className="min-h-6 text-shu" role="status">{wrong && "もう一度"}</p>
      </div>}
      {view.phase === "interval" && <p>次の札まで{view.seconds}秒</p>}
      {finished && <h3 className="text-xl font-bold text-pine" role="status">
        {view.scores[0] === view.scores[1] ? "引き分け" : `第${view.scores[0] > view.scores[1] ? 1 : 2}席の勝ち`}
      </h3>}
      {(finished ? view.results : view.phase === "interval" ? view.results.slice(-1) : []).map(result =>
        <Result key={result.card.number} result={result} vertical={vertical} />)}
    </>}
    <div className="flex flex-wrap gap-x-4">
      {status && <button type="button" className="action-link" onClick={close}>
        <span>{status.stopped ? "対戦の入口に戻る" : "対戦を閉じる"}</span>
      </button>}
      {!active && <Link to={oguraPath} className="action-link"><span>百人一首へ戻る</span></Link>}
    </div>
    <OguraSources />
  </article>;
}
