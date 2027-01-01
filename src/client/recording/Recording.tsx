import { memo, useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import { COUNTDOWN_SEC, keepTypingFocus } from "../components/TypingGame";
import { hasOpenDialog, trackKanaComposition } from "../lib/kana-input";
import { useButtonActivation } from "../training/button-activation";
import { recordingMimeType } from "./availability";
import { recordingCorners, recordingMarker, recordingMarkerCells, type RecordingTarget } from "./frame";
import type { RecordingState } from "./session";
import { canStopRecording, confirming, recordingLayout, type BoardRecording, type Recording } from "./useRecording";
import "./recording.css";

const cornerHelp = "四隅を画面内に収め、マウスポインターや重なるウィンドウをどけてください。";
const zoomHelp = "難しければページ倍率を100%にしてください。";

const reasons: Record<Extract<RecordingState, { phase: "stopped" }>["reason"], string> = {
  user: "録画だけを停止しました。",
  settings: "設定を開いたため、共有を解除しました。",
  interrupted: "練習を途中で終了しました。",
  timeout: "練習時間が終わりました。",
  denied: "共有を開始できませんでした。共有範囲の選択画面が開いている場合は、先に閉じてください。",
  monitor: "画面全体の共有を解除しました。打鍵部のタブかウィンドウを選んでください。",
  changed: "共有元が変わったため、共有を解除しました。",
  ended: "共有が終了しました。",
  muted: "共有映像が一時停止したため、共有を解除しました。",
  hidden: "タブが非表示になったため、共有を解除しました。",
  sound: "練習の音を用意できませんでした。音を入れずに録画することもできます。",
  "no-preview": `練習枠の四隅を5秒以内に確認できなかったため、共有を解除しました。${cornerHelp}${zoomHelp}「録画してスタート」から選び直せます。`,
  "not-started": `共有から60秒経過したため、共有を解除しました。「録画してスタート」から選び直せます。見本が出ていなかった場合は、${cornerHelp}`,
  "start-timeout": "開始の受付に10秒以上かかったため、共有を解除しました。",
  lost: `練習枠の四隅を1秒間確認できなかったため、録画を終了しました。次に録画するときは、${cornerHelp}`,
  limit: "録画時間の上限（3分）に達しました。",
  capture: "共有映像を読み取れませんでした。",
  recorder: "録画に失敗したため、動画は残りませんでした。",
  "too-large": "容量の上限を超えたため、動画は残りませんでした。",
  "finalize-timeout": "動画を時間内に確定できませんでした。",
  empty: "動画のデータを取得できませんでした。",
  format: "動画の形式を確認できませんでした。",
};

type ConsentOptions = { soundOn: boolean; overtime: boolean };

function Consent({ actions, soundOn, overtime }: Pick<Recording, "actions"> & ConsentOptions) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const duration = useId();
  const audioNote = useId();
  const soundReason = useId();
  const [sound, setSound] = useState(false);
  const unavailable = !soundOn ? "打鍵音がオフです。音を入れるには、先に打鍵音をオンにしてください。"
    : !recordingMimeType(true) ? "このブラウザでは音を入れられません。" : null;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} className="practice-settings recording-consent" aria-labelledby={title} aria-describedby={duration}
      onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); actions.cancel(); }}>
      <header>
        <h2 id={title}>練習画面を録画しますか？</h2>
        <p id={duration}>{overtime
          ? <>カウントダウンを含めて<strong>最長3分</strong>です。その後も練習は続けられます。</>
          : <><strong>{COUNTDOWN_SEC}秒</strong>のカウントダウンと<strong>{GAME_DURATION_SEC}秒</strong>の練習を録画します。</>}</p>
      </header>
      <div className="settings-body" tabIndex={0} role="region" aria-label="録画前の確認事項">
        <section>
          <h3>画面の共有と音声</h3>
          <ul>
            <li>次の画面で<strong>打鍵部のタブかウィンドウ</strong>を選びます。画面全体は選ばないでください。</li>
            <li>共有した映像はすべてこの端末で処理し、送信しません。</li>
            <li>録画は練習枠の内側だけです。枠に重なる通知や変換候補も映ることがあります。</li>
            <li id={audioNote}>カメラ、マイク、共有元の音は使いません。</li>
          </ul>
        </section>
        <section>
          <h3>録画と練習の停止</h3>
          <ul>
            <li>「録画だけ停止」や設定の表示、共有の終了で録画が止まっても、練習は続けられます。</li>
            <li>{overtime
              ? "計測中に「終了」を押すと結果の画面が出ます。計測前に取り消すと出ません。"
              : "練習を中断すると結果の画面は出ず、動画も残りません。"}</li>
            <li>「この範囲で録画してスタート」から練習終了までに<strong>ブラウザの「戻る」「進む」</strong>を使うと、練習は中止されます。同じコースに戻っても成績と未保存の動画は残りません。</li>
          </ul>
        </section>
        <section>
          <h3>動画の保存</h3>
          <ul>
            <li>結果の画面で<strong>「動画をダウンロード」</strong>を押します。閉じると未保存の動画は消えます。</li>
            <li>録画に失敗したり、96 MiBを超えたりすると、動画は残りません。</li>
          </ul>
        </section>
        <div className="recording-sound">
          <label>
            <input type="checkbox" checked={sound && !unavailable} disabled={!!unavailable}
              aria-describedby={unavailable ? `${audioNote} ${soundReason}` : audioNote}
              onChange={e => setSound(e.target.checked)} />
            練習の音を入れる（打鍵音、ミス音、{overtime ? "開始・延長" : "開始"}の合図）
          </label>
          {unavailable && <p id={soundReason}>{unavailable}</p>}
        </div>
      </div>
      <footer>
        <button type="button" className="btn-keycap-light" onClick={actions.cancel}>キャンセル</button>
        <button type="button" className="btn-keycap" onClick={() => actions.share(sound && !unavailable)}>同意して共有範囲を選ぶ</button>
      </footer>
    </dialog>
  );
}

