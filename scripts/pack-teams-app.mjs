#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadSiteConfig } from "./site-config.ts";

const root = process.cwd();
const templatePath = path.join(root, "teams-app", "manifest.template.json");
const colorIconPath = path.join(root, "teams-app", "color.png");
const outlineIconPath = path.join(root, "teams-app", "outline.png");

const botAppId = (process.env.TEAMS_BOT_APP_ID ?? "").trim();
const teamsAppId = (process.env.TEAMS_APP_CATALOG_ID ?? botAppId).trim();
const developerName = (process.env.TEAMS_DEVELOPER_NAME ?? "打鍵部").trim();
const { appUrl } = loadSiteConfig();
if (!appUrl || appUrl.protocol !== "https:") {
  console.error("Teams アプリの公開先を APP_URL に https:// から始まる形式で指定してください。");
  process.exit(1);
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!uuidPattern.test(botAppId)) {
  console.error(
    "エラー: 環境変数 TEAMS_BOT_APP_ID に Azure Bot のアプリケーション (クライアント) ID（UUID形式）を指定してください。\n" +
      "例: TEAMS_BOT_APP_ID=00000000-0000-0000-0000-000000000000 npm run teams:pack",
  );
  process.exit(1);
}

if (!uuidPattern.test(teamsAppId)) {
  console.error("エラー: TEAMS_APP_CATALOG_ID は UUID 形式で指定してください。");
  process.exit(1);
}

const template = fs.readFileSync(templatePath, "utf8");
const manifest = template
  .replaceAll("{{APP_URL}}", appUrl.origin)
  .replaceAll("{{APP_DOMAIN}}", appUrl.hostname)
  .replaceAll("{{TEAMS_APP_ID}}", teamsAppId)
  .replaceAll("{{TEAMS_BOT_APP_ID}}", botAppId)
  .replaceAll("{{DEVELOPER_NAME}}", developerName.replaceAll('"', '\\"'));

// Validate JSON output
JSON.parse(manifest);

const outDir = path.join(root, "dist");
fs.mkdirSync(outDir, { recursive: true });
const outZip = path.join(outDir, "dakenbu-teams-app.zip");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dakenbu-teams-"));
try {
  fs.writeFileSync(path.join(tmpDir, "manifest.json"), manifest, "utf8");
  fs.copyFileSync(colorIconPath, path.join(tmpDir, "color.png"));
  fs.copyFileSync(outlineIconPath, path.join(tmpDir, "outline.png"));

  if (fs.existsSync(outZip)) fs.unlinkSync(outZip);
  execFileSync("zip", ["-j", "-q", outZip, "manifest.json", "color.png", "outline.png"], {
    cwd: tmpDir,
    stdio: "inherit",
  });
  console.log(`Teams アプリパッケージを作成しました: ${outZip}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
