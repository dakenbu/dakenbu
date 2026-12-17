import { useEffect, useLayoutEffect, useRef } from "react";
import { physicalKey, type Layout } from "../../shared/training-keyboard";
import { handFrame, keyMotion, tilePosition } from "./hand-frames";
import home from "./hands.webp";
import upper from "./hands-upper.webp";
import lower from "./hands-lower.webp";
import numbers from "./hands-numbers.webp";
import controls from "./hands-controls.webp";

const images = [home, upper, lower, numbers, controls];
function sprite(tile: number, right: boolean) {
  const { sheet, width, height, top, backgroundSize, backgroundPosition } = tilePosition(tile);
  return {
    backgroundImage: `url("${images[sheet]}")`, backgroundSize, backgroundPosition,
    width: `${width}cqw`, height: `${height}cqw`, top: `${top}cqw`,
    left: `${(right ? 64 : 0) + (76.8 - width) / 2 + (sheet === 3 ? (right ? -2.6 : 2.6) : 0)}cqw`,
  };
}

export function HomeFingers() {
  return (
    <span className="drill-hands" aria-hidden="true">
      <span className="drill-hand" data-side="left" style={sprite(handFrame("f"), false)} />
      <span className="drill-hand" data-side="right" style={sprite(handFrame("j"), true)} />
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

function Hand({ active, paused, correct, right, layout }: Props & { right: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const key = physicalKey(active, layout);
  const tile = handFrame(key.key);
  const holding = key.right !== right && key.shift;
  const target = holding ? handFrame(right ? "ShiftRight" : "ShiftLeft") + 2 : key.right === right ? tile : 0;
  const last = useRef({ tile, side: key.right, correct });

  useLayoutEffect(() => {
    const el = ref.current;
    const prev = last.current;
    last.current = { tile, side: key.right, correct };
    if (paused || holding || !el?.animate) return;
    const frames = prev.correct === correct ? [target]
      : keyMotion(prev.side === right ? prev.tile : 0, target, prev.tile);
    if (!target && frames.length === 1) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches) return;

    const play = (sequence: number[], ms: number, delay = 0) => el.animate(
      sequence.map(frame => ({ ...sprite(frame, right), easing: "steps(1, end)" })),
      { duration: (sequence.length - 1) * ms, delay },
    );
    const motion = frames.length > 1 ? play(frames, 24) : null;
    // Demonstrate one tap only if the learner is still looking for the key.
    const hint = target ? play([target, target + 1, target + 2, target + 1, target], 70, 900) : null;
    const cancel = () => {
      motion?.cancel();
      hint?.cancel();
    };
    reduce.addEventListener("change", cancel);
    return () => {
      reduce.removeEventListener("change", cancel);
      cancel();
    };
  }, [correct, paused, right, target, holding, tile, key.right]);

  return <span ref={ref} className="drill-hand" data-side={right ? "right" : "left"}
    data-held={holding || undefined} style={sprite(target, right)} />;
}

export function Hands(props: Props) {
  const { keys, layout } = props;
  useEffect(() => {
    // Preload only rows used in this exercise, avoiding a blank first reach.
    const needed = new Set<number>();
    for (const value of new Set(keys)) {
      const key = physicalKey(value, layout);
      needed.add(tilePosition(handFrame(key.key)).sheet);
      if (key.shift) needed.add(tilePosition(handFrame("ShiftLeft")).sheet);
    }
    for (const sheet of needed) {
      const image = new Image();
      image.src = images[sheet];
    }
  }, [keys, layout]);
  return (
    <span className="drill-hands" aria-hidden="true">
      <Hand {...props} right={false} />
      <Hand {...props} right />
    </span>
  );
}
