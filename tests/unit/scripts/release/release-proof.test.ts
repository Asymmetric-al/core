import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  consumeReleaseProof,
  createReleaseProofDirectory,
  readReleaseProof,
  RELEASE_FIRST_READING_FILE,
  RELEASE_PROOF_ENV,
  RELEASE_PROOF_MAX_AGE_MS,
  writeReleaseProof,
} from "../../../../scripts/release/release-proof.mjs";

const COMMIT = "a".repeat(40);
const OTHER = "c".repeat(40);
const posix = process.platform !== "win32";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function fresh(more: { passedAt?: number; writer?: number } = {}) {
  const directory = createReleaseProofDirectory();
  directories.push(directory);
  const passedAt = more.passedAt ?? Date.now();
  const file = writeReleaseProof({
    directory,
    commit: COMMIT,
    passedAt,
    ...(more.writer === undefined ? {} : { writer: more.writer }),
  });
  return { directory, file, passedAt };
}

describe("the release command's proof that the full profile passed (AL-2671, fix round 2, R2)", () => {
  it("is a fresh file that only the releaser can read, in a fresh directory only they can enter, and says what passed, on which commit, when, and who wrote it", () => {
    const { directory, file, passedAt } = fresh();
    expect(RELEASE_PROOF_ENV).toBe("ASYM_RELEASE_PRODUCTION_PROOF");
    expect(path.basename(directory)).toMatch(/^core-release-proof-/);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      version: 1,
      commit: COMMIT,
      profile: "ci:preflight -- --full",
      passedAt: new Date(passedAt).toISOString(),
      writer: process.pid,
    });
    if (posix) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(directory).mode & 0o777).toBe(0o700);
    }
    expect(() =>
      writeReleaseProof({ directory, commit: COMMIT, passedAt }),
    ).toThrow(/EEXIST/);
  });

  it("is accepted for the commit it names, and tells where the command's first reading of the checks is", () => {
    const { directory, file, passedAt } = fresh();
    expect(readReleaseProof({ file, commit: COMMIT })).toEqual({
      ok: true,
      commit: COMMIT,
      passedAt: new Date(passedAt).toISOString(),
      firstReading: path.join(directory, RELEASE_FIRST_READING_FILE),
    });
  });

  it("is refused for another commit", () => {
    const { file } = fresh();
    expect(readReleaseProof({ file, commit: OTHER })).toEqual({
      ok: false,
      reason: expect.stringMatching(/another commit/),
    });
    expect(readReleaseProof({ file, commit: "HEAD" }).ok).toBe(false);
  });

  it("is refused when stale: older than fifteen minutes, or from a time that has not come", () => {
    const old = fresh({
      passedAt: Date.now() - RELEASE_PROOF_MAX_AGE_MS - 1_000,
    });
    expect(readReleaseProof({ file: old.file, commit: COMMIT })).toEqual({
      ok: false,
      reason: expect.stringMatching(/fifteen minutes/),
    });
    const early = fresh({ passedAt: Date.now() + 60_000 });
    expect(readReleaseProof({ file: early.file, commit: COMMIT }).ok).toBe(
      false,
    );
    const { file } = fresh();
    expect(
      readReleaseProof({
        file,
        commit: COMMIT,
        now: Date.now() + RELEASE_PROOF_MAX_AGE_MS + 5_000,
      }).ok,
    ).toBe(false);
  });

  it("is refused when the command that wrote it is no longer running", () => {
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const { file } = fresh({ writer: ended });
    expect(readReleaseProof({ file, commit: COMMIT })).toEqual({
      ok: false,
      reason: expect.stringMatching(/no longer running/),
    });
    const live = fresh();
    expect(
      readReleaseProof({
        file: live.file,
        commit: COMMIT,
        isAlive: () => false,
      }).ok,
    ).toBe(false);
  });

  it("is used once: after the hook has consumed it, it cannot be read again", () => {
    const { file } = fresh();
    consumeReleaseProof(file);
    expect(existsSync(file)).toBe(false);
    expect(readReleaseProof({ file, commit: COMMIT })).toEqual({
      ok: false,
      reason: expect.stringMatching(/cannot be read/),
    });
  });

  it.each<[string, (file: string, directory: string) => string]>([
    ["a relative path", (file) => path.relative(process.cwd(), file)],
    [
      "a file of another name",
      (file, directory) => {
        const copy = path.join(directory, "copied.json");
        copyFileSync(file, copy);
        return copy;
      },
    ],
    [
      "a file that is not JSON",
      (file) => {
        writeFileSync(file, "{ not json");
        return file;
      },
    ],
    [
      "a proof of another version or profile",
      (file) => {
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            commit: COMMIT,
            profile: "ci:preflight -- --fast",
            passedAt: new Date().toISOString(),
            writer: process.pid,
          }),
        );
        return file;
      },
    ],
    [
      "no file at all",
      (_file, directory) => path.join(directory, "x", "proof.json"),
    ],
  ])("is refused as %s", (_label, arrange) => {
    const { file, directory } = fresh();
    expect(
      readReleaseProof({ file: arrange(file, directory), commit: COMMIT }).ok,
    ).toBe(false);
  });

  it
    .skipIf(!posix)
    .each<[string, (file: string, directory: string) => string]>([
      [
        "a copy in a directory that others can enter",
        (file, directory) => {
          const open = path.join(directory, "open");
          mkdirSync(open, { mode: 0o755 });
          chmodSync(open, 0o755);
          const copy = path.join(open, "proof.json");
          copyFileSync(file, copy);
          chmodSync(copy, 0o600);
          return copy;
        },
      ],
      [
        "a file that others can read",
        (file) => {
          chmodSync(file, 0o644);
          return file;
        },
      ],
      [
        "a link to a proof",
        (file, directory) => {
          const inner = path.join(directory, "inner");
          mkdirSync(inner, { mode: 0o700 });
          const link = path.join(inner, "proof.json");
          symlinkSync(file, link);
          return link;
        },
      ],
    ])("is refused as %s", (_label, arrange) => {
    const { file, directory } = fresh();
    const result = readReleaseProof({
      file: arrange(file, directory),
      commit: COMMIT,
    });
    expect(result.ok).toBe(false);
  });

  it("is refused when it belongs to another user", () => {
    const { file } = fresh();
    expect(readReleaseProof({ file, commit: COMMIT, owner: 424242 })).toEqual({
      ok: false,
      reason: expect.stringMatching(/open to another user/),
    });
  });
});
