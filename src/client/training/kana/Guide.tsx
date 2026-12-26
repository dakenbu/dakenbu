import { useLayoutEffect, useRef, useState } from "react";
import { kanaKeys, kanaLayout, type GuideKey, type Stroke } from "../../../shared/kana-layout";
import { sameKey, type KanaWord } from "../../../shared/kana-training";
import { physicalPosition } from "../../../shared/training-keyboard";
import { attachKanaInput, hasOpenDialog, observeDialogs, trackKanaComposition } from "../../lib/kana-input";
import { PositionHands } from "../Hands";
import yen from "../hands-yen.webp";
import type { FirstMiss } from "./run";

const rows = [kanaLayout.slice(0, 13), kanaLayout.slice(13, 25), kanaLayout.slice(25, 37), kanaLayout.slice(37, 48)];
const caps = new Map(kanaLayout.map(row => [row[0], row]));
const printed = "0123456789.mgacdfipsv";
const names: Record<string, string> = { "゛": "濁点", "゜": "半濁点", "ー": "長音", " ": "空白" };
const landmarks: Record<string, string> = {
  BracketLeft: "P の右隣", BracketRight: "P の2つ右", Backslash: "Enter の左隣",
  IntlRo: "右 Shift の左隣", IntlYen: "数字段の右端",
};

export const blanks = (text: string) => text.replaceAll(" ", "␣");
export function spoken({ display, reading }: KanaWord) {
  const text = display === reading ? reading : display + "　" + reading;
  return text.replaceAll(" ", " 空白 ");
}
function positionName(code: string) {
  const [, base, , ascii] = caps.get(code)!;
  if (code === "Space") return "Space";
  const key = landmarks[code] ?? ascii.toUpperCase();
  return base + "（" + key + "）";
}

function instruction(key: GuideKey) {
  const position = physicalPosition(key.code);
  const shift = key.shift ? (position.right ? "左" : "右") + "手の小指で Shift を押しながら、" : "";
  return shift + position.finger + "で " + positionName(key.code) + " を押します。";
}

export function keyHint(key: GuideKey, wrong?: Stroke) {
  const { code, shift, label } = key;
  const title = names[label] ?? (code === "Period" && label === "." ? "小数点" : label);
  const reason = wrong ? (wrong.code === code ? shift ? "Shift が必要です。" : "Shift を離してください。"
    : "押した位置は " + positionName(wrong.code) + " です。") : "";
  return reason + "「" + title + "」は" + instruction(key);
}

export function missHint(miss: FirstMiss) {
  const { reading, kanaIndex, character, part, expected } = miss;
  const where = "「" + reading.replaceAll(" ", "（空白）") + "」の" + (kanaIndex + 1) + "文字目";
  if (character === " ") return where + "は空白です。右手の親指で Space を押します。";
  if (character === ".") return where + "は小数点です。" + instruction(expected);
  if (kanaKeys(character)?.length === 2)
    return where + "「" + character + "」の" + part + "打目は" + (names[expected.label] ?? "「" + expected.label + "」") +
      "です。" + instruction(expected);
  return where + "「" + character + "」は" + instruction(expected);
}

interface DiagramProps {
  expected: GuideKey;
  wrong?: Stroke;
  labels?: Set<string>;
  paused?: boolean;
  correct?: number;
}

export function Diagram({ expected, wrong, labels, paused = false, correct = 0 }: DiagramProps) {
  const position = { ...physicalPosition(expected.code), shift: expected.shift };
  const held = expected.shift && (position.right ? "left" : "right");
  const mark = (code: string) => code === expected.code ? "lit" : code === wrong?.code ? "missed" : "";
  const faint = (label: string) => labels && !labels.has(label) || undefined;
  return <div className="drill-keys kana-keys" data-number aria-hidden="true">
    {rows.map((row, index) => <div className={"row-" + index} key={index} data-wide={index === 3 || undefined}>
      {row.map(([code, base, shifted, ascii]) => <kbd key={code} data-code={code}
        className={mark(code) || (index === 2 && "ちとしはまのりれ".includes(base) ? "home" : "")}
        data-notch={code === "KeyF" || code === "KeyJ" || undefined}>
        <span data-faint={faint(base)}>{base}</span>
        {shifted && <small className="kana-shift" data-faint={faint(shifted)}>{shifted}</small>}
        {ascii && printed.includes(ascii) && <small className="kana-ascii" data-faint={faint(ascii)}>{ascii}</small>}
      </kbd>)}
      {index === 3 && ["left", "right"].map(side =>
        <kbd key={side} className={"shift " + side + (held === side ? " held" : "")}>Shift</kbd>)}
    </div>)}
    <kbd className={"space " + mark("Space")} data-code="Space"><span data-faint={faint(" ")}>Space</span></kbd>
    {labels && <PositionHands position={position} correct={correct} paused={paused} yen={yen} />}
  </div>;
}

