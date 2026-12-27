import { readFileSync, readdirSync } from "node:fs";

// Miniflare accepts one statement per prepare. Use explicit boundaries for
// files with triggers so the semicolon inside BEGIN … END stays in its body.
export async function migrateTestDatabase(db: D1Database) {
  const marker = "--> statement-breakpoint";
  for (const name of readdirSync("drizzle").filter(n => n.endsWith(".sql")).sort()) {
    const source = readFileSync(`drizzle/${name}`, "utf8");
    const parts = source.includes(marker) ? source.split(marker) : source.split(";");
    const statements = parts.map(s => s.replace(/--[^\n]*/g, "").trim()).filter(Boolean);
    await db.batch(statements.map(s => db.prepare(s)));
  }
}
