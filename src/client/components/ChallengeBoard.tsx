import type { WorldRecord } from "../lib/world";
import { createContext, lazy, useContext } from "react";
import { Timer } from "lucide-react";
import { TypingExercise } from "./TypingExercise";
import { LiveAccuracy, type GameBoardProps } from "./TypingGame";

export const WorldProgress = createContext<WorldRecord | null>(null);
export const WorldMap = lazy(() => import("./WorldMap"));

export function ChallengeBoard(props: GameBoardProps) {
  const { completed, timeLeftMs, durationSec, accuracy, kps } = props;
  const places = useContext(WorldProgress);
  const name = places && props.word?.display;
  const split = name ? name.indexOf("及び") : -1;
  const number = String(completed + 1).padStart(2, "0");
  return (
    <TypingExercise
      board={props}
      promptDisplay={name && split > 0 ? (
        <span>
          <span className="inline-block">{name.slice(0, split + 2)}</span>
          <wbr />
          <span className="inline-block">{name.slice(split + 2)}</span>
        </span>
      ) : undefined}
      illustration={places && <WorldMap {...places} showRecords={props.phase === "ready"} target={props.phase === "playing" ? props.word?.display : undefined} />}
      settings={{ label: "音の設定" }}
      readyOptions={props.personal && <p className="mt-2 text-center text-[0.8125rem] text-ink-muted">
        番付は両方式共通です。正しく打ったキーの数と正確率で得点が決まります。
      </p>}
      title={<h1 className="stage-title">{props.packTitle}</h1>}
      number={<><span aria-hidden="true">Q.</span>{number}</>}
      nextLabel={places ? undefined : "次の問題"}
      status={
        <div className="exercise-status">
          <div className="exercise-track">
            <div style={{ width: (timeLeftMs / (durationSec * 1000) * 100) + "%" }} data-ending={timeLeftMs < 10000} />
          </div>
          <div className="exercise-stats">
            <span><Timer size={17} aria-hidden /><b>{(timeLeftMs / 1000).toFixed(1)}</b> 秒</span>
            <span><b>{kps}</b> 打/秒</span>
            <LiveAccuracy value={accuracy} />
            <span><b>{completed}</b> 問</span>
          </div>
        </div>
      }
    />
  );
}
