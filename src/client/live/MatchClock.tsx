import { useLayoutEffect, useReducer, type ReactNode } from "react";
import { LIVE_LEAD, type LiveGame } from "../../shared/room-live";
import { TeamLabel } from "./TeamLabel";
import "./match-clock.css";

type Clock = { now(): number };
export type ClockDetails = (playing?: boolean) => ReactNode;
type Props = {
  clock: Clock;
  roundId: string;
  game: Pick<LiveGame, "startsAt" | "endsAt">;
  collecting?: boolean;
  title?: string;
  teams?: boolean;
  playingLabel?: string;
  finishCue?: boolean;
  children?: ReactNode;
  details?: ClockDetails;
};

// Keep only the last displayed instant across a temporary unmount (e.g.
// reconnect). The room clock and the player's timing remain independent.
const displayed = new WeakMap<Clock, { roundId: string; at: number }>();

// Keep the details mounted when the clock is unavailable, including between games.
export function MatchClock(props: Props | { clock?: never; details: ClockDetails }) {
  const [, refresh] = useReducer(n => n + 1, 0);
  const frame = props.clock && clockFrame(props, refresh);
  useLayoutEffect(() => frame?.schedule());
  return <>{frame?.face}{props.details?.(frame?.playing)}</>;
}

function clockFrame({ clock, roundId, game: { startsAt, endsAt }, collecting, title,
  teams, playingLabel = "対戦中", finishCue, children }: Props, refresh: () => void) {
  const prior = displayed.get(clock);
  const now = Math.max(collecting ? endsAt : clock.now(), prior?.roundId === roundId ? prior.at : -Infinity);
  const valid = Number.isFinite(now) && Number.isFinite(startsAt) && Number.isFinite(endsAt) && endsAt > startsAt;
  const before = now < startsAt;
  const end = now >= endsAt;
  const boundary = before ? startsAt : endsAt;
  const seconds = Math.ceil((boundary - now) / 1000);

  if (!valid) return;
  function schedule() {
    displayed.set(clock, { roundId, at: now });
    if (end) return;
    // Keep the next second boundary even when the countdown display is capped.
    // A late callback skips missed seconds, and a corrected clock can only pause the display.
    const next = boundary - (seconds - 1) * 1000;
    const timer = window.setTimeout(refresh, Math.min(1000, Math.ceil(next - clock.now())));
    return () => window.clearTimeout(timer);
  }
  const displaySeconds = before ? Math.min(seconds, Math.ceil(LIVE_LEAD / 1000)) : seconds;
  const state = end ? "collecting" : before ? "countdown" : "playing";
  const face = <div className="match-clock" data-state={state}>
    {(title || teams) && <div className="match-clock-heading">
      {title && <span>{title}</span>}
      {teams && <span className="match-teams"><TeamLabel team="blue" />対<TeamLabel team="white" /></span>}
    </div>}
    <div className="stage-cue">
      <div role="status">
        {end ? <>
          {finishCue && <h2>そこまで！</h2>}
          <p className="match-phase">集計中</p>
        </> : !before && <p className="match-phase">{playingLabel}</p>}
      </div>
      {!end && <p role="timer" aria-live={before ? "polite" : "off"} aria-atomic="true">
        {before ? "開始まで" : "残り"}
        <span><strong className="font-mono">{displaySeconds}</strong>秒</span>
      </p>}
    </div>
    {!end && <>
      <div className="match-clock-track" aria-hidden>
        <div style={{ width: Math.min(1, (endsAt - now) / (endsAt - startsAt)) * 100 + "%" }} />
      </div>
      {children}
    </>}
  </div>;
  return { face, playing: state === "playing", schedule };
}

export function RoomMatchClock({ game, session, ...props }: {
  game: LiveGame; session: Clock;
} & Pick<Props, "title" | "playingLabel" | "finishCue" | "children">) {
  return <MatchClock {...props} roundId={game.id + "/" + game.number} clock={session} game={game}
    teams={!!game.exchange} collecting={game.received !== undefined || game.exchange?.collecting || game.cup?.collecting} />;
}
