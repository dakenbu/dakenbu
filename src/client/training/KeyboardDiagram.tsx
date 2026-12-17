import { useRef, useState } from "react";
import { keyRows, physicalKey, shiftLegend, type Layout } from "../../shared/training-keyboard";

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

export function keyHint(value: string, layout: Layout) {
  const { key, shift, right, finger, home } = physicalKey(value, layout);
  if (key === " ") return "空白　親指で Space を押す";
  const name = key.toUpperCase();
  if (shift) return `${right ? "左" : "右"}の小指で Shift を押しながら、${finger}で ${name}`;
  const back = home === key ? "" : `　打ったら ${home.toUpperCase()} に戻す`;
  return `${name}　${finger}${back}`;
}

interface Props {
  active: string;
  layout: Layout;
  keys?: string;
  children?: React.ReactNode;
}

export function KeyboardDiagram({ active, layout, keys = active, children }: Props) {
  const selected = [...active].map(value => physicalKey(value, layout));
  const caps = new Set(selected.map(item => item.key));
  const modifier = selected.find(item => item.shift);
  const numbers = /[0-9!%+=-]/.test(keys);
  const showShift = /[A-Z!+%?=]/.test(keys);
  const pad = (side: "left" | "right") => (
    <kbd className={`shift ${side} ${modifier && modifier.right === (side === "left") ? "held" : ""}`}>
      Shift
    </kbd>
  );
  return (
    <div className="drill-keys" data-layout={layout} data-number={numbers || undefined} aria-hidden="true">
      {keyRows.map((row, i) => {
        if (!i && !numbers) return null;
        const chars = !i && layout === "jis" ? row.slice(0, -1) : row;
        return <div key={i} className={`row-${i}`}>
          {[...chars].map(key => <kbd key={key}
            className={caps.has(key) ? "lit" : i === 2 && !"gh".includes(key) ? "home" : ""}
            data-shift={shiftLegend(key, layout)}
            data-notch={key === "f" || key === "j" || undefined}>{key.toUpperCase()}</kbd>)}
          {i === 3 && showShift && <>{pad("left")}{pad("right")}</>}
        </div>;
      })}
      {(children || keys.includes(" ")) && <kbd className={`space ${caps.has(" ") ? "lit" : ""}`}>
        {keys.includes(" ") && "Space"}
      </kbd>}
      {children}
    </div>
  );
}
