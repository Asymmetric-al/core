import { executeEveRuntimePolicyConsult } from "@asym/api/eve/approval-budget";
import {
  createEveAuditStore,
  createSessionEveAuditStore,
} from "@asym/api/eve/audit";
import {
  createEveSharedContextStore,
  createSessionEveSharedContextStore,
  eveSharedContextResolutionSchema,
  eveSharedContextWriteSchema,
  readEveSharedContext,
  resolveEveSharedContextConflict,
  writeEveSharedContext,
} from "@asym/api/eve/shared-context";
import { defineTool } from "eve/tools";
import { z } from "zod";

import { resolveEveRuntimeDbAccess } from "../session-client-registry";
import {
  claimEveSpecialistSession,
  resolveEveSpecialistIdentity,
} from "./identity";

import type { EveSpecialistId } from "@asym/api/eve/subagent-catalog";

const sharedContextInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("read") }).strict(),
  z
    .object({
      operation: z.literal("write"),
      write: eveSharedContextWriteSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("resolve"),
      resolution: eveSharedContextResolutionSchema,
    })
    .strict(),
]);

/**
 * Creates the one app-owned collaboration tool available to every specialist.
 * Tenant, actor, run, session, and writer identity are intentionally absent
 * from its input schema and derived only from verified Eve runtime context.
 */
export function createEveSharedContextTool(
  specialistId: EveSpecialistId,
  resolveConflict = resolveEveSharedContextConflict,
) {
  return defineTool({
    description:
      "Read, append safe attributed claims, or resolve a recorded disagreement in the current governed run context. Never include secrets, credentials, PII, payment data, raw production records, or unredacted logs.",
    inputSchema: sharedContextInput,
    async execute(request, context) {
      const identity = resolveEveSpecialistIdentity(
        context.session.auth.current,
      );

      const rootSessionId =
        context.session.parent?.rootSessionId ?? context.session.id;

      const access = await resolveEveRuntimeDbAccess({
        auth: context.session.auth.current,
        rootSessionId,
        sessionId: context.session.id,
      });

      if (!access) {
        throw new Error("Eve's shared-context store is unavailable.");
      }

      const clientArgs =
        access.kind === "session"
          ? { sessionClient: access.sessionClient }
          : { supabaseAdmin: access.supabaseAdmin };

      await claimEveSpecialistSession({
        identity,
        sessionId: rootSessionId,
        ...clientArgs,
      });
      await claimEveSpecialistSession({
        identity,
        sessionId: context.session.id,
        ...clientArgs,
      });

      const store =
        access.kind === "session"
          ? createSessionEveSharedContextStore(
              access.sessionClient,
              identity.tenantId,
            )
          : createEveSharedContextStore(access.supabaseAdmin);

      const auditStore =
        access.kind === "session"
          ? createSessionEveAuditStore(access.sessionClient, identity.tenantId)
          : createEveAuditStore(access.supabaseAdmin);

      if (request.operation === "read") {
        return await readEveSharedContext({
          identity,
          rootSessionId,
          store,
        });
      }

      if (request.operation === "resolve") {
        return await resolveConflict({
          accountableRunId: rootSessionId,
          auditStore,
          authorize: ({ targetKey }) =>
            executeEveRuntimePolicyConsult({
              actionId: "engineering.shared_context.resolve",
              identity,
              sessionId: context.session.id,
              ...clientArgs,
              targetKey,
            }),
          identity,
          resolution: request.resolution,
          store,
        });
      }

      return await writeEveSharedContext({
        accountableRunId: rootSessionId,
        auditStore,
        authorize: ({ targetKey }) =>
          executeEveRuntimePolicyConsult({
            actionId: "engineering.shared_context.write",
            identity,
            sessionId: context.session.id,
            ...clientArgs,
            targetKey,
          }),
        identity,
        rootSessionId,
        sessionId: context.session.id,
        store,
        write: request.write,
        writerSubagentId: specialistId,
      });
    },
  });
}
