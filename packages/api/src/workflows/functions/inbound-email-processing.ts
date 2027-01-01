import { getReceivedEmail, listReceivedEmailAttachments } from "@asym/email";
import { serverEnv } from "@asym/env";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { decryptResendApiKey } from "../../email/crypto";
import { readSystemTenantSender } from "../../email/sender-secrets";
import {
  claimInboundRun,
  confirmInboundAttachmentListing,
  endUnfinishedAttachmentRetry,
  holdInboundForInactiveTenant,
  INBOUND_ROUTING_FAILED,
  isInboundLifecycleFailure,
  listInboundAttachments,
  loadInboundEmailForWorkflow,
  recordInboundProcessingFailure,
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../adapters/inbound-email";
import type { InboundProviderClient } from "../adapters/inbound-email";
import { receivedFiles, retrieveReceivedMail } from "../adapters/received-mail";
import { requireWorkflowAdminClient } from "../admin-client";
import { parseWorkflowEnvelopeOrThrow } from "../envelope-guard";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../events";
import { inngest } from "../inngest/client";

const RETRIES = 4;

const NON_RETRIABLE_LOAD_ERRORS = new Set([
  "inbound_email_not_found",
  "inbound_email_tenant_mismatch",
]);

const failureEnvelopeSchema = z.object({
  tenantId: z.string().optional(),
  subject: z.object({ id: z.string().optional() }).optional(),
  dispatchRequestId: z.string().optional(),
  context: z.object({ retryKind: z.string().optional() }).optional(),
});

function getWorkflowAdminClient() {
  return requireWorkflowAdminClient("inbound_email");
}

async function captureStepFailure<T>(operation: Promise<T>) {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }

    throw error;
  }
}

function getProviderClient(apiKey: string | undefined): InboundProviderClient {
  return {
    tenantKey: async (tenantId) => {
      const connection = await readSystemTenantSender(tenantId);

      if (!connection?.is_connected || !connection.resend_api_key_encrypted) {
        throw new Error("inbound_email_connection_unavailable");
      }

      return decryptResendApiKey(connection.resend_api_key_encrypted);
    },
    fetchReceivedEmail: getReceivedEmail,
    fetchAttachments: listReceivedEmailAttachments,
    apiKey,
  };
}

/**
 * Durable inbound email processing: load the placeholder, retrieve the body
 * from the provider, list attachment metadata, and route to Support Hub only
 * after the body is available. Attachment failures never block the
 * conversation; body retrieval exhaustion keeps a visible failed placeholder
 * for authorized staff retry.
 */
