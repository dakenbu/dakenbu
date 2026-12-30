import type { Ref } from "react";
import { CHALLENGES, type ChallengeId } from "../lib/challenges";

// A real Gaussian wave packet and its two envelopes, in figure coordinates.
function trace(mode: "wave" | "upper" | "lower") {
  return Array.from({ length: 321 }, (_, i) => {
    const t = (i - 160) / 32;
    const a = 48 * Math.exp(-t * t / 3.4);
    const v = mode === "wave" ? Math.cos(6 * t) : mode === "upper" ? 1 : -1;
    return `${i ? "L" : "M"}${(10 + i * 0.75).toFixed(2)} ${(65 - a * v).toFixed(2)}`;
  }).join(" ");
}

const wave = trace("wave");
const envelope = trace("upper") + " " + trace("lower");

function Packet() {
  return (
    <>
      <path d="M6 65H254l-6 -3m6 3l-6 3 M130 120V9" strokeWidth="1" opacity=".6" />
      {Array.from({ length: 11 }, (_, i) => <path key={i} d={`M${30 + i * 20} 62v6`} opacity=".6" />)}
      <path d={envelope} strokeDasharray="3 4" opacity=".65" />
      <path d={wave + " L250 65H10Z"} fill="currentColor" fillOpacity=".08" stroke="none" />
      <path d={wave} strokeWidth="2.2" strokeLinejoin="round" />
      <g fontSize="15" stroke="none" fill="currentColor" fontStyle="italic" fontFamily="Georgia, serif">
        <text x="25" y="30">Re ψ(x)</text><text x="244" y="84">x</text>
      </g>
    </>
  );
}

function Pendulum() {
  const length = 88;
  const angle = Math.PI / 4;
  return (
    <>
      <path d="M97 13H163M130 13V116" opacity=".55" strokeDasharray="3 4" />
      <path d="M104 13H156" strokeWidth="2" />
      {Array.from({ length: 8 }, (_, i) => <path key={i} d={`M${105 + i * 7} 13l5 -6`} />)}
      <path d="M50 49a88 88 0 0 0 160 0" strokeDasharray="3 4" opacity=".64" />
      {[-1, -.5, 0, .5, 1].map(k => {
        const x = 130 + length * Math.sin(k * angle);
        const y = 13 + length * Math.cos(k * angle);
        return (
          <g key={k} opacity={k === 1 ? 1 : k === -1 ? .45 : .22}>
            <path d={`M130 13L${x} ${y}`} strokeWidth={k === 1 ? 2 : 1} />
            <circle cx={x} cy={y} r="7.5" fill={k === 1 ? "currentColor" : "#F7F6F0"} strokeWidth="1.7" />
          </g>
        );
      })}
      <path d="M130 44a31 31 0 0 0 22 -9 M192.23 86v31m-4 -7l4 7 4 -7" strokeWidth="1.5" />
      <circle cx="130" cy="13" r="3.5" fill="currentColor" />
      <g fontSize="15" stroke="none" fill="currentColor" fontStyle="italic" fontFamily="Georgia, serif">
        <text x="143" y="56">θ</text><text x="174" y="46">ℓ</text><text x="201" y="108">mg</text>
      </g>
    </>
  );
}

export function PhysicsFigure({
  topic,
  compact = false,
  className = "physics-figure",
  svgRef,
}: {
  topic: ChallengeId;
  compact?: boolean;
  className?: string;
  svgRef?: Ref<SVGSVGElement>;
}) {
  const figure = CHALLENGES[topic].figure;
  if (topic === "world") return compact ? (
    <svg className={className} viewBox="0 0 72 54" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="36" cy="27" r="22" />
      <ellipse cx="36" cy="27" rx="10" ry="22" />
      <path d="M14 27h44M18 15q18 6 36 0M18 39q18-6 36 0" />
    </svg>
  ) : null;
  if (!figure) return null;
  // At icon size the axis labels and intermediate pendulum positions are illegible.
  if (compact) {
    return (
      <svg className={className} viewBox="0 0 72 54" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        {figure === "packet" ? (
          <g transform="translate(-3 7.5) scale(.3)" strokeWidth="5">
            <path d={envelope} strokeDasharray="4 10" strokeWidth="3" opacity=".7" />
            <path d={wave} strokeLinejoin="round" />
          </g>
        ) : (
          <>
            <path d="M36 5V44M9 33Q36 55 63 33" strokeDasharray="2 4" strokeWidth="1.2" />
            <path d="M21 4H51M36 5 13 36" opacity=".6" />
            <circle cx="13" cy="36" r="4.5" fill="var(--color-paper-white)" />
            <path d="M36 5 59 36M33 29Q42 30 48 23M43 23H48V28" />
            <circle cx="59" cy="36" r="5.7" fill="currentColor" />
            <circle cx="36" cy="5" r="2.2" fill="var(--color-paper-white)" />
          </>
        )}
      </svg>
    );
  }
  return (
    <svg ref={svgRef} className={className} viewBox="0 0 260 130" aria-hidden="true" fill="none" stroke="currentColor">
      {figure === "packet" ? <Packet /> : <Pendulum />}
    </svg>
  );
}
