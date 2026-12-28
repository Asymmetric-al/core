import { eveSession } from "./helpers/eve-session";
import {
  sandboxSession,
  toolContext,
  unexpectedCapability,
} from "./helpers/eve-sandbox";
import type { NetworkPolicy } from "./helpers/eve-sandbox";
import { isCallable } from "../../packages/ui/lib/guards";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createFakeSupabaseClient } from "../../packages/api/tests/fixtures/fake-supabase-client";
import { registerGithubWorkerAdminClientProvider } from "../../packages/eve-runtime/src/session-client-registry";
import { z } from "zod";

import sandboxDefinition from "../../packages/eve-runtime/agent/sandbox";
import bashTool, {
  createEveBashTool,
} from "../../packages/eve-runtime/agent/tools/bash";
import writeFileTool, {
  createEveWriteFileTool,
} from "../../packages/eve-runtime/agent/tools/write_file";

const mocks = {
  bashExecute: vi.fn(async () => ({
    exitCode: 0,
    stderr: "",
    stdout: "",
    truncated: false,
  })),
  recordAction: vi.fn(),
  writeFileExecute: vi.fn(async () => ({ ok: true })),
};

const tenantId = "11111111-1111-4111-8111-111111111111";
const failures: unknown[] = [];
let paused = false;
let refuseResult: string | undefined;

