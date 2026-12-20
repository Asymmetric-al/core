import type * as ChildProcesses from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  bindRunIdentity,
  readRunIdentity,
} from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
import { createAssignment } from "../../../scripts/archon-factory/pack/.shared/workitem.mjs";
import {
  factoryConfig,
  prepareIdentity,
  replayCommand,
} from "./archon-admission-fixture";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Claim constructs its own Archon and identity clients. Hold the account response open and intercept the lease write without running either CLI.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcesses>()),
  spawn: (file: string, args: string[], options: ChildProcesses.SpawnOptions) =>
    spawn(file, args, options),
}));

const stopped = new Error("claim fixture stopped");
const runId = "run-claim-identity";
const parentId = "run-parent-identity";
const read = vi.fn<(name: string) => void>();
const put = vi.fn<(args: string[], value: unknown) => void>();
const workflow = vi.fn<(args: string[]) => void>();
const auth = vi.fn<() => Promise<void>>();
const unexpected: string[] = [];
let root: string;
let artifacts: string;
let spawn: ReturnType<typeof replayCommand>;
let config: ReturnType<typeof factoryConfig>;
let identity: Awaited<ReturnType<typeof prepareIdentity>>;
let output: string;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  unexpected.length = 0;
  output = "";
  root = mkdtempSync(path.join(tmpdir(), "archon-claim-"));
  config = factoryConfig(root);
  artifacts = `${config.root}/artifacts`;
  identity = await prepareIdentity(config, runId);

  const item = createAssignment({
    issue: 12,
    assignmentId: "assignment-12",
    owner: "conrad",
    profileDigest: identity.binding.profileDigest,
    policyRevision: "c".repeat(64),
    scopeRevision: "b".repeat(64),
    endState: "PR_READY",
    by: "selector",
    lane: 1,
    reason: "claim fixture",
    now: "2026-11-12T00:00:00.000Z",
  });

  vi.stubEnv("ARTIFACTS_DIR", artifacts);
  vi.stubEnv("INPUTS_ISSUE", "12");
  vi.stubEnv("INPUTS_ASSIGNMENT", "assignment-12");

  const execution = {
    runId,
    path: "claim",
    invocation: { id: "claim-call", loopPath: [] },
    attempt: { id: "claim-attempt" },
  };

  vi.stubEnv("ARCHON_NODE_EXECUTION", JSON.stringify(execution));
  auth.mockResolvedValue(undefined);
  spawn = replayCommand(unexpected, async (file, args, options, body) => {
    const command = args.join(" ");

    if (
      file === identity.claude &&
      command === "auth status --json" &&
      options.cwd === identity.control &&
      options.env?.CLAUDE_CONFIG_DIR === identity.binding.profile
    ) {
      await auth();

      return { code: 0, stdout: JSON.stringify(identity.account) };
    }

    if (file !== config.archon.executable) {
      return null;
    }

    if (
      command === "state get core/factory" ||
      command === "state get core/issues/12"
    ) {
      const name = args[2];

      if (!name) {
        return null;
      }

      read(name);

      return {
        code: 0,
        stdout: JSON.stringify({
          name,
          revision: 1,
          value: name === "core/factory" ? { v: 1, mode: "run" } : item,
        }),
      };
    }

    if (command === `workflow get ${runId} --json --verbose --events`) {
      workflow(args);

      return {
        code: 0,
        stdout: JSON.stringify({
          run: {
            id: runId,
            status: "running",
            workflow_name: "core-deliver",
            parent_run_id: parentId,
            adopted_from_run_id: null,
          },
          events: [
            { workflow_run_id: runId, event_type: "workflow_started" },
            {
              workflow_run_id: runId,
              event_type: "node_started",
              step_name: "claim",
              data: execution,
            },
          ],
        }),
      };
    }

    if (command === "state put core/issues/12 --if-revision 1 --lease") {
      put(args, JSON.parse(body));

      return { code: 1 };
    }

    return null;
  });
  vi.stubGlobal("fetch", async () => {
    unexpected.push("fetch");
    throw new Error("Unexpected claim request");
  });
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw stopped;
  });
  vi.spyOn(process.stdout, "write").mockImplementation(
    (text: string | Uint8Array) => {
      output += String(text);

      return true;
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });

  if (unexpected.length > 0) {
    throw new Error(unexpected.join(", "));
  }
});

describe("delivery claim identity barrier", () => {
  it("refuses inherited identity drift before taking the lease or preparing a workspace", async () => {
    bindRunIdentity({
      config,
      runId: parentId,
      binding: { ...identity.binding, profileDigest: "a".repeat(64) },
    });
    await expect(
      import("../../../scripts/archon-factory/pack/deliver/scripts/claim.ts"),
    ).rejects.toBe(stopped);
    expect(read.mock.calls).toEqual([["core/factory"], ["core/issues/12"]]);
    expect(workflow).toHaveBeenCalledWith([
      "workflow",
      "get",
      runId,
      "--json",
      "--verbose",
      "--events",
    ]);
    expect(put).not.toHaveBeenCalled();
    expect(auth).not.toHaveBeenCalled();
    expect(existsSync(`${config.root}/issues/12`)).toBe(false);
    expect(JSON.parse(output)).toMatchObject({
      proceed: "no",
      reason: "Identity refused: identity-run-binding-drift",
    });
    expect(
      JSON.parse(readFileSync(`${artifacts}/round/claim.json`, "utf-8")),
    ).toMatchObject({ leaseTaken: false, code: "identity-run-binding-drift" });
  });

  it("awaits verified assignment inheritance before the first lease write", async () => {
    bindRunIdentity({ config, runId: parentId, binding: identity.binding });
    const inheritance = Promise.withResolvers<undefined>();
    auth.mockReturnValue(inheritance.promise);

    const claimed = Promise.allSettled([
      import("../../../scripts/archon-factory/pack/deliver/scripts/claim.ts"),
    ]);

    try {
      await vi.waitFor(() => expect(auth).toHaveBeenCalledOnce(), {
        timeout: 20_000,
      });
      expect(workflow).toHaveBeenCalledWith([
        "workflow",
        "get",
        runId,
        "--json",
        "--verbose",
        "--events",
      ]);
      expect(read.mock.calls).toEqual([["core/factory"], ["core/issues/12"]]);
      expect(put).not.toHaveBeenCalled();
    } finally {
      inheritance.resolve(undefined);
    }

    const [result] = await claimed;
    assert(result.status === "rejected");
    expect(result.reason).toMatchObject({
      name: "ProcessError",
      message: "state put core/issues/12 failed (1); reconcile before retry",
      code: 1,
    });
    expect(readRunIdentity({ config, runId })).toEqual({
      v: 1,
      runId,
      ...identity.binding,
    });
    expect(put).toHaveBeenCalledOnce();
    expect(put.mock.calls[0]).toMatchObject([
      ["state", "put", "core/issues/12", "--if-revision", "1", "--lease"],
      {
        assignment: {
          id: "assignment-12",
          owner: "conrad",
          profileDigest: identity.binding.profileDigest,
        },
      },
    ]);
  });
});
