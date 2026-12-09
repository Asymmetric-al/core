import {
  recordEveSandboxAction,
  resolveEveSandboxNetworkDecision,
} from "@asym/api/eve/sandbox";
import { defaultBackend, defineSandbox } from "eve/sandbox";

import {
  resolveSandboxBootstrapWorkerClient,
  resolveSandboxClientContext,
} from "../src/session-client-registry";

const denyAllNetwork = "deny-all" as const;

export default defineSandbox({
  description:
    "Disposable writable engineering workspace with app-owned network authorization and no mounted credentials.",
  backend: defaultBackend({
    docker: { networkPolicy: denyAllNetwork },
    microsandbox: { networkPolicy: denyAllNetwork },
    vercel: { networkPolicy: denyAllNetwork },
  }),
  revalidationKey: () => {
    // The checkout tracks the moving `develop` branch, so the key has to expire
    // on its own: VERCEL_GIT_COMMIT_SHA only changes when the deploying app is
    // redeployed, and it is absent entirely outside Vercel. Bucketing by hour
    // bounds how stale a cached workspace can be while still reusing it across
    // a working session.
    const hourBucket = Math.floor(Date.now() / 3_600_000);
    const deploySha = process.env.VERCEL_GIT_COMMIT_SHA ?? "local";
    return `core-develop-sanitized-v2:${deploySha}:${hourBucket}`;
  },
  async bootstrap({ use: acquireSandbox }) {
    const sandbox = await acquireSandbox();
    // Bootstrap egress is governed like every other sandbox network use. The
    // clone below reaches the public internet, so refuse to open the network
    // at all when governance denies it; otherwise a kill switch would still
    // leave provisioning able to egress.
    const bootstrapWorker = await resolveSandboxBootstrapWorkerClient();
    const decision = await resolveEveSandboxNetworkDecision(
      bootstrapWorker
        ? { supabaseAdmin: bootstrapWorker, workerMode: true }
        : undefined,
    );
    if (!decision.allowed) {
      throw new Error(
        `Sandbox bootstrap is not authorized: ${decision.reason}.`,
      );
    }
    await sandbox.setNetworkPolicy(decision.networkPolicy);
    try {
      const clone = await sandbox.run({
        command:
          "git clone --filter=blob:none --branch develop --single-branch https://github.com/Asymmetric-al/core.git /workspace/repo",
      });
      if (clone.exitCode !== 0) {
        throw new Error("The public Core checkout could not be provisioned.");
      }

      const sanitize = await sandbox.run({
        command:
          "find /workspace/repo -type f \\( -name '.env' -o -name '.env.*' \\) -delete && git -C /workspace/repo add -A && git -C /workspace/repo -c user.name='Eve Sandbox' -c user.email='eve-sandbox@invalid.example' commit --allow-empty -m 'chore: sanitize sandbox checkout'",
      });
      if (sanitize.exitCode !== 0) {
        throw new Error("The Core checkout could not be sanitized.");
      }
    } finally {
      // Deny-first: a failed restore must fail the bootstrap rather than cache
      // a workspace snapshot whose network may still be open.
      await sandbox.setNetworkPolicy(denyAllNetwork);
    }
  },
  async onSession({ ctx, use: acquireSandbox }) {
    const sandbox = await acquireSandbox();
    const clientCtx = await resolveSandboxClientContext({
      auth: ctx.session.auth?.current,
      sessionId: ctx.session.id,
    });
    const decision = await resolveEveSandboxNetworkDecision(clientCtx);
    const runId = crypto.randomUUID();
    const auditRecorded = await recordEveSandboxAction({
      ...clientCtx,
      action: "network_policy",
      decision,
      result: decision.allowed ? "started" : "blocked",
      runId,
      sessionId: ctx.session.id,
      target: decision.networkPolicy,
    });

    if (!decision.allowed || !auditRecorded) {
      try {
        await sandbox.setNetworkPolicy(denyAllNetwork);
      } catch {
        throw new Error("Sandbox networking could not be denied safely.");
      }
      return;
    }

    try {
      await sandbox.setNetworkPolicy(decision.networkPolicy);
    } catch {
      await recordEveSandboxAction({
        ...clientCtx,
        action: "network_policy",
        decision,
        result: "failed",
        runId,
        sessionId: ctx.session.id,
        target: decision.networkPolicy,
      });
      throw new Error("Sandbox networking could not be enabled safely.");
    }

    const completionRecorded = await recordEveSandboxAction({
      ...clientCtx,
      action: "network_policy",
      decision,
      result: "succeeded",
      runId,
      sessionId: ctx.session.id,
      target: decision.networkPolicy,
    });
    if (!completionRecorded) {
      try {
        await sandbox.setNetworkPolicy(denyAllNetwork);
      } catch {
        throw new Error("Sandbox networking could not be denied safely.");
      }
      throw new Error("Sandbox network authorization could not be audited.");
    }
  },
});
