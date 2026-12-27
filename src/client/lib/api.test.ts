import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const reads = [["demo", () => api.getDemoPacks()]] as const;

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
