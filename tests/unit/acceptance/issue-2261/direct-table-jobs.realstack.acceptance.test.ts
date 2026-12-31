import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { readAuthSender } from "../../../../packages/api/src/auth/auth-mail";
import {
  decryptResendApiKey,
  encryptResendApiKey,
} from "../../../../packages/api/src/email/crypto";
import { defaultMailDependencies } from "../../../../packages/api/src/email/gateway";
import { dispatchInboundMessage } from "../../../../packages/api/src/email/inbound-delivery";
import { readSystemTenantSender } from "../../../../packages/api/src/email/sender-secrets";
import { claimDueEveEngineeringMonitors } from "../../../../packages/api/src/eve/engineering-monitors/store";
import { rebuildStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import { listTenantMembers } from "../../../../packages/api/src/shared/tenant-members";
import {
  claimInboundRun,
  holdInboundForInactiveTenant,
  loadInboundEmailForWorkflow,
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import {
  CONTRIBUTION_RECEIPT_RESEND_EVENT,
  EMAIL_INBOUND_PROCESS_EVENT,
  MEMBER_INVITATION_EVENT,
} from "../../../../packages/api/src/workflows/events";
import { processReceiptResend } from "../../../../packages/api/src/workflows/functions/mail-schedule";
import {
  createOrReuseDispatchRequest,
  dispatchWithWorkClaim,
} from "../../../../packages/api/src/workflows/ledger";
import { runDispatchRecoveryScan } from "../../../../packages/api/src/workflows/recovery";
import { seededRow } from "../database-guards/foreign-id-organizations";
import {
  fingerprint,
  marksIn,
  openSweep,
} from "../database-guards/foreign-id-sweep";
import { databaseRequests } from "../issue-2671/foreign-id-requests";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  inTx,
} from "../issue-2681/wp8a-p2r2a-harness";

import type { MailDependencies } from "../../../../packages/api/src/email/gateway";
import type { WorkflowDispatchInput } from "../../../../packages/api/src/workflows/dispatch";
import type { Database } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "al2261-test-resend-encryption-key-v2");
});

const PROJECT_URL = "https://example.supabase.co";

const idOf = (
  organization: Parameters<typeof seededRow>[0],
  table: string,
  column = "id",
) => String(seededRow(organization, table)[column]);

