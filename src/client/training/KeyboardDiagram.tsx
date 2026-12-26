import { diagramKeys, keyLegend, physicalKey, pressedKey, shiftLegend, type Layout } from "../../shared/training-keyboard";

export const displayKeys = (text: string) => text.replaceAll(" ", "␣");

function keyName(key: string, layout: Layout) {
  return key === "IntlRo" ? "「ろ」のキー" : keyLegend(key, layout);
}

export function keyHint(value: string, layout: Layout, next?: string) {
  const { key, shift, right, finger, home } = physicalKey(value, layout);
  if (key === " ") return "空白　親指で Space を押す";
  const name = keyName(key, layout);
  if (shift) return `${right ? "左" : "右"}の小指で Shift を押しながら、${finger}で ${name}`;
  const back = home === key || (next && physicalKey(next, layout).finger === finger)
    ? "" : `　打ったら ${home.toUpperCase()} に戻す`;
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
  const { rows, numbers, shift: showShift, wideShift, extended } = diagramKeys(keys, layout);
  const pad = (side: "left" | "right") => (
    <kbd className={`shift ${side} ${selected.some(k => k.shift && k.right === (side === "left")) ? "held" : ""}`}>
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
