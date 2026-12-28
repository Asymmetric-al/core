import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, onTestFinished, test } from "vitest";

function checkpoint(base = "HEAD") {
  const cwd = mkdtempSync(path.join(tmpdir(), "core-checkpoint-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const qa = "docs/qa/admin-workspaces-hillclimb";
  const snapshots = path.join(cwd, qa, "snapshots");
  const saved = path.join(snapshots, "demo-checkpoint", "snapshot.ts");
  const file = path.join(cwd, "file.ts");
  const original = path.join(cwd, "oldfile.ts");
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  git("config", "user.name", "Checkpoint test");
  git("config", "user.email", "test@example.invalid");
  git("config", "status.renames", "true");
  writeFileSync(file, "base");
  writeFileSync(original, "original");
  git("add", ".");
  git("commit", "--no-gpg-sign", "-qm", "base");
  mkdirSync(path.join(snapshots, "demo-checkpoint"), { recursive: true });

  for (const script of [
    "checkpoint-diff",
    "restore-checkpoint",
    "freeze-checkpoint",
  ]) {
    copyFileSync(
      path.join(qa, `${script}.mjs`),
      path.join(cwd, qa, `${script}.mjs`),
    );
  }

  writeFileSync(saved, "saved");
  writeFileSync(
    path.join(snapshots, "demo-manifest.json"),
    JSON.stringify({
      base,
      excluded: [],
      files: [
        {
          path: "snapshot.ts",
          sha256: createHash("sha256").update("saved").digest("hex"),
        },
      ],
    }),
  );

  const run = (action: string, ...flags: string[]) =>
    spawnSync(
      process.execPath,
      [path.join(qa, `${action}-checkpoint.mjs`), ...flags, "demo"],
      {
        cwd,
        encoding: "utf-8",
      },
    );

  return { cwd, file, git, run, saved };
}

test("refuses an unreadable base before deleting any working files", () => {
  const { cwd, file, run } = checkpoint("missing-commit");
  const extra = path.join(cwd, "extra.ts");
  writeFileSync(extra, "unsaved");
  writeFileSync(file, "edited");
  expect(run("restore").status).toBe(1);
  expect(readFileSync(file, "utf-8")).toBe("edited");
  expect(readFileSync(extra, "utf-8")).toBe("unsaved");
});

test("refuses a corrupt snapshot before resetting local edits", () => {
  const { file, run, saved } = checkpoint();
  writeFileSync(file, "edited");
  writeFileSync(saved, "corrupt");
  expect(run("restore").status).toBe(1);
  expect(readFileSync(file, "utf-8")).toBe("edited");
});

test.each(["file.ts", "snapshot.ts"])(
  "refuses a symlink at %s before changing any files",
  (name) => {
    const { cwd, run } = checkpoint();
    const earlier = path.join(cwd, "a.ts");
    const target = path.join(cwd, name);
    writeFileSync(earlier, "unsaved");
    rmSync(target, { force: true });
    symlinkSync("oldfile.ts", target);

    const result = run("restore");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/symlink/i);
    expect(readFileSync(path.join(cwd, "oldfile.ts"), "utf-8")).toBe(
      "original",
    );
    expect(readFileSync(earlier, "utf-8")).toBe("unsaved");
  },
);

test("restores snapshots, resets tracked edits and removes files absent from the base", () => {
  const { cwd, file, run } = checkpoint();
  const extra = path.join(cwd, "extra [id].ts");
  writeFileSync(extra, "extra");
  writeFileSync(file, "edited");
  expect(run("restore", "--check").status).toBe(1);
  expect(readFileSync(file, "utf-8")).toBe("edited");
  const result = run("restore");
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(file, "utf-8")).toBe("base");
  expect(readFileSync(path.join(cwd, "snapshot.ts"), "utf-8")).toBe("saved");
  expect(existsSync(extra)).toBe(false);
});

test.each(["freeze", "restore"])(
  "rejects staged renames before %s writes",
  (action) => {
    const { cwd, git, run, saved } = checkpoint();
    git("mv", "oldfile.ts", "newfile.ts");
    const result = run(action);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/rename/i);
    expect(readFileSync(saved, "utf-8")).toBe("saved");
    expect(readFileSync(path.join(cwd, "newfile.ts"), "utf-8")).toBe(
      "original",
    );
  },
);
