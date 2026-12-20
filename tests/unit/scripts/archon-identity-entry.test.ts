import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as FileSystem from "node:fs";

function factoryConfig(root: string) {
  return {
    version: 1,
    root,
    repository: {
      slug: "Asymmetric-al/core",
      targetBranch: "develop",
      remote: "https://example.invalid/core.git",
      mergeMethod: "merge",
    },
    archon: {
      serviceHome: "/home/admin",
      home: "/fixture/archon",
      executable: "/fixture/bin/archon",
      hostId: "fixture",
      port: 3190,
    },
    git: {
      executable: "/fixture/bin/git",
      authorName: "Fixture",
      authorEmail: "fixture@example.invalid",
    },
    github: { executable: "/fixture/bin/gh", configDir: "/profiles/gh" },
    executor: {
      docker: "/fixture/bin/docker",
      image: `sha256:${"f".repeat(64)}`,
    },
    nativeIdentity: {
      owner: "conrad",
      profile: "/home/admin/.claude",
      provider: "claude",
    },
    owners: {
      other: { profile: "/home/admin/.claude-other", githubLogin: "other" },
      conrad: { profile: "/home/admin/.claude", githubLogin: "conrad" },
    },
    defaultEndState: "PR_READY",
  };
}

const state = vi.hoisted(() => ({
  mkdir: vi.fn<(...args: unknown[]) => never>(),
  write: vi.fn<(...args: unknown[]) => never>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Stop and record even an attempted directory creation or file write before initial identity binding, including an attempt that leaves no file.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof FileSystem>()),
  mkdirSync: (...args: unknown[]) => state.mkdir(...args),
  writeFileSync: (...args: unknown[]) => state.write(...args),
}));

const stopped = new Error("initial binding fixture stopped");
const runId = "run-initial-binding";

const metadata = vi.fn(async () => {
  throw stopped;
});

let root: string;
let trace: string;

const cli = `
const fs = require("node:fs");
const [trace, owner, group, command, name, ...extra] = process.argv.slice(1);
if (group !== "state" || command !== "get" || !["core/factory","core/scope"].includes(name) || extra.length) {
  fs.appendFileSync(trace, JSON.stringify([group, command, name, ...extra]));
  process.exit(1);
}
process.stdout.write(JSON.stringify({ name, value: name === "core/scope" ? { owner } : null }));
`;

function selectorOwner(owner: string) {
  vi.stubEnv(
    "ARCHON_CLI_COMMAND",
    JSON.stringify([process.execPath, "-e", cli, trace, owner]),
  );
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  root = await mkdtemp(path.join(tmpdir(), "archon-entry-"));
  trace = path.join(root, "unexpected-commands");
  await writeFile(trace, "");

  const config = factoryConfig(
    root
      .split(path.sep)
      .join("/")
      .replace(/^[A-Za-z]:/, ""),
  );

  const file = path.join(root, "config.json");
  await writeFile(file, JSON.stringify(config));
  selectorOwner("conrad");
  vi.stubEnv("CORE_FACTORY_CONFIG", file);
  vi.stubEnv("WORKFLOW_ID", runId);
  vi.stubEnv(
    "ARCHON_NODE_EXECUTION",
    JSON.stringify({
      runId,
      path: "facts",
      invocation: { id: "entry", loopPath: [] },
      attempt: { id: "one" },
    }),
  );
  vi.stubEnv("INPUTS_MODE", "boundary");
  vi.stubEnv("INPUTS_CONVERSATION", "conversation-fixture");
  vi.stubGlobal("fetch", metadata);
  state.mkdir.mockImplementation(() => {
    throw stopped;
  });
  state.write.mockImplementation(() => {
    throw stopped;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("initial model entry bindings", () => {
  it.each([
    [
      "select/facts",
      () =>
        import("../../../scripts/archon-factory/pack/select/scripts/facts.ts"),
    ],
    [
      "answer/facts",
      () =>
        import("../../../scripts/archon-factory/pack/answer/scripts/facts.ts"),
    ],
    [
      "analyze/collect",
      () =>
        import("../../../scripts/archon-factory/pack/analyze/scripts/collect.ts"),
    ],
    [
      "probe/identity",
      () =>
        import("../../../scripts/archon-factory/pack/probe/scripts/identity.ts"),
    ],
  ] as const)(
    "binds %s before model-facing context or side effects",
    async (_name, load) => {
      await expect(load()).rejects.toThrow(
        /^identity-run-metadata-unavailable$/,
      );
      expect(metadata).toHaveBeenCalledExactlyOnceWith(
        `http://127.0.0.1:3190/api/workflows/runs/${runId}`,
        expect.objectContaining({ redirect: "error" }),
      );
      expect(state.mkdir).not.toHaveBeenCalled();
      expect(state.write).not.toHaveBeenCalled();
      await expect(readFile(trace, "utf-8")).resolves.toBe("");
    },
  );

  it("refuses another selector scope owner before binding or ranking", async () => {
    selectorOwner("other");
    await expect(
      import("../../../scripts/archon-factory/pack/select/scripts/facts.ts"),
    ).rejects.toThrow(/^identity-owner-mismatch$/);
    expect(metadata).not.toHaveBeenCalled();
    await expect(readFile(trace, "utf-8")).resolves.toBe("");
  });
});
