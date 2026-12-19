import { useRef, useState } from "react";
import { diagramKeys, keyLegend, physicalKey, pressedKey, shiftLegend, type Layout } from "../../shared/training-keyboard";

export const displayKeys = (text: string) => text.replaceAll(" ", "␣");

export function LayoutPicker({ layout, onLayout }: {
  layout: Layout;
  onLayout: (layout: Layout) => void;
}) {
  const track = useRef<HTMLSpanElement>(null);
  const down = useRef<{ x: number; dragged: boolean } | null>(null);
  const [preview, setPreview] = useState<Layout>();
  const us = layout === "us";
  function pick(e: React.PointerEvent<HTMLInputElement>, released: boolean) {
    if (down.current === null || !e.currentTarget.hasPointerCapture(e.pointerId) || !track.current) return;
    const { left, right } = track.current.getBoundingClientRect();
    const x = e.clientX;
    if (Math.abs(x - down.current.x) >= 4) down.current.dragged = true;
    const tap = !down.current.dragged && x >= left && x <= right;
    if (tap && !released) return;
    const selectUS = tap ? !us : x > (left + right) / 2;
    const next = selectUS ? "us" : "jis";
    if (released) onLayout(next);
    else setPreview(next);
  }
  return <div className="flex items-center gap-2 text-xs">
    <span>配列</span>
    <div className="drill-layout" data-layout={preview ?? layout}>
      <span aria-hidden="true">日本語 JIS</span>
      <span ref={track} aria-hidden="true" className="toggle-switch" data-checked={(preview ?? layout) === "us"}>
        <span className="toggle-switch-thumb" />
      </span>
      <span aria-hidden="true">英語 US</span>
      <input type="range" aria-label="キーボード配列" aria-valuetext={us ? "英語 US" : "日本語 JIS"}
        min={0} max={1} step={1} value={Number(us)}
        onChange={e => {
          // Touch browsers may fire input before pointerup. Only handle a
          // native value change here for keyboard and assistive controls.
          if (down.current === null) onLayout(e.target.valueAsNumber ? "us" : "jis");
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          // Native range dragging steals focus and pauses the typing exercise.
          e.preventDefault();
          down.current = { x: e.clientX, dragged: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => pick(e, false)} onPointerUp={e => pick(e, true)}
        onLostPointerCapture={() => {
          down.current = null;
          setPreview(undefined);
        }} />
    </div>
  </div>;
}

function keyName(key: string, layout: Layout) {
  return key === "IntlRo" ? "「ろ」のキー" : keyLegend(key, layout);
}

export function keyHint(value: string, layout: Layout) {
  const { key, shift, right, finger, home } = physicalKey(value, layout);
  if (key === " ") return "空白　親指で Space を押す";
  const name = keyName(key, layout);
  if (shift) return `${right ? "左" : "右"}の小指で Shift を押しながら、${finger}で ${name}`;
  const back = home === key ? "" : `　打ったら ${home.toUpperCase()} に戻す`;
  return `${name}　${finger}${back}`;
}

export interface Feedback {
  message: string;
  missed?: string;
  outside?: string;
}

export function missFeedback(value: string, layout: Layout, guideKeys: string | null,
  e: Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "getModifierState">): Feedback {
  const expected = physicalKey(value, layout);
  if (e.code === expected.code && e.shiftKey === expected.shift && !/[a-z]/i.test(value)) {
    return { message: "配列が違うかもしれません。JIS・US の選択と端末の設定を確認してください。" };
  }
  if (e.getModifierState("CapsLock") && /[a-z]/i.test(value) && e.key.toLowerCase() === value.toLowerCase()) {
    return { message: "Caps Lock がオンです。解除してみましょう。" };
  }
  if (!guideKeys) {
    if (/[a-z]/.test(value) && e.key === value.toUpperCase()) {
      return { message: e.shiftKey ? "Shift を離して、小文字で打ちましょう。" : "小文字で打ちましょう。" };
    }
    if (/[A-Z]/.test(value) && e.key === value.toLowerCase()) {
      return { message: e.shiftKey ? "大文字で打ちましょう。" : "Shift を押しながら、大文字で打ちましょう。" };
    }
    return { message: "同じ文字をもう一度。" };
  }
  const missed = pressedKey(e.code, e.key, layout);
  if (missed === expected.key) {
    if (e.shiftKey !== expected.shift) {
      return { message: expected.shift ? "Shift を押しながら打ちましょう。" : "Shift を離して打ちましょう。" };
    }
    return { message: "同じ文字をもう一度。" };
  }
  const name = e.key === " " ? "Space" : missed ? keyName(missed, layout) : e.key.toUpperCase();
  const message = `${name}${missed === "IntlRo" ? "" : " "}を押しました。もう一度。`;
  const { rows, numbers } = diagramKeys(guideKeys, layout);
  if (!missed || (missed !== " " && !rows.some((row, i) => (i || numbers) && row.includes(missed)))) {
    return { message, outside: missed === "IntlRo" ? "ろ" : name };
  }
  return { message, missed };
}

interface Props {
  active: string;
  layout: Layout;
  keys?: string;
  missed?: string;
  children?: React.ReactNode;
}

export function KeyboardDiagram({ active, layout, keys = active, missed, children }: Props) {
  const selected = [...active].map(value => physicalKey(value, layout));
  const caps = new Set(selected.map(item => item.key));
  const highlight = (key: string) => caps.has(key) ? "lit" : key === missed ? "missed" : "";
  const modifier = selected.find(item => item.shift);
  const { rows, numbers, shift: showShift, wideShift, extended } = diagramKeys(keys, layout);
  const pad = (side: "left" | "right") => (
    <kbd className={`shift ${side} ${modifier && modifier.right === (side === "left") ? "held" : ""}`}>
      Shift
    </kbd>
  );
  return (
    <div className="drill-keys" data-layout={layout} data-number={numbers || undefined}
      data-extended={extended || undefined} aria-hidden="true">
      {rows.map((row, i) => {
        if (!i && !numbers) return null;
        return <div key={i} className={`row-${i}`} data-wide={i === 3 && wideShift || undefined}>
          {row.map(key => <kbd key={key}
            className={highlight(key) || (i === 2 && "asdfjkl;".includes(key) ? "home" : "")}
            data-shift={shiftLegend(key, layout)}
            data-notch={key === "f" || key === "j" || undefined}>{keyLegend(key, layout)}</kbd>)}
          {i === 3 && showShift && <>{pad("left")}{pad("right")}</>}
        </div>;
      })}
      {(children || keys.includes(" ")) && <kbd className={`space ${highlight(" ")}`}>
        {(keys.includes(" ") || missed === " ") && "Space"}
      </kbd>}
      {children}
    </div>
  );
}
