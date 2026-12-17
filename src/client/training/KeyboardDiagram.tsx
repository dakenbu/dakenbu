import { keyRows, physicalKey, shiftLegend, type Layout } from "../../shared/training-keyboard";

export const displayKeys = (text: string) => text.replaceAll(" ", "␣");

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
