import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { repositoryGitEnvironment } from "../../../scripts/git/environment.mjs";
import {
  evaluatePrePushGuard,
  parsePrePushUpdates,
} from "../../../scripts/git/pre-push-guard.mjs";
import {
  provenReleasePush,
  runPrePush,
  selectPreflight,
} from "../../../scripts/git/pre-push.mjs";
import {
  createReleaseProofDirectory,
  writeReleaseProof,
} from "../../../scripts/release/release-proof.mjs";

const COMMIT = "a".repeat(40);
const OTHER = "c".repeat(40);
const BEFORE = "b".repeat(40);
const ZERO = "0".repeat(40);
const PRODUCTION_PUSH = `refs/heads/develop ${COMMIT} refs/heads/production ${BEFORE}\n`;
const FEATURE_PUSH = `refs/heads/feature/x ${COMMIT} refs/heads/feature/x ${BEFORE}\n`;
const ORIGIN = ["origin", "https://github.com/Asymmetric-al/core.git"];
const MIRROR = ["mirror", "/srv/git/core-mirror.git"];
const MARKER = { ASYM_RELEASE_PRODUCTION_PUSH: "1" };
const REASON = {
  ASYM_RELEASE_PRODUCTION_REASON: "release aaaaaaaaaaaa to production",
};
const EMERGENCY = {
  ASYM_PRODUCTION_PUSH_BYPASS_REASON: "restore previous production deploy",
};
const REFUSAL =
  "release:production refused: 1 open release-blocker issue(s) in Asymmetric-al/core";
const PROFILE = ["run", "ci:preflight", "--", "--full"];

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function proof(commit = COMMIT, passedAt = Date.now(), writer = process.pid) {
  const directory = createReleaseProofDirectory();
  directories.push(directory);
  return writeReleaseProof({
    directory,
    commit,
    passedAt,
    remote: ORIGIN[0],
    address: ORIGIN[1],
    writer,
  });
}

const release = (file: string) => ({
  ...MARKER,
  ...REASON,
  ASYM_RELEASE_PRODUCTION_PROOF: file,
});

type Options = {
  profile?: number;
  blocked?: boolean;
  pushTo?: string[];
};

