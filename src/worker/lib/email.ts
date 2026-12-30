import { type AppBindings, getSessionSecret, getWebhookEncryptionKey } from "./env";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sender(site: URL, from?: string) {
  return { name: "打鍵部", email: from?.trim() || `noreply@${site.hostname}` };
}

export function passwordResetMail(env: AppBindings) {
  if (env.PASSWORD_RESET_ENABLED !== "1" || typeof env.EMAIL?.send !== "function" ||
      !/^https:\/\/[^\s/@?#\\]+\/?$/i.test(env.APP_URL)) return null;
  try {
    // The same installation must be able to save the password and sign in.
    getWebhookEncryptionKey(env);
    getSessionSecret(env);
    const site = new URL(env.APP_URL);
    const from = sender(site, env.EMAIL_FROM);
    if (!/^[^@\s<>]+@[^@\s<>]+$/.test(from.email)) return null;
    return { binding: env.EMAIL, site, from };
  } catch {
    return null;
  }
}

type ResetMail = NonNullable<ReturnType<typeof passwordResetMail>>;

export async function sendPasswordResetMail(
  mail: ResetMail, to: string, at: number, token?: string,
) {
  const date = new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "long", timeStyle: "medium", timeZone: "Asia/Tokyo",
  }).format(at) + "（日本時間）";
  const title = token ? "パスワードの再設定" : "パスワードの再設定が完了しました";
  const site = token ? `打鍵部（${mail.site.origin}）` : "打鍵部";
  const link = token ? `${mail.site.origin}/login?mode=reset#reset=${token}` : "";
  const message = token
    ? `登録したメールアドレスと新しいパスワードを入力してください。リンクの有効期限は${date}まで（発行から30分）です。`
    : `${date}にパスワードを変更しました。すべての端末でログインし直してください。未使用のTeams連携コードは無効になりました。`;
  const notice = token
    ? "心当たりがない場合は、このメールを破棄してください。パスワードは変更されません。"
    : "心当たりがない場合は、すぐにご利用の打鍵部のサイト管理者にご相談ください。";
  const safeLink = escapeHtml(link);
  return mail.binding.send({
    from: mail.from, to, subject: `【打鍵部】${title}`,
    text: [site, title, message, link, notice].filter(Boolean).join("\n\n"),
    html: `<!doctype html><html lang="ja"><body style="color:#202622;background:#F7F6F0;padding:24px;line-height:1.7">
      <p>${escapeHtml(site)}</p><h1 style="font-size:20px">${title}</h1><p>${escapeHtml(message)}</p>
      ${link ? `<a href="${safeLink}" style="display:inline-block;background:#176448;color:#F7F6F0;padding:12px 20px">パスワードを再設定する</a>
      <p style="word-break:break-all"><a href="${safeLink}">${safeLink}</a></p>` : ""}
      <p>${notice}</p></body></html>`,
  });
}

export async function sendVerificationEmail(
  binding: SendEmail,
  params: {
    to: string;
    verifyUrl: string;
    from?: string;
    expiresMinutes?: number;
  },
): Promise<EmailSendResult> {
  const expiresMinutes = params.expiresMinutes ?? 30;
  const safeUrl = escapeHtml(params.verifyUrl);
  const site = new URL(params.verifyUrl);

  const subject = "【打鍵部】メールアドレスの確認";

  const text = [
    "打鍵部の管理者アカウント登録ありがとうございます。",
    "以下のリンクを開き、登録時に設定したパスワードを入力して確認を完了してください。",
    "",
    params.verifyUrl,
    "",
    `※このリンクの有効期限は ${expiresMinutes} 分です。`,
    "※心当たりがない場合は、このメールをそのまま破棄してください。",
    "",
    `打鍵部 (${site.origin})`,
  ].join("\n");

  const html = `<!doctype html>
<html lang="ja">
  <body style="margin:0;padding:24px;background-color:#F7F6F0;color:#202622;font-family:'Hiragino Kaku Gothic ProN','Yu Gothic',sans-serif;line-height:1.7;">
    <div style="max-width:520px;margin:0 auto;background-color:#FCFBF7;border-top:2px solid #202622;border-bottom:2px solid #202622;padding:28px 24px;">
      <div style="font-size:12px;font-weight:700;color:#176448;letter-spacing:0.04em;">打鍵部</div>
      <h1 style="margin:8px 0 16px;font-size:20px;font-weight:700;color:#202622;">メールアドレスの確認</h1>
      <p style="margin:0 0 22px;font-size:14px;color:#58605A;">
        打鍵部の管理者アカウント登録ありがとうございます。<br />
        下のボタンから確認画面を開き、登録時に設定したパスワードを入力して登録を完了してください。
      </p>
      <p style="margin:0 0 22px;">
        <a href="${safeUrl}" style="display:inline-block;background-color:#176448;color:#F7F6F0;text-decoration:none;font-size:14px;font-weight:700;padding:12px 22px;border-radius:4px;">
          メールアドレスを確認する
        </a>
      </p>
      <p style="margin:0 0 12px;font-size:12px;color:#58605A;word-break:break-all;">
        ボタンが開けない場合は、以下の URL をブラウザに貼り付けてください：<br />
        <a href="${safeUrl}" style="color:#176448;">${safeUrl}</a>
      </p>
      <hr style="border:none;border-top:1px solid #D6D3C7;margin:20px 0 14px;" />
      <p style="margin:0;font-size:12px;color:#7E857F;">
        ※このリンクの有効期限は ${expiresMinutes} 分です。<br />
        ※心当たりがない場合は、このメールをそのまま破棄してください。
      </p>
    </div>
  </body>
</html>`;

  return binding.send({
    from: sender(site, params.from),
    to: params.to,
    subject,
    text,
    html,
  });
}
