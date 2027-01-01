import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkOguraAudio, decodesAsMp3 } from "./check-ogura-audio.mjs";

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
  mkdirSync(join(audio, "_ogura"));
  writeFileSync(join(audio, "_ogura/001_1_1.mp3"), "test");
  expect(check()).toMatchObject({ status: 0, stdout: "台詞 431件、話者 0人\n" });
  expect(check("--missing", "_ogura").status).toBe(1);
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
  const invalidNames = ["_ogura2", "_ogura-alt", "_invalid"];
  for (const id of invalidNames) {
    mkdirSync(join(audio, id));
    writeFileSync(join(audio, id, "name.txt"), "話者");
    writeFileSync(join(audio, id, "done-5.wav"), "test");
  }
  const invalid = check();
  expect(invalid.status).toBe(1);
  for (const id of invalidNames) expect(invalid.stderr).toContain(id + "/");
});

it("checks exactly the opening and five current verses for each poem, including file type and size", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "ogura-audio-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const valid = () => true;
  expect(checkOguraAudio(root, valid)).toHaveLength(501);
  writeFileSync(join(root, "koto.mp3"), "test");
  for (let number = 1; number <= 100; number++) {
    for (let i = 1; i <= 5; i++) writeFileSync(join(root, String(number).padStart(3, "0") + "_1_" + i + ".mp3"), "test");
  }
  expect(checkOguraAudio(root, valid)).toEqual([]);
  rmSync(join(root, "001_1_1.mp3"));
  writeFileSync(join(root, "001_2_1.mp3"), "test");
  writeFileSync(join(root, "100_1_5.mp3"), "");
  writeFileSync(join(root, "001_1_6.mp3"), "test");
  rmSync(join(root, "002_1_2.mp3"));
  symlinkSync("koto.mp3", join(root, "002_1_2.mp3"));
  mkdirSync(join(root, "extra"));
  expect(checkOguraAudio(root, path => !path.endsWith("koto.mp3")).sort()).toEqual([
    "不足　001_1_1.mp3", "対象外　001_2_1.mp3", "対象外　001_1_6.mp3", "対象外　extra",
    "通常のファイルでないか空　100_1_5.mp3", "通常のファイルでないか空　002_1_2.mp3", "MP3として再生不可　koto.mp3",
  ].sort());
});

const canDecode = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0);
it.runIf(canDecode)("decodes synthetic MP3 frames and rejects a renamed or broken file", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "ogura-mp3-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "test.mp3");
  for (const format of ["mp3", "wav"]) {
    const result = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=duration=0.1", "-f", format, "-"]);
    expect(result.status).toBe(0);
    writeFileSync(file, result.stdout);
    expect(decodesAsMp3(file)).toBe(format === "mp3");
  }
  writeFileSync(file, "ID3 broken");
  expect(decodesAsMp3(file)).toBe(false);
});
