import { expect, it, vi } from "vitest";
import { sendVerificationEmail } from "./email";

it.each([
  [undefined, "noreply@typing.example.org"],
  ["", "noreply@typing.example.org"],
  ["accounts@example.org", "accounts@example.org"],
])("uses the configured sender or the verification URL's host for %s", async (from, email) => {
  const send = vi.fn();
  const verifyUrl = "https://typing.example.org/verify-email?token=test";
  await sendVerificationEmail({ send } as unknown as SendEmail, {
    to: "player@example.org", from, verifyUrl,
  });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    from: { name: "打鍵部", email },
    text: expect.stringContaining("打鍵部 (https://typing.example.org)"),
    html: expect.stringContaining(verifyUrl),
  }));
});
