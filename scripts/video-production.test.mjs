import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const tool = join(import.meta.dirname, "../.agents/skills/dakenbu-video/scripts/video.mjs");
const media = join(import.meta.dirname, "../src/worker/private/x/media");
const mark = "dakenbu-logo-search-fixed.mp4", theme = "dakenbu-logo.wav";
const legacy = "dakenbu-logo.mp4";
const hasMark = existsSync(join(media, mark));
const hasMasters = hasMark && existsSync(join(media, theme));
const canRender = hasMasters && ["ffmpeg", "ffprobe"].every(bin =>
  spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0);
let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dakenbu-logo-"));
  writeFileSync(join(dir, legacy), "old logo");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function linkedPath(name) {
  const edit = join(dir, "project", "edit");
  mkdirSync(edit, { recursive: true });
  symlinkSync(edit, join(dir, "current"), "dir");
  return { requested: `${dir}/current/../${name}`, actual: join(dir, "project", name), normalized: join(dir, name) };
}

function makeMain(file, seconds = 0.5) {
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-n",
    "-f", "lavfi", "-i", `color=size=160x200:rate=60:duration=${seconds}`,
    "-f", "lavfi", "-i", `anullsrc=r=48000:cl=stereo:d=${seconds}`,
    "-c:v", "libx264", "-c:a", "aac", file]);
}

function invoke(args, preload) {
  const options = preload ? ["--require", preload] : [];
  return spawnSync(process.execPath, [...options, tool, ...args], { encoding: "utf8" });
}

it.runIf(canRender).each([false, true])("finish follows a directory link before .. in the main path (other copy: %s)", other => {
  const { requested, actual, normalized } = linkedPath("main.mp4");
  makeMain(actual);
  if (other) makeMain(normalized, 1);
  const result = invoke(["finish", requested, join(dir, "done.mp4")]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(" / 3 秒 / ");
}, 30_000);

describe.each(["logo", "finish"])("%s", command => {
  function run(output, folder, preload) {
    const args = command === "logo" ? [output] : [join(dir, "main.mp4"), output];
    if (folder) args.push(folder);
    return invoke([command, ...args], preload);
  }

  function expectNewVideo(output, folder, preload) {
    const result = run(output, folder, preload);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(command === "logo" ? " / 2.5 秒 / " : " / 3 秒 / ");
    const original = readFileSync(output);
    const repeat = run(output, folder, preload);
    expect(repeat.status).toBe(1);
    expect(repeat.stderr).toContain("新しいMP4名");
    expect(readFileSync(output).equals(original)).toBe(true);
  }

  function rejectSources(message, folder = dir) {
    const output = join(dir, "rejected.mp4");
    const result = run(output, folder);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(output)).toBe(false);
    expect(readFileSync(join(dir, legacy), "utf8")).toBe("old logo");
  }

  // These failures must be caught before probing the body or invoking FFmpeg.
  it("does not fall back to the old logo or the default folder", () => {
    writeFileSync(join(dir, theme), "theme");
    rejectSources(mark + " がありません");
  });

  it("follows a directory link before .. when checking missing and mismatched sources", () => {
    const { requested, actual, normalized } = linkedPath("media");
    mkdirSync(normalized);
    writeFileSync(join(normalized, mark), "other video");
    rejectSources(mark + " がありません。採用素材のフォルダーを指定してください。", requested);
    renameSync(normalized, actual);
    rejectSources(mark + " が採用素材と一致しません", requested);
  });

  it("rejects a directory in place of the video", () => {
    mkdirSync(join(dir, mark));
    rejectSources(mark + " がありません");
  });

  it("rejects a substitute even under the expected filename", () => {
    writeFileSync(join(dir, mark), "other video");
    writeFileSync(join(dir, theme), "other audio");
    rejectSources(mark + " が採用素材と一致しません");
  });

  it.runIf(hasMark)("requires the original theme alongside the approved video", () => {
    copyFileSync(join(media, mark), join(dir, mark));
    rejectSources(theme + " がありません");
    writeFileSync(join(dir, theme), "other audio");
    rejectSources(theme + " が採用素材と一致しません");
  });

  it.runIf(canRender)("follows a directory link before .. and preserves files and links without hard link support", () => {
    if (command === "finish") makeMain(join(dir, "main.mp4"));
    const { requested, actual, normalized } = linkedPath("out");
    mkdirSync(actual);
    const preload = join(dir, "no-hard-links.cjs");
    writeFileSync(preload, `
      const fs = require("node:fs");
      fs.linkSync = () => { throw Object.assign(Error("ENOTSUP"), { code: "ENOTSUP" }); };
      // Keep the exact input of the successful full decode for comparison after cleanup.
      const child = require("node:child_process");
      const exec = child.execFileSync;
      child.execFileSync = (bin, args, options) => {
        const result = exec(bin, args, options);
        if (bin === "ffmpeg" && args.at(-1) === "-")
          fs.copyFileSync(args[args.indexOf("-i") + 1], require("node:path").join(__dirname, "checked.mp4"));
        return result;
      };
      require("node:module").syncBuiltinESMExports();
    `);
    const output = `${requested}/完成.mp4`;
    expectNewVideo(output, undefined, preload);
    expect(readFileSync(output).equals(readFileSync(join(dir, "checked.mp4")))).toBe(true);
    const alias = `${requested}/alias.mp4`;
    symlinkSync("missing.mp4", alias);
    expect(run(alias, undefined, preload).status).toBe(1);
    expect(readlinkSync(alias)).toBe("missing.mp4");
    expect(readdirSync(actual).sort()).toEqual(["alias.mp4", "完成.mp4"]);
    expect(existsSync(normalized)).toBe(false);
  }, 30_000);

  it.runIf(canRender)("uses the default and restored masters once without overwriting files", () => {
    if (command === "finish") makeMain(join(dir, "main.mp4"));
    const { requested, actual, normalized } = linkedPath("media");
    mkdirSync(normalized);
    mkdirSync(actual);
    copyFileSync(join(dir, legacy), join(actual, legacy));
    for (const name of [mark, theme]) copyFileSync(join(media, name), join(normalized, name));
    rejectSources(mark + " がありません", requested);
    for (const name of [mark, theme]) renameSync(join(normalized, name), join(actual, name));
    for (const [name, folder] of [["default", undefined], ["direct", actual], ["restored", requested]]) {
      expectNewVideo(join(dir, name + ".mp4"), folder);
    }
    expect(readFileSync(join(actual, legacy), "utf8")).toBe("old logo");
    expect(readFileSync(join(dir, legacy), "utf8")).toBe("old logo");
  }, 30_000);
});
