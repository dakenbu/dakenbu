import type { WorldRecord } from "../lib/world";
import { memo, type Ref } from "react";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import atlas from "../../../data/world-map.json";
import paths01 from "../../../data/world-paths-01.json";
import paths24 from "../../../data/world-paths-24.json";
import paths56 from "../../../data/world-paths-56.json";
import paths7x from "../../../data/world-paths-7x.json";
import places from "../../../data/world-places.json";

const ids: Record<string, string> = places;
const paths: Record<string, string> = { ...paths01, ...paths24, ...paths56, ...paths7x };
// Integer keys enumerate in ascending order. Keep the original interleaving
// of zero-padded and named keys after them, even across file boundaries.
const drawOrder = [
  ...Object.keys(paths).filter(id => /^[1-9]\d*$/.test(id)),
  "016", "086", "060", "092", "part58", "090", "XKX", "part185", "096", "076", "072", "070",
  "068", "064", "084", "056", "052", "050", "048", "044", "031", "040", "036", "part226",
  "ashmore", "051", "032", "028", "024", "020", "012", "008", "004", "part238",
];
const locations: Record<string, number[]> = atlas.loc;
const total = Object.keys(ids).length;
const byReading = [...CHALLENGE_WORDS.world].sort((a, b) => a.reading.localeCompare(b.reading, "ja"));

function PlaceRecords({ completed }: { completed: ReadonlySet<string> }) {
  return (
    <details className="world-records">
      <summary>地名ごとの記録</summary>
      <p>地図は概略のため、近くの印が重なることがあります。</p>
      <ul tabIndex={0} aria-label="地名ごとの記録（五十音順）">
        {byReading.map(({ display }) => {
          const done = completed.has(display);
          return (
            <li key={display}>
              <span>{display}</span>
              <span data-done={done}>{done ? "打ち終えた" : "未達"}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

// The dense coastlines stay mounted through timer ticks and keystrokes.
const Land = memo(function Land({ completed }: { completed: ReadonlySet<string> }) {
  const visited = new Set(Array.from(completed, name => ids[name]));
  return <>
    <path d={atlas.g} fill="none" stroke="#d2dfd7" strokeWidth="1.6" />
    <g stroke="#fcfbf7" strokeWidth="1">
      {drawOrder.map(id =>
        <path key={id} d={paths[id]} fill={visited.has(id) ? "#176448" : "#bdcabe"} />)}
    </g>
    {Array.from(visited, id => {
      const [x, y, size] = locations[id];
      return size < 12 && <circle key={id} cx={x} cy={y} r="6" fill="#176448" />;
    })}
  </>;
});

export default memo(function WorldMap({ completed, pending, target, showRecords, svgRef }: {
  pending?: WorldRecord["pending"];
  completed: ReadonlySet<string>;
  target?: string;
  showRecords?: boolean;
  svgRef?: Ref<SVGSVGElement>;
}) {
  const unsaved = pending?.size ?? 0;
  const temporary = pending ? [...pending.values()].filter(value => value === "session").length : 0;
  const id = target && ids[target];
  const [x, y, size] = id ? locations[id] : [];
  return (
    <figure className="world-map">
      <svg ref={svgRef} viewBox="0 0 1200 523" role="img" aria-label={target ? `世界地図・出題中の地名は${target}` : "世界地図"}>
        <Land completed={completed} />
        {id && <g fill="#b83b2a">
          <path d={paths[id]} />
          {size < 30 && <circle cx={x} cy={y} r="13" stroke="#fff" strokeWidth="4" />}
          <circle cx={x} cy={y} r="24" stroke="#b83b2a" strokeWidth="5" fill="none" />
        </g>}
      </svg>
      <figcaption>
        {completed.size === total && !unsaved ? "世界一周達成！" : "打ち終えた地名"} {completed.size} / {total}問
        <div role="status" aria-atomic="true">
          {temporary > 0 && <div>{temporary}問はこのタブだけに仮保存</div>}
          {unsaved > temporary && <div>{unsaved - temporary}問は未保存。再読み込みで消えます</div>}
        </div>
        {showRecords && <PlaceRecords completed={completed} />}
      </figcaption>
    </figure>
  );
});
