// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { passageSummary, type Passage } from "./manuscript";
import * as search from "./passage-search";
import PracticePage, { practicePages } from "./PracticePage";
import { longTextPath, passageList, practiceRoute } from "./routes";

const sample: Passage = {
  id: "one", subject: "物理", title: "ＡＩ入門", level: "学部編",
  segments: [{ display: "㍍".repeat(30) + "光", reading: "ひかり" }, { display: "速度" + "後".repeat(60), reading: "そくど" }],
  references: [{ title: "参考書", citation: "出典", url: "https://example.com" }],
};
const other: Passage = { ...sample, id: "two", subject: "情報", segments: [] };
const list = [sample, other].map(passageSummary);
const bodies = search.passageBodies([other, sample]);
const find = (query: string) => search.searchPassages(list, bodies, search.searchTerms(query));

it("空白と要約だけの一致では元の順序と表示を保つ", () => {
  expect(find("　 \t")).toEqual(list);
  expect(find("Ai　学部")).toEqual(list);
  expect(find("物理")).toEqual([list[0]]);
});
it("区間を跨ぎ、要約と本文の全語を照合し、正規化前の位置から抜粋する", () => {
  const results = find(" aＩ　物理 学部 光速 メートル ");
  expect(results).toHaveLength(1);
  expect(results[0].excerpt).toBe("…" + "㍍".repeat(14) + "光速度" + "後".repeat(13) + "…");
  expect(find("情報 光速")).toEqual([]);
});
it("読みと文献、別々の欄をつないだ語は対象外", () => {
  for (const term of ["ひかり", "参考書", "入門物理"]) expect(find(term)).toEqual([]);
});

const original = [...passageList];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  passageList.splice(0, passageList.length, ...original);
});

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(practicePages[longTextPath], "hint").mockImplementation(() => {});
  passageList.splice(0, passageList.length, ...list);
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (path: string) => act(() => root.render(createElement(PracticePage, { route: practiceRoute(path)! })));
  show(longTextPath);
  const input = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  const click = (label: string) => act(() => {
    Array.from(host.querySelectorAll("button")).find(button => button.textContent === label)!.click();
  });
  const links = () => Array.from(host.querySelectorAll("section a"), link => link.getAttribute("href"));
  return { host, input, type, click, links, show, close: () => act(() => root.unmount()) };
}

it("読込中の修正は最新語だけを反映し、クリアと再訪で元の分野順に戻る", async () => {
  let finish!: (value: typeof bodies) => void;
  const pending = new Promise<typeof bodies>(resolve => { finish = resolve; });
  const load = vi.spyOn(search, "loadBodies").mockReturnValue(pending);
  const page = mount();
  try {
    const all = list.map(item => longTextPath + "/" + item.id);
    page.type("　 ");
    expect(page.links()).toEqual(all);
    expect(load).not.toHaveBeenCalled();
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const save = vi.spyOn(Storage.prototype, "setItem");
    page.type("情報");
    page.type("光速");
    expect(page.host.textContent).toContain("読み込み中");
    expect(page.host.textContent).not.toContain("0件");
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => finish(bodies));
    expect(page.links()).toEqual([all[0]]);
    expect(page.host.textContent).toContain("1件");
    expect(page.host.textContent).toContain("光速度");
    page.type("未該当");
    expect(page.host.textContent).toContain("0件です。検索語を変えて");
    expect(page.links()).toEqual([]);
    page.click("クリア");
    expect(page.links()).toEqual(all);
    page.type("情報");
    expect(page.links()).toEqual([all[1]]);
    expect(send).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    page.show("/practice");
    page.show(longTextPath);
    expect(page.input().value).toBe("");
    expect(page.links()).toEqual(all);
  } finally { page.close(); }
});

it("失敗後も入力を保ち、最新語で再試行できる", async () => {
  const load = vi.spyOn(search, "loadBodies").mockRejectedValueOnce(new Error()).mockResolvedValue(bodies);
  const page = mount();
  try {
    await act(async () => { page.type("物理"); });
    expect(page.input().value).toBe("物理");
    page.type("情報");
    expect(page.host.textContent).toContain("本文を読み込めませんでした");
    expect(page.host.textContent).not.toContain("0件");
    await act(async () => { page.click("本文を再読み込み"); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(page.input().value).toBe("情報");
    expect(page.links()).toEqual([longTextPath + "/two"]);
  } finally { page.close(); }
});

it("失敗と再読込中にクリアでき、遅れて届く結果は全件表示を変えない", async () => {
  vi.spyOn(search, "loadBodies").mockRejectedValueOnce(new Error()).mockResolvedValue(bodies);
  const page = mount();
  try {
    await act(async () => { page.type("物理"); });
    page.click("クリア");
    expect(page.links()).toHaveLength(2);
    page.type("情報");
    expect(page.host.textContent).toContain("読み込み中");
    page.click("クリア");
    await act(async () => {});
    expect(page.links()).toHaveLength(2);
    expect(page.input().value).toBe("");
  } finally { page.close(); }
});
