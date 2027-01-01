import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const reads = [
  ["demo", () => api.getDemoPacks()], ["identity", () => api.getMe()],
  ["list", () => api.listRooms()], ["detail", () => api.getRoomDetail("lab")],
] as const;

it.each(reads)("bounds the %s response body even when it ignores abort", async (_, load) => {
  vi.useFakeTimers();
  let release!: (value: unknown) => void;
  const body = new Promise(resolve => { release = resolve; });
  const send = vi.fn((_path: string, _init: RequestInit) => Promise.resolve({ ok: true, json: () => body }));
  vi.stubGlobal("fetch", send);
  const failed = expect(load()).rejects.toThrow("unconfirmed");
  await vi.advanceTimersByTimeAsync(14_999);
  expect(send.mock.calls[0][1].signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
  release({ rooms: [], packs: [], user: null });
  expect(send).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(reads)("rejects an incomplete %s success instead of showing an empty or signed-out view", async (_, load) => {
  vi.stubGlobal("fetch", async () => Response.json({
    user: {}, rooms: [{}], room: { id: "lab" }, packs: [{ id: "a", title: "A", words: [null] }],
  }));
  await expect(load()).rejects.toThrow("unconfirmed");
});

it("discards a response that arrives after a delayed timer, including a late HTTP refusal", async () => {
  for (const status of [200, 401]) {
    const time = vi.spyOn(performance, "now").mockReturnValue(0);
    vi.stubGlobal("fetch", async () => {
      time.mockReturnValue(15_000);
      return Response.json(status === 200 ? { user: null } : { error: "late" }, { status });
    });
    await expect(api.getMe()).rejects.toThrow("unconfirmed");
    time.mockRestore();
  }
});

it("cancels a stale list immediately and never starts a request with an expired signal", async () => {
  vi.useFakeTimers();
  const send = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", send);
  const controller = new AbortController();
  const old = api.listRooms(controller.signal);
  controller.abort();
  await expect(old).rejects.toThrow();
  await expect(api.listRooms(controller.signal)).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("requires a usable room, member, or explicit acknowledgement before accepting a write", async () => {
  const send = vi.fn(async () => Response.json({ room: { id: "a" }, member: { id: "b" }, ok: false }));
  vi.stubGlobal("fetch", send);
  await expect(api.createRoom({ name: "Lab", createRequest: "a".repeat(32) })).rejects.toThrow();
  await expect(api.joinRoom("lab", { nickname: "A", joinRequest: "b".repeat(32) })).rejects.toThrow();
  await expect(api.saveNotifications("lab", { version: "", enabled: false })).rejects.toThrow();
  await expect(api.deletePack("lab", "z", "", 0)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(4);
});

const trainingPass = { examId: "test5", guided: false, correctKeys: 40, missKeys: 0, anonymousToken: "test" };

it.each(["saved", "known", "upgraded", "sent", "skipped", "failed"])("合格保存の正規応答 %s を通知結果とともに返す", async status => {
  const send = vi.fn(async () => Response.json({ status }));
  vi.stubGlobal("fetch", send);
  await expect(api.saveTrainingPass("lab", trainingPass)).resolves.toEqual({ status });
  expect(send).toHaveBeenCalledExactlyOnceWith("/api/r/lab/training/passes",
    expect.objectContaining({ method: "POST", keepalive: true, body: JSON.stringify(trainingPass) }));
});

it.each([{}, { status: "saving" }, { status: ["known"] }, { status: "other" }, { status: null }])(
  "合格保存の応答が不明なら記録済みとせず、一度だけ送る %#", async body => {
    const send = vi.fn(async () => Response.json(body));
    vi.stubGlobal("fetch", send);
    await expect(api.saveTrainingPass("lab", trainingPass)).rejects.toThrow("unconfirmed");
    expect(send).toHaveBeenCalledOnce();
  },
);

it("合格保存で処理待ちと本人確認の失敗を区別し、自動では送らない", async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ status: "saved" }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ error: "入室し直してください。" }, { status: 401 }));
  vi.stubGlobal("fetch", send);
  await expect(api.saveTrainingPass("lab", trainingPass)).rejects.toThrow("unconfirmed");
  await expect(api.saveTrainingPass("lab", trainingPass)).rejects.toMatchObject({ status: 401 });
  expect(send).toHaveBeenCalledTimes(2);
});

it("ルームの本人の同じ力だめしだけを照会し、別人や不確かな結果を採用しない", async () => {
  const query = { memberId: "member", anonymousToken: "test", examId: "test5" };
  const found = { memberId: "member", examId: "test5", guided: false };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(found))
    .mockResolvedValueOnce(Response.json({ ...found, guided: null }))
    .mockResolvedValueOnce(Response.json({ ...found, examId: "test4" }))
    .mockResolvedValueOnce(Response.json({ ...found, memberId: "other" }))
    .mockResolvedValueOnce(Response.json({ ...found, guided: "false" }))
    .mockResolvedValueOnce(Response.json(found, { status: 202 }));
  vi.stubGlobal("fetch", fetch);
  expect(await api.checkTrainingPass("lab", query)).toBe(false);
  expect(await api.checkTrainingPass("lab", query)).toBeNull();
  for (let i = 0; i < 4; i++) await expect(api.checkTrainingPass("lab", query)).rejects.toThrow("unconfirmed");
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(fetch.mock.calls.every(([path, options]) => path === "/api/r/lab/training/passes/check" &&
    options.body === JSON.stringify(query) && options.cache === "no-store" && options.redirect === "error")).toBe(true);
});
