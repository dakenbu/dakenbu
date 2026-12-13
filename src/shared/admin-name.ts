export const RESERVED_ADMIN_NAME_ERROR =
  "この管理者名は予約されているため使用できません。別の名前を入力してください。";

export const RESERVED_ADMIN_NAMES: ReadonlySet<string> = new Set([
  // Test / dummy / placeholder names (English)
  "test",
  "testing",
  "tester",
  "demo",
  "sample",
  "example",
  "dummy",
  "guest",
  "temp",
  "tmp",
  "debug",
  "dev",
  "staging",
  "sandbox",
  "null",
  "undefined",
  "none",
  "anonymous",
  "anon",
  "user",
  "username",

  // Admin / system / official names (English)
  "admin",
  "administrator",
  "root",
  "superuser",
  "sysadmin",
  "system",
  "operator",
  "moderator",
  "mod",
  "staff",
  "support",
  "help",
  "info",
  "owner",
  "master",
  "official",
  "dakenbu",
  "bot",
  "noreply",
  "postmaster",
  "webmaster",
  "hostmaster",
  "security",

  // Test / dummy / placeholder names (Japanese)
  "テスト",
  "てすと",
  "デモ",
  "でも",
  "サンプル",
  "さんぷる",
  "ダミー",
  "だみー",
  "ゲスト",
  "げすと",
  "お試し",
  "おためし",
  "匿名",
  "とくめい",

  // Admin / system / official names (Japanese)
  "管理者",
  "かんりしゃ",
  "運営",
  "うんえい",
  "運営者",
  "うんえいしゃ",
  "公式",
  "こうしき",
  "スタッフ",
  "すたっふ",
  "サポート",
  "さぽーと",
  "システム",
  "しすてむ",
  "打鍵部",
  "だけんぶ",
  "ダケンブ",
]);

export function normalizeAdminName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

export function isReservedAdminName(name: string): boolean {
  return RESERVED_ADMIN_NAMES.has(normalizeAdminName(name));
}
