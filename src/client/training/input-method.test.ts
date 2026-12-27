import { afterEach, expect, it, vi } from "vitest";
import { openMethod, restorePersonalMethod, selectMethod } from "./input-method";

const key = "dakenbu_training_method_v1";
const member = { id: "room-member" };
const roomKey = key + ":" + member.id;
const warning = "再読み込みしたり、履歴から戻ったりすると、入力方式を選び直す必要があるかもしれません";

function unavailable(): never { throw new Error("storage unavailable"); }

function store() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: vi.fn((name: string) => values.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => { values.set(name, value); }),
    removeItem: vi.fn((name: string) => { values.delete(name); }),
  };
}

function browser() {
  const tab = store(), shared = store();
  vi.stubGlobal("window", { sessionStorage: tab, localStorage: shared });
  return { tab, shared };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("初めて開いた英字もタブに控え、別タブの変更を読み戻さない", () => {
  const { tab, shared } = browser();
  expect(openMethod("personal")).toEqual({ method: "roman" });
  expect(tab.values.get(key)).toBe("roman");
  expect(shared.setItem).not.toHaveBeenCalled();
  shared.values.set(key, "kana");
  expect(openMethod("personal")).toEqual({ method: "roman" });
  expect(shared.getItem).toHaveBeenCalledTimes(1);
  expect(tab.setItem).toHaveBeenCalledTimes(1);
  expect(shared.values.get(key)).toBe("kana");
});

it.each(["unknown", "", "KANA", '"kana"'])("未知の値 %j を無視し、個人の既定を勝手に書き換えない", invalid => {
  const { tab, shared } = browser();
  tab.values.set(key, invalid);
  shared.values.set(key, "kana");
  expect(openMethod("personal")).toEqual({ method: "kana" });
  expect(tab.values.get(key)).toBe("kana");
  tab.values.clear();
  shared.values.set(key, invalid);
  expect(openMethod("personal")).toEqual({ method: "roman" });
  expect(shared.values.get(key)).toBe(invalid);
});

it("個人では選び直すたびに両方の保存先に1語だけ書く", () => {
  const { tab, shared } = browser();
  selectMethod("personal", "kana");
  shared.values.set(key, "roman");
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana" });
  for (const storage of [tab, shared]) {
    expect(storage.setItem.mock.calls).toEqual([[key, "kana"], [key, "kana"]]);
    expect([...storage.values]).toEqual([[key, "kana"]]);
  }
  selectMethod("personal", "roman");
  expect(openMethod("personal").method).toBe("roman");
  expect(shared.values.get(key)).toBe("roman");
});

it("ルームは参加者IDごとにタブだけを使い、個人の選択や同名の別人と混ぜない", () => {
  const { tab, shared } = browser();
  const first = { ...member, nickname: "同名", anonymousToken: "test-only" };
  tab.values.set(key, "kana");
  shared.values.set(roomKey, "kana");
  expect(openMethod(first)).toEqual({ method: "roman" });
  expect(tab.setItem).not.toHaveBeenCalled();
  selectMethod(first, "kana");
  expect(openMethod({ ...first, id: "another" }).method).toBe("roman");
  expect(openMethod(member)).toEqual({ method: "kana" });
  expect([...tab.values]).toEqual([[key, "kana"], [roomKey, "kana"]]);
  expect(shared.getItem).not.toHaveBeenCalled();
  expect(shared.setItem).not.toHaveBeenCalled();
});

it("ルームでは未知の方式をそのまま残して英字を表示し、個人用は参照しない", () => {
  const { tab, shared } = browser();
  tab.values.set(roomKey, "unknown");
  tab.values.set(key, "kana");
  shared.values.set(key, "kana");
  expect(openMethod(member)).toEqual({ method: "roman" });
  expect(tab.getItem.mock.calls).toEqual([[roomKey]]);
  expect(shared.getItem).not.toHaveBeenCalled();
  expect(tab.setItem).not.toHaveBeenCalled();
  expect(tab.values.get(roomKey)).toBe("unknown");
});

it.each(["", "  "])("未確定の参加者ID %j は個人用を含めて読み書きしない", id => {
  const { tab, shared } = browser();
  openMethod({ id });
  selectMethod({ id }, "kana");
  for (const storage of [tab, shared]) {
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  }
});

it("タブだけ一時的に読めなくてもブラウザーを参照でき、前の値も壊さない", () => {
  const { tab, shared } = browser();
  tab.values.set(key, "roman");
  shared.values.set(key, "kana");
  tab.getItem.mockImplementationOnce(unavailable);
  expect(openMethod("personal")).toEqual({ method: "kana", notice: warning });
  expect(tab.setItem).not.toHaveBeenCalled();
  expect(shared.setItem).not.toHaveBeenCalled();
  expect(openMethod("personal")).toEqual({ method: "roman" });
});

it("個人の既定を読めないとき、仮表示の英字をタブに固定しない", () => {
  const { tab, shared } = browser();
  shared.values.set(key, "kana");
  shared.getItem.mockImplementationOnce(unavailable);
  expect(openMethod("personal")).toEqual({ method: "roman", notice: warning });
  expect(tab.setItem).not.toHaveBeenCalled();
  expect(openMethod("personal")).toEqual({ method: "kana" });
});

it("初期表示で控えに失敗しても削除せず、本人の選択で失敗したときだけ古い値を消す", () => {
  const { tab, shared } = browser();
  tab.setItem.mockImplementation(unavailable);
  expect(openMethod("personal")).toEqual({ method: "roman", notice: warning });
  expect(tab.removeItem).not.toHaveBeenCalled();
  tab.values.set(key, "roman");
  tab.values.set(roomKey, "roman");
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana", notice: warning });
  expect(tab.removeItem.mock.calls).toEqual([[key]]);
  expect([...tab.values]).toEqual([[roomKey, "roman"]]);
  expect(shared.values.get(key)).toBe("kana");
  tab.setItem.mockReset();
  expect(openMethod("personal")).toEqual({ method: "kana" });
});

it("タブの削除も失敗した場合は古い選択が残り、押し直したときに復旧する", () => {
  const { tab, shared } = browser();
  tab.values.set(roomKey, "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  tab.removeItem.mockImplementationOnce(unavailable);
  expect(selectMethod(member, "kana")).toEqual({ method: "kana", notice: warning });
  expect(tab.removeItem).toHaveBeenCalledWith(roomKey);
  expect(openMethod(member).method).toBe("roman");
  expect(selectMethod(member, "kana").notice).toBeUndefined();
  expect(openMethod(member).method).toBe("kana");
  expect(shared.setItem).not.toHaveBeenCalled();
});

it("個人の既定だけを書けないときは、タブには保存できたと伝える", () => {
  const { tab, shared } = browser();
  shared.setItem.mockImplementationOnce(unavailable);
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana", notice: "このタブでのみ入力方式を覚えました" });
  expect(tab.values.get(key)).toBe("kana");
  expect(shared.values.size).toBe(0);
  expect(openMethod("personal")).toEqual({ method: "kana" });
  expect(selectMethod("personal", "kana").notice).toBeUndefined();
});

it("保存先のプロパティ自体を取得できなくても選んだ方式を返す", () => {
  vi.stubGlobal("window", { get localStorage() { return unavailable(); }, get sessionStorage() { return unavailable(); } });
  for (const owner of ["personal", member] as const) {
    expect(openMethod(owner)).toEqual({ method: "roman", notice: warning });
    expect(selectMethod(owner, "kana")).toEqual({ method: "kana", notice: warning });
  }
  expect(restorePersonalMethod({ method: "kana" })).toEqual({ method: "kana", notice: warning });
});

it("タブの書き込みも削除も失敗したら今はかなを使い、再読み込み時は残った英字を使う", () => {
  const { tab, shared } = browser();
  tab.values.set(key, "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  tab.removeItem.mockImplementationOnce(unavailable);
  const choice = selectMethod("personal", "kana");
  expect(choice).toEqual({ method: "kana", notice: warning });
  expect(tab.removeItem.mock.calls).toEqual([[key]]);
  expect(shared.values.get(key)).toBe("kana");
  expect(restorePersonalMethod(choice)).toEqual({ method: "roman" });
  expect(openMethod("personal")).toEqual({ method: "roman" });
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana" });
  expect(openMethod("personal")).toEqual({ method: "kana" });
});

it("両方に書けないときも画面の選択を返し、同じ方式を押し直すと保存し直せる", () => {
  const { tab, shared } = browser();
  for (const storage of [tab, shared]) storage.setItem.mockImplementationOnce(unavailable);
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana", notice: warning });
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana" });
  for (const storage of [tab, shared]) expect(storage.values.get(key)).toBe("kana");
});

it.each([null, "unknown", "roman", "kana"])("履歴復帰はタブの値 %j だけを読み、有効な方式がなければ画面の選択を保つ", stored => {
  const { tab, shared } = browser();
  if (stored !== null) tab.values.set(key, stored);
  shared.values.set(key, "roman");
  const current = { method: "kana", notice: warning } as const;
  expect(restorePersonalMethod(current)).toEqual(stored === "kana" || stored === "roman" ? { method: stored } : current);
  expect(tab.getItem.mock.calls).toEqual([[key]]);
  expect(shared.getItem).not.toHaveBeenCalled();
  for (const storage of [tab, shared]) {
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  }
});

it("履歴復帰時にタブを読めなければ画面の選択を保ち、次の復帰で読み直す", () => {
  const { tab, shared } = browser();
  tab.values.set(key, "roman");
  tab.getItem.mockImplementationOnce(unavailable);
  const choice = restorePersonalMethod({ method: "kana" });
  expect(choice).toEqual({ method: "kana", notice: warning });
  expect(restorePersonalMethod(choice)).toEqual({ method: "roman" });
  expect(shared.getItem).not.toHaveBeenCalled();
  expect(tab.setItem).not.toHaveBeenCalled();
});

it("旧版の控えを初期表示・履歴復帰・保存で読み書きせず、進捗にも触れない", () => {
  const { tab, shared } = browser();
  const legacyKey = "dakenbu_personal_method_revision_v1";
  const legacy = JSON.stringify({ id: 1, clock: 1, fallback: "kana", replaces: "roman" });
  tab.values.set(legacyKey, legacy);
  shared.values.set("dakenbu_training_jis_kana_v1", "progress");
  expect(openMethod("personal")).toEqual({ method: "roman" });
  expect(restorePersonalMethod({ method: "kana" })).toEqual({ method: "roman" });
  expect(selectMethod("personal", "kana")).toEqual({ method: "kana" });
  for (const storage of [tab, shared]) {
    for (const op of [storage.getItem, storage.setItem, storage.removeItem]) {
      for (const [name] of op.mock.calls) expect(name).toBe(key);
    }
  }
  expect(tab.values.get(legacyKey)).toBe(legacy);
  expect(shared.values.get("dakenbu_training_jis_kana_v1")).toBe("progress");
});
