import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeAdmissionFiles } from "./support/archon-admission-files";
import { scopeDigest } from "../../../scripts/archon-factory/pack/select/scripts/intake-logic.mjs";
import type * as ArchonModule from "../../../scripts/archon-factory/pack/.shared/archon.mjs";

type Storage = {
  ok: boolean;
  code: string;
  targetIndex?: number;
  role?: string;
};

type Observation = {
  scopeRevision: string;
  scopeDocumentRevision: number;
  capacity: number;
  input: typeof state.input;
};

const state = vi.hoisted(() => ({
  config: {
    version: 1,
    root: "",
    archon: {
      home: "/native",
      executable: "/native/archon",
      hostId: "selector",
    },
    repository: {
      slug: "Asymmetric-al/core",
      remote: "https://example.invalid/core.git",
      targetBranch: "develop",
      mergeMethod: "squash",
    },
    git: {
      executable: "/usr/bin/git",
      authorName: "Factory",
      authorEmail: "factory@example.invalid",
    },
    github: { executable: "/usr/bin/gh", configDir: "/factory/gh" },
    executor: { docker: "/usr/bin/docker", image: `sha256:${"d".repeat(64)}` },
    owners: { conrad: { profile: "/native/conrad", githubLogin: "conrad" } },
    defaultEndState: "PR_READY",
  },
  scope: { v: 1, issues: [12], owner: "conrad", endState: "PR_READY" },
  input: {
    scope: { revision: "b".repeat(64), approvedIssueIds: ["#12"] },
    items: {
      "#12": {
        status: "found",
        value: {
          id: "#12",
          contextRevision: "context-v1",
          eligibleSinceMs: 1,
          dependenciesReconciled: true,
          dependencies: [],
          evidence: [],
          admission: {
            hold: "clear",
            owner: "clear",
            sharedArea: "clear",
            resources: "clear",
          },
        },
      },
    },
  },
  observe: vi.fn<(...args: unknown[]) => Promise<Observation>>(),
  guard: vi.fn<(...args: unknown[]) => Promise<Storage>>(),
  put: vi.fn<(...args: unknown[]) => Promise<never>>(),
  fire: vi.fn<(...args: unknown[]) => void>(),
  identity: vi.fn<(...args: unknown[]) => Promise<{ profileDigest: string }>>(),
  events: [] as string[],
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/storage-policy.mjs",
  () => ({
    checkFactoryStorage: (...args: unknown[]) => state.guard(...args),
  }),
);

vi.mock("../../../scripts/archon-factory/pack/.shared/identity.mjs", () => ({
  NativeIdentityRefusal: class extends Error {},
  readRunIdentity: () => ({ owner: "conrad", profileDigest: "a".repeat(64) }),
  verifyNativeIdentity: (...args: unknown[]) => state.identity(...args),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/archon.mjs",
  async (original) => ({
    ...(await original<typeof ArchonModule>()),
    createArchon: () => ({
      get: async (name: string) => {
        if (name === "core/issues/12") {
          return { value: null, revision: 1 };
        }

        if (name === "core/factory") {
          return { value: { v: 1, mode: "run", intake: "open" }, revision: 1 };
        }

        if (name === "core/scope") {
          return { value: state.scope, revision: 1 };
        }

        throw new Error(`Unexpected selector document: ${name}`);
      },
      put: (...args: unknown[]) => state.put(...args),
    }),
  }),
);

vi.mock("../../../scripts/archon-factory/pack/.shared/github.mjs", () => ({
  githubToken: async () => "fixture-token",
  createGitHub: () => ({}),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/select/scripts/admission-observations.mjs",
  () => ({ observeAdmission: (...args: unknown[]) => state.observe(...args) }),
);

vi.mock("../../../scripts/archon-factory/pack/.shared/webhook.mjs", () => ({
  fireRound: (...args: unknown[]) => state.fire(...args),
}));

const EXIT = new Error("admission stopped");

let root: string;
let admissionFile: string;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  state.events = [];
  root = mkdtempSync(path.join(tmpdir(), "archon-admission-"));
  state.config.root = root
    .split(path.sep)
    .join("/")
    .replace(/^[A-Za-z]:/, "");
  state.input.scope.revision = scopeDigest(state.scope);

  const workflow = "select-12";
  const files = writeAdmissionFiles(state.config, workflow, state.input);

  admissionFile = files.admissionFile;
  vi.stubEnv("CORE_FACTORY_CONFIG", files.configFile);
  vi.stubEnv("WORKFLOW_ID", workflow);
  vi.stubEnv("ARTIFACTS_DIR", "/artifacts/select-12");
  state.observe.mockResolvedValue({
    scopeRevision: state.input.scope.revision,
    scopeDocumentRevision: 1,
    capacity: 1,
    input: structuredClone(state.input),
  });
  state.guard.mockImplementation(async () => {
    state.events.push("storage");

    return { ok: true, code: "STORAGE_READY" };
  });
  state.identity.mockImplementation(async () => {
    state.events.push("identity");

    return { profileDigest: "a".repeat(64) };
  });
  state.put.mockImplementation(async () => {
    state.events.push("put");
    throw EXIT;
  });
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw EXIT;
  });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const admit = () =>
  import("../../../scripts/archon-factory/pack/select/scripts/admit.ts");

describe("storage at the actual selector assignment boundary", () => {
  it("awaits storage after native identity and immediately before assignment", async () => {
    const { promise, resolve: release } = Promise.withResolvers<Storage>();

    state.guard.mockReturnValue(promise);
    const running = admit();
    await vi.waitFor(() => expect(state.guard).toHaveBeenCalledOnce());
    expect(state.put).not.toHaveBeenCalled();
    expect(state.fire).not.toHaveBeenCalled();
    expect(state.observe).toHaveBeenCalledOnce();
    expect(state.identity).toHaveBeenCalledBefore(state.observe);
    expect(state.observe).toHaveBeenCalledBefore(state.guard);
    expect(state.guard).toHaveBeenCalledWith({
      config: state.config,
      operation: "admission",
      runId: "select-12",
      artifacts: "/artifacts/select-12",
    });
    release({ ok: true, code: "STORAGE_READY" });
    await expect(running).rejects.toBe(EXIT);
    expect(state.put).toHaveBeenCalledOnce();
    expect(state.guard).toHaveBeenCalledBefore(state.put);
    expect(state.events).toEqual(["identity", "put"]);
  });

  it.each([
    "STORAGE_POLICY_MISSING",
    "STORAGE_INODES_LOW",
    "STORAGE_PROBE_MISMATCH",
    "STORAGE_PROBE_FAILED",
  ])("refuses %s without assignment or dispatch", async (code) => {
    state.guard.mockResolvedValue({
      ok: false,
      code,
      targetIndex: 2,
      role: "native-state",
    });
    await expect(admit()).rejects.toBe(EXIT);
    expect(state.put).not.toHaveBeenCalled();
    expect(state.fire).not.toHaveBeenCalled();

    const record: unknown = JSON.parse(readFileSync(admissionFile, "utf-8"));

    expect(record).toMatchObject({ admitted: "", code, storage: { code } });
  });

  it("preserves the native identity refusal before any storage probe", async () => {
    state.identity.mockRejectedValue(new Error("identity fixture refusal"));
    await expect(admit()).rejects.toThrow("identity fixture refusal");
    expect(state.observe).not.toHaveBeenCalled();
    expect(state.guard).not.toHaveBeenCalled();
    expect(state.put).not.toHaveBeenCalled();
  });
});
