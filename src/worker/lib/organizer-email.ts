import type { Context } from "hono";
import type { AppBindings } from "./env";

function httpsUrl(value?: string) {
  // Check URL code points and %HH escapes per URL Standard §4.3 before parsing.
  if (!value || !/^(?:[\w.~:/?#@!$&'()*+,;=-]|%[\da-f]{2}|[^\u0000-\u009f\p{Surrogate}\p{Noncharacter_Code_Point}])+$/iu.test(value)) return;
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[@%]/.test(authority)) return;
  if (value.indexOf("#") !== value.lastIndexOf("#")) return;
  return new URL(value);
}

export function queueOrganizerEmail(c: Context<{ Bindings: AppBindings }>) {
  try {
    const { APP_URL, ORGANIZER_REVIEW_URL, EMAIL, EMAIL_FROM } = c.env;
    if (!EMAIL || !ORGANIZER_REVIEW_URL) return;
    const site = httpsUrl(APP_URL);
    const review = httpsUrl(ORGANIZER_REVIEW_URL);
    if (!site || !review || site.href !== site.origin + "/" ||
        review.origin !== site.origin || new URL(c.req.url).origin !== site.origin) return;

    c.executionCtx.waitUntil(EMAIL.send({
      from: { name: "打鍵部", email: EMAIL_FROM?.trim() || `noreply@${site.hostname}` },
      to: `tournament@${site.hostname}`,
      subject: "【打鍵部】大会運営の申請が届きました",
      text: `大会運営の申請が届きました。\n\n${review.href}`,
    }).catch(() => {}));
  } catch {
    // The application is already saved. Never retry or log delivery details.
  }
}
