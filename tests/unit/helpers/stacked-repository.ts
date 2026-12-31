import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function createStackedRepository() {
  const root = mkdtempSync(path.join(tmpdir(), "stacked-repository-"));

  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

  const commit = (file: string) => {
    writeFileSync(path.join(root, file), "text\n");
    git("add", "-A");
    git("commit", "-q", "-m", file);
  };

  const merge = (ref: string) =>
    git("merge", "-q", "--no-ff", "-m", `merge ${ref}`, ref);

  git("init", "-q", "-b", "develop");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  commit("start.md");
  const start = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "below");
  commit("below.md");
  git("checkout", "-q", "develop");
  commit("other.md");
  git("checkout", "-q", "-b", "stacked", "below");
  merge("develop");
  commit("stacked.md");
  git("checkout", "-q", "develop");
  merge("below");
  git("update-ref", "refs/remotes/origin/develop", "develop");
  git("update-ref", "refs/remotes/origin/production", start);
  git("checkout", "-q", "stacked");

  return {
    root,
    start,
    mergeBases: (ref: string) =>
      git("merge-base", "--all", ref, "HEAD").split("\n"),
    remove: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
