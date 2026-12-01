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
  addressDigest,
  consumeReleaseProof,
  createReleaseProofDirectory,
  readReleaseProof,
  RELEASE_PROOF_ENV,
  RELEASE_PROOF_MAX_AGE_MS,
  writeReleaseProof,
} from "../../../../scripts/release/release-proof.mjs";

const COMMIT = "a".repeat(40);
const OTHER = "c".repeat(40);
const REMOTE = "origin";
const ADDRESS = "https://someone:credential@github.com/Asymmetric-al/core.git";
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
    remote: REMOTE,
    address: ADDRESS,
    ...(more.writer === undefined ? {} : { writer: more.writer }),
  });
  return { directory, file, passedAt };
}

const read = (file: string, more: Record<string, unknown> = {}) =>
  readReleaseProof({
    file,
    commit: COMMIT,
    remote: REMOTE,
    address: ADDRESS,
    ...more,
  });

describe("the release command's proof that the full profile passed (AL-2671)", () => {
  it("is a fresh file that only the releaser can read, in a fresh directory only they can enter, and says what passed, on which commit, when, for which remote, and who wrote it", () => {
    const { directory, file, passedAt } = fresh();
    expect(RELEASE_PROOF_ENV).toBe("ASYM_RELEASE_PRODUCTION_PROOF");
    expect(path.basename(directory)).toMatch(/^core-release-proof-/);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      version: 1,
      commit: COMMIT,
      profile: "ci:preflight -- --full",
      passedAt: new Date(passedAt).toISOString(),
      remote: REMOTE,
      address: addressDigest(ADDRESS),
      writer: process.pid,
    });
    expect(readFileSync(file, "utf8")).not.toContain("credential");
    if (posix) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(directory).mode & 0o777).toBe(0o700);
    }
    expect(() =>
      writeReleaseProof({
        directory,
        commit: COMMIT,
        passedAt,
        remote: REMOTE,
        address: ADDRESS,
      }),
    ).toThrow(/EEXIST/);
  });

  it("is accepted for the commit and the remote it names", () => {
    const { file, passedAt } = fresh();
    expect(read(file)).toEqual({
      ok: true,
      commit: COMMIT,
      passedAt: new Date(passedAt).toISOString(),
    });
  });

  it("is refused for another commit", () => {
    const { file } = fresh();
    expect(read(file, { commit: OTHER })).toEqual({
      ok: false,
      reason: expect.stringMatching(/another commit/),
    });
    expect(read(file, { commit: "HEAD" }).ok).toBe(false);
  });

  it.each([
    ["another remote's name", { remote: "mirror" }],
    ["another address", { address: "/srv/git/core-mirror.git" }],
    ["no remote", { remote: undefined }],
    ["no address", { address: "" }],
  ])("R3: is refused for a push to %s", (_label, more) => {
    const { file } = fresh();
    expect(read(file, more)).toEqual({
      ok: false,
      reason: expect.stringMatching(/another remote/),
    });
    expect(read(file).ok).toBe(true);
  });

  it("is refused when stale: older than fifteen minutes, or from a time that has not come", () => {
    const old = fresh({
      passedAt: Date.now() - RELEASE_PROOF_MAX_AGE_MS - 1_000,
    });
    expect(read(old.file)).toEqual({
      ok: false,
      reason: expect.stringMatching(/fifteen minutes/),
    });
    const early = fresh({ passedAt: Date.now() + 60_000 });
    expect(read(early.file).ok).toBe(false);
    const { file } = fresh();
    expect(
      read(file, { now: Date.now() + RELEASE_PROOF_MAX_AGE_MS + 5_000 }).ok,
    ).toBe(false);
  });

  it("is refused when the command that wrote it is no longer running", () => {
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const { file } = fresh({ writer: ended });
    expect(read(file)).toEqual({
      ok: false,
      reason: expect.stringMatching(/no longer running/),
    });
    const live = fresh();
    expect(read(live.file, { isAlive: () => false }).ok).toBe(false);
  });

  it("is used once: after the hook has consumed it, it cannot be read again", () => {
    const { file } = fresh();
    consumeReleaseProof(file);
    expect(existsSync(file)).toBe(false);
    expect(read(file)).toEqual({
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
      "a proof of another profile",
      (file) => {
        writeFileSync(
          file,
          JSON.stringify({
            ...JSON.parse(readFileSync(file, "utf8")),
            profile: "ci:preflight -- --fast",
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
    expect(read(arrange(file, directory)).ok).toBe(false);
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
    expect(read(arrange(file, directory)).ok).toBe(false);
  });

  it("is refused when it belongs to another user", () => {
    const { file } = fresh();
    expect(read(file, { owner: 424242 })).toEqual({
      ok: false,
      reason: expect.stringMatching(/open to another user/),
    });
  });
});
