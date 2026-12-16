import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { ProcessError } from "../../../scripts/archon-factory/pack/.shared/proc.mjs";
import { scopeDigest } from "../../../scripts/archon-factory/pack/select/scripts/intake-logic.mjs";

import type {
  AdmissionGate,
  EligibilityInput,
  WorkItem,
} from "../../../scripts/archon-factory/pack/.shared/eligibility";
import type * as IdentityModule from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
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
    owners: {
      conrad: { profile: "/home/admin/.claude", githubLogin: "conrad" },
    },
    defaultEndState: "PR_READY",
  };
}

const scope = { v: 1, owner: "conrad", issues: [12], endState: "PR_READY" };
const revision = scopeDigest(scope);

const state = vi.hoisted(() => ({
  unexpected: new Array<string>(),
  observe: vi.fn<(...args: unknown[]) => Promise<Fresh>>(),
  put: vi.fn<(args: string[], input: unknown) => void>(),
  verify: vi.fn<(...args: unknown[]) => Promise<{ profileDigest: string }>>(),
  storage:
    vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; code: string }>>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The admission script runs gh and an Archon state put on import. Capture the revision and payload without signing in or assigning real work.
vi.mock("node:child_process", async (original) => {
  const childProcesses = await original<typeof ChildProcesses>();

  return {
    ...childProcesses,
    spawn(executable: string, args: string[]) {
      const child = Object.assign(new childProcesses.ChildProcess(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });

      const command = [executable, ...args].join(" ");
      let body = "";
      child.stdin.setEncoding("utf-8");
      child.stdin.on("data", (chunk: string) => {
        body += chunk;
      });
      child.stdin.once("finish", () => {
        if (command === "/fixture/bin/gh auth token --hostname github.com") {
          child.stdout.end("synthetic-fixture");
        } else if (
          command ===
          "/fixture/bin/archon state put core/issues/12 --if-revision 1"
        ) {
          state.put(args, JSON.parse(body));
          child.emit("close", 1, null);

          return;
        } else if (command === "/fixture/bin/archon state get core/scope") {
          child.stdout.end(
            JSON.stringify({ name: "core/scope", value: scope, revision: 1 }),
          );
        } else if (command === "/fixture/bin/archon state get core/factory") {
          child.stdout.end(
            JSON.stringify({
              name: "core/factory",
              value: { v: 1, mode: "run", intake: "open" },
              revision: 1,
            }),
          );
        } else if (command === "/fixture/bin/archon state get core/issues/12") {
          child.stdout.end(
            JSON.stringify({
              name: "core/issues/12",
              value: null,
              revision: 1,
            }),
          );
        } else {
          state.unexpected.push(command);
          child.emit("close", 2, null);

          return;
        }

        child.emit("close", 0, null);
      });

      return child;
    },
  };
});

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/identity.mjs",
  async (original) => ({
    ...(await original<typeof IdentityModule>()),
    readRunIdentity: () => ({ owner: "conrad", profileDigest: "a".repeat(64) }),
    verifyNativeIdentity: (...args: unknown[]) => state.verify(...args),
  }),
);

vi.mock(
  "../../../scripts/archon-factory/pack/.shared/storage-policy.mjs",
  () => ({
    checkFactoryStorage: (...args: unknown[]) => state.storage(...args),
  }),
);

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

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("WORKFLOW_ID", "select-final-check");
  state.unexpected.length = 0;
  root = mkdtempSync(path.join(tmpdir(), "archon-admit-"));

  const config = factoryConfig(
    root
      .split(path.sep)
      .join("/")
      .replace(/^[A-Za-z]:/, ""),
  );

  const configFile = path.join(root, "config.json");
  writeFileSync(configFile, JSON.stringify(config));
  vi.stubEnv("CORE_FACTORY_CONFIG", configFile);
  vi.stubEnv("ARCHON_CLI_COMMAND", JSON.stringify([config.archon.executable]));
  vi.stubGlobal("fetch", async () => {
    state.unexpected.push("fetch");
    throw new Error("Unexpected admission request");
  });
  runDir = path.join(root, "runs/select-final-check");
  mkdirSync(runDir, { recursive: true });
  const releaseDir = path.join(root, "control/.archon");
  mkdirSync(releaseDir, { recursive: true });
  writeFileSync(
    path.join(releaseDir, "core-factory-release.json"),
    JSON.stringify({ policyRevision: "c".repeat(64) }),
  );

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
  state.verify.mockResolvedValue({ profileDigest: "a".repeat(64) });
  state.storage.mockResolvedValue({ ok: true, code: "STORAGE_READY" });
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
});

async function run(failure = stopped) {
  writeFileSync(path.join(runDir, "eligibility.json"), JSON.stringify(ledger));
  await expect(
    import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
  ).rejects.toThrow(failure);
  expect(state.unexpected).toEqual([]);
}

describe("final admission fresh observation barrier", () => {
  it.each<AdmissionGate>(["owner", "sharedArea", "resources", "hold"])(
    "refuses a fresh %s conflict despite the earlier frontier",
    async (gate) => {
      freshCandidate.admission[gate] = "conflict";
      await run();
      expect(state.put).not.toHaveBeenCalled();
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
    expect(state.verify).toHaveBeenCalledBefore(state.observe);
    expect(state.observe).toHaveBeenCalledBefore(state.put);
    expect(state.storage).toHaveBeenCalledBefore(state.put);
    expect(state.put).toHaveBeenCalledOnce();
    expect(state.put.mock.calls[0]).toMatchObject([
      ["state", "put", "core/issues/12", "--if-revision", "1"],
      { assignment: { profileDigest: "a".repeat(64) } },
    ]);
  });
});
