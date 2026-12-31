import additions from "../../data/classics/ogura.json";
import pilot from "../../data/classics/pilot.json";

export type OguraPoem = (typeof additions)[number];

export const ogura: readonly OguraPoem[] = [...pilot, ...additions];

const upperReadings = ogura.map(poem =>
  poem.segments.slice(0, 3).map(segment => segment.reading).join(""),
);

/** 全100首の入力用ひらがなで求める決まり字。競技用ではない。 */
export function kimariji(number: number): string {
  const upper = upperReadings[number - 1];
  if (!upper) throw new RangeError(`歌番号が範囲外です（${number}）`);
  for (let length = 1; length <= upper.length; length++) {
    const prefix = upper.slice(0, length);
    if (!upperReadings.some((other, i) => i !== number - 1 && other.startsWith(prefix))) {
      return prefix;
    }
  }
  throw new Error(`第${number}番を上の句で識別できません`);
}
