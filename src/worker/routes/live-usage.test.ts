import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { LIVE_BUSY } from "../../shared/room-live";
import type { AppBindings } from "../lib/env";
import { clearRateLimits, recordRateLimitHit } from "../lib/rate-limit";
import { liveRoutes } from "./live";

afterEach(() => {
  clearRateLimits();
  vi.unstubAllGlobals();
});

it.each(["temporary", "regular"])("distinguishes a %s control limit from a refused WebSocket upgrade", async kind => {
  const app = new Hono<{ Bindings: AppBindings }>().route("/api", liveRoutes);
  const ip = "192.0.2.10";
  const temporary = kind === "temporary";
  const base = temporary ? "/api/live/" : "/api/r/lab/live/";
  const origin = "https://example.test";
  const observeLive = vi.fn(async () => {});
  const env = { APP_URL: origin, observeLive } as unknown as AppBindings;
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const headers = { Origin: origin, "CF-Connecting-IP": ip };
  const close = vi.fn();
  vi.stubGlobal("WebSocketPair", class {
    0 = {};
    1 = { accept() {}, close };
  });
  // Node's standard Response will not construct a switching-protocols response.
  vi.stubGlobal("Response", class extends Response {
    constructor(body: BodyInit | null, init: ResponseInit & { webSocket?: WebSocket }) {
      super(body, init?.status === 101 ? { status: 200 } : init);
      if (init?.webSocket) Object.defineProperty(this, "status", { value: 101 });
    }
  });
  for (const bucket of ["control", "socket"]) {
    const key = `${temporary ? "temp" : "live"}-${bucket}:${ip}`;
    for (let i = 0; i < 300; i++) recordRateLimitHit({ key, windowMs: 60_000 });
  }
  const create = await app.request(origin + base + "create", { headers, method: "POST" }, env, ctx);
  expect(create.status).toBe(429);
  const socket = base + (temporary ? "aaaaaaaaaaaaaaaaaaaaaa/" : "") + "socket";
  const res = await app.request(origin + socket, { headers: { ...headers, Upgrade: "websocket" } }, env, ctx);
  expect(res.status).toBe(101);
  expect(close).toHaveBeenCalledWith(LIVE_BUSY, "busy");
  expect(observeLive).toHaveBeenCalledTimes(2);
  for (const [index, reason] of ["creation", "network"].entries()) {
    expect(observeLive).toHaveBeenNthCalledWith(index + 1, kind, [
      { type: "quality", day: expect.any(Number), reason, count: 1 },
    ]);
  }
});
