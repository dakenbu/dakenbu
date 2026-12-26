import { memo, useLayoutEffect, useRef } from "react";
import { LiveAccuracy, type TypingBoardProps } from "../components/TypingGame";
import { TypingExercise } from "../components/TypingExercise";
import { passageScroller } from "./passage-scroll";

// The manuscript only changes when a segment ends, not on every keystroke.
const PassageText = memo(function PassageText({
  words, completed, playing,
}: Pick<TypingBoardProps, "words" | "completed"> & { playing: boolean }) {
  const text = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLSpanElement>(null);

  const scroll = useRef<ReturnType<typeof passageScroller> | null>(null);

  useLayoutEffect(() => {
    if (!text.current) return;
    const scroller = passageScroller(text.current);
    scroll.current = scroller;
    return playing ? scroller.watch(() => active.current) : scroller.stop;
  }, [playing]);

  useLayoutEffect(() => {
    if (active.current) scroll.current?.follow(active.current.offsetTop, playing && completed > 0);
  }, [completed, playing]);

  return (
    <div
      ref={text}
      role="region"
      aria-label="全文"
      tabIndex={0}
      onKeyDown={() => scroll.current?.stop()}
      onWheel={() => scroll.current?.stop()}
      onPointerDown={() => scroll.current?.stop()}
      className="relative mt-2 max-h-[3lh] sm:max-h-[4lh] overflow-y-auto leading-loose sm:text-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-pine"
    >
      {words.map((item, index) => (
        <span key={item.id} ref={index === completed ? active : null}
          aria-current={index === completed ? "step" : undefined}
          className={index === completed ? "bg-pine-tint font-bold text-pine underline underline-offset-4" : index < completed ? "text-ink-muted" : ""}>
          {item.display}
        </span>
      ))}
    </div>
  );
});

export function PassageBoard(props: TypingBoardProps) {
  const { phase, words, completed, score, accuracy } = props;
  const playing = phase === "playing";
  const board = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (playing) board.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [playing]);

  return (
    <>
      <section className="passage-text mb-5">
        <h2 className="text-sm font-bold text-pine">全文</h2>
        <PassageText words={words} completed={completed} playing={playing} />
      </section>
      <div ref={board} className="scroll-mt-24">
        <TypingExercise
          board={props}
          number={`${completed + 1} / ${words.length}`}
          nextLabel="次"
          status={
            <div className="exercise-status">
              <div className="exercise-track" role="progressbar" aria-label="打ち終えた区間"
                aria-valuenow={completed} aria-valuemin={0} aria-valuemax={words.length}>
                <div style={{ width: `${100 * completed / words.length}%` }} />
              </div>
              <div className="exercise-stats">
                <span><span className="sr-only">スコア</span><b>{score.toLocaleString("ja-JP")}</b> pt</span>
                <LiveAccuracy value={accuracy} />
              </div>
            </div>
          }
        />
      </div>
    </>
  );
}
