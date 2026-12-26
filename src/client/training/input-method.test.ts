import { afterEach, expect, it, vi } from "vitest";
import { openMethod, selectMethod } from "./input-method";

const key = "dakenbu_training_method_v1";
const member = { id: "room-member" };
const roomKey = key + ":" + member.id;
const warning = "再読み込みすると、入力方式を選び直す必要があるかもしれません";

const noTab = warning + "。履歴から戻ると、前の入力方式が表示されることがあります";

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

function blockSelection(tab: ReturnType<typeof store>) {
  // Fail both the primary key and the separate marker.
  for (const op of [tab.setItem, tab.removeItem]) {
    op.mockImplementationOnce(unavailable).mockImplementationOnce(unavailable);
  }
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
  const first = JSON.parse(tab.values.get(revision)!).id;
  expect(Number.isSafeInteger(first)).toBe(true);
  shared.values.set(key, "roman");
  expect(selectMethod("personal", "kana").notice).toBeUndefined();
  for (const storage of [tab, shared]) {
    expect(storage.setItem.mock.calls.filter(([name]) => name === key)).toEqual([[key, "kana"], [key, "kana"]]);
  }
  expect([...shared.values]).toEqual([[key, "kana"]]);
  expect(JSON.parse(tab.values.get(revision)!).id).toBeGreaterThan(first);
  expect([...tab.values.keys()]).toEqual([key, revision]);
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
  expect(selectMethod("personal", "kana")).toMatchObject({ method: "kana", notice: noTab });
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
  expect(selectMethod("personal", "kana").notice).toBeUndefined();
});

it("保存先のプロパティ自体を取得できなくても選んだ方式を返す", () => {
  vi.stubGlobal("window", { get localStorage() { return unavailable(); }, get sessionStorage() { return unavailable(); } });
  for (const owner of ["personal", member] as const) {
    expect(openMethod(owner)).toEqual({ method: "roman", notice: warning });
    expect(selectMethod(owner, "kana")).toEqual(owner === "personal"
      ? { method: "kana", notice: noTab, unsaved: true, staleTab: { failedAt: expect.any(Number), clock: expect.any(Number) } }
      : { method: "kana", notice: warning });
  }
});

it("履歴から戻るときは読めた既定を採用し、読めなければ画面の選択を保つ", () => {
  const { tab, shared } = browser();
  shared.values.set(key, "kana");
  tab.setItem.mockImplementationOnce(unavailable);
  expect(openMethod("personal", { method: "roman" })).toEqual({ method: "kana", notice: warning });
  shared.getItem.mockImplementationOnce(unavailable);
  expect(openMethod("personal", { method: "kana" })).toEqual({ method: "kana", notice: warning });
  shared.values.delete(key);
  expect(openMethod("personal", { method: "kana" })).toEqual({ method: "roman" });
});

it.each([null, "roman"])("両方に書けなかった明示選択は履歴の復元時に古い既定（%s）で置き換えない", value => {
  const { tab, shared } = browser();
  if (value) shared.values.set(key, value);
  tab.setItem.mockImplementationOnce(unavailable).mockImplementationOnce(unavailable);
  shared.setItem.mockImplementationOnce(unavailable);
  const choice = selectMethod("personal", "kana");
  expect(openMethod("personal", choice)).toMatchObject({ method: "kana", notice: noTab, unsaved: true });
  expect(tab.setItem).toHaveBeenCalledTimes(2);
  expect(shared.setItem).toHaveBeenCalledTimes(1);
  expect(openMethod("personal").method).toBe("roman"); // Another page pins the default.
  expect(tab.values.get(key)).toBe("roman");
  expect(openMethod("personal", choice)).toEqual(choice);
  selectMethod("personal", "roman");
  expect(openMethod("personal", choice)).toEqual({ method: "roman" });
});

