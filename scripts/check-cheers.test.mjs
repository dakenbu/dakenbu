import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("checks a fresh clone, a separate Git directory and a partial catalog without writing audio", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "check-cheers-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const audio = join(root, "src/client/audio/cheers");
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "src"));
  copyFileSync(join(import.meta.dirname, "check-cheers.mjs"), join(root, "scripts/check-cheers.mjs"));
  for (const dir of ["src/shared", "data"]) symlinkSync(join(import.meta.dirname, "..", dir), join(root, dir), "dir");
  const check = (...args) => spawnSync(process.execPath, ["scripts/check-cheers.mjs", ...args], { cwd: root, encoding: "utf8" });

  expect(check()).toMatchObject({ status: 0, stdout: "台詞 431件、話者 0人\n" });
  expect(check("--missing", "aoi").status).toBe(1);
  expect(existsSync(audio)).toBe(false);
  mkdirSync(join(audio, ".git"), { recursive: true });
  mkdirSync(join(audio, "aoi"));
  writeFileSync(join(audio, "aoi/name.txt"), "あおい");
  writeFileSync(join(audio, "aoi/done-5.wav"), "test");
  expect(check()).toMatchObject({ status: 0, stdout: "台詞 431件、話者 1人\naoi（あおい） 収録済み 1件、未収録 430件\n" });
  const { status, stdout } = check("--missing", "aoi");
  expect(status).toBe(0);
  expect(stdout).toContain("good-0,");
  expect(stdout).not.toContain("done-5,");
  writeFileSync(join(audio, "aoi/unknown-0.mp3"), "test");
  expect(check().status).toBe(1);
});
