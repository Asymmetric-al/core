import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EligibilityInput } from "../../../scripts/archon-factory/pack/.shared/eligibility";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeAdmissionFiles } from "./support/archon-admission-files";
import { scopeDigest } from "../../../scripts/archon-factory/pack/select/scripts/intake-logic.mjs";
import type * as IdentityModule from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
import type * as ArchonModule from "../../../scripts/archon-factory/pack/.shared/archon.mjs";

type Binding = {
  owner: string;
  profile: string;
  provider: string;
  profileDigest: string;
};

const state = vi.hoisted(() => ({
  config: {
    version: 1,
    root: "",
    archon: {
      home: "/fixture/archon",
      executable: "/fixture/archon/bin",
      hostId: "fixture",
    },
    repository: {
      slug: "Asymmetric-al/core",
      remote: "fixture",
      targetBranch: "develop",
      mergeMethod: "squash",
    },
    git: {
      executable: "/fixture/git",
      authorName: "Fixture",
      authorEmail: "fixture@example.invalid",
    },
    github: { executable: "/fixture/gh", configDir: "/fixture/github" },
    executor: { docker: "/fixture/docker", image: `sha256:${"e".repeat(64)}` },
    owners: {
      conrad: { profile: "/home/admin/.claude", githubLogin: "conrad" },
    },
    defaultEndState: "PR_READY",
  },
  scope: { v: 1, owner: "conrad", issues: [12], endState: "PR_READY" },
  binding: {
    owner: "conrad",
    profile: "/home/admin/.claude",
    provider: "claude",
    profileDigest: "a".repeat(64),
  },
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
  } satisfies EligibilityInput,
  read: vi.fn<(...args: unknown[]) => Binding>(),
  verify: vi.fn<(...args: unknown[]) => Promise<Binding>>(),
  observe: vi.fn<
    (...args: unknown[]) => Promise<{
      scopeRevision: string;
      scopeDocumentRevision: number;
      capacity: number;
      input: EligibilityInput;
    }>
  >(),
  storage:
    vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; code: string }>>(),
  put: vi.fn(),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/identity.mjs",
  async (original) => ({
    ...(await original<typeof IdentityModule>()),
    readRunIdentity: (...args: unknown[]) => state.read(...args),
    verifyNativeIdentity: (...args: unknown[]) => state.verify(...args),
  }),
);

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/archon.mjs",
  async (original) => ({
    ...(await original<typeof ArchonModule>()),
    createArchon: () => ({
      get: async (name: string) => {
        if (name === "core/factory") {
          return { value: { v: 1, intake: "open", mode: "run" }, revision: 1 };
        }

        if (name === "core/issues/12") {
          return { value: null, revision: 1 };
        }

        if (name !== "core/scope") {
          throw new Error(`Unexpected state read: ${name}`);
        }

        return { value: state.scope, revision: 1 };
      },
      put: state.put,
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

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/storage-policy.mjs",
  () => ({
    checkFactoryStorage: (...args: unknown[]) => state.storage(...args),
  }),
);

const stopped = new Error("admission fixture stopped");

let root: string;
let admissionFile: string;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  root = mkdtempSync(path.join(tmpdir(), "archon-admission-"));
  state.config.root = root
    .split(path.sep)
    .join("/")
    .replace(/^[A-Za-z]:/, "");
  state.input.scope.revision = scopeDigest(state.scope);

  const workflow = "run-select-identity";
  const files = writeAdmissionFiles(state.config, workflow, state.input);

  admissionFile = files.admissionFile;
  vi.stubEnv("CORE_FACTORY_CONFIG", files.configFile);
  vi.stubEnv("WORKFLOW_ID", workflow);
  state.read.mockReturnValue(state.binding);
  state.verify.mockResolvedValue(state.binding);
  state.observe.mockResolvedValue({
    scopeRevision: state.input.scope.revision,
    scopeDocumentRevision: 1,
    capacity: 1,
    input: structuredClone(state.input),
  });
  state.storage.mockResolvedValue({ ok: true, code: "STORAGE_READY" });
  state.put.mockRejectedValue(stopped);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw stopped;
  });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("selector admission binding", () => {
  it("keeps the selector's bound digest instead of calculating a new ambient identity", async () => {
    await expect(
      import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
    ).rejects.toThrow(stopped);
    expect(state.verify).toHaveBeenCalledWith({
      config: state.config,
      owner: "conrad",
      expectedDigest: state.binding.profileDigest,
    });

    const assignment: unknown = expect.objectContaining({
      profileDigest: state.binding.profileDigest,
    });

    expect(state.put).toHaveBeenCalledWith(
      "core/issues/12",
      expect.objectContaining({ assignment }),
      expect.anything(),
    );
  });

  it.each(["identity-drift", "identity-run-binding-missing"])(
    "refuses %s before recording any assignment",
    async (code) => {
      const { NativeIdentityRefusal } =
        await import("../../../scripts/archon-factory/pack/.shared/identity.mjs");

      if (code === "identity-run-binding-missing") {
        state.read.mockImplementation(() => {
          throw new NativeIdentityRefusal(code);
        });
      } else {
        state.verify.mockRejectedValue(new NativeIdentityRefusal(code));
      }

      await expect(
        import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
      ).rejects.toThrow(stopped);
      expect(state.observe).not.toHaveBeenCalled();
      expect(state.storage).not.toHaveBeenCalled();
      expect(state.put).not.toHaveBeenCalled();
      expect(readFileSync(admissionFile, "utf-8")).toContain(code);
    },
  );
});