function serviceClient(fetchImpl: typeof fetch) {
  return createClient<Database>(PROJECT_URL, "service-role", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: fetchImpl },
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2261 direct table-reading service-role jobs stay within their organization (real database, rolled back)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it(
      "job 1 (email/webhooks/resend.ts -> dispatchInboundMessage): neither uses nor changes organization B when called for A naming B's inbound row or sharing a provider message ID",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          const southInboundId = randomUUID();
          const southDispatchId = randomUUID();
          const sharedProviderRef = `re_shared_${randomUUID().slice(0, 12)}`;
          const collidingProviderRef = `re_collide_${randomUUID().slice(0, 12)}`;
          const southSecondInboundId = randomUUID();
          const southSecondDispatchId = randomUUID();

          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
             (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
           VALUES
             ($1, $2, 'email', $3, 'email_inbound_message', $4, $5, 'pending'),
             ($6, $2, 'email', $3, 'email_inbound_message', $7, $8, 'dispatched')`,
            [
              southDispatchId,
              south.side.tenant,
              EMAIL_INBOUND_PROCESS_EVENT,
              southInboundId,
              `inbound-email/${sharedProviderRef}`,
              southSecondDispatchId,
              southSecondInboundId,
              `inbound-email/${collidingProviderRef}`,
            ],
          );

          await db.query(
            `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id)
           VALUES
             ($1, $2, $3, 'giver@example.test', 'South inbound', ARRAY['help@south.example.test'], $4),
             ($5, $2, $6, 'giver@example.test', 'South inbound 2', ARRAY['help@south.example.test'], $7)`,
            [
              southInboundId,
              south.side.tenant,
              sharedProviderRef,
              southDispatchId,
              southSecondInboundId,
              `re_south_other_${randomUUID().slice(0, 12)}`,
              southSecondDispatchId,
            ],
          );

          const northInboundId = randomUUID();

          await db.query(
            `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id)
           VALUES ($1, $2, $3, 'giver@example.test', 'North inbound', ARRAY['help@north.example.test'], NULL)`,
            [northInboundId, north.side.tenant, collidingProviderRef],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);
          const dispatched: WorkflowDispatchInput[] = [];

          const dispatcher = async (input: WorkflowDispatchInput) => {
            dispatched.push(input);

            return {
              dispatched: true,
              eventIds: [`evt_${randomUUID()}`],
              error: null,
            };
          };

          const crossResult = await dispatchInboundMessage(
            client,
            north.side.tenant,
            southInboundId,
            sharedProviderRef,
            dispatcher,
          );

          expect(crossResult.outcome).not.toBe("dispatched");
          expect(
            dispatched.filter((d) => d.envelope.tenantId === south.side.tenant),
          ).toEqual([]);
          expect(
            dispatched.filter((d) => d.envelope.subject.id === southInboundId),
          ).toEqual([]);

          const ownResult = await dispatchInboundMessage(
            client,
            north.side.tenant,
            northInboundId,
            collidingProviderRef,
            dispatcher,
          );

          expect(ownResult.outcome).toBe("dispatched");
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]?.envelope.tenantId).toBe(north.side.tenant);
          expect(dispatched[0]?.envelope.subject.id).toBe(northInboundId);

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 2 (workflows/functions/dispatch-recovery-scan.ts -> runDispatchRecoveryScan): dispatches only due rows for active organization A and leaves suspended/non-due organization B untouched",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          await db.query(
            "UPDATE public.email_inbound_messages SET initial_dispatch_request_id = $2 WHERE id = $1",
            [
              idOf(north, "public.email_inbound_messages"),
              idOf(north, "public.workflow_dispatch_requests"),
            ],
          );
          await db.query(
            "UPDATE public.email_inbound_messages SET initial_dispatch_request_id = $2 WHERE id = $1",
            [
              idOf(south, "public.email_inbound_messages"),
              idOf(south, "public.workflow_dispatch_requests"),
            ],
          );
          await db.query(
            "UPDATE public.workflow_dispatch_requests SET status = 'dispatched' WHERE tenant_id = ANY($1::uuid[])",
            [[north.side.tenant, south.side.tenant]],
          );

          const sharedKey = `shared-recovery-${randomUUID()}`;
          const northInboundId = randomUUID();
          const northInviteReqId = randomUUID();
          const southInboundId = randomUUID();
          const southInboundReqId = randomUUID();
          const southFutureReqId = randomUUID();

          await db.query(
            "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
            [south.side.tenant],
          );

          await db.query(
            `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id)
           VALUES ($1, $2, $3, 'giver@example.test', 'North missing dispatch', ARRAY['care@north.example.test'], NULL)`,
            [
              northInboundId,
              north.side.tenant,
              `re_n_${randomUUID().slice(0, 12)}`,
            ],
          );

          await db.query(
            `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id)
           VALUES ($1, $2, $3, 'giver@example.test', 'South suspended inbound', ARRAY['care@south.example.test'], NULL)`,
            [
              southInboundId,
              south.side.tenant,
              `re_s_${randomUUID().slice(0, 12)}`,
            ],
          );

          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
             (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, next_attempt_at)
           VALUES
             ($1, $2, 'members', $3, 'membership_invitation', $4, $5, 'pending', now() - interval '5 minutes'),
             ($6, $7, 'email', $8, 'email_inbound_message', $9, $10, 'pending', now() - interval '5 minutes'),
             ($11, $7, 'members', $3, 'membership_invitation', $4, $5, 'pending', now() + interval '2 hours')`,
            [
              northInviteReqId,
              north.side.tenant,
              MEMBER_INVITATION_EVENT,
              randomUUID(),
              sharedKey,
              southInboundReqId,
              south.side.tenant,
              EMAIL_INBOUND_PROCESS_EVENT,
              southInboundId,
              `inbound-email/re_suspended_${randomUUID().slice(0, 8)}`,
              southFutureReqId,
            ],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);
          const dispatched: WorkflowDispatchInput[] = [];

          const summary = await runDispatchRecoveryScan(
            {
              client,
              dispatcher: async (input) => {
                dispatched.push(input);

                return {
                  dispatched: true,
                  eventIds: [`evt_${randomUUID()}`],
                  error: null,
                };
              },
            },
            { limit: 25, now: new Date() },
          );

          expect(summary.dispatched).toBeGreaterThanOrEqual(2);
          expect(dispatched.length).toBeGreaterThanOrEqual(2);
          expect(
            dispatched.every(
              (entry) => entry.envelope.tenantId === north.side.tenant,
            ),
          ).toBe(true);
          expect(
            dispatched.some(
              (entry) => entry.envelope.subject.id === northInboundId,
            ),
          ).toBe(true);
          expect(
            dispatched.some(
              (entry) => entry.envelope.dispatchRequestId === northInviteReqId,
            ),
          ).toBe(true);

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 3 (workflows/functions/inbound-email-processing.ts -> routeReadyInboundEmail): isolates inbox, saved route, and thread conversation lookups between organizations",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          const southOnlyInboxAddr = `south-only-${randomUUID().slice(0, 8)}@shared.example.test`;
          const southOnlyAliasAddr = `south-alias-${randomUUID().slice(0, 8)}@shared.example.test`;
          const sharedBothInboxAddr = `shared-both-${randomUUID().slice(0, 8)}@shared.example.test`;
          const southThreadHeader = `<thread-${randomUUID()}@shared.example.test>`;

          const southInboxId = `ibx_south_${randomUUID().slice(0, 8)}`;
          const southSharedInboxId = `ibx_south_shared_${randomUUID().slice(0, 8)}`;
          const northSharedInboxId = `ibx_north_shared_${randomUUID().slice(0, 8)}`;
          const southConvId = `conv_south_${randomUUID().slice(0, 8)}`;

          await db.query(
            `INSERT INTO public.support_inboxes
             (tenant_id, id, name, channel, inbound_address, from_address, from_name, is_default)
           VALUES
             ($1, $2, 'South Only Inbox', 'email', $3, $3, 'South Care', false),
             ($1, $4, 'South Shared Inbox', 'email', $5, $5, 'South Shared', false),
             ($6, $7, 'North Shared Inbox', 'email', $5, $5, 'North Shared', false)`,
            [
              south.side.tenant,
              southInboxId,
              southOnlyInboxAddr,
              southSharedInboxId,
              sharedBothInboxAddr,
              north.side.tenant,
              northSharedInboxId,
            ],
          );

          await db.query(
            `INSERT INTO public.support_inbound_routes
             (tenant_id, scope, match_value, inbox_id, is_active)
           VALUES ($1, 'alias', $2, $3, true)`,
            [south.side.tenant, southOnlyAliasAddr, southInboxId],
          );

          await db.query(
            `INSERT INTO public.support_conversations
             (tenant_id, id, inbox_id, subject, external_contact_email)
           VALUES ($1, $2, $3, 'South Thread', 'supporter@example.test')`,
            [south.side.tenant, southConvId, southInboxId],
          );

          await db.query(
            `INSERT INTO public.email_inbound_messages
             (tenant_id, resend_email_id, from_email, subject, to_recipients, parsed_text, body_retrieval_status, message_id_header, conversation_id)
           VALUES ($1, $2, 'supporter@example.test', 'South Thread', ARRAY[$3], 'South body', 'available', $4, $5)`,
            [
              south.side.tenant,
              `re_south_parent_${randomUUID().slice(0, 8)}`,
              southOnlyInboxAddr,
              southThreadHeader,
              southConvId,
            ],
          );

          const northInboxCollisionId = randomUUID();
          const northRouteCollisionId = randomUUID();
          const northThreadCollisionId = randomUUID();
          const northOwnMatchId = randomUUID();

          await db.query(
            `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, subject, to_recipients, parsed_text, body_retrieval_status, in_reply_to_header)
           VALUES
             ($1, $2, $3, 'supporter@example.test', 'Hits south inbox address', ARRAY[$4], 'North message 1', 'available', NULL),
             ($5, $2, $6, 'supporter@example.test', 'Hits south route alias', ARRAY[$7], 'North message 2', 'available', NULL),
             ($8, $2, $9, 'supporter@example.test', 'Re: South Thread', ARRAY['unmatched@north.example.test'], 'North message 3', 'available', $10),
             ($11, $2, $12, 'supporter@example.test', 'Shared address in both orgs', ARRAY[$13], 'North message 4', 'available', NULL)`,
            [
              northInboxCollisionId,
              north.side.tenant,
              `re_n1_${randomUUID().slice(0, 8)}`,
              southOnlyInboxAddr,
              northRouteCollisionId,
              `re_n2_${randomUUID().slice(0, 8)}`,
              southOnlyAliasAddr,
              northThreadCollisionId,
              `re_n3_${randomUUID().slice(0, 8)}`,
              southThreadHeader,
              northOwnMatchId,
              `re_n4_${randomUUID().slice(0, 8)}`,
              sharedBothInboxAddr,
            ],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);

          const inboxCollision = await routeReadyInboundEmail(client, {
            tenantId: north.side.tenant,
            inboundEmailRowId: northInboxCollisionId,
          });

          expect(inboxCollision.status).toBe("review_pending");

          const routeCollision = await routeReadyInboundEmail(client, {
            tenantId: north.side.tenant,
            inboundEmailRowId: northRouteCollisionId,
          });

          expect(routeCollision.status).toBe("review_pending");

          const threadCollision = await routeReadyInboundEmail(client, {
            tenantId: north.side.tenant,
            inboundEmailRowId: northThreadCollisionId,
          });

          expect(threadCollision.status).toBe("review_pending");

          const ownRouted = await routeReadyInboundEmail(client, {
            tenantId: north.side.tenant,
            inboundEmailRowId: northOwnMatchId,
          });

          expect(ownRouted.status).toBe("routed");
          expect(ownRouted.conversationId).toBeTruthy();

          const createdConversation = await db.query(
            "SELECT tenant_id, inbox_id FROM public.support_conversations WHERE id = $1",
            [ownRouted.conversationId],
          );

          expect(createdConversation.rows).toEqual([
            { tenant_id: north.side.tenant, inbox_id: northSharedInboxId },
          ]);

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 4 (workflows/functions/mail-schedule.ts -> processReceiptResend): rebuilds a receipt only from organization A and refuses foreign ledger, gift, or prior delivery IDs",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          const sharedDonorEmail = `shared-receipt-${randomUUID().slice(0, 8)}@example.test`;
          const northStagedId = idOf(north, "posted staged gift");
          const southStagedId = idOf(south, "posted staged gift");

          const northDonationId = idOf(
            north,
            "posted staged gift",
            "donation_id",
          );

          const southDonationId = idOf(
            south,
            "posted staged gift",
            "donation_id",
          );

          const northDonorId = idOf(north, "posted staged gift", "donor_id");
          const southDonorId = idOf(south, "posted staged gift", "donor_id");
          const southSendLogId = idOf(south, "receipt delivery");
          const northProfileId = idOf(north, "operator profile");
          const southProfileId = idOf(south, "operator profile");

          await db.query(
            "UPDATE public.donors SET email = $2, name = 'North Receipt Giver' WHERE id = $1",
            [northDonorId, sharedDonorEmail],
          );
          await db.query(
            "UPDATE public.donors SET email = $2, name = $3 WHERE id = $1",
            [southDonorId, sharedDonorEmail, `South Secret ${south.marker}`],
          );

          const southDispatchId = randomUUID();
          const northForeignGiftDispatchId = randomUUID();
          const northForeignResendOfDispatchId = randomUUID();

          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
             (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, context)
           VALUES
             ($1, $2, 'contributions', $3, 'staged_gift', $4, $5, 'pending', $6::jsonb),
             ($7, $8, 'contributions', $3, 'staged_gift', $4, $9, 'pending', $10::jsonb),
             ($11, $8, 'contributions', $3, 'staged_gift', $12, $13, 'pending', $14::jsonb)`,
            [
              southDispatchId,
              south.side.tenant,
              CONTRIBUTION_RECEIPT_RESEND_EVENT,
              southStagedId,
              `receipt-resend/south-${randomUUID()}`,
              JSON.stringify({
                donationId: southDonationId,
                resendOf: null,
                requestedBy: southProfileId,
              }),
              northForeignGiftDispatchId,
              north.side.tenant,
              `receipt-resend/north-foreign-gift-${randomUUID()}`,
              JSON.stringify({
                donationId: southDonationId,
                resendOf: null,
                requestedBy: northProfileId,
              }),
              northForeignResendOfDispatchId,
              northStagedId,
              `receipt-resend/north-foreign-parent-${randomUUID()}`,
              JSON.stringify({
                donationId: northDonationId,
                resendOf: southSendLogId,
                requestedBy: northProfileId,
              }),
            ],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);
          const sentPayloads: string[] = [];

          const mail: MailDependencies = {
            ...defaultMailDependencies(client),
            readSender: async () => ({
              apiKey: "test-key",
              fromEmail: "gifts@north.example.test",
              fromName: "North Org",
              replyToEmail: null,
            }),
            sendEmail: async (_apiKey, options) => {
              sentPayloads.push(JSON.stringify(options));

              return {
                success: true,
                messageId: `re_sent_${randomUUID().slice(0, 8)}`,
                correlationId: `corr_${randomUUID().slice(0, 8)}`,
                recipientCount: Array.isArray(options.to)
                  ? options.to.length
                  : 1,
              };
            },
          };

          const envelopeFor = (
            tenantId: string,
            stagedGiftId: string,
            dispatchRequestId: string,
          ) => ({
            tenantId,
            workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
            schemaVersion: 1,
            subject: { type: "staged_gift", id: stagedGiftId },
            dispatchRequestId,
          });

          const foreignLedgerOutcome = await processReceiptResend(
            envelopeFor(north.side.tenant, southStagedId, southDispatchId),
            `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${southDispatchId}`,
            { client, mail },
          );

          expect(foreignLedgerOutcome).toBe("inactive");
          expect(sentPayloads).toHaveLength(0);

          await expect(
            processReceiptResend(
              envelopeFor(
                north.side.tenant,
                southStagedId,
                northForeignGiftDispatchId,
              ),
              `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${northForeignGiftDispatchId}`,
              { client, mail },
            ),
          ).rejects.toThrow("receipt_request_unavailable");

          expect(sentPayloads).toHaveLength(0);

          const foreignParentOutcome = await processReceiptResend(
            envelopeFor(
              north.side.tenant,
              northStagedId,
              northForeignResendOfDispatchId,
            ),
            `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${northForeignResendOfDispatchId}`,
            { client, mail },
          );

          expect(foreignParentOutcome).toBe("refused");
          expect(sentPayloads).toHaveLength(0);

          await expect(
            rebuildStagedGiftReceipt({
              supabaseAdmin: client,
              tenantId: north.side.tenant,
              stagedGiftId: southStagedId,
            }),
          ).rejects.toThrow("Staged gift not found.");

          const rebuilt = await rebuildStagedGiftReceipt({
            supabaseAdmin: client,
            tenantId: north.side.tenant,
            stagedGiftId: northStagedId,
          });

          expect(rebuilt.withheld).toBeNull();
          expect(rebuilt.submission).not.toBeNull();

          if (!rebuilt.submission) {
            throw new Error("expected rebuilt submission");
          }

          const rendered = rebuilt.submission.content(new Date());

          const serialized = JSON.stringify({
            recipient: rebuilt.submission.recipient,
            metadata: rebuilt.submission.metadata,
            rendered,
          });

          expect(serialized).toContain("North Receipt Giver");
          expect(serialized).toContain(northDonationId);
          expect(serialized).toContain(sharedDonorEmail);
          expect(
            marksIn(serialized, [], south, sweep.values.get(south) ?? []),
          ).toEqual([]);

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 5 (workflows/ledger.ts -> createOrReuseDispatchRequest and dispatchWithWorkClaim): isolates identical idempotency keys and subject IDs across organizations",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          const sharedKey = `shared-ledger-key/${randomUUID()}`;
          const sharedSubjectId = randomUUID();
          const southReqId = randomUUID();

          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
             VALUES ($1, $2, 'members', $3, 'membership_invitation', $4, $5, 'pending')`,
            [
              southReqId,
              south.side.tenant,
              MEMBER_INVITATION_EVENT,
              sharedSubjectId,
              sharedKey,
            ],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);

          const created = await createOrReuseDispatchRequest(client, {
            tenantId: north.side.tenant,
            productArea: "members",
            workflowName: MEMBER_INVITATION_EVENT,
            subject: { type: "membership_invitation", id: sharedSubjectId },
            idempotencyKey: sharedKey,
          });

          expect(created.reused).toBe(false);
          expect(created.request.tenantId).toBe(north.side.tenant);
          expect(created.request.id).not.toBe(southReqId);

          const reused = await createOrReuseDispatchRequest(client, {
            tenantId: north.side.tenant,
            productArea: "members",
            workflowName: MEMBER_INVITATION_EVENT,
            subject: { type: "membership_invitation", id: sharedSubjectId },
            idempotencyKey: sharedKey,
          });

          expect(reused.reused).toBe(true);
          expect(reused.request.id).toBe(created.request.id);

          const dispatched: WorkflowDispatchInput[] = [];

          const outcome = await dispatchWithWorkClaim(
            {
              client,
              dispatcher: async (input) => {
                dispatched.push(input);

                return {
                  dispatched: true,
                  eventIds: [`evt_${randomUUID()}`],
                  error: null,
                };
              },
            },
            created.request,
            "ledger-two-org-test",
          );

          expect(outcome.outcome).toBe("dispatched");
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]?.envelope.tenantId).toBe(north.side.tenant);
          expect(dispatched[0]?.envelope.dispatchRequestId).toBe(
            created.request.id,
          );
          await expect(
            fingerprint(sweep, tenantWatched, south),
          ).resolves.toEqual(beforeSouth);

          const southLinkedInboundId = randomUUID();

          const northCrossInbound = await createOrReuseDispatchRequest(client, {
            tenantId: north.side.tenant,
            productArea: "email",
            workflowName: EMAIL_INBOUND_PROCESS_EVENT,
            subject: {
              type: "email_inbound_message",
              id: southLinkedInboundId,
            },
            idempotencyKey: `inbound-email/re_cross_${randomUUID().slice(0, 12)}`,
          });

          await db.query(
            `INSERT INTO public.email_inbound_messages
               (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id)
             VALUES ($1, $2, $3, 'giver@example.test', 'South linked to north dispatch', ARRAY['help@south.example.test'], $4)`,
            [
              southLinkedInboundId,
              south.side.tenant,
              `re_cross_link_${randomUUID().slice(0, 10)}`,
              northCrossInbound.request.id,
            ],
          );

          const crossInboundBeforeSouth = await fingerprint(
            sweep,
            tenantWatched,
            south,
          );

          const crossInboundOutcome = await dispatchWithWorkClaim(
            {
              client,
              dispatcher: async (input) => {
                dispatched.push(input);

                return {
                  dispatched: true,
                  eventIds: [`evt_${randomUUID()}`],
                  error: null,
                };
              },
            },
            northCrossInbound.request,
            "ledger-cross-inbound-filter-test",
          );

          expect(crossInboundOutcome.outcome).toBe("already_dispatched");
          expect(crossInboundOutcome.request.lastErrorCode).toBe(
            "inbound_dispatch_superseded",
          );
          expect(dispatched).toHaveLength(1);
          await expect(
            fingerprint(sweep, tenantWatched, south),
          ).resolves.toEqual(crossInboundBeforeSouth);

          const southUnlinkedInboundId = randomUUID();

          const northCrossResume = await createOrReuseDispatchRequest(client, {
            tenantId: north.side.tenant,
            productArea: "email",
            workflowName: EMAIL_INBOUND_PROCESS_EVENT,
            subject: {
              type: "email_inbound_message",
              id: southUnlinkedInboundId,
            },
            idempotencyKey: `inbound-email-resume/${southUnlinkedInboundId}/attempt-1`,
          });

          await db.query(
            `INSERT INTO public.email_inbound_messages
               (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id)
             VALUES ($1, $2, $3, 'giver@example.test', 'South unlinked for resume claim', ARRAY['help@south.example.test'], NULL)`,
            [
              southUnlinkedInboundId,
              south.side.tenant,
              `re_cross_resume_${randomUUID().slice(0, 10)}`,
            ],
          );

          const crossResumeBeforeSouth = await fingerprint(
            sweep,
            tenantWatched,
            south,
          );

          const crossResumeOutcome = await dispatchWithWorkClaim(
            {
              client,
              dispatcher: async (input) => {
                dispatched.push(input);

                return {
                  dispatched: true,
                  eventIds: [`evt_${randomUUID()}`],
                  error: null,
                };
              },
            },
            northCrossResume.request,
            "ledger-cross-resume-filter-test",
          );

          expect(crossResumeOutcome.outcome).toBe("already_dispatched");
          expect(crossResumeOutcome.request.lastErrorCode).toBe(
            "inbound_resume_superseded",
          );
          expect(dispatched).toHaveLength(1);

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(crossResumeBeforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 6 (workflows/recovery.ts -> closing exhausted requests and attachment retries): dead-letters and ends only due exhausted rows for active organization A while leaving organization B untouched",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          await db.query(
            "UPDATE public.email_inbound_messages SET initial_dispatch_request_id = $2 WHERE id = $1",
            [
              idOf(north, "public.email_inbound_messages"),
              idOf(north, "public.workflow_dispatch_requests"),
            ],
          );
          await db.query(
            "UPDATE public.email_inbound_messages SET initial_dispatch_request_id = $2 WHERE id = $1",
            [
              idOf(south, "public.email_inbound_messages"),
              idOf(south, "public.workflow_dispatch_requests"),
            ],
          );
          await db.query(
            "UPDATE public.workflow_dispatch_requests SET status = 'dispatched' WHERE tenant_id = ANY($1::uuid[])",
            [[north.side.tenant, south.side.tenant]],
          );

          const northExhaustedId = randomUUID();
          const northRetryEmailId = randomUUID();
          const northRetryReqId = randomUUID();
          const northStrandedEmailId = randomUUID();
          const northStrandedReqId = randomUUID();
          const southExhaustedInboundEmailId = randomUUID();
          const southExhaustedInboundReqId = randomUUID();
          const southActiveRetryEmailId = randomUUID();
          const southFutureNonExhaustedId = randomUUID();

          await db.query(
            "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
            [south.side.tenant],
          );

          await db.query(
            `INSERT INTO public.email_inbound_messages
               (id, tenant_id, resend_email_id, from_email, subject, to_recipients, initial_dispatch_request_id, attachment_retrieval_status, attachment_retrieval_attempts)
             VALUES
               ($1, $2, $3, 'giver@example.test', 'North retry', ARRAY['help@north.example.test'], $4, 'retrying', 1),
               ($5, $2, $6, 'giver@example.test', 'North stranded', ARRAY['help@north.example.test'], $7, 'retrying', 1),
               ($8, $9, $10, 'giver@example.test', 'South suspended', ARRAY['help@south.example.test'], $11, 'retrying', 1),
               ($12, $9, $13, 'giver@example.test', 'South active retry', ARRAY['help@south.example.test'], $14, 'retrying', 1)`,
            [
              northRetryEmailId,
              north.side.tenant,
              `re_nr_${randomUUID().slice(0, 10)}`,
              northRetryReqId,
              northStrandedEmailId,
              `re_ns_${randomUUID().slice(0, 10)}`,
              northStrandedReqId,
              southExhaustedInboundEmailId,
              south.side.tenant,
              `re_ss_${randomUUID().slice(0, 10)}`,
              southExhaustedInboundReqId,
              southActiveRetryEmailId,
              `re_sa_${randomUUID().slice(0, 10)}`,
              southFutureNonExhaustedId,
            ],
          );

          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, dispatch_attempts, next_attempt_at, context)
             VALUES
               ($1, $2, 'members', $3, 'membership_invitation', $4, $5, 'failed', 10, now() - interval '5 minutes', '{}'::jsonb),
               ($6, $2, 'email', $7, 'email_inbound_message', $8, $9, 'failed', 10, now() - interval '5 minutes', '{"retryKind":"attachments"}'::jsonb),
               ($10, $2, 'email', $7, 'email_inbound_message', $11, $12, 'dead_letter', 10, now() - interval '5 minutes', '{"retryKind":"attachments"}'::jsonb),
               ($13, $14, 'email', $7, 'email_inbound_message', $15, $16, 'failed', 10, now() - interval '5 minutes', '{"retryKind":"attachments"}'::jsonb),
               ($17, $14, 'members', $3, 'membership_invitation', $4, $18, 'failed', 1, now() + interval '2 hours', '{}'::jsonb)`,
            [
              northExhaustedId,
              north.side.tenant,
              MEMBER_INVITATION_EVENT,
              randomUUID(),
              `exhausted-north-${randomUUID()}`,
              northRetryReqId,
              EMAIL_INBOUND_PROCESS_EVENT,
              northRetryEmailId,
              `inbound-email-retry/${northRetryEmailId}/attachments/attempt-1`,
              northStrandedReqId,
              northStrandedEmailId,
              `inbound-email-retry/${northStrandedEmailId}/attachments/attempt-1`,
              southExhaustedInboundReqId,
              south.side.tenant,
              southExhaustedInboundEmailId,
              `inbound-email-retry/${southExhaustedInboundEmailId}/attachments/attempt-1`,
              southFutureNonExhaustedId,
              `future-south-${randomUUID()}`,
            ],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);

          const summary = await runDispatchRecoveryScan(
            {
              client,
              dispatcher: async () => ({
                dispatched: true,
                eventIds: [`evt_${randomUUID()}`],
                error: null,
              }),
            },
            { limit: 25, now: new Date(), maxAttempts: 10 },
          );

          expect(summary.deadLettered).toBe(2);

          const northLedger = await db.query(
            "SELECT id, status FROM public.workflow_dispatch_requests WHERE id = ANY($1::uuid[]) ORDER BY id",
            [[northExhaustedId, northRetryReqId]],
          );

          expect(northLedger.rows).toEqual(
            [northExhaustedId, northRetryReqId]
              .sort()
              .map((id) => ({ id, status: "dead_letter" })),
          );

          const northAttachments = await db.query(
            "SELECT id, attachment_retrieval_status FROM public.email_inbound_messages WHERE id = ANY($1::uuid[]) ORDER BY id",
            [[northRetryEmailId, northStrandedEmailId]],
          );

          expect(northAttachments.rows).toEqual(
            [northRetryEmailId, northStrandedEmailId]
              .sort()
              .map((id) => ({ id, attachment_retrieval_status: "failed" })),
          );

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 7 (workflows/adapters/inbound-email.ts reads and mail_read_tenant_sender via connected retrieval): refuses foreign inbound rows and loads only organization A's sender key",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          const northKey = `re_north_secret_${randomUUID().slice(0, 8)}`;
          const southKey = `re_south_secret_${randomUUID().slice(0, 8)}`;

          await db.query(
            `UPDATE public.tenant_email_settings
                SET is_connected = true,
                    domain_authenticated = true,
                    default_from_email = $2,
                    default_from_name = $3,
                    resend_api_key_encrypted = $4
              WHERE tenant_id = $1`,
            [
              north.side.tenant,
              "mail@north.example.test",
              "North Org",
              encryptResendApiKey(northKey),
            ],
          );
          await db.query(
            `UPDATE public.tenant_email_settings
                SET is_connected = true,
                    domain_authenticated = true,
                    default_from_email = $2,
                    default_from_name = $3,
                    resend_api_key_encrypted = $4
              WHERE tenant_id = $1`,
            [
              south.side.tenant,
              "mail@south.example.test",
              `South ${south.marker}`,
              encryptResendApiKey(southKey),
            ],
          );

          const northInboundId = randomUUID();
          const northDispatchId = randomUUID();
          const southInboundId = randomUUID();
          const southDispatchId = randomUUID();
          const southLinkedInboundId = randomUUID();
          const northCrossDispatchId = randomUUID();

          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
             VALUES
               ($1, $2, 'email', $3, 'email_inbound_message', $4, $5, 'dispatched'),
               ($6, $7, 'email', $3, 'email_inbound_message', $8, $9, 'dispatched'),
               ($10, $2, 'email', $3, 'email_inbound_message', $11, $12, 'dispatched')`,
            [
              northDispatchId,
              north.side.tenant,
              EMAIL_INBOUND_PROCESS_EVENT,
              northInboundId,
              `inbound-email-row/${northInboundId}`,
              southDispatchId,
              south.side.tenant,
              southInboundId,
              `inbound-email-row/${southInboundId}`,
              northCrossDispatchId,
              southLinkedInboundId,
              `inbound-email-row/${southLinkedInboundId}`,
            ],
          );

          await db.query(
            `INSERT INTO public.email_inbound_messages
               (id, tenant_id, resend_email_id, received_via_connection, from_email, subject, to_recipients, initial_dispatch_request_id, body_retrieval_status)
             VALUES
               ($1, $2, $3, true, 'giver@example.test', 'North connected', ARRAY['help@north.example.test'], $4, 'pending'),
               ($5, $6, $7, true, 'giver@example.test', 'South connected', ARRAY['help@south.example.test'], $8, 'pending'),
               ($9, $6, $10, true, 'giver@example.test', 'South linked cross dispatch', ARRAY['help@south.example.test'], $11, 'pending')`,
            [
              northInboundId,
              north.side.tenant,
              `re_nconn_${randomUUID().slice(0, 10)}`,
              northDispatchId,
              southInboundId,
              south.side.tenant,
              `re_sconn_${randomUUID().slice(0, 10)}`,
              southDispatchId,
              southLinkedInboundId,
              `re_slink_${randomUUID().slice(0, 10)}`,
              northCrossDispatchId,
            ],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);
          vi.stubGlobal("fetch", requests.fetch);

          try {
            await expect(
              claimInboundRun(client, {
                tenantId: north.side.tenant,
                inboundEmailRowId: southInboundId,
                dispatchRequestId: northDispatchId,
              }),
            ).rejects.toThrow("inbound_email_run_claim_failed");

            const staleCrossClaim = await claimInboundRun(client, {
              tenantId: south.side.tenant,
              inboundEmailRowId: southInboundId,
              dispatchRequestId: northDispatchId,
            });

            expect(staleCrossClaim).toBe(false);

            const matchingCrossDispatch = await claimInboundRun(client, {
              tenantId: north.side.tenant,
              inboundEmailRowId: northInboundId,
              dispatchRequestId: northDispatchId,
            });

            expect(matchingCrossDispatch).toBe(true);

            await expect(
              claimInboundRun(client, {
                tenantId: north.side.tenant,
                inboundEmailRowId: southLinkedInboundId,
                dispatchRequestId: northCrossDispatchId,
              }),
            ).rejects.toThrow("inbound_email_run_claim_failed");

            await expect(
              loadInboundEmailForWorkflow(client, {
                tenantId: north.side.tenant,
                inboundEmailRowId: southInboundId,
              }),
            ).rejects.toThrow("inbound_email_not_found");

            await expect(
              holdInboundForInactiveTenant(client, {
                tenantId: north.side.tenant,
                inboundEmailRowId: northInboundId,
              }),
            ).resolves.toBe(false);

            const usedKeys: string[] = [];

            const provider = {
              apiKey: undefined,
              tenantKey: async (tenantId: string) => {
                const connection = await readSystemTenantSender(tenantId);

                if (!connection?.resend_api_key_encrypted) {
                  throw new Error("inbound_email_connection_unavailable");
                }

                return decryptResendApiKey(connection.resend_api_key_encrypted);
              },
              fetchReceivedEmail: async (apiKey: string) => {
                usedKeys.push(apiKey);

                return {
                  success: true,
                  data: { text: "Retrieved body", html: "<p>Retrieved</p>" },
                };
              },
              fetchAttachments: async () => ({ success: true, data: [] }),
            };

            await expect(
              retrieveInboundBody(client, provider, {
                tenantId: north.side.tenant,
                inboundEmailRowId: southInboundId,
              }),
            ).rejects.toThrow("inbound_email_not_found");
            expect(usedKeys).toEqual([]);

            const retrieved = await retrieveInboundBody(client, provider, {
              tenantId: north.side.tenant,
              inboundEmailRowId: northInboundId,
            });

            expect(retrieved.status).toBe("available");
            expect(usedKeys).toEqual([northKey]);
          } finally {
            vi.unstubAllGlobals();
          }

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );

    it(
      "job 8 (live callers of tenant-anchored functions: mail_read_tenant_sender, claim_due_eve_engineering_monitors, and tenant_member_profiles): each caller scopes strictly to its organization",
      () =>
        inTx(db, async () => {
          const sweep = await openSweep(db);
          const { north, south } = sweep.organizations;

          const tenantWatched = sweep.watched.filter(
            ({ column }) => column !== null,
          );

          const northKey = `re_auth_north_${randomUUID().slice(0, 8)}`;
          const southKey = `re_auth_south_${randomUUID().slice(0, 8)}`;

          await db.query(
            `UPDATE public.tenant_email_settings
                SET is_connected = true,
                    domain_authenticated = true,
                    default_from_email = $2,
                    default_from_name = $3,
                    resend_api_key_encrypted = $4
              WHERE tenant_id = $1`,
            [
              north.side.tenant,
              "auth@north.example.test",
              "North Auth",
              encryptResendApiKey(northKey),
            ],
          );
          await db.query(
            `UPDATE public.tenant_email_settings
                SET is_connected = true,
                    domain_authenticated = true,
                    default_from_email = $2,
                    default_from_name = $3,
                    resend_api_key_encrypted = $4
              WHERE tenant_id = $1`,
            [
              south.side.tenant,
              "auth@south.example.test",
              `South ${south.marker}`,
              encryptResendApiKey(southKey),
            ],
          );

          await db.query(
            `UPDATE public.eve_engineering_monitor_configs
                SET enabled = true,
                    paused = false,
                    lease_token = NULL,
                    lease_expires_at = NULL,
                    next_run_at = now() - interval '5 minutes'
              WHERE tenant_id = ANY($1::uuid[])`,
            [[north.side.tenant, south.side.tenant]],
          );

          const beforeSouth = await fingerprint(sweep, tenantWatched, south);
          const requests = databaseRequests(db, { role: "service_role" });
          const client = serviceClient(requests.fetch);
          vi.stubGlobal("fetch", requests.fetch);

          try {
            const authSender = await readAuthSender(north.side.tenant);
            expect(authSender?.apiKey).toBe(northKey);
            expect(authSender?.fromEmail).toBe("auth@north.example.test");

            const mailDeps = defaultMailDependencies(client);
            const gatewaySender = await mailDeps.readSender(north.side.tenant);
            expect(gatewaySender?.apiKey).toBe(northKey);
            expect(gatewaySender?.fromEmail).toBe("auth@north.example.test");

            const claimed = await claimDueEveEngineeringMonitors({
              supabaseAdmin: client,
              tenantId: north.side.tenant,
              now: new Date().toISOString(),
              limit: 10,
              leaseSeconds: 60,
            });

            expect(claimed.length).toBeGreaterThanOrEqual(1);
            expect(
              claimed.every((config) => config.tenantId === north.side.tenant),
            ).toBe(true);

            const members = await listTenantMembers(client, north.side.tenant, {
              profileIds: [
                idOf(north, "operator profile"),
                idOf(south, "operator profile"),
              ],
            });

            expect(members.map((member) => member.profileId)).toEqual([
              idOf(north, "operator profile"),
            ]);
          } finally {
            vi.unstubAllGlobals();
          }

          const afterSouth = await fingerprint(sweep, tenantWatched, south);
          expect(afterSouth).toEqual(beforeSouth);
          expect(requests.unexpected).toEqual([]);
        }),
      60_000,
    );
  },
);