export function RecordingStart({ recording: { actions, state }, disabled, soundOn, overtime }: ConsentOptions & {
  recording: Recording; disabled: boolean;
}) {
  return <>
    <button type="button" className="btn-keycap-light recording-start" disabled={disabled}
      aria-haspopup="dialog" onClick={actions.open}>録画してスタート</button>
    {state.phase === "consent" && <Consent actions={actions} soundOn={soundOn} overtime={overtime} />}
    {state.phase === "stopped" && !state.confirmed &&
      <p role="status" className="w-full text-sm text-shu">{reasons[state.reason]}</p>}
  </>;
}

// Keep each grid in one SVG. Rounding individual cells to device pixels
// would change the pattern at fractional capture scales.
export const RecordingMarkers = memo(function RecordingMarkers({ target }: { target: RecordingTarget }) {
  const { grid, sizeCss, dark } = recordingMarker;
  return <div className="recording-markers" aria-hidden="true">
    {recordingCorners.map(corner => {
      let path = "";
      recordingMarkerCells(target, corner).forEach((ink, i) => {
        if (ink) path += `M${i % grid} ${Math.floor(i / grid)}h1v1h-1Z`;
      });
      return <svg key={corner} data-corner={corner} viewBox={`0 0 ${grid} ${grid}`} width={sizeCss} height={sizeCss}>
        <path d={path} fill={dark} />
      </svg>;
    })}
  </div>;
});

// 共有元は表示せず、セッションが更新する切り抜き見本だけを置く。
function PreviewCanvas({ image }: { image: HTMLCanvasElement }) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    container.current!.append(image);
    return () => image.remove();
  }, [image]);
  return <div ref={container} />;
}

function Preview({ state, onConfirm }: {
  state: Extract<RecordingState, { phase: "preview" }>;
  onConfirm: (surfaceConfirmed: boolean) => void;
}) {
  const [checked, setChecked] = useState(false);
  const ready = !!state.image && !state.soundPending && (!state.needsSurfaceConfirmation || checked);
  return <>
    <div className="recording-sample" role={state.image ? "img" : undefined}
      aria-label={state.image ? "録画する範囲の見本" : undefined}>
      {state.image ? <PreviewCanvas image={state.image} /> : <p>{cornerHelp}{zoomHelp}</p>}
    </div>
    <p role="status">{!state.image ? "四隅の確認待ち（開始不可）"
      : state.soundPending ? "練習の音を準備中…" : "録画範囲をご確認ください。"}</p>
    {state.needsSurfaceConfirmation && <>
      <p>共有元の種類を確認できません。</p>
      <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />
        打鍵部のタブかウィンドウを選びました</label>
    </>}
    <button type="button" className="btn-keycap" disabled={!ready}
      onClick={() => onConfirm(checked)}>この範囲で録画してスタート</button>
  </>;
}

