import { isCallable } from "../../packages/ui/lib/guards";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  EveSandboxNetworkDecision,
  EveSandboxWriteDecision,
} from "@asym/api/eve/sandbox";
import sandboxDefinition from "../../packages/eve-runtime/agent/sandbox";
import bashTool, {
  createEveBashTool,
} from "../../packages/eve-runtime/agent/tools/bash";
import writeFileTool, {
  createEveWriteFileTool,
} from "../../packages/eve-runtime/agent/tools/write_file";

const mocks = vi.hoisted(() => ({
  bashExecute: vi.fn(async () => ({
    exitCode: 0,
    stderr: "",
    stdout: "",
    truncated: false,
  })),
  decision: {
    allowed: true,
    governanceStateVersion: 1,
    networkPolicy: "allow-all",
    reason: "governance_allowed",
  } as EveSandboxNetworkDecision,
  writeDecision: {
    allowed: true,
    governanceStateVersion: 1,
    reason: "governance_allowed",
  } as EveSandboxWriteDecision,
  recordAction: vi.fn(async () => true),
  writeFileExecute: vi.fn(async () => ({ ok: true })),
}));

// Only the governance lookup is replaced; the real guardrail scanners stay in
// place so the approval assertions below still exercise production logic.
vi.mock("@asym/api/eve/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/api/eve/sandbox")>()),
  recordEveSandboxAction: mocks.recordAction,
  resolveEveSandboxNetworkDecision: async () => mocks.decision,
  resolveEveSandboxWriteDecision: async () => mocks.writeDecision,
}));

afterEach(() => {
  mocks.writeDecision = {
    allowed: true,
    governanceStateVersion: 1,
    reason: "governance_allowed",
  };
});

type ToolContext = Parameters<NonNullable<typeof bashTool.execute>>[1];

type Sandbox = Awaited<ReturnType<ToolContext["getSandbox"]>>;

type NetworkPolicy = Parameters<Sandbox["setNetworkPolicy"]>[0];

function unexpectedCapability(): never {
  throw new Error("Unexpected sandbox or tool operation");
}

function sandboxSession(
  run: Sandbox["run"],
  setNetworkPolicy: Sandbox["setNetworkPolicy"],
): Sandbox {
  return {
    id: "sandbox-one",
    run,
    setNetworkPolicy,
    spawn: unexpectedCapability,
    resolvePath: unexpectedCapability,
    readFile: unexpectedCapability,
    readBinaryFile: unexpectedCapability,
    readTextFile: unexpectedCapability,
    writeFile: unexpectedCapability,
    writeBinaryFile: unexpectedCapability,
    writeTextFile: unexpectedCapability,
    removePath: unexpectedCapability,
  };
}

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

function toolContext(
  toolName: "bash" | "write_file",
  sandbox?: Sandbox,
): ToolContext {
  return {
    toolName,
    callId: "call-one",
    abortSignal: new AbortController().signal,
    session: {
      id: "session-one",
      auth: { current: null, initiator: null },
      turn: { id: "turn-one", sequence: 1 },
    },
    getSandbox: sandbox ? async () => sandbox : unexpectedCapability,
    getSkill: unexpectedCapability,
    getToken: unexpectedCapability,
    requireAuth: unexpectedCapability,
  };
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
    mocks.decision = {
      allowed: false,
      networkPolicy: "deny-all",
      reason: "kill_switch_active",
    };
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

    mocks.decision = {
      allowed: true,
      governanceStateVersion: 1,
      networkPolicy: "allow-all",
      reason: "governance_allowed",
    };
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
      expect.objectContaining({ action: "command", result }),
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
    mocks.writeDecision = {
      allowed: false,
      governanceStateVersion: 2,
      reason: "kill_switch_active",
    };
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