beforeEach(() => {
  paused = false;
  refuseResult = undefined;
  vi.stubEnv("EVE_GITHUB_TENANT_ID", tenantId);

  const client = createFakeSupabaseClient(async (input, init) => {
    try {
      const request = new Request(input, init);
      assert.strictEqual(request.method, "POST");

      const body: unknown = await request.json();

      if (
        request.url ===
        "https://example.supabase.co/rest/v1/rpc/read_eve_governance_for_worker"
      ) {
        assert.deepStrictEqual(body, {});

        return Response.json({
          release_enabled: true,
          emergency_off: false,
          kill_switch_state: {
            all_automation: paused,
            active_runs: false,
            github_actions: false,
            production_writes: false,
            sandbox_networking: false,
            dynamic_workflows: false,
            model_policy_changes: false,
            force_approval: false,
          },
          policy_status: "ready",
          policy_summary: null,
          state_version: paused ? 2 : 1,
          updated_at: "2026-07-18T09:30:00.000Z",
        });
      }

      assert.strictEqual(
        request.url,
        "https://example.supabase.co/rest/v1/eve_audit_events",
      );

      const row = z
        .looseObject({
          action: z.enum([
            "sandbox.command",
            "sandbox.write_file",
            "sandbox.network_policy",
          ]),
          tenant_id: z.literal(tenantId),
          result: z.string(),
        })
        .parse(body);

      mocks.recordAction(row);

      if (row.result === refuseResult) {
        return Response.json({ message: "Audit unavailable" }, { status: 400 });
      }

      return new Response(null, { status: 201 });
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });

  registerGithubWorkerAdminClientProvider(async () => client);
});

afterEach(() => {
  registerGithubWorkerAdminClientProvider(null);
  vi.unstubAllEnvs();
  assert.deepStrictEqual(failures.splice(0), []);
});

function bootstrapSandbox(commands: string[], policies: NetworkPolicy[]) {
  return sandboxSession(
    async ({ command }) => {
      commands.push(command);

      return { exitCode: 0, stderr: "", stdout: "" };
    },
    async (policy) => {
      policies.push(policy);
    },
  );
}

async function approvalFor(
  tool: typeof bashTool,
  toolInput: { command: string } | { content: string; filePath: string },
) {
  if (!isCallable(tool.approval)) {
    throw new TypeError("Expected an authored approval policy.");
  }

  return await tool.approval({
    ...toolContext("command" in toolInput ? "bash" : "write_file"),
    approvedTools: new Set<string>(),
    toolInput,
  });
}

describe("Eve sandbox authored controls", () => {
  it("declares an isolated writable sandbox with a session control hook", () => {
    expect(sandboxDefinition.description).toMatch(/no mounted credentials/i);
    expect(sandboxDefinition.onSession).toBeTypeOf("function");
  });

  it("provisions and sanitizes a public writable Core checkout without credentials", async () => {
    const commands: string[] = [];
    const policies: NetworkPolicy[] = [];
    const sandbox = bootstrapSandbox(commands, policies);

    if (!sandboxDefinition.bootstrap) {
      throw new Error("Expected sandbox template provisioning.");
    }

    await sandboxDefinition.bootstrap({
      use: async () => sandbox,
    });

    expect(commands[0]).toMatch(
      /git clone .*https:\/\/github\.com\/Asymmetric-al\/core\.git \/workspace\/repo/u,
    );
    expect(commands[1]).toMatch(/find \/workspace\/repo .*\.env/u);
    expect(policies).toEqual(["allow-all", "deny-all"]);
  });

  it("refuses to provision or egress when governance denies the sandbox", async () => {
    paused = true;
    const commands: string[] = [];
    const policies: NetworkPolicy[] = [];
    const sandbox = bootstrapSandbox(commands, policies);

    if (!sandboxDefinition.bootstrap) {
      throw new Error("Expected sandbox template provisioning.");
    }

    await expect(
      sandboxDefinition.bootstrap({ use: async () => sandbox }),
    ).rejects.toThrow(/not authorized: kill_switch_active/u);

    // The clone reaches the public internet, so nothing may run and the
    // network must never be opened when governance says no.
    expect(commands).toEqual([]);
    expect(policies).not.toContain("allow-all");

    paused = false;
  });

  it("durably pauses protected commands for user approval", async () => {
    await expect(
      approvalFor(bashTool, {
        command: "git add packages/auth/context.ts && git commit -m auth",
      }),
    ).resolves.toBe("user-approval");
  });

  it.each([
    'cd /workspace/repo; p=packages/eve-runtime; echo x > "$p/agent/agent.ts"',
    "cd /workspace/repo/packages/eve-runtime && echo x > agent/agent.ts",
  ])(
    "durably pauses shell effects whose target is obscured: %s",
    async (command) => {
      await expect(approvalFor(bashTool, { command })).resolves.toBe(
        "user-approval",
      );
    },
  );

  it("denies commands that reference environment files", async () => {
    await expect(
      approvalFor(bashTool, { command: "cat .env.local" }),
    ).resolves.toMatchObject({ type: "denied" });
  });

  it("durably pauses protected file writes for user approval", async () => {
    await expect(
      approvalFor(writeFileTool, {
        content: "export const guarded = true;",
        filePath: "packages/eve-runtime/agent/agent.ts",
      }),
    ).resolves.toBe("user-approval");
  });

  it("denies secret-bearing file writes before execution", async () => {
    await expect(
      approvalFor(writeFileTool, {
        content: "SUPABASE_SERVICE_ROLE_KEY=never",
        filePath: "notes.txt",
      }),
    ).resolves.toMatchObject({ type: "denied" });
  });

  it.each(["started", "succeeded"])(
    "pauses Bash and closes the network when the %s audit fails",
    async (result) => {
      refuseResult = result;
      const policies: NetworkPolicy[] = [];
      const tool = createEveBashTool(mocks.bashExecute);

      const output = await tool.execute?.(
        { command: "git status" },
        toolContext("bash", bootstrapSandbox([], policies)),
      );

      expect(output).toMatchObject({ exitCode: 126 });
      expect(z.object({ stderr: z.string() }).parse(output).stderr).toContain(
        "audit",
      );
      expect(mocks.bashExecute).toHaveBeenCalledTimes(
        result === "started" ? 0 : 1,
      );
      expect(policies).toEqual(
        result === "started" ? ["deny-all"] : ["allow-all", "deny-all"],
      );
      expect(mocks.recordAction).toHaveBeenCalledTimes(
        result === "started" ? 1 : 2,
      );
    },
  );

  it.each(["failed", "succeeded"])(
    "reports the %s command and both audit and network failures",
    async (result) => {
      refuseResult = result;

      const setPolicy = vi.fn(async (policy: NetworkPolicy) => {
        if (policy === "deny-all") {
          throw new Error("Cannot close network");
        }
      });

      if (result === "failed") {
        mocks.bashExecute.mockRejectedValueOnce(new Error("Command failed"));
      }

      const output = await createEveBashTool(mocks.bashExecute).execute?.(
        { command: "git status" },
        toolContext("bash", sandboxSession(unexpectedCapability, setPolicy)),
      );

      const { stderr } = z
        .object({ exitCode: z.literal(126), stderr: z.string() })
        .parse(output);

      expect(stderr).toContain(
        result === "failed" ? "command failed" : "command ran",
      );
      expect(stderr).toContain("audited");
      expect(stderr).toContain("deny-all");
      expect(setPolicy.mock.calls).toEqual([["allow-all"], ["deny-all"]]);
      expect(mocks.recordAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ result }),
      );
    },
  );

  it("reports a thrown command when the failure audit is refused", async () => {
    refuseResult = "failed";
    mocks.bashExecute.mockRejectedValueOnce(new Error("Command failed"));
    const policies: NetworkPolicy[] = [];

    const output = await createEveBashTool(mocks.bashExecute).execute?.(
      { command: "git status" },
      toolContext("bash", bootstrapSandbox([], policies)),
    );

    expect(output).toMatchObject({
      exitCode: 126,
      stderr: "Sandbox paused: the command failed and could not be audited.",
    });
    expect(policies).toEqual(["allow-all", "deny-all"]);
  });

  it("records a refused network policy and closes the network without running Bash", async () => {
    const setPolicy = vi
      .fn(async () => undefined)
      .mockRejectedValueOnce(new Error("Policy refused"));

    const output = await createEveBashTool(mocks.bashExecute).execute?.(
      { command: "git status" },
      toolContext("bash", sandboxSession(unexpectedCapability, setPolicy)),
    );

    expect(output).toMatchObject({
      exitCode: 126,
      stderr:
        "Sandbox paused: the governed network policy could not be applied.",
    });
    expect(mocks.bashExecute).not.toHaveBeenCalled();
    expect(setPolicy.mock.calls).toEqual([["allow-all"], ["deny-all"]]);
    expect(mocks.recordAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ result: "failed" }),
    );
  });

  it.each(["started", "succeeded"])(
    "reports a file audit failure when the %s audit fails",
    async (result) => {
      refuseResult = result;
      const tool = createEveWriteFileTool(mocks.writeFileExecute);

      await expect(
        tool.execute?.(
          { filePath: "notes.txt", content: "test" },
          toolContext("write_file"),
        ),
      ).rejects.toThrow(/audit/u);
      expect(mocks.writeFileExecute).toHaveBeenCalledTimes(
        result === "started" ? 0 : 1,
      );
      expect(mocks.recordAction).toHaveBeenCalledTimes(
        result === "started" ? 1 : 2,
      );
    },
  );

  it("identifies a blocked network attempt within the session", async () => {
    paused = true;
    const policies: NetworkPolicy[] = [];
    const sandbox = bootstrapSandbox([], policies);
    await sandboxDefinition.onSession?.({
      ctx: toolContext("bash", sandbox),
      use: async () => sandbox,
    });
    expect(policies).toEqual(["deny-all"]);
    expect(mocks.recordAction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "sandbox.network_policy",
        result: "blocked",
        run_id: null,
      }),
    );

    const row = z
      .object({ evidence_summary: z.string() })
      .parse(mocks.recordAction.mock.calls[0]?.[0]);

    const evidence = z
      .object({ actionId: z.uuid(), sessionId: z.string() })
      .parse(JSON.parse(row.evidence_summary));

    expect(evidence.sessionId).toBe(eveSession().id);
  });

  it("keeps networking off without a start audit", async () => {
    refuseResult = "started";
    const policies: NetworkPolicy[] = [];
    const sandbox = bootstrapSandbox([], policies);
    await sandboxDefinition.onSession?.({
      ctx: toolContext("bash", sandbox),
      use: async () => sandbox,
    });
    expect(policies).toEqual(["deny-all"]);
  });

  it("closes networking and reports a missing completion audit", async () => {
    refuseResult = "succeeded";
    const policies: NetworkPolicy[] = [];
    const sandbox = bootstrapSandbox([], policies);

    await expect(
      sandboxDefinition.onSession?.({
        ctx: toolContext("bash", sandbox),
        use: async () => sandbox,
      }),
    ).rejects.toThrow(/audit/u);
    expect(policies).toEqual(["allow-all", "deny-all"]);
  });

  it("executes the same canonical Bash input that passed validation", async () => {
    mocks.bashExecute.mockClear();
    const testTool = createEveBashTool(mocks.bashExecute);

    const rawInput = {
      command: "git status --short",
      unvalidated: "must not reach the delegated executor",
    };

    const sandbox = sandboxSession(
      unexpectedCapability,
      vi.fn(async () => undefined),
    );

    await testTool.execute?.(rawInput, toolContext("bash", sandbox));

    expect(mocks.bashExecute).toHaveBeenCalledWith(
      { command: "git status --short" },
      expect.anything(),
    );
  });

  it.each([
    {
      label: "a non-zero exit code as failed",
      output: { exitCode: 2, stderr: "", stdout: "", truncated: false },
      result: "failed",
    },
    {
      label: "a zero exit code as succeeded",
      output: { exitCode: 0, stderr: "", stdout: "", truncated: false },
      result: "succeeded",
    },
    {
      label: "a missing exit code as succeeded",
      output: { stdout: "done" },
      result: "succeeded",
    },
  ])("audits $label", async ({ output, result }) => {
    mocks.recordAction.mockClear();
    const testTool = createEveBashTool(async () => output);

    await expect(
      testTool.execute?.(
        { command: "git status --short" },
        toolContext(
          "bash",
          sandboxSession(
            unexpectedCapability,
            vi.fn(async () => undefined),
          ),
        ),
      ),
    ).resolves.toEqual(output);

    expect(mocks.recordAction).toHaveBeenCalledTimes(2);
    expect(mocks.recordAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "sandbox.command", result }),
    );
  });

  it("executes the same canonical file input that passed validation", async () => {
    mocks.writeFileExecute.mockClear();
    const testTool = createEveWriteFileTool(mocks.writeFileExecute);

    const rawInput = {
      content: "export const guarded = true;",
      filePath: "packages/lib/src/guarded.ts",
      unvalidated: "must not reach the delegated executor",
    };

    await testTool.execute?.(rawInput, toolContext("write_file"));

    expect(mocks.writeFileExecute).toHaveBeenCalledWith(
      {
        content: "export const guarded = true;",
        filePath: "packages/lib/src/guarded.ts",
      },
      expect.anything(),
    );
  });

  it("fails closed before delegating a file write when governance denies it", async () => {
    paused = true;
    mocks.writeFileExecute.mockClear();
    const testTool = createEveWriteFileTool(mocks.writeFileExecute);

    await expect(
      testTool.execute?.(
        {
          content: "export const guarded = true;",
          filePath: "packages/lib/src/guarded.ts",
        },
        toolContext("write_file"),
      ),
    ).rejects.toThrow("Sandbox paused: kill_switch_active.");
    expect(mocks.writeFileExecute).not.toHaveBeenCalled();
  });
});
