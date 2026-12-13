export const EMAIL_SENDER = {
  name: "打鍵部",
  email: "noreply@dakenbu.com",
} as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function sendVerificationEmail(
  binding: SendEmail,
  params: {
    to: string;
    name: string;
    verifyUrl: string;
    expiresMinutes?: number;
  },
): Promise<EmailSendResult> {
  const expiresMinutes = params.expiresMinutes ?? 30;
  const safeName = escapeHtml(params.name);
  const safeUrl = escapeHtml(params.verifyUrl);

  const subject = "【打鍵部】メールアドレスの確認";

  const text = [
    `${params.name} さん`,
    "",
    "打鍵部の管理者アカウント登録ありがとうございます。",
    "以下のリンクを開いてメールアドレスの確認を完了してください。",
    "",
    params.verifyUrl,
    "",
    `※このリンクの有効期限は ${expiresMinutes} 分です。`,
    "※心当たりがない場合は、このメールをそのまま破棄してください。",
    "",
    "打鍵部 (https://dakenbu.com)",
  ].join("\n");

  const html = `<!doctype html>
<html lang="ja">
  <body style="margin:0;padding:24px;background-color:#F7F6F0;color:#202622;font-family:'Hiragino Kaku Gothic ProN','Yu Gothic',sans-serif;line-height:1.7;">
    <div style="max-width:520px;margin:0 auto;background-color:#FCFBF7;border-top:2px solid #202622;border-bottom:2px solid #202622;padding:28px 24px;">
      <div style="font-size:12px;font-weight:700;color:#176448;letter-spacing:0.04em;">打鍵部</div>
      <h1 style="margin:8px 0 16px;font-size:20px;font-weight:700;color:#202622;">メールアドレスの確認</h1>
      <p style="margin:0 0 14px;font-size:14px;color:#202622;">${safeName} さん</p>
      <p style="margin:0 0 22px;font-size:14px;color:#58605A;">
        打鍵部の管理者アカウント登録ありがとうございます。<br />
        下のボタンから確認画面を開き、登録を完了してください。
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
    from: EMAIL_SENDER,
    to: params.to,
    subject,
    text,
    html,
  });
}
