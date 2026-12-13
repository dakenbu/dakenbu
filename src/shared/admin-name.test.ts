import { describe, expect, it } from "vitest";
import { RESERVED_ADMIN_NAMES, isReservedAdminName, normalizeAdminName } from "./admin-name";

describe("admin-name reservation check", () => {
  it("stores all reserved names in normalized form", () => {
    for (const entry of RESERVED_ADMIN_NAMES) {
      expect(entry).toBe(normalizeAdminName(entry));
    }
  });

  it("rejects exact reserved names regardless of case, width, or surrounding whitespace", () => {
    const blocked = [
      "test",
      "TEST",
      "Test",
      "ＴＥＳＴ",
      "  test  ",
      "admin",
      "Admin",
      "ADMIN",
      "Ａｄｍｉｎ",
      "root",
      "staff",
      "official",
      "dakenbu",
      "テスト",
      "ﾃｽﾄ",
      "てすと",
      "　管理者　",
      "運営",
      "打鍵部",
      "ｽﾀｯﾌ",
    ];

    for (const name of blocked) {
      expect(isReservedAdminName(name), `expected "${name}" to be blocked`).toBe(true);
    }
  });

  it("allows non-exact names including words containing reserved substrings", () => {
    const allowed = [
      "test1",
      "admin2",
      "test_lab",
      "contest",
      "administrator_lab",
      "テスト研",
      "藤本（テスト）",
      "山田 太郎",
      "藤本（埼玉大学）",
      "打鍵部OB",
      "ルーム作成者",
    ];

    for (const name of allowed) {
      expect(isReservedAdminName(name), `expected "${name}" to be allowed`).toBe(false);
    }
  });
});
