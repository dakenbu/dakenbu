import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const path = "src/client/audio/cheers";
const check = join(import.meta.dirname, "check-cheer-tracking.mjs");
let root, cwd;
const options = (dir = cwd) => ({
  cwd: dir,
  env: { PATH: process.env.PATH, TMPDIR: tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  encoding: "utf8",
  stdio: "pipe",
});
const git = (...args) => execFileSync("git", [
  "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args,
], options());
const run = (script = check, dir = cwd) => spawnSync(process.execPath, [script], options(dir));
const commit = () => git("commit", "-qm", "fixture");

function expectRejected(script = check) {
  const { status, stderr } = run(script);
  expect(status).toBe(1);
  expect(stderr).toContain(path);
  expect(stderr).toContain("削除コミットでは消えず、履歴からの除去が必要");
}

function commitFiles(...names) {
  for (const name of names) {
    const file = join(cwd, path, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "fixture");
  }
  git("add", "-f", path);
  commit();
}

function untrack() {
  git("rm", "-qr", "--cached", path);
  commit();
  expect(git("ls-files", "--", path)).toBe("");
}

// Substitute a synthetic history boundary in a disposable copy only.
function pinCurrentHistory() {
  const script = join(root, "check.mjs");
  writeFileSync(script, readFileSync(check, "utf8").replace(
    "faa34d545f4ee98efa362e7c740d7131dc883d9b", git("rev-parse", "HEAD").trim(),
  ));
  return script;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cheer-tracking-"));
  cwd = join(root, "repo");
  mkdirSync(cwd);
  git("init", "-q", "-b", "main");
  copyFileSync(join(import.meta.dirname, "../.gitignore"), join(cwd, ".gitignore"));
  git("add", ".gitignore");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("ignores local speakers but rejects even one force-added file", () => {
  const speaker = path + "/test";
  mkdirSync(join(cwd, speaker), { recursive: true });
  for (const file of ["name.txt", "description.txt", "good-0.mp3", "time-30.wav"]) {
    writeFileSync(join(cwd, speaker, file), "test");
  }
  git("add", ".");
  expect(git("ls-files")).toBe(".gitignore\n");
  commit();
  expect(run().status).toBe(0);
  git("add", "-f", speaker + "/name.txt");
  expectRejected();
});

it("ignores a nested repository but rejects a forced gitlink even after removal", () => {
  git("init", "-q", path);
  git("-C", path, "commit", "--allow-empty", "-qm", "nested");
  git("add", ".");
  expect(git("ls-files")).toBe(".gitignore\n");
  commit();
  git("add", "-f", path);
  expect(git("ls-files", "-s", "--", path)).toMatch(/^160000 /);
  expectRejected();
  commit();
  untrack();
  expectRejected();
  git("config", "diff.ignoreSubmodules", "all");
  expectRejected();
});

it("ignores a directory symlink but rejects it in the index and history", () => {
  mkdirSync(join(root, "speakers"));
  mkdirSync(join(cwd, dirname(path)), { recursive: true });
  symlinkSync(join(root, "speakers"), join(cwd, path), "dir");
  git("add", ".");
  expect(git("ls-files")).toBe(".gitignore\n");
  commit();
  git("add", "-f", path);
  expectRejected();
  commit();
  untrack();
  expectRejected();
});

it("rejects an unusual filename alongside the regular README in the initial commit", () => {
  commitFiles("README.md", "README.md\n\t-録音.wav");
  const script = pinCurrentHistory();
  untrack();
  expectRejected(script);
});

it("detects a deleted file on the branch and after merging its clean tip", () => {
  commit();
  git("switch", "-qc", "topic");
  commitFiles("test/good-0.mp3");
  untrack();
  expectRejected();
  git("switch", "-q", "main");
  expect(run().status).toBe(0);
  git("merge", "-q", "--no-ff", "-m", "merge", "topic");
  expectRejected();
});

it("detects an addition in the merge commit itself", () => {
  commit();
  git("switch", "-qc", "topic");
  git("commit", "--allow-empty", "-qm", "topic");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "--no-commit", "topic");
  commitFiles("test/name.txt");
  untrack();
  expectRejected();
});

it("allows only the historical regular README, including in a fresh clone", () => {
  commitFiles("README.md");
  git("commit", "--allow-empty", "-qm", "before migration");
  const script = pinCurrentHistory();
  expectRejected(script);
  untrack();
  expect(run(script).status).toBe(0);
  const clone = join(root, "clone");
  git("clone", "-q", "--no-local", ".", clone);
  expect(run(script, clone).status).toBe(0);
  commitFiles("README.md");
  untrack();
  expectRejected(script);
});

it("rejects a symlink named README.md even in the old history", () => {
  mkdirSync(join(cwd, path), { recursive: true });
  symlinkSync("target", join(cwd, path, "README.md"));
  git("add", "-f", path);
  commit();
  const script = pinCurrentHistory();
  untrack();
  expectRejected(script);
});

it("fails closed on a Git error or shallow clone, but accepts an empty audio history", () => {
  expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining("Git") });
  commit();
  expect(run().status).toBe(0);
  git("commit", "--allow-empty", "-qm", "tip");
  const clone = join(root, "shallow");
  git("clone", "-q", "--no-local", "--depth=1", ".", clone);
  expect(run(check, clone)).toMatchObject({ status: 1, stderr: expect.stringContaining("shallow") });
});