// Removing a focused recording control leaves focus on the body. Never take
// it back from a link, another control or a dialog.
function canReturnFocus() {
  return document.activeElement === document.body && !hasOpenDialog(document);
}

function resumeTyping(input: HTMLElement | null, stopHadFocus: boolean) {
  if (!input) return;
  if (!document.hidden) return input.focus({ preventScroll: true });
  // Only kana requires focus on the board itself. The tab can become visible
  // before its window accepts focus. Stop waiting on any new focus choice.
  if (!stopHadFocus || !input.hasAttribute("data-kana-board")) return;
  const events = new AbortController();
  const cancel = () => events.abort();
  const resume = (event: Event) => {
    if (document.hidden) return;
    if (!canReturnFocus()) return cancel();
    input.focus({ preventScroll: true });
    if (document.activeElement === input || event.type === "focus") cancel();
  };
  document.addEventListener("focusin", cancel, { signal: events.signal });
  document.addEventListener("visibilitychange", resume, { signal: events.signal });
  window.addEventListener("focus", resume, { signal: events.signal });
  return cancel;
}

export function RecordingLayout({ children, recording, input, active }: {
  children: ReactNode;
  recording: BoardRecording;
  input: RefObject<HTMLElement | null>;
  active: boolean;
}) {
  const { state, actions, onConfirm, confirmed } = recording;
  const framed = recordingLayout(state);
  const selecting = confirming(state);
  const stoppable = canStopRecording(state);
  const leaving = "reason" in state && (state.reason === "settings" || state.reason === "timeout" || state.reason === "interrupted");
  const activation = useButtonActivation();
  const stage = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const stopHadFocus = useRef(false);
  const stopSpaceDown = useRef(false);
  // Bind the shortcut for exactly the lifetime of the stop button, including
  // the wait for the server. Other controls keep their native Enter handling.
  const stopButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    const events = new AbortController();
    const composing = input.current && trackKanaComposition(input.current, events.signal);
    const stopOnEnter = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !event.shiftKey || event.defaultPrevented || event.repeat ||
          event.ctrlKey || event.metaKey || event.altKey || event.getModifierState("AltGraph") ||
          event.isComposing || event.keyCode === 229 || composing?.()) return;
      if (event.target !== document.body && event.target !== input.current && event.target !== button) return;
      if (document.hidden || hasOpenDialog(document)) return;
      event.preventDefault();
      event.stopPropagation();
      actions.stop("user");
      // Kana strokes only reach the board while it has focus.
      if (event.target === document.body && canReturnFocus()) resumeTyping(input.current, false);
    };
    // The kana board reports Numpad keys as unsupported before keydown bubbles
    // to the window. Consume only the accepted shortcut ahead of that check.
    input.current?.addEventListener("keydown", event => {
      if (event.code === "NumpadEnter" && input.current?.hasAttribute("data-kana-board")) stopOnEnter(event);
    }, { capture: true, signal: events.signal });
    window.addEventListener("keydown", stopOnEnter, { signal: events.signal });
    return () => {
      events.abort();
      // Check before removal, while focus on Stop is still distinguishable.
      stopHadFocus.current = document.activeElement === button;
      stopSpaceDown.current = false;
    };
  }, [actions, input]);
  // Finalization can finish in a hidden tab without changing the controls.
  const previous = useRef({ framed, selecting, stoppable });
  const target = "target" in state && (state.phase === "preview" || active) ? state.target : null;

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { framed, selecting, stoppable };
    if (leaving || !canReturnFocus()) return;
    const lostStop = before.stoppable && !stoppable && stopHadFocus.current;
    if (confirmed && ((before.selecting && !selecting) || lostStop)) {
      return resumeTyping(input.current, lostStop);
    }
    if (document.hidden) return;
    if (before.selecting && !selecting && !framed) {
      stage.current?.querySelector<HTMLButtonElement>(".recording-start")?.focus();
    } else if (selecting && framed && !before.framed) {
      cancel.current?.focus({ preventScroll: true });
    }
  }, [confirmed, framed, input, leaving, selecting, stoppable]);

  useLayoutEffect(() => {
    if (!framed) return;
    // The pack selector, navbar and course notice can change height at start.
    // Only position the page. Crop coordinates always come from the shared image.
    const align = () => stage.current?.scrollIntoView?.({ block: "center", behavior: "instant" });
    align();
    window.addEventListener("resize", align);
    return () => window.removeEventListener("resize", align);
  }, [framed, active]);

  return <div ref={stage} className={framed ? "recording-stage" : "contents"} {...activation}>
    <div className={framed ? "recording-frame" : "contents"}>
      {children}
      {target && <RecordingMarkers target={target} />}
    </div>
    {framed && <div role="group" aria-label="録画の操作" className="recording-panel">
      {selecting ? <>
        <p role="status"><strong>{state.phase === "requesting" ? "共有範囲を選んでください" : "共有中・まだ録画していません"}</strong></p>
        <button key="cancel" ref={cancel} type="button" className="btn-scissor-light" onClick={actions.cancel}><span>共有をやめる</span></button>
        {state.phase === "preview" && <Preview state={state} onConfirm={onConfirm} />}
      </> : stoppable ? <>
        <p role="status"><strong>{state.phase === "recording" ? "● 録画中" : "録画準備中"}</strong></p>
        <button key="stop" ref={stopButton} type="button" className="btn-scissor-light" data-keep-typing-focus=""
          aria-label="録画だけ停止" aria-keyshortcuts="Shift+Enter"
          onKeyDown={event => {
            // 受付完了時に一時的にフォーカスが外れると、Space を離しても click が来ないことがある。
            if (event.key !== " " || event.repeat) return;
            const key = event.nativeEvent;
            stopSpaceDown.current = !event.defaultPrevented && !key.isComposing && key.keyCode !== 229 &&
              !key.shiftKey && !key.altKey && !key.ctrlKey && !key.metaKey && !key.getModifierState("AltGraph");
          }}
          onKeyUp={event => {
            if (event.key !== " " || !stopSpaceDown.current) return;
            stopSpaceDown.current = false;
            event.preventDefault();
            actions.stop("user");
          }}
          onMouseDown={keepTypingFocus} onClick={() => actions.stop("user")}>
          <span>録画だけ停止<kbd className="keycap-badge" aria-hidden="true">Shift+Enter</kbd></span>
        </button>
      </> : "reason" in state && <p role="status">
        <strong>録画終了</strong>　{reasons[state.reason]}
        {state.phase === "stopped" && "録画せずに練習を続けます。"}
      </p>}
    </div>}
  </div>;
}

