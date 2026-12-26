import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { diagramKeys, physicalKey, type Layout } from "../../shared/training-keyboard";
import { handFrame, handSheets, keyMotion } from "./hand-frames";
import { createSheetLoader, handPainter } from "./hand-canvas";
import home from "./hands.webp";
import upper from "./hands-upper.webp";
import lower from "./hands-lower.webp";
import numbers from "./hands-numbers.webp";
import controls from "./hands-controls.webp";
import symbols from "./hands-symbols.webp";

const images = [home, upper, lower, numbers, controls, symbols];

interface Props {
  active: string;
  layout: Layout;
  paused: boolean;
  correct: number;
  keys: string;
}

type Position = Pick<ReturnType<typeof physicalKey>, "key" | "right" | "shift">;

function Hand({ position: key, paused, correct, right, wideShift, load, exact }: Pick<Props, "paused" | "correct"> & {
  position: Position;
  exact?: boolean;
  right: boolean;
  wideShift: boolean;
  load: ReturnType<typeof createSheetLoader>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const tile = handFrame(key.key);
  const holding = key.right !== right && key.shift;
  const rightShift = wideShift ? "ShiftRightJis" : "ShiftRight";
  const target = holding ? handFrame(right ? rightShift : "ShiftLeft") + 2 : key.right === right ? tile : 0;
  const last = useRef({ tile, side: key.right, correct });

  useLayoutEffect(() => {
    if (!ref.current) return;
    const painter = handPainter(ref.current, right, load, !exact);
    const prev = last.current;
    last.current = { tile, side: key.right, correct };
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    if (paused || holding || reduce.matches) {
      void painter.show(target);
      return painter.cancel;
    }
    const frames = exact || prev.correct === correct ? [target]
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
  }, [correct, paused, right, target, holding, tile, key.right, load, exact]);

  return <canvas key={exact ? target : undefined} ref={ref} width={0} height={0} className="drill-hand" data-side={right ? "right" : "left"}
    data-held={holding || undefined} />;
}

export function Hands(props: Props) {
  const { keys, layout } = props;
  const position = physicalKey(props.active, layout);
  const wideShift = useMemo(() => diagramKeys(keys, layout).wideShift, [keys, layout]);
  const [load] = useState(() => createSheetLoader(images));
  useEffect(() => {
    for (const sheet of handSheets(keys, layout)) void load(sheet);
  }, [keys, layout, load]);
  return (
    <span className="drill-hands" aria-hidden="true">
      <Hand {...props} position={position} load={load} wideShift={wideShift} right={false} />
      <Hand {...props} position={position} load={load} wideShift={wideShift} right />
    </span>
  );
}

// In kana mode two strokes can belong to one character. Show only the
// pending stroke, even while a new reach sheet is still decoding.
export function PositionHands({ yen, ...props }: Pick<Props, "paused" | "correct"> & { position: Position; yen: string }) {
  const [load] = useState(() => createSheetLoader([...images, yen]));
  return <span className="drill-hands" aria-hidden="true">
    <Hand {...props} exact load={load} wideShift right={false} />
    <Hand {...props} exact load={load} wideShift right />
  </span>;
}
