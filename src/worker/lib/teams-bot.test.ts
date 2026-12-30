import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "./crypto";
import {
  clearTeamsBotCaches,
  extractChannelConversationId,
  generateTeamsLinkCode,
  isAllowedTeamsServiceUrl,
  parseTeamsBotCommand,
  verifyBotFrameworkJwt,
} from "./teams-bot";
import { dispatchRoomWebhook } from "./webhook";

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createSignedJwt(params: {
  privateKey: CryptoKey;
  kid: string;
  payload: Record<string, unknown>;
}): Promise<string> {
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: params.kid }));
  const body = toBase64Url(JSON.stringify(params.payload));
  const signingInput = new TextEncoder().encode(`${header}.${body}`);
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", params.privateKey, signingInput),
  );
  return `${header}.${body}.${toBase64Url(sig)}`;
}

describe("Teams Bot helpers", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    clearTeamsBotCaches();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(globalThis.fetch).toBe(originalFetch);
  });

  it("allows official Bot Framework / Teams service URLs and blocks SSRF targets", () => {
    expect(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net/jp/")).toBe(true);
    expect(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net/amer")).toBe(true);
    expect(isAllowedTeamsServiceUrl("https://smba.botframework.com/")).toBe(true);

    expect(isAllowedTeamsServiceUrl("http://smba.trafficmanager.net/jp/")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net:8443/jp/")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://user@smba.trafficmanager.net/jp/")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net/jp/?a=1")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net.evil.com/jp/")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://169.254.169.254/latest/meta-data/")).toBe(false);
  });

  it("extracts channel conversation id without thread messageid suffix", () => {
    expect(
      extractChannelConversationId({
        conversation: { id: "19:abc123@thread.tacv2;messageid=1700000000000" },
      }),
    ).toBe("19:abc123@thread.tacv2");

    expect(
      extractChannelConversationId({
        conversation: { id: "19:abc123@thread.tacv2;messageid=1700000000000" },
        channelData: { channel: { id: "19:channel-id@thread.tacv2" } },
      }),
    ).toBe("19:channel-id@thread.tacv2");
  });

  it("parses Teams Bot commands with mentions and Japanese/English aliases", () => {
    expect(parseTeamsBotCommand("<at>打鍵部</at> link dkb-123456")).toEqual({
      type: "link",
      code: "DKB-123456",
    });
    expect(parseTeamsBotCommand("<at>打鍵部</at>\u3000連携\u3000DKB-987654")).toEqual({
      type: "link",
      code: "DKB-987654",
    });
    expect(parseTeamsBotCommand("<at>打鍵部</at> DKB-000123")).toEqual({
      type: "link",
      code: "DKB-000123",
    });
    expect(parseTeamsBotCommand("<at>打鍵部</at> help")).toEqual({ type: "help" });
    expect(parseTeamsBotCommand("ヘルプ")).toEqual({ type: "help" });
    expect(parseTeamsBotCommand("<at>打鍵部</at> status")).toEqual({ type: "status" });
    expect(parseTeamsBotCommand("<at>打鍵部</at> 状態")).toEqual({ type: "status" });
    expect(parseTeamsBotCommand("<at>打鍵部</at> unlink")).toEqual({ type: "unlink" });
    expect(parseTeamsBotCommand("<at>打鍵部</at> 解除")).toEqual({ type: "unlink" });
    expect(parseTeamsBotCommand("<at>打鍵部</at> こんにちは")).toEqual({
      type: "unknown",
      text: "こんにちは",
    });
  });

  it("generates DKB-XXXXXX link codes", () => {
    const code = generateTeamsLinkCode();
    expect(code).toMatch(/^DKB-[0-9]{6}$/);
  });

  it("verifies Bot Framework RS256 JWTs and rejects invalid claims/signatures", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pubJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("openidconfiguration")) {
        return new Response(JSON.stringify({ jwks_uri: "https://login.botframework.com/v1/keys" }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({ keys: [{ ...pubJwk, kid: "test-key-1" }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const nowMs = 1_750_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const appId = "11111111-2222-3333-4444-555555555555";

    const validJwt = await createSignedJwt({
      privateKey: keyPair.privateKey,
      kid: "test-key-1",
      payload: {
        iss: "https://api.botframework.com",
        aud: appId,
        nbf: nowSec - 60,
        exp: nowSec + 3600,
        serviceurl: "https://smba.trafficmanager.net/jp/",
      },
    });

    expect(
      await verifyBotFrameworkJwt({
        authHeader: `Bearer ${validJwt}`,
        expectedAppId: appId,
        expectedServiceUrl: "https://smba.trafficmanager.net/jp",
        nowMs,
        fetchImpl: mockFetch,
      }),
    ).toEqual({ valid: true });

    // Wrong audience
    expect(
      await verifyBotFrameworkJwt({
        authHeader: `Bearer ${validJwt}`,
        expectedAppId: "99999999-2222-3333-4444-555555555555",
        expectedServiceUrl: "https://smba.trafficmanager.net/jp",
        nowMs,
        fetchImpl: mockFetch,
      }),
    ).toEqual({ valid: false, reason: "invalid_audience" });

    // Missing serviceurl claim when expectedServiceUrl is provided
    const missingServiceUrlJwt = await createSignedJwt({
      privateKey: keyPair.privateKey,
      kid: "test-key-1",
      payload: {
        iss: "https://api.botframework.com",
        aud: appId,
        nbf: nowSec - 60,
        exp: nowSec + 3600,
      },
    });
    expect(
      await verifyBotFrameworkJwt({
        authHeader: `Bearer ${missingServiceUrlJwt}`,
        expectedAppId: appId,
        expectedServiceUrl: "https://smba.trafficmanager.net/jp",
        nowMs,
        fetchImpl: mockFetch,
      }),
    ).toEqual({ valid: false, reason: "missing_service_url" });

    // Service URL mismatch
    expect(
      await verifyBotFrameworkJwt({
        authHeader: `Bearer ${validJwt}`,
        expectedAppId: appId,
        expectedServiceUrl: "https://smba.trafficmanager.net/amer",
        nowMs,
        fetchImpl: mockFetch,
      }),
    ).toEqual({ valid: false, reason: "service_url_mismatch" });

    // Expired token
    expect(
      await verifyBotFrameworkJwt({
        authHeader: `Bearer ${validJwt}`,
        expectedAppId: appId,
        expectedServiceUrl: "https://smba.trafficmanager.net/jp",
        nowMs: nowMs + 5_000_000,
        fetchImpl: mockFetch,
      }),
    ).toEqual({ valid: false, reason: "token_expired" });

    // Tampered signature
    expect(
      await verifyBotFrameworkJwt({
        authHeader: `Bearer ${validJwt.slice(0, -4)}AAAA`,
        expectedAppId: appId,
        expectedServiceUrl: "https://smba.trafficmanager.net/jp",
        nowMs,
        fetchImpl: mockFetch,
      }),
    ).toEqual({ valid: false, reason: "invalid_signature" });
  });

  it.each(["accepted", "auth", "lost"])("uses the Teams Connector only after authentication (%s)", async outcome => {
    const encryptionKey = "test-secret-key-for-teams-bot-0123456789";
    const encryptedUrl = await encryptSecret(
      JSON.stringify({
        serviceUrl: "https://smba.trafficmanager.net/jp/",
        conversationId: "19:abc123@thread.tacv2",
        tenantId: "tenant-1",
      }),
      encryptionKey,
    );

    const insertedLogs: unknown[] = [];
    const fakeDb = {
      query: {
        roomWebhooks: {
          findFirst: async () => ({
            provider: "teams_bot",
            encryptedUrl,
            enabled: 1,
          }),
        },
      },
      insert: () => ({
        values: async (row: unknown) => {
          insertedLogs.push(row);
        },
      }),
    } as unknown as Parameters<typeof dispatchRoomWebhook>[0]["db"];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("login.microsoftonline.com")) {
        if (outcome === "auth") return new Response("", { status: 401 });
        return new Response(JSON.stringify({ access_token: "bot-access-token", expires_in: 3600 }), {
          status: 200,
        });
      }
      if (outcome === "lost") throw new TypeError("offline");
      return new Response(JSON.stringify({ id: "activity-1" }), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await dispatchRoomWebhook({
      db: fakeDb,
      encryptionKey,
      teamsBot: {
        appId: "app-1",
        appPassword: "secret-1",
        tenantId: "tenant-host",
        catalogAppId: "app-1",
      },
      roomId: "room-1",
      bypassRateLimit: true,
      event: {
        type: "test",
        roomName: "テスト研究室",
        roomUrl: "https://typing.example.org/r/lab",
      },
    });

    if (outcome === "auth") {
      expect(res).toEqual({ ok: false, error: expect.stringContaining("認証") });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(insertedLogs).toHaveLength(0);
      return;
    }
    if (outcome === "lost") {
      expect(res).toMatchObject({ ok: false, code: "delivery_unconfirmed" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(insertedLogs).toHaveLength(0);
      return;
    }
    expect(res).toEqual({ ok: true });
    expect(insertedLogs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      "https://smba.trafficmanager.net/jp/v3/conversations/19%3Aabc123%40thread.tacv2/activities",
    );
  });
});
