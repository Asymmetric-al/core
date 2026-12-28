import {
  commandMayUseNetwork,
  hasBlockingSandboxFinding,
  recordEveSandboxAction,
  resolveEveSandboxNetworkDecision,
  scanEveSandboxCommand,
} from "@asym/api/eve/sandbox";
import { defineTool } from "eve/tools";
import { bash } from "eve/tools/defaults";
import { z } from "zod";

import { resolveSandboxClientContext } from "../../src/session-client-registry";
import { isNumber, isObjectValue } from "../../src/value-guards";

interface BashOutput {
  exitCode: number;
  stderr: string;
  stdout: string;
  truncated: boolean;
}

const bashInput = z.object({ command: z.string() });

function hasNumericExitCode(output: unknown): output is { exitCode: number } {
  return (
    isObjectValue(output) && "exitCode" in output && isNumber(output.exitCode)
  );
}

function blockedOutput(message: string): BashOutput {
  return {
    exitCode: 126,
    stderr: message,
    stdout: "",
    truncated: false,
  };
}

export function createEveBashTool(
  executeBash: typeof bash.execute = (toolInput, ctx) =>
    bash.execute(toolInput, ctx),
) {
  return defineTool({
    ...bash,
    approval({ toolInput }) {
      const parsed = bashInput.safeParse(toolInput);

      if (!parsed.success) {
        return { type: "denied", reason: "Invalid sandbox command input." };
      }

      const input = parsed.data;

      const scan = scanEveSandboxCommand(input.command);

      if (hasBlockingSandboxFinding(scan)) {
        return {
          type: "denied",
          reason:
            "The command references material that may never enter the sandbox.",
        };
      }

      // Arbitrary shell syntax can obscure filesystem targets through expansion,
      // command substitution, cwd changes, and executable behavior. Eve 0.25.1
      // has no transactional sandbox primitive that could safely resolve those
      // effects before approval, so no Bash command may skip durable review.
      return "user-approval";
    },
    async execute(rawInput, ctx) {
      const parsed = bashInput.safeParse(rawInput);

      if (!parsed.success) {
        return blockedOutput("Invalid sandbox command input.");
      }

      const input = parsed.data;

      const scan = scanEveSandboxCommand(input.command);

      if (hasBlockingSandboxFinding(scan)) {
        return blockedOutput(
          "Sandbox paused: the command references forbidden sensitive material.",
        );
      }

      const sandbox = await ctx.getSandbox();

      const clientCtx = await resolveSandboxClientContext({
        auth: ctx.session.auth?.current,
        rootSessionId: ctx.session.parent?.rootSessionId,
        sessionId: ctx.session.id,
      });

      const decision = await resolveEveSandboxNetworkDecision(clientCtx);

      if (!decision.allowed) {
        return blockedOutput(`Sandbox paused: ${decision.reason}.`);
      }

      const audit = {
        ...clientCtx,
        action: "command",
        actionId: crypto.randomUUID(),
        decision,
        command: input.command,
        findings: scan.findings.map(
          (finding) => `${finding.kind}:${finding.rule}`,
        ),
        sessionId: ctx.session.id,
        target: commandMayUseNetwork(input.command)
          ? "sandbox-command-with-egress"
          : "sandbox-command",
      } as const;

      async function pauseForAudit(message: string) {
        try {
          await sandbox.setNetworkPolicy("deny-all");
        } catch {
          return blockedOutput(
            "Sandbox paused: the network could not be returned to deny-all.",
          );
        }

        return blockedOutput(message);
      }

      if (!(await recordEveSandboxAction({ ...audit, result: "started" }))) {
        return await pauseForAudit(
          "Sandbox paused: command audit is unavailable.",
        );
      }

      try {
        await sandbox.setNetworkPolicy(decision.networkPolicy);
      } catch {
        await recordEveSandboxAction({ ...audit, result: "failed" });

        return await pauseForAudit(
          "Sandbox paused: the governed network policy could not be applied.",
        );
      }

      try {
        const output = await executeBash(input, ctx);

        // The delegated tool is not guaranteed to return a numeric exitCode.
        // Treat a missing one as success, since a genuine failure throws and is
        // recorded by the catch below; assuming failure would mislabel the trail.
        const exitCode = hasNumericExitCode(output)
          ? output.exitCode
          : undefined;

        const recorded = await recordEveSandboxAction({
          ...audit,
          result:
            exitCode === undefined || exitCode === 0 ? "succeeded" : "failed",
        });

        return recorded
          ? output
          : await pauseForAudit(
              "Sandbox paused: the command ran but its outcome could not be audited.",
            );
      } catch (error) {
        const recorded = await recordEveSandboxAction({
          ...audit,
          result: "failed",
        });

        if (!recorded) {
          return await pauseForAudit(
            "Sandbox paused: the command failed and could not be audited.",
          );
        }

        throw error;
      }
    },
  });
}

export default createEveBashTool();
