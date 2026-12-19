import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { diagramKeys, physicalKey, type Layout } from "../../shared/training-keyboard";
import { handFrame, handSheets, keyMotion, tilePosition } from "./hand-frames";
import { createSheetLoader, handBox, handPainter } from "./hand-canvas";
import home from "./hands.webp";
import upper from "./hands-upper.webp";
import lower from "./hands-lower.webp";
import numbers from "./hands-numbers.webp";
import controls from "./hands-controls.webp";
import symbols from "./hands-symbols.webp";

const images = [home, upper, lower, numbers, controls, symbols];
function preview(tile: number, right: boolean) {
  const pos = tilePosition(tile);
  return {
    ...handBox(pos, right),
    backgroundImage: `url("${home}")`, backgroundSize: pos.backgroundSize, backgroundPosition: pos.backgroundPosition,
  };
}

export function HomeFingers() {
  return (
    <span className="drill-hands" aria-hidden="true">
      <span className="drill-hand" data-side="left" style={preview(handFrame("f"), false)} />
      <span className="drill-hand" data-side="right" style={preview(handFrame("j"), true)} />
    </span>
  );
}

interface Props {
  active: string;
  layout: Layout;
  paused: boolean;
  correct: number;
  keys: string;
}

function Hand({ active, paused, correct, right, layout, wideShift, load }: Props & {
  right: boolean;
  wideShift: boolean;
  load: ReturnType<typeof createSheetLoader>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = physicalKey(active, layout);
  const tile = handFrame(key.key);
  const holding = key.right !== right && key.shift;
  const rightShift = wideShift ? "ShiftRightJis" : "ShiftRight";
  const target = holding ? handFrame(right ? rightShift : "ShiftLeft") + 2 : key.right === right ? tile : 0;
  const last = useRef({ tile, side: key.right, correct });

  useLayoutEffect(() => {
    if (!ref.current) return;
    const painter = handPainter(ref.current, right, load);
    const prev = last.current;
    last.current = { tile, side: key.right, correct };
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    if (paused || holding || reduce.matches) {
      void painter.show(target);
      return painter.cancel;
    }
    const frames = prev.correct === correct ? [target]
      : keyMotion(prev.side === right ? prev.tile : 0, target, prev.tile);
    const timers: number[] = [];
    const play = (sequence: number[], ms: number, delay = 0) => {
      sequence.forEach((frame, i) => {
        const at = delay + i * ms;
        if (!at) void painter.show(frame);
        else if (frame !== sequence[i - 1]) timers.push(window.setTimeout(() => void painter.show(frame), at));
      });
    };
    play(frames, 24);
    // Demonstrate one tap only if the learner is still looking for the key.
    if (target) play([target, target + 1, target + 2, target + 1, target], 70, 900);
    const stop = () => {
      timers.forEach(id => window.clearTimeout(id));
      void painter.show(target);
    };
    reduce.addEventListener("change", stop);
    return () => {
      reduce.removeEventListener("change", stop);
      timers.forEach(id => window.clearTimeout(id));
      painter.cancel();
    };
  }, [correct, paused, right, target, holding, tile, key.right, load]);

  return <canvas ref={ref} width={0} height={0} className="drill-hand" data-side={right ? "right" : "left"}
    data-held={holding || undefined} />;
}

export function Hands(props: Props) {
  const { keys, layout } = props;
  const wideShift = useMemo(() => diagramKeys(keys, layout).wideShift, [keys, layout]);
  const [load] = useState(() => createSheetLoader(images));
  useEffect(() => {
    for (const sheet of handSheets(keys, layout)) void load(sheet);
  }, [keys, layout, load]);
  return (
    <span className="drill-hands" aria-hidden="true">
      <Hand {...props} load={load} wideShift={wideShift} right={false} />
      <Hand {...props} load={load} wideShift={wideShift} right />
    </span>
  );
}