const checks = ["は", "ま", "ほ", "へ", "ー", "ろ", "む", "゛", "゜", "を", "、", "。", " "].map(label => {
  if (label === "゛" || label === "゜") return kanaKeys(label === "゛" ? "が" : "ぱ")![1];
  return kanaKeys(label)![0];
});

export function KeyCheck({ close }: { close: () => void }) {
  const board = useRef<HTMLDivElement>(null);
  const [selection, select] = useState({ key: checks[0] });
  const selected = selection.key;
  const [confirmed, setConfirmed] = useState(new Set<GuideKey>());
  const [wrong, setWrong] = useState<Stroke>();
  const [ime, setIme] = useState(false);
  const composing = useRef<() => boolean>(() => false);
  useLayoutEffect(() => {
    const events = new AbortController();
    composing.current = trackKanaComposition(board.current!, events.signal);
    return () => events.abort();
  }, []);
  useLayoutEffect(() => {
    const target = board.current!;
    const events = new AbortController();
    const { signal } = events;
    let input: ReturnType<typeof attachKanaInput> | undefined;
    function unconfirmed(stroke?: Stroke) {
      setConfirmed(old => {
        if (!old.has(selected)) return old;
        const next = new Set(old);
        next.delete(selected);
        return next;
      });
      setWrong(stroke);
    }
    function detach() {
      input?.detach();
      input = undefined;
      setIme(false);
    }
    function connect() {
      if (input || document.hidden || !document.hasFocus() || document.activeElement !== target || hasOpenDialog(document)) return;
      input = attachKanaInput(target, {
        start: { mode: "untimed", startMs: performance.now() },
        composing: composing.current,
        onIme() { setIme(true); unconfirmed(); },
        onImeEnd() { setIme(false); },
        onUnsupported() { setIme(false); unconfirmed(); },
        onStroke(stroke) {
          setIme(false);
          if (sameKey(selected, stroke)) {
            setConfirmed(old => new Set(old).add(selected));
            setWrong(undefined);
          } else unconfirmed(stroke);
        },
      });
    }
    for (const element of [target, window]) {
      element.addEventListener("blur", detach, { signal });
      element.addEventListener("focus", connect, { signal });
    }
    window.addEventListener("pagehide", detach, { signal });
    window.addEventListener("pageshow", connect, { signal });
    document.addEventListener("visibilitychange", () => document.hidden ? detach() : connect(), { signal });
    let dialog = hasOpenDialog(document);
    const stopDialogs = observeDialogs(document, () => {
      const open = hasOpenDialog(document);
      if (open === dialog) return;
      dialog = open;
      if (open) detach();
      else connect();
    });
    if (!document.hidden && document.hasFocus() && !dialog) target.focus({ preventScroll: true });
    connect();
    return () => { events.abort(); stopDialogs(); input?.detach(); };
  }, [selection, selected]);
  return <section className="kana-check mt-4 border-y border-rule py-4 text-sm">
    <h2 className="font-bold">キーの位置を確かめる</h2>
    <p className="mt-1">試したいキーを選んで、キーボードで押してください。確認を飛ばして練習もできます。</p>
    <div className="my-3 flex flex-wrap gap-2">
      {checks.map((k, i) => <button key={k.label} type="button" aria-pressed={selected === k}
        className="rounded-sm border border-rule-strong px-3 py-1 aria-pressed:border-pine aria-pressed:bg-pine-tint"
        onClick={() => { setWrong(undefined); setIme(false); select({ key: k }); }}>
        {confirmed.has(k) && <span aria-label="確認済み">✓ </span>}
        {i < 2 ? positionName(k.code) : names[k.label] ?? k.label}
      </button>)}
    </div>
    <div tabIndex={0} ref={board} className="kana-board py-3 text-center" role="group" aria-label="キー確認用の練習盤">
      <p>{keyHint(selected, wrong)}</p>
      <Diagram expected={selected} wrong={wrong} />
      <p className="font-bold text-pine" role="status">{confirmed.has(selected)
        ? "確認できました" : "未確認　" + (ime ? "変換中です。" : "") + "英数の直接入力と日本語配列（JIS）を確かめてください。"}</p>
    </div>
    {!confirmed.has(selected) && <p className="my-2 leading-6">
      画面の入力モードを英数に切り替え、パソコンのキーボード設定で配列が「日本語」になっているか確認します。
      試したいキーをもう一度選び、図と同じ位置を押してください。
    </p>}
    <button type="button" className="drill-link mt-2" onClick={close}>キーの確認を閉じる</button>
  </section>;
}
