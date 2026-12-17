import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bindRunIdentity } from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
import { setupAdmission } from "./archon-admission-fixture";

import { ProcessError } from "../../../scripts/archon-factory/pack/.shared/proc.mjs";
import { scopeDigest } from "../../../scripts/archon-factory/pack/select/scripts/intake-logic.mjs";

import type {
  AdmissionGate,
  EligibilityInput,
  WorkItem,
} from "../../../scripts/archon-factory/pack/.shared/eligibility";
import type * as ChildProcesses from "node:child_process";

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

const scope = { v: 1, owner: "conrad", issues: [12], endState: "PR_READY" };
const revision = scopeDigest(scope);

const state = vi.hoisted(() => ({
  observe: vi.fn<(...args: unknown[]) => Promise<Fresh>>(),
}));

const runId = "select-final-check";
let admission: Awaited<ReturnType<typeof setupAdmission>>;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The admission script runs gh and an Archon state put on import. Capture the revision and payload without signing in or assigning real work.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcesses>()),
  spawn: (file: string, args: string[], options: ChildProcesses.SpawnOptions) =>
    admission.spawn(file, args, options),
}));

vi.mock(
  "../../../scripts/archon-factory/pack/select/scripts/admission-observations.mjs",
  () => ({ observeAdmission: (...args: unknown[]) => state.observe(...args) }),
);

const stopped = new Error("final admission fixture stopped");
let root: string;
let runDir: string;
let ledger: Ledger;
let fresh: Fresh;
let freshItems: EligibilityInput["items"];
let freshCandidate: WorkItem;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  root = mkdtempSync(path.join(tmpdir(), "archon-admit-"));
  admission = await setupAdmission(root, runId);
  bindRunIdentity({
    config: admission.config,
    runId,
    binding: admission.identity.binding,
  });
  runDir = path.join(root, "runs", runId);
  vi.stubGlobal("fetch", async () => {
    admission.unexpected.push("fetch");
    throw new Error("Unexpected admission request");
  });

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
    scope: { revision, approvedIssueIds: ["#12"] },
    items: { "#12": { status: "found", value: candidate } },
  };

  ledger = {
    frontier: ["#12"],
    scopeRevision: revision,
    scopeDocumentRevision: 1,
    input,
  };
  freshCandidate = structuredClone(candidate);
  freshItems = { "#12": { status: "found", value: freshCandidate } };
  fresh = {
    scopeRevision: revision,
    scopeDocumentRevision: 1,
    capacity: 1,
    input: { scope: structuredClone(input.scope), items: freshItems },
  };
  state.observe.mockImplementation(async () => fresh);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw stopped;
  });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();

  admission.storage.assertClean();

  if (admission.unexpected.length > 0) {
    throw new Error(admission.unexpected.join(", "));
  }
});

async function run(failure = stopped) {
  writeFileSync(path.join(runDir, "eligibility.json"), JSON.stringify(ledger));
  await expect(
    import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
  ).rejects.toThrow(failure);
  expect(admission.unexpected).toEqual([]);
  expect(admission.verify).toHaveBeenCalledOnce();
  expect(admission.authenticate).toHaveBeenCalledOnce();
  expect(admission.verify).toHaveBeenCalledBefore(admission.authenticate);
  expect(admission.observe).not.toHaveBeenCalled();
  expect(admission.read.mock.calls.flat()).toEqual(
    failure === stopped
      ? ["core/scope"]
      : ["core/scope", "core/factory", "core/scope", "core/issues/12"],
  );
}

describe("final admission fresh observation barrier", () => {
  it.each<AdmissionGate>(["owner", "sharedArea", "resources", "hold"])(
    "refuses a fresh %s conflict despite the earlier frontier",
    async (gate) => {
      freshCandidate.admission[gate] = "conflict";
      await run();
      expect(admission.put).not.toHaveBeenCalled();
      expect(
        readFileSync(path.join(runDir, "admission.json"), "utf-8"),
      ).toContain("admission-changed");
    },
  );

  it("refuses newly unsatisfied integration dependencies", async () => {
    freshCandidate.dependencies = [
      { kind: "implementation", targetId: "#50", requires: "integrated" },
    ];
    freshItems["#50"] = { status: "missing" };
    await run();
    expect(admission.put).not.toHaveBeenCalled();
  });

  it("refuses material context drift even when the selected issue remains eligible", async () => {
    freshCandidate.contextRevision = "context-v2";
    await run();
    expect(admission.put).not.toHaveBeenCalled();
  });

  it("refuses a full capacity observation", async () => {
    fresh.capacity = 0;
    await run();
    expect(admission.put).not.toHaveBeenCalled();
  });

  it("refuses unavailable fresh evidence", async () => {
    state.observe.mockRejectedValue(new Error("synthetic unavailable"));
    await run();
    expect(admission.put).not.toHaveBeenCalled();
  });

  it.each(["scopeRevision", "scopeDocumentRevision"])(
    "refuses changed %s",
    async (field) => {
      Object.assign(fresh, {
        [field]: field === "scopeRevision" ? "d".repeat(64) : 2,
      });
      await run();
      expect(admission.put).not.toHaveBeenCalled();
    },
  );

  it("refuses a missing historical context baseline", async () => {
    delete ledger.input;
    await run();
    expect(admission.put).not.toHaveBeenCalled();
  });

  it("durably refuses malformed fresh input", async () => {
    fresh.input = null;
    await run();
    expect(admission.put).not.toHaveBeenCalled();
    expect(
      readFileSync(path.join(runDir, "admission.json"), "utf-8"),
    ).toContain("admission-observations-unavailable");
  });

  it("writes an unchanged eligible choice only after the awaited identity and fresh checks", async () => {
    await run(
      new ProcessError(
        "state put core/issues/12 failed (1); reconcile before retry",
        { code: 1, stderr: "" },
      ),
    );
    expect(state.observe).toHaveBeenCalledOnce();
    expect(admission.verify).toHaveBeenCalledBefore(state.observe);
    expect(state.observe).toHaveBeenCalledBefore(admission.put);
    expect(admission.storage.mounts).toHaveBeenCalledTimes(2);
    expect(admission.storage.mounts).toHaveBeenCalledBefore(admission.put);
    expect(admission.storage.probe.mock.calls.flat()).toEqual(
      admission.targets,
    );
    expect(admission.put).toHaveBeenCalledOnce();
    expect(admission.put.mock.calls[0]).toMatchObject([
      ["state", "put", "core/issues/12", "--if-revision", "1"],
      {
        assignment: { profileDigest: admission.identity.binding.profileDigest },
      },
    ]);
  });
});