export function createInboundEmailProcessing(deps?: {
  routeReadyInboundEmail?: typeof routeReadyInboundEmail;
  readSystemKey?: () => string | undefined;
}) {
  const routeInbound = deps?.routeReadyInboundEmail ?? routeReadyInboundEmail;

  const readSystemKey = deps?.readSystemKey ?? (() => serverEnv.RESEND_API_KEY);

  const providerFor = (resource: "body" | "attachments") => ({
    getProviderClient: (connected: boolean) => {
      const apiKey = connected ? undefined : readSystemKey();

      if (resource === "body" && !connected && !apiKey) {
        throw new NonRetriableError("inbound_email_provider_unconfigured");
      }

      return getProviderClient(apiKey);
    },
  });

  return inngest.createFunction(
    {
      id: "inbound-email-processing",
      triggers: [{ event: EMAIL_INBOUND_PROCESS_EVENT }],
      retries: RETRIES,
      concurrency: [{ key: "event.data.tenantId", limit: 3 }],
      throttle: { limit: 8, period: "1s" },
      onFailure: async ({ event, error }) => {
        const parsedOriginal = failureEnvelopeSchema.safeParse(
          event.data.event?.data,
        );

        const original = parsedOriginal.success ? parsedOriginal.data : null;
        const inboundEmailRowId = original?.subject?.id;

        if (!inboundEmailRowId) {
          return;
        }

        const client = getWorkflowAdminClient();
        await recordInboundProcessingFailure(
          client,
          {
            tenantId: original?.tenantId,
            inboundEmailRowId,
            dispatchRequestId: original?.dispatchRequestId,
            attachmentRetry: original?.context?.retryKind === "attachments",
          },
          error?.message,
        );
      },
    },
    async ({ event, step, attempt }) => {
      const envelope = parseWorkflowEnvelopeOrThrow(event.data);

      const target = {
        tenantId: envelope.tenantId,
        inboundEmailRowId: envelope.subject.id,
        dispatchRequestId: envelope.dispatchRequestId,
        attachmentRetry: envelope.context?.retryKind === "attachments",
      };

      const endAttachmentRetry = async () => {
        if (target.attachmentRetry) {
          await step.run("end-held-attachment-retry", () =>
            endUnfinishedAttachmentRetry(getWorkflowAdminClient(), target),
          );
        }
      };

      const endHeldRun = async () => {
        await endAttachmentRetry();

        return { held: true as const };
      };

      const placeholder = await step.run(
        "load-inbound-placeholder",
        async () => {
          try {
            const client = getWorkflowAdminClient();

            if (!(await claimInboundRun(client, target))) {
              return { superseded: true as const };
            }

            const row = await loadInboundEmailForWorkflow(client, target);

            return {
              receivedViaConnection: row.received_via_connection,
              supportMessageId: row.support_message_id,
              bodyStatus: row.body_retrieval_status,
              attachmentStatus: row.attachment_retrieval_status,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : "";

            if (NON_RETRIABLE_LOAD_ERRORS.has(message)) {
              throw new NonRetriableError(message);
            }

            throw error;
          }
        },
      );

      if ("superseded" in placeholder) {
        return { superseded: true };
      }

      const body = await step.run("retrieve-inbound-body", async () => {
        const client = getWorkflowAdminClient();

        if (!(await claimInboundRun(client, target))) {
          return { superseded: true as const };
        }

        if (await holdInboundForInactiveTenant(client, target)) {
          return { held: true as const };
        }

        const result =
          (await retrieveReceivedMail(client, target, attempt >= RETRIES)) ??
          (await retrieveInboundBody(client, providerFor("body"), target));

        if ("status" in result && result.status === "superseded") {
          return { superseded: true as const };
        }

        return "status" in result && result.status === "held"
          ? { held: true as const }
          : result;
      });

      if ("superseded" in body && !target.attachmentRetry) {
        return body;
      }

      if ("held" in body) {
        return await endHeldRun();
      }

      if ("ended" in body) {
        await endAttachmentRetry();

        return body;
      }

      const attachments = await step.run(
        "list-inbound-attachments",
        async () => {
          const client = getWorkflowAdminClient();

          if (!(await claimInboundRun(client, target))) {
            return { superseded: true as const };
          }

          if (await holdInboundForInactiveTenant(client, target)) {
            return { held: true as const };
          }

          const result = await listInboundAttachments(
            client,
            receivedFiles(client, target, providerFor("attachments")),
            target,
          );

          if ("status" in result && result.status === "superseded") {
            return { superseded: true as const };
          }

          return result.status === "held" ? { held: true as const } : result;
        },
      );

      if ("superseded" in attachments) {
        return attachments;
      }

      if ("held" in attachments) {
        return await endHeldRun();
      }

      const route = step.run("route-to-support-hub", async () => {
        const client = getWorkflowAdminClient();

        if ("superseded" in body || !(await claimInboundRun(client, target))) {
          return { superseded: true as const };
        }

        if (await holdInboundForInactiveTenant(client, target)) {
          return { held: true as const };
        }

        try {
          const result = await routeInbound(
            client,
            target,
            undefined,
            undefined,
            getWorkflowAdminClient,
          );

          if ("status" in result && result.status === "superseded") {
            return { superseded: true as const };
          }

          return result.status === "held" ? { held: true as const } : result;
        } catch (error) {
          if (
            error instanceof Error &&
            isInboundLifecycleFailure(error.message)
          ) {
            throw error;
          }

          throw new Error(INBOUND_ROUTING_FAILED, { cause: error });
        }
      });

      const routing = await captureStepFailure(route);

      if ("held" in routing) {
        return await endHeldRun();
      }

      const recorded =
        attachments.status === "unconfirmed"
          ? await captureStepFailure(
              step.run("confirm-inbound-attachments", () =>
                confirmInboundAttachmentListing(
                  getWorkflowAdminClient(),
                  target,
                  attachments.listing,
                ),
              ),
            )
          : attachments;

      if (routing instanceof Error) {
        if (recorded instanceof Error) {
          throw new NonRetriableError(routing.message, { cause: recorded });
        }

        throw routing;
      }

      if (recorded instanceof Error) {
        throw recorded;
      }

      if ("held" in recorded) {
        return await endHeldRun();
      }

      if ("superseded" in routing) {
        return routing;
      }

      if ("superseded" in recorded) {
        return recorded;
      }

      return {
        alreadyRouted: Boolean(placeholder.supportMessageId),
        body,
        attachments: recorded,
        routing,
      };
    },
  );
}

export const inboundEmailProcessing = createInboundEmailProcessing();
