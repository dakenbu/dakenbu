import { expect, it } from "vitest";
import type { AppBindings } from "../lib/env";
import { temporaryRoutes } from "./temporary";

const config = { mode: "relay", teamCount: 2, teamSize: 10, wordsPerLeg: 20, signupMinutes: 60 } as const;
const create = (options: object, ctx?: ExecutionContext) => temporaryRoutes.fetch(new Request("http://localhost/create", {
  method: "POST", body: JSON.stringify({ method: "link", key: "a".repeat(32), packId: "preset-ja-daily", ...options }),
}), { SESSION_SECRET: crypto.randomUUID() } as AppBindings, ctx);

it("accepts wordsPerLeg only inside a temporary relay configuration", async () => {
  for (const options of [
    { wordsPerLeg: 1 },
    { cup: { size: 4, signupMinutes: 5, replySeconds: 60, wordsPerLeg: 1 } },
    ...["total", "series", "wins"].map(mode => ({ exchange: { ...config, mode } })),
    ...[0, 1.1, 21, null, "10"].map(wordsPerLeg => ({ exchange: { ...config, wordsPerLeg } })),
    { exchange: { ...config, teamCount: 3 } },
  ]) expect((await create(options)).status).toBe(400);
});

it("passes the configuration through and returns the room's actual start cutoff", async () => {
  const startBy = Date.now() + 569000;
  let command;
  const ctx = { exports: {
    TemporaryQuota: { getByName: () => ({ fetch: () => Response.json({ expiresAt: Date.now() + 3720000 }) }) },
    TemporaryLive: { getByName: () => ({ fetch: (_url: string, init: RequestInit) => {
      command = JSON.parse(String(init.body));
      return Response.json({ host: crypto.randomUUID(), startBy });
    } }) },
  } } as unknown as ExecutionContext;
  const response = await create({ exchange: config }, ctx);
  expect(response.status).toBe(201);
  expect(command).toMatchObject({ exchange: config });
  expect(await response.json()).toMatchObject({ startBy });
});
