import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { postgrestOverPg, staffOverPg } from "./postgrest-over-pg";
import { GET } from "../../../../packages/api/src/admin/workflows/summaries";
import { workflowSummariesAnswerSchema } from "../../../../packages/api/src/admin/workflows/summaries-answers";
import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  legacySagaGift,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const INVITATION = {
  area: "identity",
  workflow: "membership/invitation.requested",
  subject: "membership_invitation",
};

const RECEIPT_RESEND = {
  area: "contributions",
  workflow: "contributions/receipt-resend.requested",
  subject: "staged_gift",
};

const GIFT_RECOVERY = {
  area: "donations",
  workflow: "donations/saga.recovery.requested",
  subject: "donation_saga_outbox",
};

const CONNECTION_CHECK = {
  area: "workflows",
  workflow: "workflows/smoke.requested",
  subject: "workflow_smoke",
};

describe.skipIf(!ADMIN_URL)(
  "Workflow runs says what became of each run, and claims no progress it can't see (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function run(
      side: Side,
      kind: typeof INVITATION,
      status: string,
      subjectId: string = randomUUID(),
      context: Record<string, string | null> = {},
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id,
                idempotency_key, status, context, dispatch_attempts, dispatched_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::text, $8::jsonb, 1,
                     CASE WHEN $7::text = 'dispatched' THEN now() END)
             RETURNING id`,
            [
              side.tenant,
              kind.area,
              kind.workflow,
              kind.subject,
              subjectId,
              `workflow-runs/${randomUUID()}`,
              status,
              JSON.stringify(context),
            ],
          )
        ).rows[0],
      );
    }

    async function gift(side: Side, status: string) {
      const { outbox_id: id } = await legacySagaGift(db, side.tenant);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.donation_saga_outbox SET status = $2 WHERE id = $1",
        [id, status],
      );
      await db.query("SET LOCAL session_replication_role = origin");

      return id;
    }

    async function summariesAs(side: Side, kind: Parameters<typeof staff>[2]) {
      const caller = await staff(db, side, kind);
      const refusals: string[] = [];
      staffOverPg(
        {
          ...caller,
          staffRole: kind === "admin" ? "finance" : kind,
          isTenantAdmin: kind === "admin",
        },
        postgrestOverPg({ db, caller, maxRows: 1000, refusals }),
        "caller-token",
      );

      const response = await GET(
        new NextRequest("https://admin.test/api/admin/workflows/summaries", {
          headers: {
            authorization: "Bearer caller-token",
            "x-asym-role-class": "staff",
          },
        }),
      );

      expect({ status: response.status, refusals }).toEqual({
        status: 200,
        refusals: [],
      });

      const { summaries } = workflowSummariesAnswerSchema.parse(
        await response.json(),
      );

      return summaries;
    }

    async function runsAs(side: Side, kind: Parameters<typeof staff>[2]) {
      return Object.fromEntries(
        (await summariesAs(side, kind)).map((row) => [
          row.dispatchRequestId,
          row.state,
        ]),
      );
    }

    it("says a run whose outcome no record keeps was handed off once dispatched, not before, and leaves a run that waits for its own mail in progress", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const check = await run(A, CONNECTION_CHECK, "dispatched");
        const starting = await run(A, CONNECTION_CHECK, "processing");
        const invitation = await run(A, INVITATION, "dispatched");

        const resend = await run(
          A,
          RECEIPT_RESEND,
          "dispatched",
          randomUUID(),
          { factsId: randomUUID() },
        );

        for (const kind of ["finance", "member_care", "admin"] as const) {
          await expect(runsAs(A, kind)).resolves.toEqual({
            [check]: "handed_off",
            [starting]: "processing",
            [invitation]: "processing",
            [resend]: "processing",
          });
        }
      }));

    it("AL-2555: shows no Retention sweep and no Legal hold job, and they push no other run out of the list", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const failed = await run(A, CONNECTION_CHECK, "dead_letter");
        await role(db, null);
        await db.query(
          `INSERT INTO public.workflow_dispatch_requests
             (tenant_id, product_area, workflow_name, subject_type, subject_id,
              idempotency_key, status, context, created_at)
           SELECT $1, 'imports-migration', 'workflows/chunk.requested', kind, n::text,
                  'workflow-runs/' || kind || '/' || state || '/' || n, state, '{}',
                  now() + make_interval(mins => n)
             FROM unnest(ARRAY['import_sweep', 'import_legal_hold']) AS kind,
                  unnest(ARRAY['pending', 'dispatched', 'dead_letter']) AS state,
                  generate_series(1, 20) AS n`,
          [A.tenant],
        );

        await expect(runsAs(A, "admin")).resolves.toEqual({
          [failed]: "dead_letter",
        });
      }));

    it("FR-146: a receipt resend without a receipt version is running for a day at most, then says that no result was recorded, unless its failure was", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const resend = () =>
          run(A, RECEIPT_RESEND, "dispatched", randomUUID(), {
            donationId: randomUUID(),
            requestedBy: randomUUID(),
            resendOf: null,
          });

        const recent = await resend();
        const silent = await resend();
        const failed = await resend();
        await role(db, null);
        await db.query(
          "UPDATE public.workflow_dispatch_requests SET dispatched_at = now() - interval '25 hours' WHERE id = ANY($1::uuid[])",
          [[silent, failed]],
        );
        await db.query(
          "UPDATE public.workflow_dispatch_requests SET dispatched_at = now() - interval '23 hours' WHERE id = $1",
          [recent],
        );
        await db.query(
          "INSERT INTO private.workflow_mail_outcomes (tenant_id, dispatch_id, outcome) VALUES ($1, $2, 'receipt_failed')",
          [A.tenant, failed],
        );

        await expect(runsAs(A, "finance")).resolves.toEqual({
          [recent]: "processing",
          [silent]: "unconfirmed",
          [failed]: "failed",
        });
        expect(
          (await summariesAs(A, "finance")).find(
            (row) => row.dispatchRequestId === silent,
          ),
        ).toMatchObject({
          lastErrorCode: null,
          notification: {
            level: "visible",
            reason:
              "No result was recorded for this receipt resend. Check the gift’s receipt before sending another copy.",
          },
        });
      }));

    const receiptKey = (side: Side, donation: string, stage: string) =>
      `donation-receipt/${side.tenant}/${donation}/${stage}`;

    async function resendRequest(
      side: Side,
      request: {
        stage: string;
        donation: string;
        resendOf: string | null;
        hoursAgo: number;
        factsId?: string;
      },
    ) {
      const id = await run(side, RECEIPT_RESEND, "dispatched", request.stage, {
        donationId: request.donation,
        requestedBy: randomUUID(),
        resendOf: request.resendOf,
        ...(request.factsId && { factsId: request.factsId }),
      });

      await db.query(
        `UPDATE public.workflow_dispatch_requests
            SET created_at = now() - make_interval(hours => $2),
                dispatched_at = now() - make_interval(hours => $2)
          WHERE id = $1`,
        [id, request.hoursAgo],
      );

      return id;
    }

    async function receiptMail(
      side: Side,
      mail: {
        stage: string;
        key: string;
        status: string;
        resendOf: string | null;
        hoursAgo: number;
        metadata?: Record<string, string>;
        errorCode?: string;
      },
    ) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        `INSERT INTO public.email_send_logs
           (tenant_id, idempotency_key, correlation_id, status, purpose, source_kind, source_id,
            staged_gift_id, recipient_kind, recipient_id, consent, request_digest, resend_of,
            metadata, requested_at, error_code)
         VALUES ($1, $2, gen_random_uuid()::text, $3, 'receipt', 'staged_gift', $4, $4, 'donor',
                 gen_random_uuid(), '{"allowed": true}', repeat('a', 64), $5, $6::jsonb,
                 now() - make_interval(hours => $7), $8)`,
        [
          side.tenant,
          mail.key,
          mail.status,
          mail.stage,
          mail.resendOf,
          JSON.stringify(mail.metadata ?? {}),
          mail.hoursAgo,
          mail.errorCode ?? null,
        ],
      );
      await db.query("SET LOCAL session_replication_role = origin");
    }

    async function recordReceiptFailure(side: Side, id: string) {
      await role(db, null);
      await db.query(
        "INSERT INTO private.workflow_mail_outcomes (tenant_id, dispatch_id, outcome) VALUES ($1, $2, 'receipt_failed')",
        [side.tenant, id],
      );
    }

    it.each([
      "another parent",
      "another first delivery",
      "a versioned copy",
      "another organization",
    ] as const)(
      "FR-146: mail for %s says nothing about a receipt resend without a receipt version, which shows its own delivery",
      (decoy) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const stage = randomUUID();
          const donation = randomUUID();
          const parent = randomUUID();
          const otherParent = randomUUID();
          const first = receiptKey(A, donation, stage);

          const named = await resendRequest(A, {
            stage,
            donation,
            resendOf: parent,
            hoursAgo: 5,
          });

          const unnamed = await resendRequest(A, {
            stage,
            donation,
            resendOf: null,
            hoursAgo: 5,
          });

          const sent = { stage, status: "sent", hoursAgo: 2 };

          const decoys = {
            "another parent": () =>
              receiptMail(A, {
                ...sent,
                key: `${first}/resend/${otherParent}`,
                resendOf: otherParent,
              }),
            "another first delivery": () =>
              receiptMail(A, {
                ...sent,
                key: receiptKey(A, randomUUID(), stage),
                resendOf: null,
              }),
            "a versioned copy": () =>
              receiptMail(A, {
                ...sent,
                key: `receipt-reissue/${randomUUID()}/resend/${parent}`,
                resendOf: parent,
                metadata: { receipt_dispatch_id: randomUUID() },
              }),
            "another organization": () =>
              receiptMail(B, {
                ...sent,
                key: `${first}/resend/${parent}`,
                resendOf: parent,
              }),
          };

          await decoys[decoy]();
          await expect(runsAs(A, "finance")).resolves.toEqual({
            [named]: "processing",
            [unnamed]: "processing",
          });

          const failed = { stage, status: "failed", hoursAgo: 4 };
          await receiptMail(A, {
            ...failed,
            key: `${first}/resend/${parent}`,
            resendOf: parent,
          });
          await receiptMail(A, { ...failed, key: first, resendOf: null });
          await expect(runsAs(A, "finance")).resolves.toEqual({
            [named]: "failed",
            [unnamed]: "failed",
          });
        }),
    );

    it.each([
      {
        status: "pending",
        outcome: null,
        before: "processing",
        after: "unconfirmed",
      },
      {
        status: "submitting",
        outcome: null,
        before: "processing",
        after: "unconfirmed",
      },
      {
        status: "unknown",
        outcome: null,
        before: "processing",
        after: "unconfirmed",
      },
      {
        status: "unknown",
        outcome: "receipt_failed",
        before: "processing",
        after: "unconfirmed",
      },
      {
        status: "pending",
        outcome: "receipt_failed",
        before: "failed",
        after: "failed",
      },
      {
        status: "sent",
        outcome: null,
        before: "completed",
        after: "completed",
      },
      { status: "bounced", outcome: null, before: "failed", after: "failed" },
    ])(
      "FR-146: a receipt resend without a receipt version whose delivery stays $status (recorded outcome: $outcome) is $before for a day and $after from then on",
      ({ status, outcome, before, after }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);

          const resend = async (hoursAgo: number) => {
            const stage = randomUUID();
            const donation = randomUUID();

            const id = await resendRequest(A, {
              stage,
              donation,
              resendOf: null,
              hoursAgo,
            });

            await receiptMail(A, {
              stage,
              key: receiptKey(A, donation, stage),
              status,
              resendOf: null,
              hoursAgo: hoursAgo - 1,
            });

            if (outcome) {
              await recordReceiptFailure(A, id);
            }

            return id;
          };

          const recent = await resend(23);
          const old = await resend(25);

          await expect(runsAs(A, "finance")).resolves.toEqual({
            [recent]: before,
            [old]: after,
          });

          const caller = await staff(db, A, "finance");

          const stored = await asCaller(
            db,
            caller,
            "SELECT state, last_error_code FROM public.admin_workflow_run_summaries() WHERE dispatch_request_id = $1",
            [old],
          );

          expect(
            stored.rows,
            "the running release knows this state and takes any code",
          ).toEqual([
            after === "unconfirmed"
              ? {
                  state: "processing",
                  last_error_code: "receipt_resend_unconfirmed",
                }
              : { state: after, last_error_code: null },
          ]);
        }),
    );

    it.each([
      { status: "pending", before: "processing", after: "unconfirmed" },
      { status: "submitting", before: "processing", after: "unconfirmed" },
      { status: "unknown", before: "processing", after: "unconfirmed" },
      { status: null, before: "processing", after: "unconfirmed" },
      { status: "sent", before: "completed", after: "completed" },
      { status: "bounced", before: "failed", after: "failed" },
    ])(
      "FR-146: a receipt resend with a receipt version whose delivery stays $status is $before for a day and $after from then on",
      ({ status, before, after }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);

          const resend = async (hoursAgo: number) => {
            const stage = randomUUID();
            const factsId = randomUUID();

            const id = await resendRequest(A, {
              stage,
              donation: randomUUID(),
              resendOf: null,
              hoursAgo,
              factsId,
            });

            if (status) {
              await receiptMail(A, {
                stage,
                key: `receipt-reissue/${factsId}`,
                status,
                resendOf: null,
                hoursAgo: hoursAgo - 1,
                metadata: { receipt_target: factsId, receipt_dispatch_id: id },
              });
            }

            return id;
          };

          const recent = await resend(23);
          const old = await resend(25);

          await expect(runsAs(A, "finance")).resolves.toEqual({
            [recent]: before,
            [old]: after,
          });
        }),
    );

    it.each<{
      name: string;
      requests: {
        hoursAgo: number;
        factsId?: string;
        status?: string;
        failed?: boolean;
      }[];
      mail: { status: string; errorCode?: string; hoursAgo: number };
      shown: string[];
    }>([
      {
        name: "a shared mail that bounced reached nobody, so both have failed",
        requests: [{ hoursAgo: 30 }, { hoursAgo: 28 }],
        mail: { status: "bounced", hoursAgo: 27 },
        shown: ["failed", "failed"],
      },
      {
        name: "a shared mail that was stopped because an earlier one had arrived belongs to neither",
        requests: [{ hoursAgo: 30 }, { hoursAgo: 28 }],
        mail: {
          status: "not_sent",
          errorCode: "receipt_already_accepted",
          hoursAgo: 27,
        },
        shown: ["unconfirmed", "unconfirmed"],
      },
      {
        name: "a mail sent after the first request was recorded as failed is the second one's",
        requests: [{ hoursAgo: 30, failed: true }, { hoursAgo: 28 }],
        mail: { status: "sent", hoursAgo: 27 },
        shown: ["failed", "completed"],
      },
      {
        name: "a mail sent for two requests that are both recorded as failed belongs to neither",
        requests: [
          { hoursAgo: 30, failed: true },
          { hoursAgo: 28, failed: true },
        ],
        mail: { status: "sent", hoursAgo: 27 },
        shown: ["failed", "failed"],
      },
      {
        name: "a mail from before the only request is not its own",
        requests: [{ hoursAgo: 28 }],
        mail: { status: "sent", hoursAgo: 29 },
        shown: ["unconfirmed"],
      },
      {
        name: "a request with a receipt version has a mail of its own and hides none",
        requests: [
          { hoursAgo: 30 },
          { hoursAgo: 28, factsId: "7d3f0a54-6a43-4a55-9a5e-3f0c2f6f1b10" },
        ],
        mail: { status: "sent", hoursAgo: 27 },
        shown: ["completed", "unconfirmed"],
      },
      {
        name: "a request that still waits to be handed over made no mail and hides none",
        requests: [{ hoursAgo: 30 }, { hoursAgo: 28, status: "pending" }],
        mail: { status: "sent", hoursAgo: 27 },
        shown: ["completed", "dispatching"],
      },
    ])(
      "FR-146: of receipt resends for one gift, $name",
      ({ requests, mail, shown }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const stage = randomUUID();
          const donation = randomUUID();
          const ids: string[] = [];

          for (const { failed, status, ...request } of requests) {
            const id = await resendRequest(A, {
              stage,
              donation,
              resendOf: null,
              ...request,
            });

            ids.push(id);

            if (failed) {
              await recordReceiptFailure(A, id);
            }

            if (status) {
              await db.query(
                "UPDATE public.workflow_dispatch_requests SET status = $2, dispatched_at = NULL WHERE id = $1",
                [id, status],
              );
            }
          }

          await receiptMail(A, {
            stage,
            key: receiptKey(A, donation, stage),
            resendOf: null,
            ...mail,
          });

          const runs = await runsAs(A, "finance");
          expect(ids.map((id) => runs[id])).toEqual(shown);
        }),
    );

    it("FR-146: two receipt resends without a receipt version that share one delivery claim nothing from it, unless it can only be the first one's", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const pair = async (mailHoursAgo: number, resendOf: string | null) => {
          const stage = randomUUID();
          const donation = randomUUID();
          const key = receiptKey(A, donation, stage);

          const requests = [
            await resendRequest(A, {
              stage,
              donation,
              resendOf,
              hoursAgo: 30,
            }),
            await resendRequest(A, {
              stage,
              donation,
              resendOf,
              hoursAgo: 28,
            }),
          ] as const;

          await receiptMail(A, {
            stage,
            key: resendOf ? `${key}/resend/${resendOf}` : key,
            status: "sent",
            resendOf,
            hoursAgo: mailHoursAgo,
          });

          return requests;
        };

        const [either, orOther] = await pair(27, null);
        const [eitherCopy, orOtherCopy] = await pair(27, randomUUID());
        const [own, later] = await pair(29, null);

        await expect(runsAs(A, "finance")).resolves.toEqual({
          [either]: "unconfirmed",
          [orOther]: "unconfirmed",
          [eitherCopy]: "unconfirmed",
          [orOtherCopy]: "unconfirmed",
          [own]: "completed",
          [later]: "unconfirmed",
        });
      }));

    it("keeps every invitation and resend that is still queued, starting, retrying or stopped in that state", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const expected: Record<string, string> = {};

        for (const kind of [INVITATION, RECEIPT_RESEND]) {
          for (const [status, state] of [
            ["pending", "dispatching"],
            ["processing", "processing"],
            ["failed", "retrying"],
            ["dead_letter", "dead_letter"],
          ] as const) {
            expected[await run(A, kind, status)] = state;
          }
        }

        await expect(runsAs(A, "finance")).resolves.toEqual(expected);
      }));

    it("reads a dispatched gift recovery's own outcome: running, retrying, completed or stopped", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const expected: Record<string, string> = {};

        for (const [status, state] of [
          ["pending", "processing"],
          ["processing", "processing"],
          ["failed", "retrying"],
          ["completed", "completed"],
          ["dead_letter", "dead_letter"],
        ] as const) {
          expected[
            await run(A, GIFT_RECOVERY, "dispatched", await gift(A, status))
          ] = state;
        }

        await expect(runsAs(A, "finance")).resolves.toEqual(expected);
      }));

    it("shows an organization only its own runs, and reads no outcome from another organization's record", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const theirGift = await gift(B, "completed");
        const mine = await run(A, CONNECTION_CHECK, "dispatched");
        const crossed = await run(A, GIFT_RECOVERY, "dispatched", theirGift);
        const theirs = await run(B, GIFT_RECOVERY, "dispatched", theirGift);
        const theirInvitation = await run(B, INVITATION, "dead_letter");

        await expect(runsAs(A, "finance")).resolves.toEqual({
          [mine]: "handed_off",
          [crossed]: "processing",
        });
        await expect(runsAs(B, "finance")).resolves.toEqual({
          [theirs]: "completed",
          [theirInvitation]: "dead_letter",
        });
      }));
  },
);
