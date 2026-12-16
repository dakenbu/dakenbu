import { expect, it } from "vitest";
import { type AppBindings, getAppUrl, getSessionSecret, getWebhookEncryptionKey } from "./env";

it.each(["", "https://typing.example.org", "http://localhost.example.org", "http://127.0.0.10"])(
  "requires production secrets even if APP_URL is %s", APP_URL => {
    const env = { APP_URL } as AppBindings;
    expect(() => getSessionSecret(env)).toThrow("SESSION_SECRET");
    expect(() => getWebhookEncryptionKey(env)).toThrow("WEBHOOK_ENCRYPTION_KEY");
  },
);

it.each(["http://localhost:5173", "http://127.0.0.1:5173/"])("keeps development working at %s", APP_URL => {
  const env = { APP_URL } as AppBindings;
  expect(getSessionSecret(env)).toBeTruthy();
  expect(getWebhookEncryptionKey(env)).toBeTruthy();
});

it("uses the request origin when available and never sends localhost links from unconfigured jobs", () => {
  const env = { APP_URL: "" } as AppBindings;
  expect(getAppUrl(env, "https://typing.example.org/path")).toBe("https://typing.example.org");
  expect(() => getAppUrl(env)).toThrow("APP_URL");
});