export function RecordingResult({ recording }: { recording?: Recording }) {
  const [request, setRequest] = useState("");
  if (!recording) return null;
  const { state, actions } = recording;
  if (state.phase === "stopped" && state.confirmed) {
    return <p role="status" className="recording-result">動画はありません。{reasons[state.reason]}
      {state.soundInterrupted && "　録画用の練習音も途切れました。"}</p>;
  }
  if (state.phase !== "finishing" && state.phase !== "ready") return null;
  const ready = state.phase === "ready";
  return <section aria-label="練習の動画" className="recording-result">
    <p role="status"><strong>{ready ? "練習の動画" : "動画を確定しています…"}</strong>
      {state.reason !== "timeout" && <>（途中まで）　{reasons[state.reason]}</>}
      {ready && state.soundInterrupted && "　録画用の練習音が途切れました。"}</p>
    <p>結果の画面を閉じるか次の練習に進むと、このページの動画は消えます。ページ内リンクで移動しても、ブラウザの「戻る」「進む」を使っても消えます。</p>
    <div className="recording-actions">
      {ready && <button type="button" className="btn-scissor"
        onClick={() => setRequest(actions.download() ? "保存先を確認してください。" : "ダウンロードを要求できませんでした。もう一度お試しください。")}>
        <span>動画をダウンロード</span>
      </button>}
      <button type="button" className="btn-scissor-light" onClick={actions.discard}><span>動画を破棄</span></button>
    </div>
    {ready && <p role="status">{request}</p>}
  </section>;
}