it("古い方式を消せても、タブに方式と控えを書けなければ別タブの既定で置き換えない", () => {
  const { tab, shared } = browser();
  selectMethod("personal", "roman");
  tab.setItem.mockImplementationOnce(unavailable).mockImplementationOnce(unavailable);
  const choice = selectMethod("personal", "kana");
  expect(shared.values.get(key)).toBe("kana");
  expect(tab.values.has(key)).toBe(false);
  shared.values.set(key, "roman");
  expect(openMethod("personal", choice)).toEqual(choice);
  expect(openMethod("personal").method).toBe("roman");
  expect(openMethod("personal", choice)).toEqual(choice);
  selectMethod("personal", "roman");
  expect(openMethod("personal", choice)).toEqual({ method: "roman" });
});

it.each([false, true])("削除もできないタブの古い値で選び直しを取り消さない（既定の保存 %s）", saved => {
  const { tab, shared } = browser();
  tab.values.set(key, "roman");
  shared.values.set(key, "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  tab.removeItem.mockImplementationOnce(unavailable);
  if (!saved) shared.setItem.mockImplementationOnce(unavailable);
  const choice = selectMethod("personal", "kana");
  expect(choice.method).toBe("kana");
  expect(choice.notice).toBe(warning);
  expect(openMethod("personal", choice)).toEqual(choice);
  expect(tab.values.get(key)).toBe("roman");
  expect(shared.values.get(key)).toBe(saved ? "kana" : "roman");
  tab.values.set(key, "kana");
  expect(openMethod("personal", choice)).toEqual({ method: "kana" });
  expect(selectMethod("personal", "roman")).toEqual({ method: "roman" });
});

it.each([false, true])("タブを書き換えられず読み取りも一時停止。復旧後の再選択 %s を見分ける", reselected => {
  const { tab, shared } = browser();
  selectMethod("personal", "roman");
  openMethod("personal");
  blockSelection(tab);
  tab.getItem.mockImplementation(unavailable);
  shared.setItem.mockImplementationOnce(unavailable);
  const failed = selectMethod("personal", "kana");
  tab.getItem.mockImplementation(name => tab.values.get(name) ?? null);
  expect(openMethod("personal", failed)).toEqual(failed);
  if (reselected) {
    selectMethod("personal", "kana");
    selectMethod("personal", "roman");
  }
  expect(openMethod("personal", failed)).toEqual(reselected ? { method: "roman" } : failed);
});

it("古い方式と同じ値をタブで明示的に選び直せば履歴で採用する", () => {
  const { tab, shared } = browser();
  selectMethod("personal", "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  tab.removeItem.mockImplementationOnce(unavailable);
  const choice = selectMethod("personal", "kana");
  expect(shared.values.get(key)).toBe("kana");
  shared.values.set(key, "roman"); // A different tab cannot replace our selection.
  expect(openMethod("personal", choice)).toEqual(choice);
  selectMethod("personal", "roman");
  expect(openMethod("personal", choice)).toEqual({ method: "roman" });
});

const revision = "dakenbu_personal_method_revision_v1";

it("初回から読めない更新番号を復旧後に見つけても再選択とは限らない", () => {
  const { tab, shared } = browser();
  tab.values.set(key, "roman");
  tab.values.set(revision, JSON.stringify({ id: 1, clock: 1 }));
  tab.getItem.mockImplementation(unavailable);
  shared.getItem.mockImplementationOnce(unavailable);
  openMethod("personal");
  blockSelection(tab);
  shared.setItem.mockImplementationOnce(unavailable);
  const current = selectMethod("personal", "kana");
  tab.getItem.mockImplementation(name => tab.values.get(name) ?? null);
  const restored = openMethod("personal", current);
  expect(restored.method).toBe("kana");
  expect(restored.unsaved).toBe(true);
  selectMethod("personal", "roman");
  expect(openMethod("personal", restored)).toEqual({ method: "roman" });
});

it.each([false, true])("番号を更新できないときは保存した方式と古い控えの競合を知らせる（削除不可 %s）", blocked => {
  const { tab, shared } = browser();
  selectMethod("personal", "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  tab.removeItem.mockImplementationOnce(unavailable);
  const current = selectMethod("personal", "kana");
  const initial = tab.values.get(revision);
  if (blocked) tab.removeItem.mockImplementationOnce(unavailable);
  tab.setItem.mockImplementation((k, value) => k === revision ? unavailable() : void tab.values.set(k, value));
  const saved = selectMethod("personal", "roman");
  expect(saved.notice).toMatch(/履歴/);
  expect(saved.unsaved).toBeUndefined();
  expect(openMethod("personal", saved).method).toBe("roman");
  expect([tab, shared].map(s => s.values.get(key))).toEqual(["roman", "roman"]);
  expect(tab.values.get(revision)).toBe(blocked ? initial : undefined);
  if (blocked) expect(openMethod("personal").notice).toMatch(/選び直し/);
  else expect(openMethod("personal").method).toBe("roman");
  expect(openMethod("personal", current).method).toBe(blocked ? "kana" : "roman");
});

it.each(["kana", "roman"] as const)("タブが読めない間は %s のまま、空だと分かれば既定を使う", method => {
  const { tab, shared } = browser();
  const current = selectMethod("personal", method);
  const other = method === "kana" ? "roman" : "kana";
  shared.values.set(key, other);
  tab.getItem.mockImplementationOnce(unavailable);
  expect(openMethod("personal", current)).toEqual({ method, notice: warning });
  tab.values.delete(key);
  expect(openMethod("personal", current)).toEqual({ method: other });
});

it("タブの古い値を残したまま二度戻っても、読み取りの失敗を再選択と取り違えない", () => {
  const { tab } = browser();
  selectMethod("personal", "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  tab.removeItem.mockImplementationOnce(unavailable);
  const current = selectMethod("personal", "kana");
  tab.getItem.mockImplementationOnce(unavailable);
  const first = openMethod("personal", current);
  expect(first).toEqual(current);
  expect(openMethod("personal", first)).toEqual(current);
  selectMethod("personal", "roman");
  expect(openMethod("personal", first)).toEqual({ method: "roman" });
});

it("復元時にタブを読めない間の選択を、別の文書が先に書いた番号で取り消さない", () => {
  const { tab } = browser();
  const earlier = openMethod("personal");
  tab.values.set(revision, JSON.stringify({ id: 1, clock: 1 }));
  tab.getItem.mockImplementation(unavailable);
  openMethod("personal", earlier);
  blockSelection(tab);
  const choice = selectMethod("personal", "kana");
  tab.getItem.mockImplementation(k => tab.values.get(k) ?? null);
  const restored = openMethod("personal", choice);
  expect(restored.method).toBe("kana");
  selectMethod("personal", "roman");
  expect(openMethod("personal", restored).method).toBe("roman");
});

it("更新番号を一度消してから保存した再選択を古い番号と取り違えない", () => {
  const { tab } = browser();
  tab.values.set(revision, JSON.stringify({ id: 1, clock: 1 }));
  tab.values.set(key, "roman");
  tab.setItem.mockImplementationOnce(unavailable);
  const choice = selectMethod("personal", "kana");
  tab.setItem.mockImplementationOnce((k, v) => { tab.values.set(k, v); }).mockImplementationOnce(unavailable);
  selectMethod("personal", "roman");
  expect(tab.values.has(revision)).toBe(false);
  selectMethod("personal", "roman");
  expect(openMethod("personal", choice).method).toBe("roman");
});

for (const method of ["roman", "kana"] as const) {
  it.each([0, 3_600_000, -3_600_000, null])("初回からタブが使えず " + method + " に変更。復帰前の再選択と計時のずれ %s", skew => {
    const { tab } = browser();
    const other = method === "roman" ? "kana" : "roman";
    let time = 4_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => time);
    let offset = 0;
    vi.stubGlobal("performance", { timeOrigin: 0, now: () => time + offset });
    selectMethod("personal", other);
    vi.stubGlobal("window", { sessionStorage: tab, localStorage: store() });
    time += 10;
    tab.getItem.mockImplementation(unavailable);
    blockSelection(tab);
    openMethod("personal");
    const choice = selectMethod("personal", method);
    tab.getItem.mockImplementation(k => tab.values.get(k) ?? null);
    time += 10;
    offset = skew ?? 0;
    if (skew !== null) selectMethod("personal", other);
    offset = 0;
    const back = openMethod("personal", choice);
    // Without the old revision, retain the choice if the clocks disagree.
    expect(back.method).toBe(skew !== null && skew >= 0 ? other : method);
    if (skew === -3_600_000) {
      expect(back.notice).toMatch(/選択が違います/);
      time += 4_000_000;
      expect(openMethod("personal", back)).toEqual(back);
      selectMethod("personal", other);
      expect(openMethod("personal", back)).toEqual({ method: other });
    }
  });
}

it.each(["9007199254740991", "NaN", "1e12", "-1", "123.5",
  JSON.stringify({ id: Number.MAX_SAFE_INTEGER, clock: 1 }),
  JSON.stringify({ id: 5, clock: -1 }), JSON.stringify({ id: 5, clock: 12, fallback: "unknown" }),
])("未確認の更新番号 %s が壊れていれば選び直しとみなさない", invalid => {
  const { tab, shared } = browser();
  tab.values.set(key, "roman");
  tab.values.set(revision, invalid);
  tab.getItem.mockImplementation(unavailable);
  blockSelection(tab);
  openMethod("personal");
  const choice = selectMethod("personal", "kana");
  expect(shared.values.get(key)).toBe("kana");
  tab.getItem.mockImplementation(k => tab.values.get(k) ?? null);
  const restored = openMethod("personal", choice);
  expect(restored).toMatchObject({ method: "kana", notice: noTab });
  expect(openMethod("personal", restored)).toEqual(restored);
  selectMethod("personal", "roman");
  expect(tab.values.get(revision)).not.toBe(invalid);
  expect(openMethod("personal", restored)).toEqual({ method: "roman" });
});

for (const method of ["kana", "roman"] as const) {
  it.each([true, false])("時計を戻しても " + method + " への再選択を失わない（旧番号を把握 %s）", read => {
    const { tab } = browser();
    let now = 1000, elapsed = 10;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("performance", { timeOrigin: 1000, now: () => elapsed++ });
    selectMethod("personal", method);
    now += 100;
    if (!read) {
      tab.getItem.mockImplementation(unavailable);
      tab.removeItem.mockImplementation(unavailable);
      openMethod("personal");
    }
    tab.setItem.mockImplementationOnce(unavailable);
    if (!read) tab.setItem.mockImplementationOnce(unavailable);
    const failed = selectMethod("personal", method === "kana" ? "roman" : "kana");
    tab.getItem.mockImplementation(k => tab.values.get(k) ?? null);
    tab.removeItem.mockImplementation(k => { tab.values.delete(k); });
    now += 100;
    const saved = selectMethod("personal", method);
    now -= 500;
    const back = openMethod("personal", failed);
    if (read) expect(back).toEqual(saved);
    else expect(back).toMatchObject({ method: failed.method, notice: noTab });
    now += 600;
    expect(openMethod("personal", back)).toEqual(saved);
  });
}

for (const method of ["kana", "roman"] as const) {
  const other = method === "kana" ? "roman" : "kana";

  it.each([true, false])("タブの方式だけを書けない2画面で " + method + " の後に同じタブで再選択 %s", sameTab => {
    const { tab, shared } = browser();
    tab.setItem.mockImplementation((k, v) => k === key ? unavailable() : void tab.values.set(k, v));
    const a = selectMethod("personal", method);
    expect(openMethod("personal", a).method).toBe(method);
    if (sameTab) {
      const b = selectMethod("personal", other);
      expect(openMethod("personal", b).method).toBe(other);
    }
    shared.values.set(key, sameTab ? method : other);
    expect(openMethod("personal", a).method).toBe(sameTab ? other : method);
    expect(openMethod("personal").method).toBe(sameTab ? other : method);
  });

  it("時計を戻してから選んだ " + method + " を古い番号で上書きしない", () => {
    const { tab } = browser();
    let now = 2000, elapsed = 10;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("performance", { timeOrigin: 1000, now: () => elapsed++ });
    selectMethod("personal", other);
    now = 1000;
    tab.getItem.mockImplementation(unavailable);
    tab.setItem.mockImplementation(unavailable);
    tab.removeItem.mockImplementation(unavailable);
    openMethod("personal");
    const a = selectMethod("personal", method);
    now = 2100;
    tab.getItem.mockImplementation(k => tab.values.get(k) ?? null);
    const restored = openMethod("personal", a);
    expect(restored.method).toBe(method);
    expect(restored.notice).toMatch(/選択が違います/);
    expect(openMethod("personal", restored)).toEqual(restored);
  });
}

it.each(["roman", "kana"] as const)("タブに %s の控えだけがあり、復元時に一度読めなくても上書きしない", method => {
  const { tab, shared } = browser();
  tab.setItem.mockImplementationOnce(unavailable);
  selectMethod("personal", method);
  const current = openMethod("personal");
  expect(current).toEqual({ method });
  const other = method === "kana" ? "roman" : "kana";
  shared.values.set(key, other);
  const marker = tab.values.get(revision);
  tab.setItem.mockClear();
  for (const history of [true, false]) {
    tab.getItem.mockImplementationOnce(() => null).mockImplementationOnce(unavailable);
    const back = openMethod("personal", history ? current : undefined);
    expect(back).toEqual({ method: history ? method : other, notice: warning });
    expect(tab.setItem).not.toHaveBeenCalled();
    expect(openMethod("personal", back)).toEqual({ method });
    expect(tab.values.get(revision)).toBe(marker);
  }
});

it.each(["kana", "roman"] as const)("タブの方式を読めない場合も、控えを読めれば %s を復元する", method => {
  const { tab, shared } = browser();
  const other = method === "kana" ? "roman" : "kana";
  const current = selectMethod("personal", other);
  tab.setItem.mockImplementationOnce(unavailable);
  selectMethod("personal", method);
  shared.values.set(key, other);
  tab.setItem.mockClear();
  for (const fallback of [true, false]) {
    tab.getItem.mockImplementation(k => fallback && k === revision ? tab.values.get(k)! : unavailable());
    for (const page of [current, undefined]) {
      expect(openMethod("personal", page)).toEqual({ method: fallback ? method : other, notice: warning });
    }
    expect(tab.setItem).not.toHaveBeenCalled();
  }
});

for (const method of ["kana", "roman"] as const) {
  it.each([true, false])("古い方式を消せない別画面から " + method + " を復元。既定の保存 %s", local => {
    const { tab, shared } = browser();
    const original = method === "kana" ? "roman" : "kana";
    const page = selectMethod("personal", original);
    tab.setItem.mockImplementationOnce(unavailable);
    tab.removeItem.mockImplementationOnce(unavailable);
    if (!local) shared.setItem.mockImplementationOnce(unavailable);
    selectMethod("personal", method);
    expect(tab.values.get(key)).toBe(original);
    shared.values.set(key, original);
    expect(openMethod("personal", page).method).toBe(method);
    expect(openMethod("personal").method).toBe(method);
    selectMethod("personal", original);
    expect(openMethod("personal", page)).toEqual({ method: original });
  });
}

for (const method of ["kana", "roman"] as const) {
  const other = method === "kana" ? "roman" : "kana";

  it("更新情報だけが読めないときも保存された " + method + " を復元する", () => {
    const { tab } = browser();
    const page = selectMethod("personal", other);
    selectMethod("personal", method);
    tab.getItem.mockImplementation(k => k === revision ? unavailable() : tab.values.get(k) ?? null);
    expect(openMethod("personal", page)).toEqual({ method, notice: warning });
  });

  it("保存障害が入れ替わり " + method + " と古い控えが残るときは、再読み込みでも選び直せる", () => {
    const { tab } = browser();
    selectMethod("personal", method);
    tab.setItem.mockImplementationOnce(unavailable);
    tab.removeItem.mockImplementationOnce(unavailable);
    selectMethod("personal", other);
    tab.setItem.mockImplementationOnce((k, v) => { tab.values.set(k, v); }).mockImplementationOnce(unavailable);
    tab.removeItem.mockImplementationOnce(unavailable);
    const saved = selectMethod("personal", method);
    expect(saved.notice).toMatch(/再読み込み/);
    expect(openMethod("personal", saved).method).toBe(method);
    expect(openMethod("personal").notice).toMatch(/選び直し/);
    selectMethod("personal", method);
    expect(openMethod("personal")).toEqual({ method });
  });
}
