import { execFileSync } from "node:child_process";

// No trailing slash: the directory itself can be a gitlink or symlink.
const path = "src/client/audio/cheers";
const beforeMigration = "faa34d545f4ee98efa362e7c740d7131dc883d9b";
const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" });

function hasForbiddenHistory() {
  // Walk every merge parent, including branches that added and then deleted files.
  // Skip deletions: --root and --no-renames expose the original additions.
  const changes = (range) => git(
    "log", "--full-history", "-m", "--raw", "-z", "--no-renames", "--root",
    "--ignore-submodules=none", "--format=", "--diff-filter=d", range, "--", path,
  );
  const history = changes("HEAD");
  if (!history) return false;

  // Each raw record is a header followed by one NUL-delimited path.
  const fields = history.split("\0");
  for (let i = 0; i < fields.length - 1; i += 2) {
    const mode = fields[i].split(" ")[1];
    if (!["100644", "100755"].includes(mode) || fields[i + 1] !== `${path}/README.md`) return true;
  }
  // Only the original README history is public, never a later replacement.
  return Boolean(changes(`${beforeMigration}..HEAD`));
}

function fail(message) {
  console.error(message);
  console.error("コミット済みのファイルは削除コミットでは消えず、履歴からの除去が必要です。");
  process.exitCode = 1;
}

try {
  if (git("rev-parse", "--is-shallow-repository").trim() !== "false") {
    fail("shallow clone では検査できません。全履歴を取得してください。");
  } else if (git("ls-files", "-z", "--", path) || hasForbiddenHistory()) {
    fail(`${path}/ のファイルやリンクを公開リポジトリに追加しないでください。`);
  }
} catch {
  fail("Git のインデックスまたは履歴を検査できませんでした。");
}
