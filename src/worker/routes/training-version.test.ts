import { expect, it } from "vitest";
import { trainingVersion } from "virtual:training-course";
import { kanaVersion } from "virtual:kana-training";
import { trainingRoutes } from "./training";

it("serves the same edition identifier as the browser without caching or a room login", async () => {
  const response = await trainingRoutes.request("/training/version");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(trainingVersion).toMatch(/^[0-9a-f]{64}$/);
  expect(kanaVersion).toMatch(/^[0-9a-f]{64}$/);
  expect(await response.json()).toEqual({ version: trainingVersion, kanaVersion });
});