function push(
  input: string,
  env: Record<string, string>,
  { profile = 0, blocked = false, pushTo = ORIGIN }: Options = {},
  hook: typeof runPrePush = runPrePush,
) {
  const order: string[] = [];
  const commands: string[][] = [];
  const runCommand = vi.fn((_command: string, args: string[]) => {
    commands.push(args);
    order.push("profile");
    return { status: profile };
  });
  const checkReleaseBlockers = vi.fn((_options: { stage: string }) => {
    order.push("blockers");
    if (blocked) throw new Error(REFUSAL);
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const status = hook({
      input,
      env,
      runCommand,
      checkReleaseBlockers,
      pushTo,
    });
    return {
      status,
      order,
      commands,
      checkReleaseBlockers,
      printed: errors.mock.calls.flat().join("\n"),
      logged: logs.mock.calls.flat().join("\n"),
    };
  } finally {
    errors.mockRestore();
    logs.mockRestore();
  }
}

function developHook({
  env,
  input,
  runCommand,
}: {
  env: Record<string, string>;
  input: string;
  runCommand: (
    command: string,
    args: string[],
    options: object,
  ) => { status?: number | null; error?: Error };
}) {
  const updates = parsePrePushUpdates(input);
  const guardResult = evaluatePrePushGuard({ updates, env });
  if (!guardResult.allowed) {
    console.error(`[pre-push-guard] blocked: ${guardResult.reason}`);
    console.error(`[pre-push-guard] ${guardResult.remediation}`);
    return 1;
  }
  console.log(`[pre-push-guard] allowed: ${guardResult.reason}`);
  const selection = selectPreflight({ updates, env });
  if (!selection.ok) {
    console.error(`[pre-push] blocked: ${selection.reason}`);
    return 1;
  }
  console.log(
    `[pre-push] running the ${selection.profile} profile: bun ${selection.args.join(" ")}`,
  );
  const result = runCommand("bun", selection.args, {
    env: repositoryGitEnvironment(env),
    stdio: "inherit",
  });
  if (result.error) {
    console.error(
      `[pre-push] failed to run ci:preflight: ${result.error.message}`,
    );
    return 1;
  }
  return result.status ?? 1;
}

describe("the push hook skips its profile only for the release command's proven push (AL-2671)", () => {
  it("skips the profile, uses the proof up, and reads the release blockers once more", () => {
    const file = proof();
    const result = push(PRODUCTION_PUSH, release(file));
    expect(result.status).toBe(0);
    expect(result.order).toEqual(["blockers"]);
    expect(result.commands).toEqual([]);
    expect(result.checkReleaseBlockers).toHaveBeenCalledWith({
      stage: "at the push",
    });
    expect(result.logged).toMatch(
      /the release command ran the full profile on a{40} at .*: this push does not run it again/,
    );
    expect(existsSync(file)).toBe(false);
  });

  it("refuses when a release blocker is open at the push, and prints which", () => {
    const result = push(PRODUCTION_PUSH, release(proof()), { blocked: true });
    expect(result.status).toBe(1);
    expect(result.printed).toContain(`[pre-push] blocked: ${REFUSAL}`);
  });

  it("uses a proof once: the same environment a second time runs the profile, as on develop", () => {
    const env = release(proof());
    expect(push(PRODUCTION_PUSH, env).order).toEqual(["blockers"]);
    const again = push(PRODUCTION_PUSH, env);
    expect(again.status).toBe(0);
    expect(again.order).toEqual(["profile"]);
    expect(again.commands).toEqual([PROFILE]);
  });

  it("R3: takes the proof only for the remote the command pushed to: a push to another remote with the same environment and commit runs the profile and leaves the proof for the command's own push", () => {
    const file = proof();
    const env = release(file);
    const mirrored = push(PRODUCTION_PUSH, env, { pushTo: MIRROR });
    expect(mirrored.status).toBe(0);
    expect(mirrored.order).toEqual(["profile"]);
    expect(existsSync(file)).toBe(true);
    const own = push(PRODUCTION_PUSH, env);
    expect(own.order).toEqual(["blockers"]);
    expect(existsSync(file)).toBe(false);
  });

  it("fails closed with the blocker reader it uses by default, when gh cannot be run", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "pre-push-no-gh-"));
    directories.push(empty);
    vi.stubEnv("PATH", empty);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const status = runPrePush({
        input: PRODUCTION_PUSH,
        env: release(proof()),
        pushTo: ORIGIN,
        runCommand: () => ({ status: 0 }),
      });
      expect(status).toBe(1);
      expect(errors.mock.calls.flat().join("\n")).toMatch(
        /could not verify release blockers/,
      );
    } finally {
      errors.mockRestore();
      logs.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("every other push is the hook of develop, to the byte (AL-2671)", () => {
  const valid = () => release(proof());
  const cases: Array<
    [string, string, () => Record<string, string>, string[]?]
  > = [
    ["an ordinary push with no variable", FEATURE_PUSH, () => ({})],
    [
      "an ordinary push with every release variable set, a valid proof among them",
      FEATURE_PUSH,
      () => ({ ...valid(), ...EMERGENCY }),
    ],
    [
      "an ordinary push that asks for the full profile, with the release variables set",
      FEATURE_PUSH,
      () => ({ ...valid(), ASYM_PRE_PUSH_PROFILE: "full" }),
    ],
    [
      "an ordinary push with a mistyped profile and the release variables set",
      FEATURE_PUSH,
      () => ({ ...valid(), ASYM_PRE_PUSH_PROFILE: "ful" }),
    ],
    ["a direct push to production", PRODUCTION_PUSH, () => ({})],
    [
      "a direct push to production with only a proof in the environment",
      PRODUCTION_PUSH,
      () => ({ ASYM_RELEASE_PRODUCTION_PROOF: proof() }),
    ],
    ["the emergency push", PRODUCTION_PUSH, () => ({ ...EMERGENCY })],
    [
      "the emergency push with a left-over release marker",
      PRODUCTION_PUSH,
      () => ({ ...EMERGENCY, ...MARKER }),
    ],
    [
      "the emergency push with a left-over marker and a left-over proof",
      PRODUCTION_PUSH,
      () => ({
        ...EMERGENCY,
        ...MARKER,
        ASYM_RELEASE_PRODUCTION_PROOF: proof(),
      }),
    ],
    [
      "the emergency push with every left-over release variable, the proof's file gone",
      PRODUCTION_PUSH,
      () => ({
        ...EMERGENCY,
        ...release("/tmp/core-release-proof-gone/proof.json"),
      }),
    ],
    [
      "a push with the marker and the reason and no proof, as a release made before this change",
      PRODUCTION_PUSH,
      () => ({ ...MARKER, ...REASON }),
    ],
    [
      "a release push whose proof names another commit",
      PRODUCTION_PUSH,
      () => release(proof(OTHER)),
    ],
    [
      "a release push whose proof is older than fifteen minutes",
      PRODUCTION_PUSH,
      () => release(proof(COMMIT, Date.now() - 16 * 60_000)),
    ],
    [
      "a release push whose proof was written by a process that has ended",
      PRODUCTION_PUSH,
      () =>
        release(proof(COMMIT, Date.now(), spawnSync("node", ["-e", ""]).pid)),
    ],
    [
      "a release push that also updates another branch",
      `${PRODUCTION_PUSH}${FEATURE_PUSH}`,
      valid,
    ],
    [
      "a release push that deletes production",
      `(delete) ${ZERO} refs/heads/production ${BEFORE}\n`,
      () => release(proof(ZERO)),
    ],
    [
      "the command's own environment and commit, pushed to another remote",
      PRODUCTION_PUSH,
      valid,
      MIRROR,
    ],
    [
      "the command's own environment and commit, pushed to the same address under another remote's name",
      PRODUCTION_PUSH,
      valid,
      ["upstream", ORIGIN[1]!],
    ],
    [
      "the command's own environment and commit, pushed to another address under the same name",
      PRODUCTION_PUSH,
      valid,
      [ORIGIN[0]!, MIRROR[1]!],
    ],
    [
      "the command's own environment and commit, when the hook is not told the remote",
      PRODUCTION_PUSH,
      valid,
      [],
    ],
  ];

  it.each(cases)("%s", (_label, input, environment, pushTo) => {
    const env = environment();
    const file = env.ASYM_RELEASE_PRODUCTION_PROOF;
    const kept = file ? existsSync(file) : false;
    for (const profile of [0, 3]) {
      const now = push(input, env, { profile, pushTo });
      const develop = push(
        input,
        env,
        { profile, pushTo },
        developHook as typeof runPrePush,
      );
      expect(now.status).toBe(develop.status);
      expect(now.commands).toEqual(develop.commands);
      expect(now.logged).toBe(develop.logged);
      expect(now.printed).toBe(develop.printed);
      expect(now.checkReleaseBlockers).not.toHaveBeenCalled();
    }
    if (file) expect(existsSync(file)).toBe(kept);
  });

  it("holds the proof to all of its conditions: the marker, the reason, production alone, and a proof that reads for the pushed commit and remote", () => {
    const file = proof();
    const updates = parsePrePushUpdates(PRODUCTION_PUSH);
    const accepted = { ok: true, commit: COMMIT, passedAt: "t" };
    const readProof = vi.fn(() => accepted);
    expect(
      provenReleasePush({
        updates,
        env: release(file),
        pushTo: ORIGIN,
        readProof,
      }),
    ).toEqual({ file, ...accepted });
    expect(readProof).toHaveBeenCalledWith({
      file,
      commit: COMMIT,
      remote: ORIGIN[0],
      address: ORIGIN[1],
    });
    for (const env of [
      { ...REASON, ASYM_RELEASE_PRODUCTION_PROOF: file },
      { ...MARKER, ASYM_RELEASE_PRODUCTION_PROOF: file },
      { ...MARKER, ...REASON },
      { ...release(file), ASYM_RELEASE_PRODUCTION_PUSH: "true" },
      { ...release(file), ASYM_RELEASE_PRODUCTION_REASON: "  " },
    ]) {
      expect(
        provenReleasePush({ updates, env, pushTo: ORIGIN, readProof }),
      ).toBeNull();
    }
    expect(
      provenReleasePush({
        updates,
        env: release(file),
        pushTo: ORIGIN,
        readProof: () => ({ ok: false, reason: "no" }),
      }),
    ).toBeNull();
  });
});
