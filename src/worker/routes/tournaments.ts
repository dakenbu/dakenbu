import { Hono, type Context } from "hono";
import { z } from "zod";
import { expectedUserId, tournamentCommand, tournamentCreation, tournamentInput } from "../../shared/tournament/validation";
import { PURPOSE_LIMIT, type OrganizerRequest } from "../../shared/tournament/organizer";
import { checkRateLimit } from "../lib/rate-limit";
import { organizerAccess } from "../tournament/organizers";
import { getSignedSession } from "../lib/auth";
import type { AppBindings } from "../lib/env";
import { queueOrganizerEmail } from "../lib/organizer-email";
import { queueTournamentNotices } from "../lib/tournament-maintenance";
import { deleteTournament } from "../tournament/lifecycle";
import { createTournament, updateTournament } from "../tournament/management";
import { readOwned } from "../tournament/queries";

type RequestContext = Context<{ Bindings: AppBindings }>;
export const tournamentRoutes = new Hono<{ Bindings: AppBindings }>();
const errors = {
  invalid: [400, "入力内容を確認してください。"],
  unauthenticated: [401, "ログインしてください。"],
  "approval-required": [403, "大会を運営するには、管理画面から申請して承認を受けてください。"],
  "reload-required": [409, "ページを再読み込みしてから、もう一度大会を作成してください。"],
  "account-changed": [409, "ログイン中のアカウントが変わりました。管理画面を開き直してください。"],
  "application-changed": [409, "申請の状態が変わりました。最新の状態をご確認ください。"],
  "too-many": [429, "しばらく待ってから操作してください。"],
  "not-found": [404, "大会が見つからないか、閲覧期限を過ぎています。"],
  conflict: [409, "大会または試合の状態が変わりました。最新の内容を確認してください。"],
  unconfirmed: [503, "処理の結果を確認できませんでした。最新の状態を確認してください。"],
} as const;
function error(c: RequestContext, code: keyof typeof errors) {
  const [status, message] = errors[code];
  return c.json({ code, error: message }, status);
}

const application = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("apply"), expectedUserId, previous: z.uuid().nullable(),
    purpose: z.string().trim().min(1).max(PURPOSE_LIMIT).refine(text =>
      !/[\p{Cc}\p{Bidi_Control}]/u.test(text) && /[\p{L}\p{N}]/u.test(text)) }),
  z.strictObject({ op: z.literal("withdraw"), expectedUserId, applicationId: z.uuid() }),
]) satisfies z.ZodType<OrganizerRequest>;

tournamentRoutes.on(["GET", "POST"], "/organizer", async c => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  try {
    const identity = await getSignedSession(c);
    if (!identity) return error(c, "unauthenticated");
    let command: OrganizerRequest | undefined;
    if (c.req.method === "POST") {
      const input = application.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return error(c, "invalid");
      if (input.data.expectedUserId !== identity.userId) return error(c, "account-changed");
      // Reaching the application limit must never prevent a withdrawal.
      if (input.data.op === "apply" &&
          !checkRateLimit({ key: "organizer-apply:" + identity.userId, limit: 12, windowMs: 60_000 }).allowed) {
        return error(c, "too-many");
      }
      command = input.data;
    }
    const { access, changed } = await organizerAccess(c.env.DB, identity, command);
    if (!access) return error(c, "unauthenticated");
    if (command && !changed) return error(c, "application-changed");
    if (command?.op === "apply") queueOrganizerEmail(c);
    return c.json(access);
  } catch {
    return error(c, "unconfirmed");
  }
});

async function handle(c: RequestContext, id?: string) {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  try {
    const identity = await getSignedSession(c);
    if (!identity) return error(c, "unauthenticated");
    const db = c.env.DB;
    if (id !== undefined && !z.uuid().safeParse(id).success) return error(c, "not-found");
    let changed = true;
    let editSaved = false;
    if (c.req.method === "POST") {
      const body = await c.req.json().catch(() => null);
      if (!id) {
        const creation = tournamentCreation.safeParse(body);
        if (!creation.success) return error(c, tournamentInput.safeParse(body).success ? "reload-required" : "invalid");
        if (creation.data.expectedUserId !== identity.userId) return error(c, "account-changed");
        const created = await createTournament(db, identity, creation.data.input);
        if (!created) {
          const { access } = await organizerAccess(db, identity);
          return error(c, !access ? "unauthenticated" : access.status === "approved" ? "conflict" : "approval-required");
        }
        id = created;
      } else {
        const command = tournamentCommand.safeParse(body);
        if (!command.success) return error(c, "invalid");
        if (command.data.op === "delete") {
          try {
            changed = await deleteTournament(db, id, identity);
          } finally {
            queueTournamentNotices(c);
          }
          if (changed) return c.json({ ok: true });
        } else {
          changed = await updateTournament(db, identity, id, command.data);
          editSaved = changed && command.data.op === "editMatch";
        }
      }
    }
    const data = id ? await readOwned(db, identity, id) : await readOwned(db, identity);
    // A concurrent handoff or list change invalidates the snapshot, not the write.
    if (editSaved && "code" in data && data.code === "conflict") return c.json({ editSaved: true });
    if ("code" in data) return error(c, data.code);
    if (!changed) return error(c, "conflict");
    return c.json(data);
  } catch {
    // Neither D1 failures nor malformed requests should log names or results.
    return error(c, "unconfirmed");
  }
}

// Keep /live and any future live-only endpoints outside the ID matcher.
tournamentRoutes.on(["GET", "POST"], "/", c => handle(c));
tournamentRoutes.on(["GET", "POST"], "/:id{[a-fA-F0-9-]+}", c => handle(c, c.req.param("id")));
