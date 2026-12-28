import type bashTool from "../../../packages/eve-runtime/agent/tools/bash";

type ToolContext = Parameters<NonNullable<typeof bashTool.execute>>[1];

type Sandbox = Awaited<ReturnType<ToolContext["getSandbox"]>>;

export type NetworkPolicy = Parameters<Sandbox["setNetworkPolicy"]>[0];

export function unexpectedCapability(): never {
  throw new Error("Unexpected sandbox or tool operation");
}

export function sandboxSession(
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

export function toolContext(
  toolName: "bash" | "write_file",
  sandbox?: Sandbox,
  current?: ToolContext["session"]["auth"]["current"],
): ToolContext {
  return {
    toolName,
    callId: "call-one",
    abortSignal: new AbortController().signal,
    session: {
      id: "session-one",
      auth: {
        current: current ?? {
          authenticator: "github-webhook",
          principalId: "github:42",
          principalType: "service",
          attributes: {},
        },
        initiator: null,
      },
      turn: { id: "turn-one", sequence: 1 },
    },
    getSandbox: sandbox ? async () => sandbox : unexpectedCapability,
    getSkill: unexpectedCapability,
    getToken: unexpectedCapability,
    requireAuth: unexpectedCapability,
  };
}
