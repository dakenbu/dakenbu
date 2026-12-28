import { Hono } from "hono";
import { z } from "zod";
import { getSignedSession } from "../lib/auth";
import { sha256Base64Url, temporaryKey, temporaryNetworkKey } from "../lib/crypto";
import { getAppUrl, getSessionSecret, getWebhookEncryptionKey, type AppBindings } from "../lib/env";
import { checkRateLimit, getClientIp, peekRateLimit } from "../lib/rate-limit";
import { directoryRequest, statusOnly } from "../live/protocol";
import { ARRIVAL, arrivalOf, liveCommand, deny, pending, reply, type RequestData } from "../live/tournament/protocol";
import { networkBucket } from "./temporary";

export const tournamentLiveRoutes = new Hono<{ Bindings: AppBindings }>();
const socketPolicy = (ip: string) => ({ key: "tournament-socket:" + ip, limit: 300, windowMs: 60_000 });

tournamentLiveRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  const url = new URL(c.req.url);
  const origin = c.req.header("Origin");
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!origin || origin !== url.origin || (!local && origin !== getAppUrl(c.env, c.req.url)) || url.search) {
    return reply(deny());
  }
  if (c.req.method === "GET" && !checkRateLimit(socketPolicy(getClientIp(c))).allowed) return reply(deny("throttled"));
  await next();
});

tournamentLiveRoutes.get("/:tournamentId/socket", async c => {
  const id = c.req.param("tournamentId");
  if (!z.uuid().safeParse(id).success || c.req.header("Upgrade")?.toLowerCase() !== "websocket") return reply(deny());
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  const identity = await getSignedSession(c);
  const headers = new Headers({ Upgrade: "websocket" });
  if (identity) headers.set("X-Live-Identity", encodeURIComponent(JSON.stringify(identity)));
  return exports.TournamentLive.getByName(id).fetch("https://tournament.internal/socket", { headers });
});

tournamentLiveRoutes.post("/", async c => {
  const input = liveCommand.safeParse(await c.req.json().catch(() => null));
  const ip = getClientIp(c);
  const bucket = input.data?.action === "scores" ? "scores" : "control";
  if (!checkRateLimit({ key: "tournament-" + bucket + ":" + ip, limit: 300, windowMs: 60_000 }).allowed) {
    return reply(deny("throttled"));
  }
  if (!input.success) return reply(deny());
  const command = input.data;
  const tournamentId = "invite" in command ? command.invite.split(".")[0] :
    "exchange" in command ? command.exchange.split(".")[0] : command.tournamentId;
  // Bound invalid openings before D1. A successful reservation must also
  // pass the shared, cross-isolate creation quota in the room.
  // Status requests can also consume an operation ID. Keep a separate
  // allowance so that a burst of attempts cannot prevent recovery.
  if ((command.action === "open" || command.action === "open-status") &&
    !checkRateLimit({ key: "tournament-" + command.action + ":" + networkBucket(ip),
      limit: 60, windowMs: 60_000 }).allowed) {
    return reply(deny("throttled"));
  }
  if (command.action === "ticket" && !peekRateLimit(socketPolicy(ip)).allowed) return reply(deny("throttled"));
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  const network = networkBucket(ip);
  const secret = getSessionSecret(c.env);
  try {
    const payload: RequestData = { command, identity: await getSignedSession(c) };
    if (command.action === "open") payload.bucket = await temporaryNetworkKey(network, secret);
    // These two fields carry only verifiers inside the Worker.
    if ("controlProof" in command) command.controlProof = await sha256Base64Url(command.controlProof);
    if ("passcode" in command && command.passcode) {
      const generation = command.action === "open" ? command.generation + 1 : command.generation;
      command.passcode = await temporaryKey("phrase",
        [tournamentId, command.matchId, generation, command.passcode].join("\0"), getWebhookEncryptionKey(c.env));
    }
    let attempt: { window: number; bucket: string; device: string } | undefined;
    if (command.action === "apply" || command.action === "invite") {
      const bucket = await temporaryKey("attempt", network + ":target:tournament:" + tournamentId, secret);
      const device = await temporaryKey("attempt", network + ":device:" + command.screenProof, secret);
      const lookup = await directoryRequest(exports, { op: "lookup", bucket, device });
      if (!lookup.ok) return reply(deny("throttled"));
      const { window } = await lookup.json<{ window: number }>();
      attempt = { window, bucket, device };
    }
    const response = await exports.TournamentLive.getByName(tournamentId).fetch("https://tournament.internal/command", {
      method: "POST", body: JSON.stringify(payload),
      headers: command.action === "scores" || command.action === "withdraw" ?
        { [ARRIVAL]: JSON.stringify(arrivalOf(command)) } : undefined,
    });
    if (attempt && response.status === 200) {
      c.executionCtx.waitUntil(directoryRequest(exports, { op: "accepted", ...attempt }).then(statusOnly).catch(() => {}));
    }
    return response;
  } catch {
    return reply(pending());
  }
});
