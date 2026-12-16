import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as FileSystem from "node:fs";
import type {
  AdmissionGate,
  EligibilityInput,
  WorkItem,
} from "../../../scripts/archon-factory/pack/.shared/eligibility";
import type * as ConfigModule from "../../../scripts/archon-factory/pack/.shared/config.mjs";
import type * as IdentityModule from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
import type * as ArchonModule from "../../../scripts/archon-factory/pack/.shared/archon.mjs";

type Ledger = {
  frontier: string[];
  scopeRevision: string;
  scopeDocumentRevision: number;
  input?: EligibilityInput;
};

type Fresh = {
  scopeRevision: string;
  scopeDocumentRevision: number;
  capacity: number;
  input: EligibilityInput | null;
};

const state = vi.hoisted(() => ({
  ledger: null as Ledger | null,
  config: {
    root: "/factory",
    repository: { slug: "Asymmetric-al/core" },
    github: { executable: "gh" },
    owners: { conrad: { profile: "/home/admin/.claude" } },
  },
  observe: vi.fn<(...args: unknown[]) => Promise<Fresh>>(),
  put: vi.fn(),
  write: vi.fn<(...args: unknown[]) => void>(),
  verify: vi.fn<(...args: unknown[]) => Promise<{ profileDigest: string }>>(),
  storage:
    vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; code: string }>>(),
}));

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof FileSystem>()),
  readFileSync: () => JSON.stringify(state.ledger),
  writeFileSync: (...args: unknown[]) => state.write(...args),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/config.mjs",
  async (original) => ({
    ...(await original<typeof ConfigModule>()),
    loadConfig: () => state.config,
  }),
);

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/identity.mjs",
  async (original) => ({
    ...(await original<typeof IdentityModule>()),
    readRunIdentity: () => ({ owner: "conrad", profileDigest: "a".repeat(64) }),
    verifyNativeIdentity: (...args: unknown[]) => state.verify(...args),
  }),
);

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/archon.mjs",
  async (original) => ({
    ...(await original<typeof ArchonModule>()),
    createArchon: () => ({
      get: async (name: string) => ({
        value: name === "core/issues/12" ? null : { owner: "conrad" },
        revision: 1,
      }),
      put: state.put,
    }),
  }),
);

vi.mock("../../../scripts/archon-factory/pack/.shared/round.mjs", () => ({
  policyRevision: () => ({ policyRevision: "c".repeat(64) }),
}));

vi.mock("../../../scripts/archon-factory/pack/.shared/github.mjs", () => ({
  githubToken: async () => "synthetic-fixture",
  createGitHub: () => ({}),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/storage-policy.mjs",
  () => ({
    checkFactoryStorage: (...args: unknown[]) => state.storage(...args),
  }),
);

vi.mock(
  "../../../scripts/archon-factory/pack/select/scripts/intake-logic.mjs",
  () => ({ admissionCheck: () => ({ ok: true, endState: "PR_READY" }) }),
);

vi.mock(
  "../../../scripts/archon-factory/pack/select/scripts/admission-observations.mjs",
  () => ({ observeAdmission: (...args: unknown[]) => state.observe(...args) }),
);

const stopped = new Error("final admission fixture stopped");
let ledger: Ledger;
let fresh: Fresh;
let freshItems: EligibilityInput["items"];
let freshCandidate: WorkItem;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("WORKFLOW_ID", "select-final-check");

  const candidate: WorkItem = {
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
  };

  const input: EligibilityInput = {
    scope: { revision: "b".repeat(64), approvedIssueIds: ["#12"] },
    items: { "#12": { status: "found", value: candidate } },
  };

  ledger = {
    frontier: ["#12"],
    scopeRevision: "b".repeat(64),
    scopeDocumentRevision: 1,
    input,
  };
  freshCandidate = structuredClone(candidate);
  freshItems = { "#12": { status: "found", value: freshCandidate } };
  fresh = {
    scopeRevision: "b".repeat(64),
    scopeDocumentRevision: 1,
    capacity: 1,
    input: { scope: structuredClone(input.scope), items: freshItems },
  };
  state.ledger = ledger;
  state.observe.mockImplementation(async () => fresh);
  state.verify.mockResolvedValue({ profileDigest: "a".repeat(64) });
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
});

const run = async () =>
  await expect(
    import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
  ).rejects.toThrow(stopped);

describe("final admission fresh observation barrier", () => {
  it.each<AdmissionGate>(["owner", "sharedArea", "resources", "hold"])(
    "refuses a fresh %s conflict despite the earlier frontier",
    async (gate) => {
      freshCandidate.admission[gate] = "conflict";
      await run();
      expect(state.put).not.toHaveBeenCalled();
      expect(state.write).toHaveBeenCalledWith(
        expect.stringContaining("admission.json"),
        expect.stringContaining("admission-changed"),
      );
    },
  );

  it("refuses newly unsatisfied integration dependencies", async () => {
    freshCandidate.dependencies = [
      { kind: "implementation", targetId: "#50", requires: "integrated" },
    ];
    freshItems["#50"] = { status: "missing" };
    await run();
    expect(state.put).not.toHaveBeenCalled();
  });

  it("refuses material context drift even when the selected issue remains eligible", async () => {
    freshCandidate.contextRevision = "context-v2";
    await run();
    expect(state.put).not.toHaveBeenCalled();
  });

  it("refuses a full capacity observation", async () => {
    fresh.capacity = 0;
    await run();
    expect(state.put).not.toHaveBeenCalled();
  });

  it("refuses unavailable fresh evidence", async () => {
    state.observe.mockRejectedValue(new Error("synthetic unavailable"));
    await run();
    expect(state.put).not.toHaveBeenCalled();
  });

  it.each(["scopeRevision", "scopeDocumentRevision"])(
    "refuses changed %s",
    async (field) => {
      Object.assign(fresh, {
        [field]: field === "scopeRevision" ? "d".repeat(64) : 2,
      });
      await run();
      expect(state.put).not.toHaveBeenCalled();
    },
  );

  it("refuses a missing historical context baseline", async () => {
    delete ledger.input;
    await run();
    expect(state.put).not.toHaveBeenCalled();
  });

  it("durably refuses malformed fresh input", async () => {
    fresh.input = null;
    await run();
    expect(state.put).not.toHaveBeenCalled();
    expect(state.write).toHaveBeenCalledWith(
      expect.stringContaining("admission.json"),
      expect.stringContaining("admission-observations-unavailable"),
    );
  });

  it("writes an unchanged eligible choice only after the awaited identity and fresh checks", async () => {
    await run();
    expect(state.observe).toHaveBeenCalledOnce();
    expect(state.verify.mock.invocationCallOrder[0]).toBeLessThan(
      state.observe.mock.invocationCallOrder[0],
    );
    expect(state.observe.mock.invocationCallOrder[0]).toBeLessThan(
      state.put.mock.invocationCallOrder[0],
    );
    expect(state.storage.mock.invocationCallOrder[0]).toBeLessThan(
      state.put.mock.invocationCallOrder[0],
    );
    expect(state.put).toHaveBeenCalledWith(
      "core/issues/12",
      expect.objectContaining({
        assignment: expect.objectContaining({ profileDigest: "a".repeat(64) }),
      }),
      { ifRevision: 1 },
    );
  });
});
