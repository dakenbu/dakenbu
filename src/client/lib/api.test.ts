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
