import {
  hasBlockingSandboxFinding,
  recordEveSandboxAction,
  resolveEveSandboxWriteDecision,
  scanEveSandboxWrite,
} from "@asym/api/eve/sandbox";
import { defineTool } from "eve/tools";
import { writeFile } from "eve/tools/defaults";
import { z } from "zod";

import { resolveSandboxClientContext } from "../../src/session-client-registry";

const writeFileInput = z.object({ content: z.string(), filePath: z.string() });

export function createEveWriteFileTool(
  executeWriteFile: typeof writeFile.execute = (toolInput, ctx) =>
    writeFile.execute(toolInput, ctx),
) {
  return defineTool({
    ...writeFile,
    approval({ toolInput }) {
      const parsed = writeFileInput.safeParse(toolInput);

      if (!parsed.success) {
        return { type: "denied", reason: "Invalid sandbox file input." };
      }

      const input = parsed.data;

      const scan = scanEveSandboxWrite({
        content: input.content,
        path: input.filePath,
      });

      if (hasBlockingSandboxFinding(scan)) {
        return {
          type: "denied",
          reason:
            "Secrets, environment files, keys, and production dumps may not enter the sandbox.",
        };
      }

      return scan.requiresApproval ? "user-approval" : "not-applicable";
    },
    async execute(rawInput, ctx) {
      const parsed = writeFileInput.safeParse(rawInput);

      if (!parsed.success) {
        throw new Error("Invalid sandbox file input.");
      }

      const input = parsed.data;

      const scan = scanEveSandboxWrite({
        content: input.content,
        path: input.filePath,
      });

      if (hasBlockingSandboxFinding(scan)) {
        throw new Error(
          "Sandbox paused: forbidden sensitive material detected.",
        );
      }

      const clientCtx = await resolveSandboxClientContext({
        auth: ctx.session.auth?.current,
        rootSessionId: ctx.session.parent?.rootSessionId,
        sessionId: ctx.session.id,
      });

      // Writes are authorized by the write decision, not the egress decision: a
      // file write touches only /workspace and cannot exfiltrate on its own.
      const decision = await resolveEveSandboxWriteDecision(clientCtx);

      if (!decision.allowed) {
        throw new Error(`Sandbox paused: ${decision.reason}.`);
      }

      const audit = {
        ...clientCtx,
        action: "write_file",
        actionId: crypto.randomUUID(),
        decision,
        findings: scan.findings.map(
          (finding) => `${finding.kind}:${finding.rule}`,
        ),
        sessionId: ctx.session.id,
        target: input.filePath,
      } as const;

      if (!(await recordEveSandboxAction({ ...audit, result: "started" }))) {
        throw new Error("Sandbox paused: file audit is unavailable.");
      }

      let output;

      try {
        output = await executeWriteFile(input, ctx);
      } catch (error) {
        await recordEveSandboxAction({ ...audit, result: "failed" });
        throw error;
      }

      if (!(await recordEveSandboxAction({ ...audit, result: "succeeded" }))) {
        throw new Error(
          "Sandbox paused: the file was written but its completion could not be audited.",
        );
      }

      return output;
    },
  });
}

export default createEveWriteFileTool();
