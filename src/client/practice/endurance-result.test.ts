import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { corrections, minuteMs } from "./endurance-stats";
import { durations, packs, type EnduranceReport } from "./endurance-storage";
import { EnduranceBoard } from "./EndurancePractice";
import { EnduranceResult } from "./EnduranceResult";
import PracticePage, { practicePages } from "./PracticePage";
import { practiceRoute } from "./routes";

const sample = [
  { correct: 180, misses: 6 }, { correct: 188, misses: 5 }, { correct: 185, misses: 5 },
  { correct: 174, misses: 3 }, { correct: 168, misses: 2 },
];
const empty = { correct: 0, misses: 0 };
const result = (overrides: Partial<EnduranceReport> = {}) => renderToStaticMarkup(createElement(EnduranceResult, {
  packTitle: "すべて", onRetry: vi.fn(),
  report: {
    intervals: sample, durationMs: 5 * minuteMs, completed: true, conditionsSaved: true,
    storageError: false, corrections: [], ...overrides,
  },
}));
const plain = (html: string) => html.replace(/<[^>]+>/g, "");

describe("耐久練習の表示", () => {
  it("初回は5分・すべての選択、開始ボタンと記録の管理を表示し、お題は伏せる", async () => {
    await practicePages["/practice/endurance"].preload();
    const stream = await renderToReadableStream(createElement(PracticePage, { route: practiceRoute("/practice/endurance")! }));
    const html = (await new Response(stream).text()).replaceAll("<!-- -->", "");
    expect(durations).toEqual([3, 5, 10]);
    for (const minutes of durations) expect(html).toContain(`aria-pressed="${minutes === 5}">${minutes}分</button>`);
    for (const { id, title } of packs) expect(html).toContain(`aria-pressed="${id === "all"}">${title}</button>`);
    expect(html).not.toMatch(/15分|30分/);
    expect(html).toContain("全1528問をランダムに出題します。一巡するまで同じお題は出ません。");
    expect(html).not.toMatch(/Q\.01|prompt-japanese|prompt-reading|prompt-guide|next-prompt/);
    expect(html).toContain("3秒のカウントダウン後に出題します");
    expect(html).toContain("スタート");
    expect(html).toContain("練習条件・完走記録・応援と残り時間のお知らせの設定を消す");
    expect(html).toContain("キー別の集計を消す");
    expect(plain(html)).toContain("打鍵間隔は10ミリ秒刻みで集計します");
    expect(html).toContain("入力した文章や1打ごとの時刻は保存しません");
    expect(html).not.toMatch(/時間制限なし|苦手克服|週間番付/);
  });

  it("練習中は残り時間と正確率と次のお題を示し、速度とスコアを出さない", () => {
    const words = packs[0].words;
    const html = renderToStaticMarkup(createElement(EnduranceBoard, {
      phase: "playing", timeLeftMs: 60_001, startedAtMs: 0, durationSec: 180, completed: 101, shortcutRef: null,
      word: words[1], nextWord: words[2], words, reading: words[1].reading, typed: "", remaining: "test",
      accuracy: "98.3", score: 5678, kps: "5.0", missFlash: false, imeWarning: false, soundOn: false,
      onStart: vi.fn(), onType: vi.fn(), onIme: vi.fn(), onAbort: vi.fn(), onToggleSound: vi.fn(),
    }));
    expect(html).toContain('aria-valuenow="61" aria-valuetext="01:01"');
    expect(plain(html)).toContain("Q.102");
    expect(plain(html)).toContain("正確率 98.3 %");
    expect(plain(html)).toContain("次" + words[2].display);
    expect(plain(html)).toContain("終了");
    expect(plain(html)).not.toMatch(/打\/秒|スコア|WPM|中断|5,678/);
  });

  it("初回から今回の推移を分析し、同条件の記録がある場合だけ前回比を示す", () => {
    const html = result();
    const text = plain(html);
    expect(text).toContain("5分完走");
    expect(text).toContain("正打が12打減り、正確率は2.0ポイント上がりました。");
    expect(text).toContain("8,544 pt");
    expect(text).toContain("正打数895 打正確率97.7%ミス21 回平均速度2.98 打/秒");
    expect(html).toContain("<title>1分目　180打　ミス6回　96.8%</title>");
    expect(text).not.toMatch(/前回比|打ち直し|おすすめ|苦手克服/);
    expect(html).toContain('href="/practice"');
    expect(text).toContain("もう一度条件を変える自主練に戻る");
    const compared = plain(result({ previous: Array(5).fill({ correct: 180, misses: 6 }) }));
    expect(compared).toContain("前回比 −5打");
    expect(compared).toContain("前回比 ＋0.9ポイント");
  });

  it("完走後の投稿案には今回の記録と耐久練習の公開URLだけを含める", () => {
    vi.stubEnv("APP_URL", "https://typing.example.org");
    vi.stubGlobal("location", new URL("https://local.example.org/practice/endurance?invite=private#memo"));
    try {
      const html = result({ previous: sample });
      expect(plain(html)).toContain("自主練に戻るXで共有結果をコピー");
      const intent = new URL(html.match(/href="(https:\/\/x\.com[^"]+)"/)![1]);
      expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
      expect([...intent.searchParams]).toEqual([["text", [
        "打鍵部の耐久練習「すべての問題集」を5分完走しました！",
        "8,544 pt｜正打数 895打｜正確率 97.7%",
        "#打鍵部",
        "https://typing.example.org/practice/endurance",
      ].join("\n")]]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("長い練習の正確率と前回比では小さな差を残し、スコアは実際の打鍵数で計算する", () => {
    const intervals = [
      { correct: 1364, misses: 3 }, ...[1366, 1368, 1384, 1383, 1375, 1366, 1363, 1357, 1281]
        .map(correct => ({ correct, misses: 0 })),
    ];
    const previous = intervals.map(({ correct }) => ({ correct, misses: 0 }));
    const text = plain(result({ durationMs: 10 * minuteMs, intervals, previous }));
    expect(text).toContain("136,010 pt");
    expect(text).toContain("正確率99.98%前回比 −0.02ポイントミス3 回");
    const improved = plain(result({ durationMs: 10 * minuteMs, intervals: previous, previous: intervals }));
    expect(improved).toContain("正確率100.0%前回比 ＋0.02ポイントミス0 回");
  });

  it("打ち直しの回数と最初の誤打を同じ表に出し、該当キーがなければダッシュにする", () => {
    const html = result({ corrections: corrections({
      ki: { count: 12, firstMiss: { o: 2, u: 1 } },
      ta: { count: 6, firstMiss: { other: 2 } },
    }) });
    expect(plain(html)).toContain("並び打ち直し最初の誤打K → I12回中 3 回O が 2回T → A6回中 2 回—");
    expect(html).toContain("ミスと打ち直しの数え方");
    expect(plain(html)).toContain("同じ位置で何度間違えても、打ち直しは1か所と数えます。");
    expect(plain(html)).toContain("ミスは2回、K → I の打ち直しは1か所です。");
    expect(plain(html)).toContain("打ち直す前に練習が終わった場合は、ミスだけを数えます。");
    expect(html).not.toContain("other");
  });

  it("途中終了では最後の端数を分ごとのグラフや完走比較から分ける", () => {
    const html = result({ completed: false, durationMs: 75_960, intervals: sample.slice(0, 2), previous: sample });
    expect(plain(html)).toContain("途中終了 01:15");
    expect(html).not.toMatch(/Xで共有|結果をコピー|x\.com\/intent/);
    expect(html).toContain("時間ごとの内訳");
    expect(html).toContain("最後の15秒</th><td>188</td><td>5</td><td>97.4%");
    expect(html).not.toMatch(/2分目|前回比|最初の1分|グラフの表示項目/);
    const longer = result({ completed: false, durationMs: 130_001, intervals: sample.slice(0, 3) });
    expect(plain(longer)).toContain("最後の10秒　正打 185打 · ミス 5回");
    expect(longer).toContain("グラフの表示項目");
    expect(longer).not.toMatch(/3分目|前回比|最初の1分/);
    const early = result({ completed: false, durationMs: 1_600, intervals: [empty] });
    expect(plain(early)).toContain("途中終了 00:01");
    expect(early).not.toMatch(/2秒間|1分ごと|前回比|NaN/);
  });

  it("10分の全区間に内訳を用意し、打鍵がない端点は比較しない", () => {
    const intervals = Array.from({ length: 10 }, (_, i) => i === 0 ? empty : { correct: 180, misses: 0 });
    const html = result({ durationMs: 10 * minuteMs, intervals, storageError: true });
    expect(html.match(/scope="row"/g)).toHaveLength(10);
    expect(html).toContain("10分目 180打");
    expect(html).toContain("保存できませんでした");
    expect(html).not.toMatch(/最初の1分|NaN|Infinity/);
    const idle = plain(result({ intervals: Array(5).fill(empty) }));
    expect(idle).toContain("正確率—");
    expect(idle).toContain("打鍵がなかったため");
    expect(idle).not.toMatch(/1分ごとの推移|Xで共有|結果をコピー/);
  });
});

it("かなの打ち直しは Shift と JIS キーのかなで示し、記録票に入力方式を明記する", () => {
  const html = result({ method: "kana", corrections: corrections({
    "BracketLeft/+KeyZ": { count: 4, firstMiss: { KeyZ: 2 } },
    "Space/KeyT": { count: 3, firstMiss: { "+Space": 2 } },
  }, "kana") });
  expect(html).toContain("かな入力（JIS）");
  expect(html).toContain("Shift＋つ");
  expect(html).toContain(">Space</kbd>");
  expect(html).toContain("Shift＋Space");
  expect(html).toContain("P の右隣");
  expect(html).not.toContain("BracketLeft");
  expect(html).not.toContain("K → O");
});
