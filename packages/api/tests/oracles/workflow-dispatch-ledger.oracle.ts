import { isDeepStrictEqual } from "node:util";

import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { ZodError, z } from "zod";

import {
  histories,
  payloads,
  request,
  scan,
  scans,
  sendChoice,
} from "./workflow-ledger-histories";
import type {
  Command,
  History,
  Payload,
  Request,
  RetryArrival,
  RetryFault,
  Scan,
  Send,
  TenantIndex,
  Under,
} from "./workflow-ledger-histories";
import {
  UnsupportedLedgerQueryError,
  WorkflowLedgerTable,
} from "./workflow-ledger-table";
import type {
  DeferredInbox,
  FixtureContext,
  FixtureInput,
  FixtureRow as Row,
  InboxFault,
  InboxMessage,
} from "./workflow-ledger-table";
import { runSchema } from "./workflow-ledger-trace";
import type { Call, Run, Step } from "./workflow-ledger-trace";
import { defined, entryAt } from "../fixtures/defined";
import { envelopeInvalidMessage } from "../../src/workflows/envelope-guard";
import { workflowEventEnvelopeSchema } from "../../src/workflows/events";
import { inngest } from "../../src/workflows/inngest/client";
import {
  createOrReuseDispatchRequest,
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
} from "../../src/workflows/ledger";
import {
  DispatchRecoveryRunError,
  runDispatchRecoveryScan,
} from "../../src/workflows/recovery";
import type { DispatchRecoveryScanSummary } from "../../src/workflows/recovery";

import type {
  WorkflowDispatchInput,
  WorkflowDispatchResult,
} from "../../src/workflows/dispatch";

const tenants = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
] as const;

type Trace = readonly Observation[];

type ReportPlan = (
  | Request
  | (Scan & { repeatBlock?: true; lowerRetryId?: boolean })
)[];

const marker = "synthetic-prohibited-content";

const forbidden = (payload: Payload) =>
  payload !== "empty" && payload !== "routing";

const mainHistory = (base: History): History => {
  const variant = base.find((cmd) => cmd.kind === "request")?.variant ?? 0;

  return [
    request(0, 0, "refuse", "routing", variant),
    request(1, 0, "accept", "empty"),
    scan(),
    request(0, 0, "accept", "routing", 2),
    request(0, 1, "throw", "empty"),
    request(1, 1, "accept", "clientSecret"),
    scan(1),
    request(1, 1, "accept", "empty"),
    request(1, 2, "refuse", "routing", variant),
    scan(1),
  ];
};

const RIVAL_RECEIPT = "rival-acceptance";

const RIVAL_BEFORE_OUTCOME =
  "a rival delivers before the refused outcome is recorded";

const RIVAL_BEFORE_PARK = "a rival delivers after selection for dead letter";
const EXECUTOR_REFUSAL = "executor refused";
const MOVED_DURING_SEND = "row moved by another writer during a send";
const SECOND_WRITER = "another writer moves the row during a send";

const MOVED_BEFORE_RECORD =
  "row moved by another writer between a send and the record of its outcome";

const PARKED_BEFORE_REFUSAL =
  "refused send finds its request parked by another writer";

const PARKED_BEFORE_ACCEPTANCE =
  "accepted send finds its request parked by another writer";

const SECOND_WRITER_BEFORE_RECORD =
  "another writer moves the row before every write that records an outcome";

const refusedUnder = (writes: number, last?: Under): Under[] => [
  ...Array.from({ length: writes }, (): Under => "refuse"),
  ...(last ? [last] : []),
];

const declared = [
  "repeated key",
  "same key across tenants",
  "thrown send",
  "rejected payload",
  "accepted recovery",
  "dead letter",
];

const dispatchHistories = {
  arbitrary: histories,
  runs: 20,
  fixedSeeds: [20_261_204],
  states: [
    ...declared,
    RIVAL_BEFORE_OUTCOME,
    "prohibited duplicate after delivery",
    "storage failure",
    MOVED_DURING_SEND,
    MOVED_BEFORE_RECORD,
    PARKED_BEFORE_REFUSAL,
    PARKED_BEFORE_ACCEPTANCE,
  ],
  fixed: [
    {
      name: "accepted send on a dead-lettered key",
      history: [
        request(0, 0, "refuse"),
        scan(1),
        request(0, 0, "accept", "empty"),
      ],
    },
    {
      name: "refused send on a dead-lettered key",
      history: [
        request(0, 0, "refuse"),
        scan(1),
        request(0, 0, "refuse", "empty"),
      ],
    },
    {
      name: "refused send whose row is refused again before every write that records it",
      history: [
        {
          ...request(0, 0, "refuse"),
          rival: { refusals: 1, parks: false, under: refusedUnder(5) },
        },
      ],
    },
    {
      name: "accepted send whose row is refused again before every write that records it",
      history: [
        {
          ...request(0, 0, "accept"),
          rival: { refusals: 1, parks: false, under: refusedUnder(6) },
        },
      ],
    },
  ],
  constructed: [
    {
      name: "handoffs across two tenants",
      enters: declared,
      build: mainHistory,
    },
    {
      name: "prohibited duplicate of a delivered key",
      enters: ["prohibited duplicate after delivery"],
      build: (base: History): History => [
        request(),
        request(0, 0, "refuse", "emailBody"),
        scan(),
        request(0, 0, "accept", "empty"),
        ...base.slice(0, 2),
      ],
    },
    {
      name: RIVAL_BEFORE_OUTCOME,
      enters: [RIVAL_BEFORE_OUTCOME],
      build: (base: History): History => [
        { ...request(0, 0, "refuse"), rivalDelivers: true },
        ...base.slice(0, 2),
      ],
    },
    {
      name: SECOND_WRITER,
      enters: [MOVED_DURING_SEND],
      build: (base: History): History => [
        { ...request(0, 0, "accept"), rival: { refusals: 2, parks: false } },
        { ...request(0, 1, "refuse"), rival: { refusals: 1, parks: false } },
        {
          ...request(1, 0, "accept", "empty"),
          rival: { refusals: 4, parks: true },
        },
        { ...request(1, 1, "throw"), rival: { refusals: 3, parks: false } },
        ...base.slice(0, 2),
      ],
    },
    {
      name: SECOND_WRITER_BEFORE_RECORD,
      enters: [
        MOVED_BEFORE_RECORD,
        PARKED_BEFORE_REFUSAL,
        PARKED_BEFORE_ACCEPTANCE,
      ],
      build: (base: History): History => [
        {
          ...request(0, 0, "accept"),
          rival: { refusals: 1, parks: false, under: refusedUnder(6) },
        },
        {
          ...request(0, 1, "refuse"),
          rival: { refusals: 1, parks: false, under: refusedUnder(5) },
        },
        {
          ...request(1, 0, "accept", "empty"),
          rival: { refusals: 2, parks: false, under: ["park"] },
        },
        {
          ...request(1, 1, "refuse"),
          rival: { refusals: 1, parks: false, under: ["park"] },
        },
        {
          ...request(1, 2, "accept"),
          rival: { refusals: 1, parks: false, under: refusedUnder(5, "park") },
        },
        {
          ...request(0, 2, "refuse"),
          rival: { refusals: 1, parks: false, under: refusedUnder(4, "park") },
        },
        scan(),
        ...base.slice(0, 2),
      ],
    },
    {
      name: "unavailable storage",
      enters: ["storage failure"],
      build: (base: History): History => [
        { ...request(), fault: "insert" },
        request(0, 1, "refuse"),
        { ...request(0, 1), fault: "read" },
        { ...request(1, 0), fault: "update" },
        { ...request(1, 1, "refuse"), fault: "update" },
        scan(1),
        ...base.slice(0, 2),
      ],
    },
  ],
};

const epoch = 1_800_000_000_000;

function resolveDispatch(history: History) {
  return history;
}

function keyOf(tenant: string, key: string) {
  return `${tenant}/${key}`;
}

function requestContext(command: Request): FixtureContext {
  const payload = command.payload;

  switch (payload) {
    case "empty": {
      return {};
    }

    case "routing": {
      return {
        partition: command.variant,
        active: true,
        origin: "manual",
        page: null,
        retryKind: "route",
        requestedBy: `staff-${command.variant}`,
        resumedByRouteId: `route-${command.variant}`,
      };
    }

    case "signedAttachment": {
      return {
        attachmentUrl: `https://example.invalid/file?X-Amz-Signature=${marker}`,
      };
    }

    case "signedUrl":
    case "presignedLink":
    case "signedDownloadUrl": {
      return {
        [payload]: `https://example.invalid/file?X-Amz-Signature=${marker}`,
      };
    }

    case "paymentInternals": {
      return { payment: { processorReference: marker } };
    }

    case "fullRecordArray": {
      return { record: [marker] };
    }

    case "nestedRecord": {
      return { record: { id: marker, amount: 37 } };
    }

    case "crmList": {
      return { contacts: [{ id: marker }] };
    }

    case "longValue": {
      return { content: marker.repeat(12) };
    }

    case "manyKeys": {
      return Object.fromEntries(
        Array.from({ length: 17 }, (_, i) => [`field${i}`, marker]),
      );
    }

    case "longKey": {
      return { ["x".repeat(65)]: marker };
    }

    case "emptyKey": {
      return { "": marker };
    }

    case "emailBody":
    case "renderedHtml":
    case "clientSecret":
    case "bankAccount":
    case "attachmentBytes":
    case "document":
    case "rawPayload":
    case "accessToken":
    case "password":
    case "credential":
    case "signature":
    case "raw":
    case "iban":
    case "routingNumber":
    case "accountNumber":
    case "card":
    case "ssn": {
      return { [payload]: marker };
    }

    default: {
      throw new TypeError(`unmodelled payload ${String(payload)}`);
    }
  }
}

const RESUMED_BY_ROUTE = "99999999-9999-4999-8999-999999999999";
const SETTLED_REVIEW = "88888888-8888-4888-8888-888888888888";

function requestKey(command: Request) {
  return command.resumeMessageId === undefined
    ? `key-${command.key}`
    : `inbound-email-route-resume/${command.resumeMessageId}/route-${RESUMED_BY_ROUTE}/review-${SETTLED_REVIEW}`;
}

function requestInput(command: Request): FixtureInput {
  const tenantId = entryAt(tenants, command.tenant);
  const idempotencyKey = requestKey(command);

  if (command.receiptBinding) {
    return {
      tenantId,
      idempotencyKey,
      productArea: "contributions",
      workflowName: "contributions/receipt-resend.requested",
      subject: { type: "staged_gift", id: command.receiptBinding.giftId },
      context: command.receiptBinding.decision,
    };
  }

  if (command.resumeMessageId !== undefined) {
    return {
      tenantId,
      idempotencyKey,
      productArea: "email",
      workflowName: "email/inbound-email.process.requested",
      subject: { type: "email_inbound_message", id: command.resumeMessageId },
      context: { resumedByRouteId: RESUMED_BY_ROUTE },
    };
  }

  return {
    tenantId,
    idempotencyKey,
    productArea: command.area ?? "email",
    workflowName: `${command.area ?? "email"}/process-${command.key}`,
    subject: { type: "outbox", id: `subject-${command.key}` },
    context: requestContext(command),
  };
}

const rowKey = (row: Row) => keyOf(row.tenant_id, row.idempotency_key);

const commandKey = (cmd: Request) =>
  keyOf(entryAt(tenants, cmd.tenant), requestKey(cmd));

const fixtureId = (prefix: string, n: number) =>
  prefix + String(n).padStart(12, "0");

function inboxAt(plan: History) {
  let received = 0;
  let deferred = 0;
  let retries = 0;

  return plan.map((cmd) => ({
    messages: Array.from(
      { length: cmd.kind === "scan" ? (cmd.messages ?? 0) : 0 },
      (): InboxMessage => {
        const n = ++received;

        return {
          id: fixtureId("eeeeeeee-eeee-4eee-8eee-", n),
          tenant_id: entryAt(tenants, (n - 1) % 2),
          resend_email_id: `email-${n}`,
          initial_dispatch_request_id: null,
        };
      },
    ),
    retries: (cmd.kind === "scan" ? (cmd.retries ?? []) : []).map((arrival) => {
      const n = ++retries;

      return {
        arrival,
        email: {
          id: fixtureId("99999999-9999-4999-8999-", n),
          tenant_id: entryAt(tenants, (n - 1) % 2),
          attachment_retrieval_attempts: n % 3,
        },
      };
    }),
    deferred: Array.from(
      { length: cmd.kind === "scan" ? (cmd.deferred ?? 0) : 0 },
      (): DeferredInbox => {
        const n = ++deferred;

        return {
          id: fixtureId("ffffffff-ffff-4fff-8fff-", n),
          tenant_id: entryAt(tenants, (n - 1) % 2),
          connection_verified_at: new Date(epoch).toISOString(),
          resend_api_key_encrypted: "unreadable-stored-key",
        };
      },
    ),
  }));
}

const EXHAUSTED_RETRY_ATTEMPTS = 10;

const retryClaim = (email: { id: string; tenant_id: string }) =>
  claimOf(email.tenant_id, "inbound_email_attachments_retry", email.id);

const READ_INBOX = "read the inbox";
const READ_DEFERRED = "read the deferred inbox list";
const READ_DUE = "read the due request queue";
const READ_ATTACHMENT_RETRIES = "read the retrying attachment list";
const PARK_BATCH = "park the exhausted requests";
const sendOf = (id: unknown) => `send ${String(id)}`;
const releaseOf = (id: unknown) => `release the claim of ${String(id)}`;
const outcomeOf = (id: unknown) => `record the outcome of ${String(id)}`;

const endAttachmentRetryOf = (id: unknown) =>
  `end the attachment retry of ${String(id)}`;

function reportedSteps(failures: DispatchRecoveryRunError["failures"]) {
  return failures.map((failure) => {
    switch (failure.operation) {
      case "dispatch-request": {
        return sendOf(failure.requestId);
      }

      case "dispatch-message": {
        return sendOf(failure.messageId);
      }

      case "release-claim": {
        return releaseOf(failure.requestId);
      }

      case "record-inbound-outcome": {
        return outcomeOf(failure.settingsId);
      }

      case "scan-inbox": {
        return READ_INBOX;
      }

      case "resume-inbound": {
        return READ_DEFERRED;
      }

      case "scan-ledger": {
        return READ_DUE;
      }

      case "scan-attachment-retries": {
        return READ_ATTACHMENT_RETRIES;
      }

      case "end-attachment-retry": {
        return endAttachmentRetryOf(failure.requestId);
      }

      case "dead-letter": {
        return PARK_BATCH;
      }

      default: {
        return `an unrecognized entry ${JSON.stringify(failure)}`;
      }
    }
  });
}

function explainsHandoffs(
  calls: Call[],
  reported: string[],
  failure: Step["failureOperation"],
) {
  const owed = new Set(
    calls.flatMap((call) =>
      call.send === "throw"
        ? [sendOf(call.input.envelope.dispatchRequestId)]
        : [],
    ),
  );

  if (failure === "read") {
    owed.add(READ_DUE);
  }

  if (failure === "deadLetter") {
    owed.add(PARK_BATCH);
  }

  const named = new Set(reported);

  return (
    owed.size > 0 &&
    named.size === owed.size &&
    [...owed].every((step) => named.has(step))
  );
}

async function runDispatch(
  plan: ReportPlan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const table = new WorkflowLedgerTable();
  const client = table.client();

  using sdkSend = vi
    .spyOn(inngest, "send")
    .mockRejectedValue(new Error("unexpected workflow transport"));

  const steps: Step[] = [];
  let clock = epoch;
  const receipts = { issued: 0 };

  function expectedEnvelopeDiagnostic(candidate: unknown): string | null {
    const parsed = workflowEventEnvelopeSchema.safeParse(candidate);

    return parsed.success ? null : envelopeInvalidMessage(parsed.error);
  }

  function isValidationRejection(
    error: unknown,
    expectedDiagnostic: string | null = null,
  ) {
    if (error instanceof ZodError) {
      return error.issues.some((issue) => issue.path[0] === "context");
    }

    const diagnostic = z
      .string()
      .min(1)
      .safeParse(error instanceof Error ? error.message : error);

    return (
      diagnostic.success &&
      (/^workflow_envelope_invalid\b/.test(diagnostic.data) ||
        (expectedDiagnostic !== null && diagnostic.data === expectedDiagnostic))
    );
  }

  vi.useFakeTimers({ toFake: ["Date"] });
  const inbox = inboxAt(plan);

  const handoffsOnly = plan.every(
    (cmd) =>
      cmd.kind === "request" ||
      ((cmd.releaseRefused ?? []).length === 0 &&
        (cmd.claimsTakenOver ?? []).length === 0 &&
        (cmd.messages ?? 0) === 0 &&
        (cmd.deferred ?? 0) === 0 &&
        (cmd.retries ?? []).length === 0 &&
        cmd.retryFault === undefined &&
        cmd.inboxFault === undefined),
  );

  try {
    for (const [index, command] of plan.entries()) {
      let scanTime = clock;

      if (command.kind === "scan" && command.when === "due") {
        scanTime =
          Math.max(
            clock,
            ...table.rows.map((row) => Date.parse(row.next_attempt_at)),
          ) + command.delay;
      }

      vi.setSystemTime(clock);
      table.held =
        command.kind === "scan" && command.held >= 0
          ? `${tenants[command.held]}/outbox/subject-0`
          : null;
      table.failedReleaseTenants.clear();

      for (const tenant of command.kind === "scan"
        ? (command.releaseRefused ?? [])
        : []) {
        table.failedReleaseTenants.add(tenants[tenant]);
      }

      table.claimsTakenOver.clear();

      for (const tenant of command.kind === "scan"
        ? (command.claimsTakenOver ?? [])
        : []) {
        table.claimsTakenOver.add(tenants[tenant]);
      }

      table.inbox.push(...entryAt(inbox, index).messages);

      const waitingForDispatch = table.inbox.some(
        (message) => message.initial_dispatch_request_id === null,
      );

      table.now = new Date(
        command.kind === "scan" && waitingForDispatch ? scanTime + 1 : clock,
      ).toISOString();
      table.deferredInboxes.splice(
        0,
        Infinity,
        ...entryAt(inbox, index).deferred,
      );
      table.inboxFault =
        command.kind === "scan" ? (command.inboxFault ?? null) : null;

      const retryFault =
        command.kind === "scan" ? command.retryFault : undefined;

      table.retryScanFault = null;

      if (retryFault === "list") {
        table.retryScanFault = "emails";
      } else if (retryFault === "lookup") {
        table.retryScanFault = "dispatches";
      }

      table.retryClaimFails = retryFault === "claim";
      table.retryEndFails = retryFault === "end";

      if (command.kind !== "scan" || !command.repeatBlock) {
        table.staffClaims.clear();
      }

      const deliveredElsewhere: Row[] = [];

      for (const { arrival, email } of entryAt(inbox, index).retries) {
        const row = table.receiveRetry(
          { ...email },
          EXHAUSTED_RETRY_ATTEMPTS,
          arrival === "stranded",
          new Date(clock).toISOString(),
        );

        if (command.kind === "scan" && command.lowerRetryId) {
          row.id = fixtureId("dddddddd-dddd-4ddd-8ddd-", 0);
        }

        if (arrival === "held") {
          table.staffClaims.add(retryClaim(email));
        }

        if (arrival === "delivered" && retryFault !== "claim") {
          deliveredElsewhere.push(row);
        }
      }

      table.beforeDeadLetter = () => {
        for (const row of deliveredElsewhere) {
          table.deliverElsewhere(row, RIVAL_RECEIPT);
        }
      };

      table.fault = retryFault === "reschedule" ? "update" : command.fault;
      table.omitDeadLetterCount =
        command.kind === "scan" && Boolean(command.omitDeadLetterCount);
      table.failureOperation = null;
      table.beforeWrite = null;
      const calls: Call[] = [];
      let rivalDelivery: string | null = null;

      const deliver = (row: Row) => {
        if (table.deliverElsewhere(row, RIVAL_RECEIPT)) {
          rivalDelivery = row.id;
        }
      };

      const rivalTenant =
        command.kind === "scan" ? command.rivalDeliveryTenant : undefined;

      if (rivalTenant !== undefined) {
        const target = table.rows.find(
          (row) =>
            row.tenant_id === tenants[rivalTenant] &&
            row.idempotency_key === "key-0",
        );

        if (target) {
          table.beforeWrite = () => deliver(target);
        }
      }

      let movedElsewhere = false;
      const movedBeforeWrites: Under[] = [];
      const injected = new Error("scripted transport exception");

      const dispatcher = async (
        input: WorkflowDispatchInput,
      ): Promise<WorkflowDispatchResult> => {
        const row = table.rows.find(
          (item) => item.id === input.envelope.dispatchRequestId,
        );

        const ids =
          command.send === "accept"
            ? [`event-${++receipts.issued}`, `ack-${receipts.issued}`]
            : [];

        calls.push({
          input: structuredClone(input),
          afterFailedRead: table.failureOperation === "read",
          row: structuredClone(row ?? null),
          send: command.send,
          ids,
          claimed:
            row !== undefined &&
            table.claims.has(
              [row.tenant_id, row.subject_type, row.subject_id].join("/"),
            ),
        });

        if (command.kind === "request" && command.rivalDelivers && row) {
          deliver(row);
        }

        if (command.kind === "request" && command.rival && row) {
          movedElsewhere = table.refusedElsewhere(
            row.id,
            command.rival.refusals,
            command.rival.parks,
          );
          const under = [...(command.rival.under ?? [])];
          table.beforeWrite = () => {
            const move = under.shift();

            if (
              move &&
              table.refusedElsewhere(
                row.id,
                move === "park" ? 0 : 1,
                move === "park",
              )
            ) {
              movedBeforeWrites.push(move);
            }
          };
        }

        if (command.send === "throw") {
          throw injected;
        }

        return {
          dispatched: command.send === "accept",
          eventIds: [...ids],
          error: command.send === "refuse" ? EXECUTOR_REFUSAL : null,
        };
      };

      let answer: Step["answer"] = null;
      let returnedContext: unknown;
      let thrown: string | null = null;
      let validationRejected = false;
      let expectedDiagnostic: string | null = null;
      let scanAnswer: DispatchRecoveryScanSummary | null = null;
      let reported: string[] | null = null;

      try {
        if (command.kind === "request") {
          const input = requestInput(command);

          if (command.storedOnly === "disabled") {
            await createOrReuseDispatchRequest(
              client,
              // @ts-expect-error The driver sends nested JSON to test the scalar-context boundary.
              input,
            );
          } else if (command.storedOnly === "future") {
            table.seedStored(input, new Date(clock + 90_000).toISOString());
          } else {
            let result;

            if (command.preexisting) {
              const seeded = mapWorkflowDispatchRequestRow(
                // @ts-expect-error Stored rows can carry invalid JSON that the dispatch guard must reject.
                table.seedStored(input),
              );

              const storedEnvelope = {
                tenantId: seeded.tenantId,
                workflowName: seeded.workflowName,
                schemaVersion: 1,
                subject: seeded.subject,
                dispatchRequestId: seeded.id,
              };

              expectedDiagnostic = expectedEnvelopeDiagnostic(
                Object.keys(seeded.context).length > 0
                  ? { ...storedEnvelope, context: seeded.context }
                  : storedEnvelope,
              );
              result = await dispatchLedgerRequest(
                { client, dispatcher },
                seeded,
              );
            } else {
              expectedDiagnostic = expectedEnvelopeDiagnostic({
                tenantId: input.tenantId,
                workflowName: input.workflowName,
                schemaVersion: 1,
                subject: input.subject,
                context: input.context,
              });
              result = await requestWorkflowDispatch(
                { client, dispatcher },
                // @ts-expect-error The driver sends nested JSON to test the scalar-context boundary.
                input,
              );
            }

            returnedContext = result.request?.context;
            validationRejected = isValidationRejection(
              result.error,
              expectedDiagnostic,
            );
            answer = {
              id: result.request?.id,
              tenant: result.request?.tenantId,
              key: result.request?.idempotencyKey,
              ids: result.request?.eventIds,
              status: result.request?.status,
              outcome: result.outcome,
              error: result.error,
              diagnostics: {
                code: result.request?.lastErrorCode,
                message: result.request?.lastErrorMessage,
              },
            };
          }
        } else {
          scanAnswer = await runDispatchRecoveryScan(
            { client, dispatcher },
            {
              now: new Date(scanTime),
              maxAttempts: command.budget,
              ...(command.limit && { limit: command.limit }),
            },
          );
        }
      } catch (error) {
        thrown = String(error);
        validationRejected = isValidationRejection(error, expectedDiagnostic);

        const aggregate =
          command.kind === "scan" && error instanceof DispatchRecoveryRunError;

        if (aggregate) {
          reported = reportedSteps(error.failures);
          scanAnswer = error.summary;

          if (
            handoffsOnly &&
            !explainsHandoffs(calls, reported, table.failureOperation)
          ) {
            throw new Error(
              `unexplained recovery failure: ${JSON.stringify(error.failures)}`,
              { cause: error },
            );
          }
        }

        const invalid =
          command.kind === "request" && forbidden(command.payload);

        const foreign =
          command.kind === "request" &&
          table.readTenants.some(
            (tenant) => tenant !== tenants[command.tenant],
          );

        if (
          error instanceof UnsupportedLedgerQueryError ||
          (error instanceof TypeError && table.failureOperation === null)
        ) {
          throw error;
        }

        if (
          error !== injected &&
          !aggregate &&
          table.failureOperation === null &&
          !foreign &&
          !invalid
        ) {
          throw error;
        }
      }

      if (sdkSend.mock.calls.length) {
        throw new Error("a send bypassed the history's dispatcher");
      }

      table.assertComplete();
      clock = scanTime;
      steps.push({
        at: scanTime,
        remainingClaims: [...table.claims.keys()],
        readTenants: table.readTenants.splice(0),
        storageFailed: Boolean(table.failureOperation),
        failureOperation: table.failureOperation,
        thrown,
        validationRejected,
        scanAnswer,
        reported,
        rivalDelivery,
        awaitedRetries: table.retrying.map((email) => email.id),
        movedElsewhere,
        movedBeforeWrites,
        returnedContext,
        rows: structuredClone(table.rows),
        writes: table.writes.splice(0),
        calls,
        answer,
      });
    }

    observe("history", { steps });
  } catch (error) {
    observe("history", { steps, crash: String(error) });
  } finally {
    vi.useRealTimers();
  }
}

function readRun(trace: Trace): Run {
  const [only] = trace;

  if (trace.length !== 1 || only?.checkpoint !== "history") {
    return { steps: [], crash: "missing history" };
  }

  const run = runSchema.safeParse(only.value);

  return run.success ? run.data : { steps: [], crash: run.error.message };
}

function completed(trace: Trace, plan: History, law: string) {
  const { steps, crash } = readRun(trace);

  return crash
    ? violation("history", crash, law)
    : differs("history", law, steps.length, plan.length);
}

function rivalMoves(cmd: Command, step: Step) {
  const during =
    cmd.kind === "request" && step.movedElsewhere ? cmd.rival : undefined;

  return {
    refusals:
      (during?.refusals ?? 0) +
      step.movedBeforeWrites.filter((move) => move === "refuse").length,
    parked: Boolean(during?.parks) || step.movedBeforeWrites.includes("park"),
    moved: Boolean(during) || step.movedBeforeWrites.length > 0,
  };
}

function dispatchStates(plan: History, trace: Trace) {
  const states = new Set<string>();
  const requested = new Set<string>();
  const { steps } = readRun(trace);

  for (const [i, step] of steps.entries()) {
    const cmd = entryAt(plan, i);

    if (step.storageFailed) {
      states.add("storage failure");
    }

    if (step.rivalDelivery) {
      states.add(RIVAL_BEFORE_OUTCOME);
    }

    if (step.movedElsewhere) {
      states.add(MOVED_DURING_SEND);
    }

    if (step.movedBeforeWrites.length) {
      states.add(MOVED_BEFORE_RECORD);
    }

    if (rivalMoves(cmd, step).parked && step.calls[0]?.send === "refuse") {
      states.add(PARKED_BEFORE_REFUSAL);
    }

    if (rivalMoves(cmd, step).parked && step.calls[0]?.send === "accept") {
      states.add(PARKED_BEFORE_ACCEPTANCE);
    }

    if (cmd.kind === "request") {
      const key = commandKey(cmd);

      if (
        forbidden(cmd.payload) &&
        !step.calls.length &&
        steps[i - 1]?.rows.some(
          (row) => rowKey(row) === key && row.status === "dispatched",
        )
      ) {
        states.add("prohibited duplicate after delivery");
      }

      if (requested.has(key) && step.rows.some((row) => rowKey(row) === key)) {
        states.add("repeated key");
      }

      requested.add(key);

      if (
        forbidden(cmd.payload) &&
        step.calls.length === 0 &&
        step.validationRejected
      ) {
        states.add("rejected payload");
      }
    }

    if (
      step.rows.some((a) =>
        step.rows.some(
          (b) =>
            a.tenant_id !== b.tenant_id &&
            a.idempotency_key === b.idempotency_key,
        ),
      )
    ) {
      states.add("same key across tenants");
    }

    if (step.calls.some((call) => call.send === "throw")) {
      states.add("thrown send");
    }

    if (
      cmd.kind === "scan" &&
      step.calls.some(
        (call) =>
          call.send === "accept" &&
          step.rows.some(
            (row) => row.id === call.row?.id && row.status === "dispatched",
          ),
      )
    ) {
      states.add("accepted recovery");
    }

    if (step.rows.some((row) => row.status === "dead_letter")) {
      states.add("dead letter");
    }
  }

  return states;
}

function requestedKeys(plan: History) {
  const required = new Set<string>();
  const possible = new Set<string>();

  return plan.map((cmd) => {
    if (cmd.kind === "request") {
      const key = commandKey(cmd);
      possible.add(key);

      if (!forbidden(cmd.payload) && cmd.fault !== "insert") {
        required.add(key);
      }
    }

    return { required: [...required], possible: [...possible] };
  });
}

function signaled(step: Step) {
  const scanError =
    step.scanAnswer instanceof Object && "error" in step.scanAnswer
      ? step.scanAnswer.error
      : null;

  return (
    Boolean(
      step.thrown ||
      (step.answer?.error && step.answer.error !== EXECUTOR_REFUSAL),
    ) || Boolean(scanError)
  );
}

function checkIntent(
  plan: History,
  trace: Trace,
  expected: ReturnType<typeof requestedKeys>,
) {
  const law = "durable intent";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  const ids = new Map<string, string>();

  for (const [i, step] of readRun(trace).steps.entries()) {
    const cmd = entryAt(plan, i);

    if (
      cmd.kind === "request" &&
      step.readTenants.some((tenant) => tenant !== tenants[cmd.tenant])
    ) {
      return violation("history", "lookup included another tenant's row", law);
    }

    const keys = step.rows.map(rowKey);
    const { required, possible } = entryAt(expected, i);

    if (
      required.some((key) => !keys.includes(key)) ||
      keys.some((key) => !possible.includes(key)) ||
      new Set(keys).size !== keys.length
    ) {
      return violation(
        "history",
        "missing, duplicate or unrequested intent",
        law,
      );
    }

    for (const row of step.rows) {
      const key = rowKey(row);

      if (ids.has(key) && ids.get(key) !== row.id) {
        return violation(
          "history",
          "a repeated key replaced its durable request",
          law,
        );
      }

      ids.set(key, row.id);
    }

    if (
      step.calls.some(
        (call) =>
          !call.row ||
          !possible.includes(rowKey(call.row)) ||
          (cmd.kind === "request" && rowKey(call.row) !== commandKey(cmd)),
      )
    ) {
      return violation("history", "send preceded its own durable intent", law);
    }

    if (cmd.kind !== "request") {
      continue;
    }

    const existing = readRun(trace).steps[i - 1]?.rows.some(
      (row) => rowKey(row) === commandKey(cmd),
    );

    if (
      ((step.failureOperation === "insert" && !existing) ||
        (step.failureOperation === "read" &&
          (!step.calls.length ||
            step.calls.some((call) => call.afterFailedRead)))) &&
      (step.calls.length ||
        !signaled(step) ||
        step.answer?.outcome === "dispatched")
    ) {
      return violation(
        "history",
        "unrecorded or unreadable request was sent or silently accepted",
        law,
      );
    }

    if (
      (step.answer?.id !== undefined &&
        ids.get(commandKey(cmd)) !== step.answer.id) ||
      (step.answer?.tenant !== undefined &&
        step.answer.tenant !== tenants[cmd.tenant]) ||
      (step.answer?.key !== undefined && step.answer.key !== `key-${cmd.key}`)
    ) {
      return violation("history", "caller received another key's request", law);
    }
  }

  return pass;
}

function firstRequests(plan: History) {
  return plan.map((cmd) => (cmd.kind === "request" ? requestInput(cmd) : null));
}

function checkEnvelopes(
  plan: History,
  trace: Trace,
  origins: ReturnType<typeof firstRequests>,
) {
  const law = "row envelope";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  const recorded = new Map<
    string,
    { input: FixtureInput; route: FixtureContext }
  >();

  for (const [i, step] of readRun(trace).steps.entries()) {
    const cmd = entryAt(plan, i);
    const origin = origins[i];

    if (
      cmd.kind === "request" &&
      origin &&
      !recorded.has(commandKey(cmd)) &&
      step.rows.some((row) => rowKey(row) === commandKey(cmd))
    ) {
      const input =
        forbidden(cmd.payload) && !cmd.preexisting
          ? { ...origin, context: {} }
          : origin;

      recorded.set(commandKey(cmd), {
        input,
        route: cmd.receiptBinding ? {} : input.context,
      });
    }

    if (
      cmd.kind === "request" &&
      cmd.receiptBinding &&
      step.calls.length !== 1
    ) {
      return violation(
        "history",
        "stored receipt handoff missing or repeated",
        law,
      );
    }

    for (const { input, row } of step.calls) {
      const planEntry = row && recorded.get(rowKey(row));

      if (!row || !planEntry) {
        return violation("history", "envelope has no originating request", law);
      }

      const source = planEntry.input;

      const expected = {
        tenantId: source.tenantId,
        workflowName: source.workflowName,
        subject: source.subject,
        schemaVersion: 1,
        dispatchRequestId: row.id,
        context: source.context ?? {},
      };

      const stored = {
        tenantId: row.tenant_id,
        workflowName: row.workflow_name,
        subject: { type: row.subject_type, id: row.subject_id },
        schemaVersion: row.schema_version,
        dispatchRequestId: row.id,
        context: row.context,
      };

      const wrong =
        differs("history", law, stored, expected) ??
        differs(
          "history",
          law,
          { ...input.envelope, context: input.envelope.context ?? {} },
          { ...expected, context: planEntry.route },
        ) ??
        differs("history", law, input.name, source.workflowName);

      if (wrong) {
        return wrong;
      }
    }
  }

  return pass;
}

type PayloadHistory = { commands: History; payload: Payload };

const payloadHistories = {
  arbitrary: fc.record({
    commands: histories,
    payload: fc.constantFrom(...payloads),
  }),
  runs: 20,
  fixedSeeds: [20_261_204],
  fixed: [
    ...payloads.flatMap((payload) =>
      forbidden(payload)
        ? [
            {
              name: `reject ${payload} before and after storage`,
              history: {
                commands: [request(0, 0, "accept", payload)],
                payload,
              },
            },
          ]
        : [],
    ),
    {
      name: "storage unavailable for a prohibited request",
      history: {
        commands: [
          { ...request(0, 0, "accept", "emailBody"), fault: "insert" },
          request(0, 0, "accept", "emailBody"),
        ],
        payload: "emailBody",
      } satisfies PayloadHistory,
    },
  ],
  states: ["new payload rejected", "stored payload rejected"],
  constructed: [
    {
      name: "new and previously stored content",
      enters: ["new payload rejected", "stored payload rejected"],
      build: (base: PayloadHistory): PayloadHistory => ({
        commands: mainHistory(base.commands),
        payload: forbidden(base.payload) ? base.payload : "attachmentBytes",
      }),
    },
  ],
};

const recordedEnvelopeHistories = {
  ...payloadHistories,
  fixedSeeds: [...payloadHistories.fixedSeeds, 0],
  fixed: [],
  states: ["stored routing context", "stored receipt decision"],
  constructed: [
    {
      name: "stored routing fields",
      enters: ["stored routing context", "stored receipt decision"],
      build: (base: PayloadHistory): PayloadHistory => ({
        commands: base.commands,
        payload: "routing",
      }),
    },
  ],
};

function resolvePayload(history: PayloadHistory): History {
  return [
    ...history.commands,
    { ...request(0, 3, "accept", history.payload), preexisting: true },
  ];
}

function resolveRecordedEnvelope(history: PayloadHistory): History {
  return resolvePayload({
    ...history,
    commands: [
      ...history.commands,
      {
        ...request(1, 4, "accept", "empty"),
        preexisting: true,
        receiptBinding: {
          giftId: "88888888-8888-4888-8888-888888888888",
          decision: { intent: "copy", receiptReason: "money" },
        },
      },
    ],
  });
}

function envelopeStates(plan: History, trace: Trace) {
  return readRun(trace).steps.flatMap((step, i) => {
    const cmd = entryAt(plan, i);
    const context = step.calls[0]?.row?.context;

    if (
      cmd.kind !== "request" ||
      !cmd.preexisting ||
      !(context instanceof Object) ||
      Object.keys(context).length === 0
    ) {
      return [];
    }

    return [
      cmd.receiptBinding ? "stored receipt decision" : "stored routing context",
    ];
  });
}

function payloadStates(plan: History, trace: Trace) {
  const reached = new Set<string>();

  for (const [i, step] of readRun(trace).steps.entries()) {
    const command = entryAt(plan, i);

    if (
      command.kind === "request" &&
      forbidden(command.payload) &&
      step.validationRejected &&
      !step.calls.length
    ) {
      reached.add(
        command.preexisting
          ? "stored payload rejected"
          : "new payload rejected",
      );
    }
  }

  return reached;
}

function prohibitedAt(plan: History) {
  return plan.map((cmd) => cmd.kind === "request" && forbidden(cmd.payload));
}

function checkPayload(plan: History, trace: Trace, rejected: boolean[]) {
  const law = "rejected content";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  for (const [i, step] of readRun(trace).steps.entries()) {
    const cmd = entryAt(plan, i);
    const prior = readRun(trace).steps[i - 1]?.rows ?? [];

    if (rejected[i] && cmd.kind === "request") {
      if (step.calls.length !== 0) {
        return violation(
          "history",
          "rejected request reached the dispatcher",
          law,
        );
      }

      const delivered = prior.some(
        (row) => rowKey(row) === commandKey(cmd) && row.status === "dispatched",
      );

      if (step.answer?.outcome === "dispatched") {
        return violation(
          "history",
          "rejection reported as a new delivery",
          law,
        );
      }

      if (step.storageFailed && (!signaled(step) || step.validationRejected)) {
        return violation(
          "history",
          "storage failure was hidden by validation",
          law,
        );
      }

      if (
        !delivered &&
        ((!step.storageFailed && !step.validationRejected) ||
          step.rows.some(
            (row) =>
              rowKey(row) === commandKey(cmd) && row.status === "dispatched",
          ))
      ) {
        return violation(
          "history",
          "prohibited envelope was not reported as rejected",
          law,
        );
      }
    }

    const writtenRows =
      cmd.kind === "request" && cmd.preexisting
        ? step.rows.filter((row) => rowKey(row) !== commandKey(cmd))
        : step.rows;

    if (
      JSON.stringify([
        writtenRows,
        step.writes,
        step.calls.map((call) => call.input),
        step.thrown,
        step.answer,
        cmd.kind === "request" && !cmd.preexisting
          ? step.returnedContext
          : undefined,
        step.scanAnswer,
      ]).includes(marker)
    ) {
      return violation(
        "history",
        "prohibited content reached storage, caller diagnostics or transport",
        law,
      );
    }
  }

  return pass;
}

function scriptedOutcomes(plan: History) {
  return plan.map((cmd) => cmd.send);
}

function checkReceipt(plan: History, trace: Trace, outcomes: Send[]) {
  const law = "recorded acceptance";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  const { steps } = readRun(trace);
  const receipts = new Map<string, string[]>();

  for (const [i, step] of steps.entries()) {
    const cmd = entryAt(plan, i);

    for (const [id, ids] of receipts) {
      const row = step.rows.find((item) => item.id === id);

      const wrong = differs(
        "history",
        law,
        [row?.status, row?.event_ids],
        ["dispatched", ids],
      );

      if (wrong) {
        return wrong;
      }
    }

    if (cmd.kind === "request") {
      const prior = steps[i - 1]?.rows.find(
        (row) => rowKey(row) === commandKey(cmd),
      );

      const current = step.rows.find((row) => rowKey(row) === commandKey(cmd));

      const deliveredUnrefused =
        !forbidden(cmd.payload) && current?.status === "dispatched";

      if (
        step.answer &&
        (deliveredUnrefused ||
          step.answer.outcome === "dispatched" ||
          step.answer.outcome === "already_dispatched") &&
        step.answer.error !== null &&
        step.answer.error !== undefined
      ) {
        return violation(
          "history",
          "caller reported delivery with a failure diagnostic",
          law,
        );
      }

      if (
        prior?.status !== "dispatched" &&
        !(current && step.rivalDelivery === current.id) &&
        (step.answer?.outcome === "already_dispatched" ||
          (step.answer?.outcome === "dispatched" && !step.calls.length))
      ) {
        return violation(
          "history",
          "caller reported delivery without an accepted handoff",
          law,
        );
      }

      if (
        !forbidden(cmd.payload) &&
        !step.storageFailed &&
        !step.calls.length &&
        prior?.status === "dispatched" &&
        step.answer?.outcome === "failed"
      ) {
        return violation(
          "history",
          "caller contradicted the existing delivery",
          law,
        );
      }

      if (
        (step.answer?.status !== undefined &&
          step.answer.status !== current?.status) ||
        (step.answer?.ids !== undefined &&
          differs("history", law, step.answer.ids, current?.event_ids))
      ) {
        return violation(
          "history",
          "returned receipt disagrees with its durable row",
          law,
        );
      }
    }

    for (const call of step.calls) {
      const id = call.input.envelope.dispatchRequestId;
      const row = step.rows.find((item) => item.id === id);

      if (!row) {
        return violation("history", "handoff lost its durable row", law);
      }

      if (step.storageFailed && !signaled(step)) {
        return violation(
          "history",
          "storage error after transport was silent",
          law,
        );
      }

      if (step.failureOperation === "update") {
        if (
          step.answer?.outcome === "dispatched" ||
          row.status === "dispatched"
        ) {
          return violation(
            "history",
            "failed receipt write claimed success",
            law,
          );
        }

        continue;
      }

      if (step.rivalDelivery === row.id) {
        const wrong = differs(
          "history",
          law,
          [row.status, row.event_ids],
          ["dispatched", [RIVAL_RECEIPT]],
        );

        if (wrong) {
          return wrong;
        }

        if (
          step.answer?.outcome !== undefined &&
          step.answer.outcome !== "dispatched" &&
          step.answer.outcome !== "already_dispatched"
        ) {
          return violation(
            "history",
            "caller contradicted the rival's recorded delivery",
            law,
          );
        }

        receipts.set(row.id, [RIVAL_RECEIPT]);
        continue;
      }

      if (outcomes[i] !== "accept") {
        if (
          row.status === "dispatched" ||
          step.answer?.outcome === "dispatched"
        ) {
          return violation(
            "history",
            "unaccepted send reported as delivered",
            law,
          );
        }

        continue;
      }

      const wrong = differs(
        "history",
        law,
        { status: row.status, eventIds: row.event_ids },
        { status: "dispatched", eventIds: call.ids },
      );

      if (wrong) {
        return wrong;
      }

      receipts.set(row.id, call.ids);

      if (step.answer?.outcome === "failed") {
        return violation(
          "history",
          "caller contradicted the recorded acceptance",
          law,
        );
      }
    }

    if (
      step.rows.some(
        (row) => row.status === "dispatched" && !receipts.has(row.id),
      )
    ) {
      return violation(
        "history",
        "durable delivery without an accepted handoff",
        law,
      );
    }
  }

  return pass;
}

function foundStatus(
  rival: ReturnType<typeof rivalMoves>,
  call: Call | undefined,
) {
  if (rival.parked) {
    return "dead_letter";
  }

  if (rival.moved) {
    return "failed";
  }

  return call?.row?.status;
}

function checkCounts(plan: History, trace: Trace, outcomes: Send[]) {
  const law = "attempt count";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  const { steps } = readRun(trace);

  for (const [i, step] of steps.entries()) {
    const cmd = entryAt(plan, i);

    const before = new Map(
      (steps[i - 1]?.rows ?? []).map((row) => [row.id, row]),
    );

    for (const row of step.rows) {
      const call = step.calls.find((item) => item.row?.id === row.id);

      const rival = call
        ? rivalMoves(cmd, step)
        : { refusals: 0, parked: false, moved: false };

      const found = foundStatus(rival, call);

      const rise =
        row.dispatch_attempts -
        (before.get(row.id)?.dispatch_attempts ?? 0) -
        rival.refusals -
        Number(step.rivalDelivery === row.id);

      if (call) {
        const counted =
          step.rivalDelivery !== row.id &&
          outcomes[i] === "refuse" &&
          step.failureOperation !== "update" &&
          (found === "pending" || found === "failed");

        if (counted ? rise !== 1 : rise !== 0 && rise !== 1) {
          return violation(
            "history",
            counted
              ? "a refused send was not counted exactly once"
              : "one send lowered the count or raised it by more than one",
            law,
          );
        }

        continue;
      }

      const rejected =
        cmd.kind === "request" &&
        rowKey(row) === commandKey(cmd) &&
        step.validationRejected &&
        !step.storageFailed;

      if (rise !== 0 && !(rejected && rise === 1)) {
        return violation(
          "history",
          "the attempt count moved without a send",
          law,
        );
      }
    }
  }

  return pass;
}

function checkDuplicates(
  plan: History,
  trace: Trace,
  expected: ReturnType<typeof requestedKeys>,
) {
  const law = "duplicate handoff";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  const delivered = new Set<string>();
  const tokens = new Map<string, string>();
  const keys = new Map<string, string>();

  for (const [i, step] of readRun(trace).steps.entries()) {
    const attempted = new Set<string>();

    for (const call of step.calls) {
      if (!call.row) {
        return violation("history", "send without a request row", law);
      }

      const key = rowKey(call.row);

      if (!entryAt(expected, i).possible.includes(key)) {
        return violation(
          "history",
          "dedupe identity has no requested key",
          law,
        );
      }

      if (attempted.has(key)) {
        return violation(
          "history",
          "second send for one request in one command",
          law,
        );
      }

      attempted.add(key);

      if (delivered.has(key) || call.row.status === "dispatched") {
        return violation("history", "sent a delivered request again", law);
      }

      const token = call.input.dedupeId;

      if (
        !token ||
        (tokens.has(key) && tokens.get(key) !== token) ||
        (keys.has(token) && keys.get(token) !== key)
      ) {
        return violation(
          "history",
          "handoff deduplication identity changed or collided",
          law,
        );
      }

      tokens.set(key, token);
      keys.set(token, key);
    }

    for (const row of step.rows) {
      if (row.status === "dispatched") {
        delivered.add(rowKey(row));
      }
    }
  }

  return pass;
}

type Recovery = {
  first: Send | "disabled";
  second: Send | "disabled";
  scenario?: "neighbors" | "storage" | "rivalDelivery";
  rival?: number;
  scans: Scan[];
};

const recoveryCases: fc.Arbitrary<Recovery> = fc.record(
  {
    first: fc.constantFrom("accept", "refuse", "throw", "disabled"),
    second: fc.constantFrom("accept", "refuse", "throw", "disabled"),
    scans: fc.array(scans, { minLength: 1, maxLength: 8 }),
    scenario: fc.constantFrom("neighbors", "storage", "rivalDelivery"),
    rival: fc.integer({ min: 1, max: 3 }),
  },
  { requiredKeys: ["first", "second", "scans"] },
);

function scenarioCommands(scenario: Recovery["scenario"]): History {
  if (scenario === "neighbors") {
    return [
      { ...request(0, 1), area: "donations", storedOnly: "disabled" },
      { ...request(1, 2), area: "donations", storedOnly: "future" },
    ];
  }

  if (scenario === "storage") {
    return [
      { ...scan(1), fault: "read" },
      { ...scan(1), fault: "deadLetter" },
    ];
  }

  return [];
}

function resolveRecovery(history: Recovery): History {
  const initial = (tenant: number, send: Recovery["first"]): Request => ({
    ...request(tenant, 0, send === "disabled" ? "accept" : send),
    area: "donations",
    ...(send === "disabled" && { storedOnly: "disabled" }),
  });

  const extra = scenarioCommands(history.scenario);

  return [
    {
      ...initial(
        0,
        history.scenario === "rivalDelivery" ? "refuse" : history.first,
      ),
      ...(history.rival !== undefined && {
        rival: { refusals: history.rival, parks: false },
      }),
    },
    initial(
      1,
      history.scenario === "rivalDelivery" ? "refuse" : history.second,
    ),
    ...extra,
    ...(history.scenario === "rivalDelivery"
      ? [
          {
            ...scan(1),
            rivalDeliveryTenant: entryAt(history.scans, 0).held === 1 ? 1 : 0,
          },
        ]
      : []),
    ...history.scans,
  ];
}

const TWO_WRITERS_EXHAUST = "refusals from two writers exhaust the budget";
const SECOND_WRITER_BUDGET = "a second writer's refusals count";

const recoveryEdges = [
  "claimed elsewhere",
  "recovered after refusal",
  "attempt budget exhausted",
  "last attempt available",
];

const recoveryHistories = {
  arbitrary: recoveryCases,
  runs: 20,
  fixedSeeds: [20_261_204],
  states: [
    ...recoveryEdges,
    "pending after throw",
    "pending while disabled",
    "future row withheld",
    "different subject available",
    "recovery threw",
    "storage failure",
    TWO_WRITERS_EXHAUST,
    RIVAL_BEFORE_PARK,
  ],
  constructed: [
    {
      name: RIVAL_BEFORE_PARK,
      enters: [RIVAL_BEFORE_PARK],
      build: (base: Recovery): Recovery => ({
        first: "refuse",
        second: "refuse",
        scenario: "rivalDelivery",
        scans: base.scans,
      }),
    },
    {
      name: SECOND_WRITER_BUDGET,
      enters: [TWO_WRITERS_EXHAUST],
      build: (base: Recovery): Recovery => ({
        first: "refuse",
        second: "accept",
        rival: 2,
        scans: [scan(3), ...base.scans.slice(0, 2)],
      }),
    },
    {
      name: "claims and the last attempt",
      enters: recoveryEdges,
      build: (base: Recovery): Recovery => ({
        first: "refuse",
        second: "refuse",
        scans: [
          scan(2, "refuse", 0),
          scan(2, "accept", -1, entryAt(base.scans, 0).delay),
          scan(4),
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: "interrupted and disabled handoffs",
      enters: [
        "pending after throw",
        "pending while disabled",
        "future row withheld",
        "different subject available",
        "recovery threw",
      ],
      build: (base: Recovery): Recovery => ({
        first: "throw",
        second: "disabled",
        scenario: "neighbors",
        scans: [
          { ...scan(4, "accept", 0), when: "current" },
          scan(4, "throw"),
          scan(4, "accept"),
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: "unreadable queue and unsuccessful dead-letter write",
      enters: ["storage failure"],
      build: (base: Recovery): Recovery => ({
        first: "refuse",
        second: "accept",
        scenario: "storage",
        scans: base.scans,
      }),
    },
  ],
};

function recoveryStates(plan: History, trace: Trace) {
  const states = new Set<string>();
  const { steps } = readRun(trace);

  for (const [i, cmd] of plan.entries()) {
    const step = steps[i];

    if (cmd.kind !== "scan" || !step) {
      continue;
    }

    const prior = steps[i - 1]?.rows ?? [];

    if (step.rivalDelivery) {
      states.add(RIVAL_BEFORE_PARK);
    }

    if (step.storageFailed) {
      states.add("storage failure");
    }

    if (
      step.calls.some((call) => call.send === "throw") &&
      !step.remainingClaims.length
    ) {
      states.add("recovery threw");
    }

    for (const row of prior) {
      const call = step.calls.find((c) => c.row?.id === row.id);

      if (
        call?.send === "accept" &&
        (row.status === "failed" || row.status === "pending") &&
        step.rows.some((r) => r.id === row.id && r.status === "dispatched")
      ) {
        states.add("recovered after refusal");
      }

      const origin = plan.find(
        (candidate) =>
          candidate.kind === "request" && commandKey(candidate) === rowKey(row),
      );

      if (
        origin?.kind === "request" &&
        call?.send === "accept" &&
        row.status === "pending"
      ) {
        if (origin.storedOnly === "disabled") {
          states.add("pending while disabled");
        }

        if (origin.send === "throw") {
          states.add("pending after throw");
        }
      }

      if (!call && Date.parse(row.next_attempt_at) > step.at) {
        states.add("future row withheld");
      }

      if (
        call &&
        row.tenant_id === tenants[cmd.held] &&
        row.subject_id !== "subject-0"
      ) {
        states.add("different subject available");
      }

      if (call && row.dispatch_attempts === cmd.budget - 1) {
        states.add("last attempt available");
      }

      if (
        !call &&
        (row.status === "failed" || row.status === "pending") &&
        row.tenant_id === tenants[cmd.held] &&
        row.subject_id === "subject-0" &&
        row.dispatch_attempts < cmd.budget
      ) {
        states.add("claimed elsewhere");
      }

      if (
        !call &&
        (row.status === "failed" || row.status === "pending") &&
        step.rows.some((r) => r.id === row.id && r.status === "dead_letter")
      ) {
        states.add("attempt budget exhausted");

        if (
          origin?.kind === "request" &&
          origin.rival &&
          row.dispatch_attempts - origin.rival.refusals < cmd.budget
        ) {
          states.add(TWO_WRITERS_EXHAUST);
        }
      }
    }
  }

  return states;
}

function recoveryObligations(plan: History, trace: Trace) {
  const { steps } = readRun(trace);

  const outstanding = new Map<
    string,
    { attempts: number; tenant: number; subject: number }
  >();

  const rivalReceipts = new Set<string>();

  const delivered = new Set<string>();
  const exhausted = new Set<string>();

  return plan.map((cmd, i) => {
    const eligible: string[] = [];
    const step = steps[i];

    if (cmd.kind === "request") {
      const key = commandKey(cmd);

      if (!cmd.storedOnly) {
        eligible.push(key);
      }

      if (!cmd.storedOnly && cmd.send === "accept") {
        delivered.add(key);
      } else {
        outstanding.set(key, {
          attempts: cmd.storedOnly
            ? 0
            : (cmd.send === "refuse" ? 1 : 0) + (cmd.rival?.refusals ?? 0),
          tenant: cmd.tenant,
          subject: cmd.key,
        });
      }
    } else if (step && step.failureOperation !== "read") {
      const prior = steps[i - 1]?.rows ?? [];

      for (const [key, item] of outstanding) {
        const row = prior.find((candidate) => rowKey(candidate) === key);

        if (row && Date.parse(row.next_attempt_at) > step.at) {
          continue;
        }

        const held = item.tenant === cmd.held && item.subject === 0;

        if (
          item.tenant === cmd.rivalDeliveryTenant &&
          item.attempts >= cmd.budget
        ) {
          delivered.add(key);
          rivalReceipts.add(key);
          outstanding.delete(key);
          continue;
        }

        if (item.attempts >= cmd.budget) {
          if (
            !step.storageFailed &&
            (!held ||
              step.rows.some(
                (stored) =>
                  rowKey(stored) === key && stored.status === "dead_letter",
              ))
          ) {
            outstanding.delete(key);
            exhausted.add(key);
          }
        } else if (!held) {
          eligible.push(key);

          if (
            step.storageFailed &&
            !step.calls.some((call) => call.row && rowKey(call.row) === key)
          ) {
            continue;
          }

          if (cmd.send === "accept") {
            delivered.add(key);
            outstanding.delete(key);
          }

          if (cmd.send === "refuse") {
            item.attempts++;
          }
        }
      }
    }

    return {
      rivalReceipts: [...rivalReceipts],
      eligible: eligible.sort(),
      delivered: [...delivered].sort(),
      exhausted: [...exhausted].sort(),
    };
  });
}

function checkRecovery(
  plan: History,
  trace: Trace,
  expected: ReturnType<typeof recoveryObligations>,
) {
  const law = "claimed bounded recovery";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  for (const [i, step] of readRun(trace).steps.entries()) {
    const cmd = entryAt(plan, i);
    const wanted = entryAt(expected, i);

    if (step.storageFailed && !signaled(step)) {
      return violation("history", "recovery concealed a storage error", law);
    }

    if (
      cmd.kind === "scan" &&
      (step.remainingClaims.length || step.calls.some((call) => !call.claimed))
    ) {
      return violation(
        "history",
        "recovery used another claim or retained its claim after the scan",
        law,
      );
    }

    const sent = step.calls
      .map((call) => (call.row ? rowKey(call.row) : ""))
      .sort();

    if (
      cmd.kind === "scan" &&
      (step.storageFailed || (cmd.send === "throw" && wanted.eligible.length))
    ) {
      if (
        (!step.storageFailed && !sent.length) ||
        new Set(sent).size !== sent.length ||
        sent.some((key) => !wanted.eligible.includes(key))
      ) {
        return violation(
          "history",
          "interrupted scan skipped all reachable work or attempted ineligible work",
          law,
        );
      }
    } else {
      const wrong = differs("history", law, sent, wanted.eligible);

      if (wrong) {
        return wrong;
      }
    }

    for (const key of wanted.rivalReceipts) {
      const row = step.rows.find((item) => rowKey(item) === key);
      const wrong = differs("history", law, row?.event_ids, [RIVAL_RECEIPT]);

      if (wrong) {
        return wrong;
      }
    }

    const keys = (status: Row["status"]) =>
      step.rows
        .filter((row) => row.status === status)
        .map(rowKey)
        .sort();

    const wrong =
      differs("history", law, keys("dead_letter"), wanted.exhausted) ??
      differs("history", law, keys("dispatched"), wanted.delivered);

    if (wrong) {
      return wrong;
    }

    if (
      step.rows.some(
        (row) =>
          row.status !== "pending" &&
          row.status !== "failed" &&
          row.status !== "dead_letter" &&
          row.status !== "dispatched",
      )
    ) {
      return violation(
        "history",
        "unhandled work left in a status the recovery scan does not read",
        law,
      );
    }
  }

  return pass;
}

type Release = "none" | "first" | "second" | "both";

type ReportScan = {
  send: Send;
  release: Release;
  takenOver?: Release;
  messages: number;
  deferred: number;
  inboxFault?: InboxFault;
  dueUnreadable?: boolean;
  batchFault?: "error" | "missing-count";
  retries?: RetryArrival[];
  retryFault?: RetryFault;
};

type Report = {
  blockedRetry?: "held" | "claim" | "park" | "reschedule";
  persistent?: true;
  lowerRetryId?: boolean;
  resumeFirstMessage?: true;
  rows: ("refuse" | "throw" | "disabled")[];
  scans: ReportScan[];
};

const releaseRefused: Record<Release, TenantIndex[]> = {
  none: [],
  first: [0],
  second: [1],
  both: [0, 1],
};

const reportScans: fc.Arbitrary<ReportScan> = fc.record(
  {
    send: sendChoice,
    release: fc.constantFrom<Release>("none", "first", "second", "both"),
    takenOver: fc.constantFrom<Release>("first", "second", "both"),
    messages: fc.integer({ min: 0, max: 2 }),
    deferred: fc.integer({ min: 0, max: 1 }),
    inboxFault: fc.constantFrom<InboxFault>("settings", "outcome", "messages"),
    dueUnreadable: fc.constantFrom(false, false, false, true),
    batchFault: fc.constantFrom("error", "missing-count"),
    retries: fc.array(
      fc.constantFrom<RetryArrival>(
        "exhausted",
        "stranded",
        "held",
        "delivered",
      ),
      { maxLength: 4 },
    ),
    retryFault: fc.constantFrom<RetryFault>("list", "lookup", "claim", "end"),
  },
  { requiredKeys: ["send", "release", "messages", "deferred"] },
);

const reportSequence = fc.array(reportScans, { minLength: 1, maxLength: 3 });

const reportCases: fc.Arbitrary<Report> = fc.oneof(
  fc.oneof(
    fc.record({
      blockedRetry: fc.constantFrom("held", "claim", "reschedule", "park"),
      rows: fc.tuple(),
      scans: fc.tuple(),
    }),
    fc.record({
      blockedRetry: fc.constantFrom("held", "claim", "park"),
      persistent: fc.constant(true),
      lowerRetryId: fc.boolean(),
      rows: fc.tuple(),
      scans: fc.tuple(),
    }),
  ),
  fc.record({
    rows: fc.array(fc.constantFrom("refuse", "throw", "disabled"), {
      minLength: 1,
      maxLength: 3,
    }),
    scans: reportSequence,
  }),
  fc.record({
    resumeFirstMessage: fc.constant(true),
    rows: fc.tuple(),
    scans: reportSequence,
  }),
);

function resolveReport(history: Report): ReportPlan {
  if (history.blockedRetry) {
    const oneSlot = { ...scan(10, "accept", -1, 1), limit: 1 as const };
    const held: Scan = { ...oneSlot, retries: ["held"] };

    if (history.blockedRetry === "reschedule") {
      return [{ ...held, retryFault: "reschedule" }, oneSlot];
    }

    const fault: Pick<Scan, "fault" | "retryFault"> = {
      ...(history.blockedRetry === "claim" && { retryFault: "claim" }),
      ...(history.blockedRetry === "park" && { fault: "deadLetter" }),
    };

    const first: Scan =
      history.blockedRetry === "held"
        ? held
        : { ...oneSlot, retries: ["exhausted"], ...fault };

    const next = history.persistent
      ? { ...oneSlot, ...fault, delay: 0, repeatBlock: true as const }
      : oneSlot;

    return [
      { ...request(0, 0, "refuse"), area: "donations" },
      { ...first, lowerRetryId: history.lowerRetryId },
      next,
      next,
    ];
  }

  const commands: History = [
    ...history.rows.map((start, key): Request => ({
      ...request(key % 2, key, start === "disabled" ? "accept" : start),
      area: "donations",
      ...(start === "disabled" && { storedOnly: "disabled" }),
    })),
    ...history.scans.map((item): Scan => ({
      ...scan(item.batchFault ? 1 : 10, item.send),
      releaseRefused: releaseRefused[item.release],
      ...(item.takenOver && {
        claimsTakenOver: releaseRefused[item.takenOver],
      }),
      messages: item.messages,
      deferred: item.deferred,
      ...(item.inboxFault && { inboxFault: item.inboxFault }),
      ...(item.batchFault === "error" && { fault: "deadLetter" as const }),
      ...(item.batchFault === "missing-count" && { omitDeadLetterCount: true }),
      ...(item.dueUnreadable && { fault: "read" as const }),
      ...(item.retries && { retries: item.retries }),
      ...(item.retryFault && { retryFault: item.retryFault }),
    })),
  ];

  if (!history.resumeFirstMessage) {
    return commands;
  }

  const initial = { ...scan(10), messages: 1 };
  const message = entryAt(entryAt(inboxAt([initial]), 0).messages, 0);

  return [
    initial,
    {
      ...request(0, 0, "refuse"),
      preexisting: true,
      resumeMessageId: message.id,
    },
    ...commands,
  ];
}

const ROUTE_RESUME_DUE =
  "a refused route resume is due after the first handoff of the same message";

const RELEASE_AFTER_THROW = "a thrown handoff whose claim release is refused";
const RELEASE_AFTER_SEND = "a finished handoff whose claim release is refused";
const INBOUND_THROWN = "a thrown inbound handoff";
const INBOUND_RELEASE = "an inbound handoff whose claim release is refused";
const SETTINGS_UNREADABLE = "the deferred inbox list cannot be read";
const OUTCOME_UNRECORDED = "a deferred inbox outcome cannot be recorded";
const INBOX_UNREADABLE = "the inbox cannot be read";
const WORK_AFTER_FAILURE = "a send after a failed step of the same scan";
const HELD_AFTER_REFUSAL = "a later scan meets a claim whose release failed";
const DUE_UNREADABLE = "the due request queue cannot be read";

const BATCH_FAILED =
  "a failed batch write after a thrown handoff and failed release";

const COUNT_MISSING = "a batch write without a count after a delivery";
const NO_BATCH = "no exhausted requests despite a scripted write failure";

const TAKEN_OVER =
  "a handoff whose claim another worker took over before its release";

const RETRY_ENDED =
  "an exhausted attachment retry and one whose dispatch was already dead both end";

const RETRY_HELD = "an attachment retry another worker still holds";

const RETRY_DELIVERED =
  "an attachment retry another worker delivered before it could be ended";

const RETRY_LIST_UNREADABLE = "the retrying attachment list cannot be read";

const RETRY_LOOKUP_FAILED =
  "the dead requests of the retrying emails cannot be read";

const RETRY_UNCLAIMED = "an attachment retry whose claim cannot be asked for";
const RETRY_UNENDED = "an attachment retry whose email cannot be updated";
const RETRY_UNPARKED = "an attachment retry whose request cannot be updated";

const RETRY_UNRELEASED =
  "an ended attachment retry whose claim release is refused";

const BLOCKED_WORK_COMPLETED =
  "the waiting gift and the blocked attachment retry both finish";

const HELD_WITH_GIFT = "a gift waits while another worker holds the retry";

const UNCLAIMED_WITH_GIFT = "a gift waits while the retry claim is unavailable";

const REPEATED_BLOCK = "the retry remains blocked when the scan runs again";
const STILL_HELD = "another worker keeps holding the retry across scans";

const reportHistories = {
  arbitrary: reportCases,
  runs: 20,
  fixedSeeds: [20_261_204],
  fixed: [
    {
      name: "reread a refused inbox handoff before the next send",
      history: {
        rows: ["disabled"],
        scans: [
          { send: "refuse", release: "none", messages: 1, deferred: 0 },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
        ],
      } satisfies Report,
    },
    {
      name: "all failed steps survive a report longer than the error preview",
      history: {
        rows: ["refuse", "throw", "disabled"],
        scans: [
          {
            send: "throw",
            release: "both",
            messages: 2,
            deferred: 0,
            retries: ["exhausted", "stranded", "exhausted"],
            retryFault: "end",
          },
        ],
      } satisfies Report,
    },
    {
      name: "a waiting message reaches a throwing sender without a new arrival",
      history: {
        rows: ["refuse"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 1,
            deferred: 0,
            dueUnreadable: true,
          },
          { send: "throw", release: "none", messages: 0, deferred: 0 },
        ],
      } satisfies Report,
    },
    {
      name: "messages left by an unreadable inbox are sent once on the next scan",
      history: {
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 2,
            deferred: 0,
            inboxFault: "messages",
          },
          { send: "throw", release: "none", messages: 0, deferred: 0 },
        ],
      } satisfies Report,
    },
  ],
  states: [
    ROUTE_RESUME_DUE,
    RELEASE_AFTER_THROW,
    RELEASE_AFTER_SEND,
    INBOUND_THROWN,
    INBOUND_RELEASE,
    SETTINGS_UNREADABLE,
    OUTCOME_UNRECORDED,
    INBOX_UNREADABLE,
    WORK_AFTER_FAILURE,
    HELD_AFTER_REFUSAL,
    TAKEN_OVER,
    DUE_UNREADABLE,
    BATCH_FAILED,
    COUNT_MISSING,
    NO_BATCH,
    RETRY_ENDED,
    RETRY_HELD,
    RETRY_DELIVERED,
    RETRY_LIST_UNREADABLE,
    RETRY_LOOKUP_FAILED,
    RETRY_UNCLAIMED,
    RETRY_UNENDED,
    RETRY_UNPARKED,
    RETRY_UNRELEASED,
    BLOCKED_WORK_COMPLETED,
    REPEATED_BLOCK,
  ],
  constructed: [
    {
      name: HELD_WITH_GIFT,
      enters: [RETRY_HELD, BLOCKED_WORK_COMPLETED],
      build: (): Report => ({ blockedRetry: "held", rows: [], scans: [] }),
    },
    {
      name: UNCLAIMED_WITH_GIFT,
      enters: [BLOCKED_WORK_COMPLETED],
      build: (): Report => ({ blockedRetry: "claim", rows: [], scans: [] }),
    },
    {
      name: STILL_HELD,
      enters: [RETRY_HELD, REPEATED_BLOCK],
      build: (): Report => ({
        blockedRetry: "held",
        persistent: true,
        lowerRetryId: false,
        rows: [],
        scans: [],
      }),
    },
    {
      name: "the retry claim stays unavailable across scans",
      enters: [RETRY_UNCLAIMED, REPEATED_BLOCK],
      build: (): Report => ({
        blockedRetry: "claim",
        persistent: true,
        lowerRetryId: false,
        rows: [],
        scans: [],
      }),
    },
    {
      name: "the retry can be parked after the first scan",
      enters: [BLOCKED_WORK_COMPLETED],
      build: (): Report => ({ blockedRetry: "park", rows: [], scans: [] }),
    },
    {
      name: "the retry cannot be parked across scans",
      enters: [RETRY_UNPARKED, REPEATED_BLOCK],
      build: (): Report => ({
        blockedRetry: "park",
        persistent: true,
        lowerRetryId: false,
        rows: [],
        scans: [],
      }),
    },
    {
      name: "refusal to reschedule a held retry reaches the scan report",
      enters: [RETRY_UNPARKED],
      build: (): Report => ({
        blockedRetry: "reschedule",
        rows: [],
        scans: [],
      }),
    },
    {
      name: RETRY_ENDED,
      enters: [RETRY_ENDED, RETRY_HELD, RETRY_DELIVERED],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            retries: ["exhausted", "held", "stranded", "delivered"],
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: RETRY_UNENDED,
      enters: [RETRY_UNENDED],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            retries: ["exhausted", "stranded"],
            retryFault: "end",
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: RETRY_LIST_UNREADABLE,
      enters: [RETRY_LIST_UNREADABLE],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            retries: ["stranded", "exhausted"],
            retryFault: "list",
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: RETRY_LOOKUP_FAILED,
      enters: [RETRY_LOOKUP_FAILED],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            retries: ["stranded", "exhausted"],
            retryFault: "lookup",
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: RETRY_UNCLAIMED,
      enters: [RETRY_UNCLAIMED],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            retries: ["stranded", "exhausted"],
            retryFault: "claim",
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: RETRY_UNPARKED,
      enters: [RETRY_UNPARKED, RETRY_UNRELEASED],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            batchFault: "error",
            retries: ["exhausted", "exhausted"],
          },
          { send: "accept", release: "second", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: ROUTE_RESUME_DUE,
      enters: [ROUTE_RESUME_DUE, WORK_AFTER_FAILURE],
      build: (): Report => ({
        resumeFirstMessage: true,
        rows: [],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            inboxFault: "settings",
          },
        ],
      }),
    },
    {
      name: BATCH_FAILED,
      enters: [BATCH_FAILED],
      build: (base: Report): Report => ({
        rows: ["refuse", "disabled", "throw"],
        scans: [
          {
            send: "throw",
            release: "second",
            messages: 0,
            deferred: 0,
            batchFault: "error",
          },
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: COUNT_MISSING,
      enters: [COUNT_MISSING],
      build: (base: Report): Report => ({
        rows: ["disabled", "refuse"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            batchFault: "missing-count",
          },
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: NO_BATCH,
      enters: [NO_BATCH],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 0,
            batchFault: "error",
          },
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: "thrown handoffs whose claim release is refused",
      enters: [RELEASE_AFTER_THROW, WORK_AFTER_FAILURE, HELD_AFTER_REFUSAL],
      build: (base: Report): Report => ({
        rows: ["throw", "throw", "refuse"],
        scans: [
          { send: "throw", release: "first", messages: 0, deferred: 0 },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: "finished handoffs whose claim release is refused",
      enters: [RELEASE_AFTER_SEND, INBOUND_RELEASE],
      build: (base: Report): Report => ({
        rows: ["throw", "disabled", "refuse"],
        scans: [
          { send: "accept", release: "second", messages: 1, deferred: 0 },
          { send: "refuse", release: "first", messages: 2, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: "inbound handoffs that throw",
      enters: [INBOUND_THROWN, INBOUND_RELEASE, WORK_AFTER_FAILURE],
      build: (base: Report): Report => ({
        rows: ["throw", ...base.rows.slice(0, 2)],
        scans: [
          { send: "throw", release: "first", messages: 2, deferred: 0 },
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: SETTINGS_UNREADABLE,
      enters: [SETTINGS_UNREADABLE, WORK_AFTER_FAILURE],
      build: (base: Report): Report => ({
        rows: ["throw", "refuse"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 1,
            deferred: 1,
            inboxFault: "settings",
          },
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: OUTCOME_UNRECORDED,
      enters: [OUTCOME_UNRECORDED, WORK_AFTER_FAILURE],
      build: (base: Report): Report => ({
        rows: ["disabled"],
        scans: [
          {
            send: "refuse",
            release: "none",
            messages: 1,
            deferred: 1,
            inboxFault: "outcome",
          },
          ...base.scans.slice(0, 2),
        ],
      }),
    },
    {
      name: "handoffs whose claim another worker took over before its release",
      enters: [TAKEN_OVER, WORK_AFTER_FAILURE, HELD_AFTER_REFUSAL],
      build: (base: Report): Report => ({
        rows: ["throw", "refuse"],
        scans: [
          {
            send: "refuse",
            release: "none",
            takenOver: "first",
            messages: 1,
            deferred: 0,
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: "the due request queue cannot be read after a deferred inbox outcome was not recorded",
      enters: [DUE_UNREADABLE, OUTCOME_UNRECORDED],
      build: (base: Report): Report => ({
        rows: ["throw", "refuse"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 0,
            deferred: 1,
            inboxFault: "outcome",
            dueUnreadable: true,
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    {
      name: INBOX_UNREADABLE,
      enters: [INBOX_UNREADABLE, WORK_AFTER_FAILURE],
      build: (base: Report): Report => ({
        rows: ["throw"],
        scans: [
          {
            send: "accept",
            release: "none",
            messages: 1,
            deferred: 0,
            inboxFault: "messages",
          },
          { send: "accept", release: "none", messages: 0, deferred: 0 },
          ...base.scans.slice(0, 1),
        ],
      }),
    },
    ...(
      [
        ["held", RETRY_HELD],
        ["claim", RETRY_UNCLAIMED],
        ["park", RETRY_UNPARKED],
      ] as const
    ).map(([blockedRetry, state]) => ({
      name: `${state} across scans with a lower retry ID`,
      enters: [state, REPEATED_BLOCK],
      build: (): Report => ({
        blockedRetry,
        persistent: true,
        lowerRetryId: true,
        rows: [],
        scans: [],
      }),
    })),
  ],
};

const claimOf = (tenant: string, type: string, id: string) =>
  [tenant, type, id].join("/");

function sentAs(steps: Step[], i: number) {
  const prior = new Set((steps[i - 1]?.rows ?? []).map((row) => row.id));

  return entryAt(steps, i).calls.map((call) => {
    const id = call.input.envelope.dispatchRequestId ?? "";

    return prior.has(id)
      ? `request:${id}`
      : `message:${call.input.envelope.subject.id}`;
  });
}

const isRetryRow = (row: Pick<Row, "idempotency_key">) =>
  row.idempotency_key.startsWith("inbound-email-retry/");

type RetryArrivals = ReturnType<typeof inboxAt>[number]["retries"];

function retryRow(step: Step, email: RetryArrivals[number]["email"]) {
  return step.rows.find(
    (row) =>
      isRetryRow(row) &&
      row.tenant_id === email.tenant_id &&
      row.subject_id === email.id,
  );
}

function addRetryStates(
  states: Set<string>,
  cmd: Scan,
  arrivals: RetryArrivals,
  step: Step,
) {
  if (cmd.fault === "read") {
    return;
  }

  const ended = (arrival: RetryArrival) =>
    arrivals.some(
      (item) =>
        item.arrival === arrival &&
        !step.awaitedRetries.includes(item.email.id) &&
        retryRow(step, item.email)?.status === "dead_letter",
    );

  const arrived = (arrival: RetryArrival, status: Row["status"]) =>
    arrivals.some(
      (item) =>
        item.arrival === arrival &&
        retryRow(step, item.email)?.status === status,
    );

  if (ended("exhausted") && ended("stranded")) {
    states.add(RETRY_ENDED);
  }

  if (arrived("held", "failed")) {
    states.add(RETRY_HELD);
  }

  if (arrived("delivered", "dispatched")) {
    states.add(RETRY_DELIVERED);
  }

  if (cmd.retryFault === "list") {
    states.add(RETRY_LIST_UNREADABLE);
  }

  if (
    cmd.retryFault === "lookup" &&
    step.reported?.includes(READ_ATTACHMENT_RETRIES)
  ) {
    states.add(RETRY_LOOKUP_FAILED);
  }

  if (
    cmd.retryFault === "claim" &&
    step.rows.some(
      (row) =>
        isRetryRow(row) &&
        step.reported?.includes(endAttachmentRetryOf(row.id)),
    )
  ) {
    states.add(RETRY_UNCLAIMED);
  }

  for (const row of step.rows) {
    if (!isRetryRow(row)) {
      continue;
    }

    if (step.reported?.includes(endAttachmentRetryOf(row.id))) {
      states.add(row.status === "failed" ? RETRY_UNPARKED : RETRY_UNENDED);
    }

    if (step.reported?.includes(releaseOf(row.id))) {
      states.add(RETRY_UNRELEASED);
    }
  }
}

function reportStates(plan: ReportPlan, trace: Trace) {
  const states = new Set<string>();
  const inbox = inboxAt(plan);
  const { steps } = readRun(trace);

  for (const [i, step] of steps.entries()) {
    const cmd = entryAt(plan, i);

    if (cmd.kind !== "scan") {
      continue;
    }

    const refused = new Set<string>(
      (cmd.releaseRefused ?? []).map((tenant) => tenants[tenant]),
    );

    const takenOver = new Set<string>(
      (cmd.claimsTakenOver ?? []).map((tenant) => tenants[tenant]),
    );

    const sent = sentAs(steps, i);

    if (
      cmd.repeatBlock &&
      step.rows.some(
        (row) =>
          isRetryRow(row) &&
          row.status === "failed" &&
          step.awaitedRetries.includes(row.subject_id),
      )
    ) {
      states.add(REPEATED_BLOCK);
    }

    if (
      cmd.limit === 1 &&
      step.rows.some(
        (row) =>
          row.product_area === "donations" && row.status === "dispatched",
      ) &&
      step.rows.some(
        (row) =>
          isRetryRow(row) &&
          row.status === "dead_letter" &&
          !step.awaitedRetries.includes(row.subject_id),
      )
    ) {
      states.add(BLOCKED_WORK_COMPLETED);
    }

    let failed =
      cmd.inboxFault !== undefined &&
      (cmd.inboxFault !== "outcome" || Boolean(cmd.deferred));

    for (const [j, call] of step.calls.entries()) {
      const inbound = entryAt(sent, j).startsWith("message:");
      const tenant = call.input.envelope.tenantId;
      const release = refused.has(tenant) || takenOver.has(tenant);
      const thrown = call.send === "throw";

      if (takenOver.has(tenant) && !refused.has(tenant)) {
        states.add(TAKEN_OVER);
      }

      if (failed) {
        states.add(WORK_AFTER_FAILURE);
      }

      if (inbound && thrown) {
        states.add(INBOUND_THROWN);
      }

      if (inbound && release) {
        states.add(INBOUND_RELEASE);
      }

      if (!inbound && release) {
        states.add(thrown ? RELEASE_AFTER_THROW : RELEASE_AFTER_SEND);
      }

      failed ||= thrown || release;
    }

    if (cmd.inboxFault === "settings") {
      states.add(SETTINGS_UNREADABLE);
    }

    if (cmd.inboxFault === "outcome" && (cmd.deferred ?? 0) > 0) {
      states.add(OUTCOME_UNRECORDED);
    }

    if (cmd.inboxFault === "messages") {
      states.add(INBOX_UNREADABLE);
    }

    if (cmd.fault === "read") {
      states.add(DUE_UNREADABLE);
    }

    if (cmd.fault === "deadLetter" && !step.storageFailed && !step.thrown) {
      states.add(NO_BATCH);
    }

    if (step.failureOperation === "deadLetter") {
      if (
        cmd.omitDeadLetterCount &&
        step.calls.some((call) => call.send === "accept")
      ) {
        states.add(COUNT_MISSING);
      }

      if (
        cmd.fault === "deadLetter" &&
        step.calls.some(
          (call) =>
            call.send === "throw" && refused.has(call.input.envelope.tenantId),
        )
      ) {
        states.add(BATCH_FAILED);
      }
    }

    const previousRows = steps[i - 1]?.rows ?? [];
    addRetryStates(states, cmd, entryAt(inbox, i).retries, step);

    if (
      previousRows.some(
        (row) =>
          row.idempotency_key.startsWith("inbound-email-route-resume/") &&
          row.status === "failed" &&
          Date.parse(row.next_attempt_at) <= step.at &&
          previousRows.some(
            (first) =>
              first.tenant_id === row.tenant_id &&
              first.subject_id === row.subject_id &&
              first.id !== row.id &&
              first.status === "dispatched",
          ),
      )
    ) {
      states.add(ROUTE_RESUME_DUE);
    }

    const kept = new Set(steps[i - 1]?.remainingClaims);

    if (
      previousRows.some(
        (row) =>
          (row.status === "pending" || row.status === "failed") &&
          kept.has(claimOf(row.tenant_id, row.subject_type, row.subject_id)),
      )
    ) {
      states.add(HELD_AFTER_REFUSAL);
    }
  }

  return states;
}

type OwedRetry = {
  email: RetryArrivals[number]["email"];
  status: "failed" | "dead_letter" | "dispatched";
  awaited: boolean;
};

const describeRetry = (id: string, status: string, awaited: boolean) =>
  `${id} ${status} ${awaited ? "awaited" : "ended"}`;

const describeRetries = (retries: OwedRetry[]) =>
  retries
    .map((retry) => describeRetry(retry.email.id, retry.status, retry.awaited))
    .sort();

const recordedRetries = (step: Step) =>
  step.rows
    .filter(isRetryRow)
    .map((row) =>
      describeRetry(
        row.subject_id,
        row.status,
        step.awaitedRetries.includes(row.subject_id),
      ),
    )
    .sort();

function reportOrder(plan: ReportPlan, steps: Step[], giftSlot?: number) {
  const inbox = inboxAt(plan);
  const held = new Set<string>();
  const waiting: InboxMessage[] = [];
  const retries: OwedRetry[] = [];
  const gift = plan[0];

  return plan.map((cmd, i) => {
    const step = steps[i];

    if (cmd.kind !== "scan" || !step) {
      return {
        sends: [],
        failed: [],
        held: [...held].sort(),
        retries: describeRetries(retries),
      };
    }

    waiting.push(...entryAt(inbox, i).messages);

    const unreleased = new Set<string>(
      [...(cmd.releaseRefused ?? []), ...(cmd.claimsTakenOver ?? [])].map(
        (tenant) => tenants[tenant],
      ),
    );

    const sends: string[] = [];
    const failed = new Set<string>();

    const handOff = (
      tenant: string,
      claim: string,
      requestId: string | undefined,
      send: string,
    ) => {
      if (cmd.send === "throw") {
        failed.add(send);
      }

      if (!unreleased.has(tenant)) {
        return;
      }

      failed.add(releaseOf(requestId));
      held.add(claim);
    };

    const before = new Set(held);

    if (cmd.inboxFault === "settings") {
      failed.add(READ_DEFERRED);
    }

    if (cmd.inboxFault === "outcome") {
      for (const settings of entryAt(inbox, i).deferred) {
        failed.add(outcomeOf(settings.id));
      }
    }

    if (cmd.inboxFault === "messages") {
      failed.add(READ_INBOX);
    } else if (cmd.fault === "read") {
      for (const message of waiting) {
        failed.add(sendOf(message.id));
      }
    } else {
      for (const message of waiting.splice(0)) {
        sends.push(`message:${message.id}`);
        handOff(
          message.tenant_id,
          claimOf(message.tenant_id, "email_inbound_message", message.id),
          step.rows.find(
            (row) =>
              row.tenant_id === message.tenant_id &&
              row.subject_type === "email_inbound_message" &&
              row.subject_id === message.id,
          )?.id,
          sendOf(message.id),
        );
      }
    }

    if (cmd.fault === "read") {
      failed.add(READ_DUE);
    }

    const arrivals = entryAt(inbox, i).retries;

    if (i === giftSlot && gift?.kind === "request") {
      const row = steps[0]?.rows.find(
        (item) => rowKey(item) === commandKey(gift),
      );

      sends.push(`request:${row?.id}`);
    }

    for (const row of cmd.fault === "read" || cmd.limit === 1
      ? []
      : (steps[i - 1]?.rows ?? [])) {
      const claim = claimOf(row.tenant_id, row.subject_type, row.subject_id);

      if (
        isRetryRow(row) ||
        (row.status !== "pending" && row.status !== "failed") ||
        Date.parse(row.next_attempt_at) > step.at
      ) {
        continue;
      }

      if (row.dispatch_attempts >= cmd.budget) {
        if (cmd.fault === "deadLetter" || cmd.omitDeadLetterCount) {
          failed.add(PARK_BATCH);
        }

        continue;
      }

      if (before.has(claim)) {
        continue;
      }

      sends.push(`request:${row.id}`);
      handOff(row.tenant_id, claim, row.id, sendOf(row.id));
    }

    const arrivedAs = (retry: OwedRetry, arrival: RetryArrival) =>
      arrivals.some(
        (item) => item.arrival === arrival && item.email.id === retry.email.id,
      );

    retries.push(
      ...arrivals.map(({ arrival, email }): OwedRetry => ({
        email,
        status: arrival === "stranded" ? "dead_letter" : "failed",
        awaited: true,
      })),
    );

    const unreadable =
      cmd.retryFault === "list" ||
      (cmd.retryFault === "lookup" && retries.some((retry) => retry.awaited));

    if (unreadable && cmd.fault !== "read") {
      failed.add(READ_ATTACHMENT_RETRIES);
    }

    for (const retry of cmd.fault === "read" || i === giftSlot ? [] : retries) {
      const id = retryRow(step, retry.email)?.id;
      const claim = retryClaim(retry.email);

      const endEmail = () => {
        if (cmd.retryFault === "end") {
          failed.add(endAttachmentRetryOf(id));
        } else {
          retry.awaited = false;
        }
      };

      if (retry.status === "dead_letter") {
        if (retry.awaited && !unreadable) {
          endEmail();
        }

        continue;
      }

      if (retry.status === "dispatched") {
        continue;
      }

      if (cmd.retryFault === "claim" || cmd.retryFault === "reschedule") {
        failed.add(endAttachmentRetryOf(id));
        continue;
      }

      if (
        (cmd.repeatBlock && cmd.fault !== "deadLetter") ||
        before.has(claim) ||
        arrivedAs(retry, "held")
      ) {
        continue;
      }

      const delivered = arrivedAs(retry, "delivered");

      if (delivered) {
        retry.status = "dispatched";
      }

      if (cmd.fault === "deadLetter") {
        failed.add(endAttachmentRetryOf(id));
      } else if (!delivered) {
        retry.status = "dead_letter";
        endEmail();
      }

      if (unreleased.has(retry.email.tenant_id)) {
        failed.add(releaseOf(id));
        held.add(claim);
      }
    }

    return {
      sends: sends.sort(),
      failed: [...failed].sort(),
      held: [...held].sort(),
      retries: describeRetries(retries),
    };
  });
}

function reportObligations(plan: ReportPlan, trace: Trace) {
  const { steps } = readRun(trace);
  const first = plan[0];
  const last = plan.at(-1);

  if (first?.kind !== "request" || last?.kind !== "scan" || last.limit !== 1) {
    return [reportOrder(plan, steps)];
  }

  const orders = plan.flatMap((cmd, i) =>
    cmd.kind === "scan" ? [reportOrder(plan, steps, i)] : [],
  );

  if (last.repeatBlock) {
    orders.push(reportOrder(plan, steps));
  }

  return orders;
}

function checkReportOrder(
  plan: History,
  steps: Step[],
  order: ReturnType<typeof reportObligations>[number],
  law: string,
) {
  for (const [i, step] of steps.entries()) {
    const owed = entryAt(order, i);

    if (entryAt(plan, i).kind !== "scan") {
      continue;
    }

    const wrong =
      differs("history", law, sentAs(steps, i).sort(), owed.sends) ??
      differs(
        "history",
        law,
        [...new Set(step.reported)].sort(),
        owed.failed,
      ) ??
      differs("history", law, recordedRetries(step), owed.retries);

    if (wrong) {
      return wrong;
    }

    if (owed.failed.length && !step.thrown) {
      return violation(
        "history",
        "a scan with a failed step ended as a success",
        law,
      );
    }

    if (!owed.failed.length && step.thrown) {
      return violation(
        "history",
        `a scan with no failed step ended in error: ${step.thrown}`,
        law,
      );
    }

    if (step.remainingClaims.some((claim) => !owed.held.includes(claim))) {
      return violation(
        "history",
        "a scan kept a claim whose release the storage accepted",
        law,
      );
    }

    if (owed.held.some((claim) => !step.remainingClaims.includes(claim))) {
      return violation(
        "history",
        "a claim the scan could not release is gone",
        law,
      );
    }
  }

  return pass;
}

function checkReport(
  plan: ReportPlan,
  trace: Trace,
  expected: ReturnType<typeof reportObligations>,
) {
  const law = "reported recovery failures";
  const incomplete = completed(trace, plan, law);

  if (incomplete) {
    return incomplete;
  }

  const { steps } = readRun(trace);
  const gift = plan[0];
  const last = plan.at(-1);

  if (gift?.kind === "request" && last?.kind === "scan" && last.limit === 1) {
    const origin = steps[0]?.rows.find(
      (row) => rowKey(row) === commandKey(gift),
    );

    const scansAfterRefusal = steps.slice(1);

    for (const step of scansAfterRefusal) {
      const row = step.rows.find((item) => item.id === origin?.id);

      if (
        !row ||
        rowKey(row) !== commandKey(gift) ||
        (row.status !== "dispatched" &&
          row.status !== "pending" &&
          row.status !== "failed")
      ) {
        return violation("history", "recovery lost the waiting gift", law);
      }

      if (step.calls.some((call) => !call.claimed)) {
        return violation(
          "history",
          "gift sent without its live work claim",
          law,
        );
      }
    }

    const previous = steps.at(-2);
    const current = steps.at(-1);

    if (
      last.repeatBlock &&
      previous &&
      current &&
      !scansAfterRefusal.some((step) => step.calls.length) &&
      current.at === previous.at &&
      isDeepStrictEqual(current.rows, previous.rows) &&
      isDeepStrictEqual(current.awaitedRetries, previous.awaitedRetries) &&
      isDeepStrictEqual(current.remainingClaims, previous.remainingClaims)
    ) {
      return violation(
        "history",
        "the same blocked ledger state recurred with the gift still due",
        law,
      );
    }
  }

  const verdicts = expected.map((order) =>
    checkReportOrder(plan, steps, order, law),
  );

  if (verdicts.every((verdict) => verdict.kind === "violation")) {
    const matchingSends = expected.findIndex((order) =>
      order.every(
        (owed, i) =>
          entryAt(plan, i).kind !== "scan" ||
          owed.sends.length === entryAt(steps, i).calls.length,
      ),
    );

    return entryAt(verdicts, Math.max(0, matchingSends));
  }

  if (last?.kind === "scan" && last.limit === 1) {
    const receipt = checkReceipt(plan, trace, scriptedOutcomes(plan));

    if (receipt.kind === "violation") {
      return { ...receipt, law };
    }
  }

  return pass;
}

function changeTrace(change: (steps: Step[]) => void) {
  return (trace: Trace) => {
    const run = structuredClone(readRun(trace));
    change(run.steps);

    return [{ checkpoint: "history", value: run }];
  };
}

const SIMULATION =
  " Sequential in-memory histories do not exercise Postgres atomicity, claim SQL, row security or Inngest's deduplication window.";

const LEDGER =
  "openspec/specs/workflow-orchestration/spec.md § Durable Work Uses Product Claims And A Shared Dispatch Ledger :: ";

const TENANT =
  "openspec/specs/workflow-orchestration/spec.md § Tenants Are Product Boundaries In Shared Workflow Infrastructure :: ";

const ENVELOPE =
  "openspec/specs/workflow-orchestration/spec.md § Workflow Events Are Identifier-Only Envelopes :: ";

const RECORD = `${
  LEDGER
}"Every request to hand work to workflow orchestration MUST be recorded in the shared product-owned workflow dispatch ledger."`;

const DEDUPE = `${
  LEDGER
}"duplicate handoffs are prevented by the ledger status and event deduplication"`;

const ISOLATION = `${TENANT}"no run can read or affect another tenant's records"`;

const IDENTIFIERS = `${
  ENVELOPE
}"Workflow events MUST use a standard schema-versioned envelope carrying tenant ID, workflow name, durable product record reference, dispatch request ID, and safe routing/audit context only."`;

const REPAIR = `${
  LEDGER
}"the dispatch recovery scan later finds the request and completes the handoff"`;

const CLAIM = `${
  LEDGER
}"Each retryable business effect MUST be guarded by a product work claim so manual replay, recovery scans, and workflow retries cannot run the same effect concurrently."`;

const OUTCOME =
  'openspec/specs/workflow-orchestration/spec.md § Workflow Orchestration Is Not The Source Of Truth :: "the workflow result is recorded back into product-owned records"';

const RESUME =
  'openspec/specs/workflow-orchestration/spec.md § Workflow Runtime Stays Rollback-Safe :: "re-enabling dispatch resumes recovery from the ledger without data loss"';

const BOUNDED =
  'docs/adr/0233-money-effect-identities-lease-and-provider-retry-window.md :: "After a fixed number of attempts a row dead-letters and raises a Mission Control task."';

const COUNTER =
  'docs/adr/0233-money-effect-identities-lease-and-provider-retry-window.md :: "Claims carry an expiry and an attempt counter"';

const EXHAUSTION =
  'openspec/specs/workflow-orchestration/spec.md § Workflow Problems Escalate By Tenant Notification Policy :: "exhausts retries and dead-letters"';

const NOT_SILENT =
  'openspec/specs/workflow-orchestration/spec.md § Workflow Problems Escalate By Tenant Notification Policy :: "rather than alerting on everything or failing silently"';

const ROUTINE =
  'openspec/specs/workflow-orchestration/spec.md § Workflow Problems Escalate By Tenant Notification Policy :: "a routine retryable failure elsewhere stays visible as operational status"';

oracleProperty({
  id: "workflow.ledger.records-intent",
  law: {
    statement:
      "For every valid tenant/key request, one durable identity precedes transport and survives subsequent commands. An unsuccessful storage operation cannot fabricate a handoff or cross a tenant boundary.",
    authority: [RECORD, DEDUPE, ISOLATION].join("\n"),
    limits: `Invalid input may be rejected before insert or leave a sanitized intent (#2999). Failed writes and unreadable conflict lookups may surface any error. Malformed single-row responses, concurrent deletion and races are outside the simulation.${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/ledger.ts#createOrReuseDispatchRequest",
  ],
  histories: dispatchHistories,
  resolve: resolveDispatch,
  model: requestedKeys,
  reached: dispatchStates,
  driver: runDispatch,
  check: checkIntent,
  calibrations: [
    {
      name: "send a known row after its conflict lookup failed",
      law: "durable intent",
      history: { constructed: "unavailable storage" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 2).calls.push({
          ...entryAt(entryAt(steps, 1).calls, 0),
          afterFailedRead: true,
        });
      }),
    },
    {
      name: "lose a row after a thrown send",
      law: "durable intent",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 4);
        const target = step.calls.find((call) => call.send === "throw")?.row;

        if (
          !target ||
          !step.rows.some((row) => rowKey(row) === rowKey(target))
        ) {
          throw new Error("the thrown send needs a durable intent");
        }

        step.rows = step.rows.filter((row) => rowKey(row) !== rowKey(target));
      }),
    },
    {
      name: "send before inserting intent",
      law: "durable intent",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        entryAt(entryAt(steps, 0).calls, 0).row = null;
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.deduplicates-handoffs",
  law: {
    statement:
      "For every recorded request, retries use one event deduplication identity distinct from other requests, and neither a repeat request nor a recovery scan sends it after the row records delivery.",
    authority: [DEDUPE, ISOLATION].join("\n"),
    limits: `The token format and executor retention period are unspecified. Immediate reuse after dead-lettering has no resend rule (#2980).${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/ledger.ts#dispatchLedgerRequest",
    "src/workflows/recovery.ts#runDispatchRecoveryScan",
  ],
  histories: dispatchHistories,
  resolve: resolveDispatch,
  model: requestedKeys,
  reached: dispatchStates,
  driver: runDispatch,
  check: checkDuplicates,
  calibrations: [
    {
      name: "resend an already delivered key",
      law: "duplicate handoff",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 3).calls.push(entryAt(entryAt(steps, 2).calls, 0));
      }),
    },
    {
      name: "repeat the same send within a command",
      law: "duplicate handoff",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 1).calls.push(entryAt(entryAt(steps, 1).calls, 0));
      }),
    },
    {
      name: "reuse another tenant's event token",
      law: "duplicate handoff",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        entryAt(entryAt(steps, 1).calls, 0).input.dedupeId = entryAt(
          entryAt(steps, 0).calls,
          0,
        ).input.dedupeId;
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.records-acceptance",
  law: {
    statement:
      "For every accepted handoff, the row records delivery and the event IDs returned by the executor, including when another writer recorded refusals on the row or parked it while the send was in flight or just before its outcome was recorded. A refusal cannot record delivery. A failed receipt write surfaces an error. Any reported result must agree with its durable record.",
    authority: [OUTCOME, RECORD, DEDUPE].join("\n"),
    limits: `Whether a dead-lettered key may be sent again is open (#2980); when it is sent and accepted, the row records it. A refused or thrown send on such a row has no prescribed record. Exact return fields and diagnostic wording are unspecified. An answer from the outcome command that is malformed, names another tenant or reports the request gone is outside the driver and held by example tests. Two interleavings are simulated: another writer records refusals on the row, and may park it, while a send is in flight, and again before each write that records the outcome. A competing delivery before a refusal is recorded preserves the rival's receipt. A lease held before the outcome is recorded is covered by example tests. The attempt count is held by workflow.ledger.counts-attempts.${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/ledger.ts#dispatchLedgerRequest",
    "src/workflows/ledger.ts#recordDispatchOutcome",
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/recovery.ts#runDispatchRecoveryScan",
  ],
  histories: dispatchHistories,
  resolve: resolveDispatch,
  model: scriptedOutcomes,
  reached: dispatchStates,
  driver: runDispatch,
  check: checkReceipt,
  calibrations: [
    {
      name: "report a rival's recorded delivery as pending",
      law: "recorded acceptance",
      history: { constructed: RIVAL_BEFORE_OUTCOME },
      corrupt: changeTrace((steps) => {
        defined(entryAt(steps, 0).answer).outcome = "pending";
      }),
    },
    {
      name: "conceal a failed outcome record after sending",
      law: "recorded acceptance",
      history: { constructed: "unavailable storage" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 3);

        if (step.failureOperation !== "update" || !step.calls.length) {
          throw new Error("the outcome record needs to fail after a send");
        }

        step.thrown = null;
        step.answer = null;
      }),
    },
    {
      name: "answer a failed outcome record with the executor's refusal alone",
      law: "recorded acceptance",
      history: { constructed: "unavailable storage" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 4);

        if (
          step.failureOperation !== "update" ||
          step.calls[0]?.send !== "refuse"
        ) {
          throw new Error("the outcome record needs to fail after a refusal");
        }

        step.thrown = null;
        step.answer = { outcome: "failed", error: EXECUTOR_REFUSAL };
      }),
    },
    {
      name: "record delivery for a fresh request without an accepted send",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 1);
        step.calls = [];
        step.answer = null;
      }),
    },
    {
      name: "return receipt IDs that the refused handoff never recorded",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        defined(entryAt(steps, 0).answer).ids = ["fake-receipt"];
      }),
    },
    {
      name: "return failed status for a recorded delivery",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        defined(entryAt(steps, 1).answer).status = "failed";
      }),
    },
    {
      name: "report delivery on a fresh pending request without sending",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 0);
        step.calls = [];
        entryAt(step.rows, 0).status = "pending";
        step.answer = { outcome: "dispatched", error: null };
      }),
    },
    {
      name: "claim a previous delivery on the first handoff",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 0).answer = {
          outcome: "already_dispatched",
          error: null,
        };
      }),
    },
    {
      name: "lose an acceptance that arrived after another writer's refusals",
      law: "recorded acceptance",
      history: { constructed: SECOND_WRITER },
      corrupt: changeTrace((steps) => {
        const row = entryAt(entryAt(steps, 0).rows, 0);
        row.status = "failed";
        row.event_ids = [];
        entryAt(steps, 0).answer = {
          outcome: "failed",
          error: "executor refused",
        };
      }),
    },
    {
      name: "return a status the row does not hold after another writer moved it before the outcome was recorded",
      law: "recorded acceptance",
      history: { constructed: SECOND_WRITER_BEFORE_RECORD },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 1);
        step.answer = {
          ...(step.answer ?? { error: null }),
          status: "pending",
        };
      }),
    },
    {
      name: "attach a failure diagnostic to a delivered result",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        defined(entryAt(steps, 1).answer).error = "executor refused";
      }),
    },
    {
      name: "leave an accepted send failed",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        defined(
          entryAt(steps, 1).rows.find((row) => row.status === "dispatched"),
        ).status = "failed";
        defined(entryAt(steps, 1).answer).status = "failed";
      }),
    },
    {
      name: "discard accepted event IDs",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        defined(
          entryAt(steps, 1).rows.find((row) => row.status === "dispatched"),
        ).event_ids = [];
        defined(entryAt(steps, 1).answer).ids = [];
      }),
    },
  ],
});

function countedRow(steps: Step[], step: number, tenant: number, key: number) {
  const row = steps[step]?.rows.find(
    (item) => rowKey(item) === keyOf(entryAt(tenants, tenant), `key-${key}`),
  );

  if (!row) {
    throw new Error("the calibration needs its request row");
  }

  return row;
}

oracleProperty({
  id: "workflow.ledger.counts-attempts",
  law: {
    statement:
      "For every refused send whose outcome is recorded on a request still awaiting delivery, pending or failed, the request's stored attempt count rises by exactly one beyond the refusals other writers recorded. No send lowers the count or raises it by more than one, and the count of a request that was not sent stays where other writers left it.",
    authority: [BOUNDED, COUNTER, EXHAUSTION].join("\n"),
    limits: `The retry budget reads the count of a request still awaiting delivery, so only a refusal recorded there must be counted. Whether a delivery, a send that threw, a refusal that finds its request parked or delivered, or an outcome whose record failed is counted is not prescribed: each may leave the count or raise it by one. The lease design of ADR-0233 counts at the claim, before the send (#2776). A rejected envelope recorded without a send may be counted once or not at all (#2999). Stored requests carry valid context. Two interleavings are simulated: another writer records refusals on the request, and may park it, while a send is in flight, and again before each write that records the outcome. The table applies the outcome command as one step; that the SQL command is atomic under concurrent writers, what it writes for each outcome on each status, and that it answers as this table does, are held on a real database by tests/unit/acceptance/issue-3013/dispatch-outcome-command.realstack.acceptance.test.ts, and through the Data API by the postgrest suite beside it.${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/ledger.ts#recordDispatchOutcome",
    "src/workflows/ledger.ts#dispatchLedgerRequest",
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/recovery.ts#runDispatchRecoveryScan",
  ],
  histories: dispatchHistories,
  resolve: resolveDispatch,
  model: scriptedOutcomes,
  reached: dispatchStates,
  driver: runDispatch,
  check: checkCounts,
  calibrations: [
    {
      name: "leave a refused send uncounted after another writer's refusals",
      law: "attempt count",
      history: { constructed: SECOND_WRITER_BEFORE_RECORD },
      corrupt: changeTrace((steps) => {
        countedRow(steps, 1, 0, 1).dispatch_attempts -= 1;
      }),
    },
    {
      name: "count an accepted send twice",
      law: "attempt count",
      history: { constructed: SECOND_WRITER_BEFORE_RECORD },
      corrupt: changeTrace((steps) => {
        countedRow(steps, 0, 0, 0).dispatch_attempts += 1;
      }),
    },
    {
      name: "forget the refusals another writer recorded during the send",
      law: "attempt count",
      history: { constructed: SECOND_WRITER },
      corrupt: changeTrace((steps) => {
        countedRow(steps, 0, 0, 0).dispatch_attempts -= 2;
      }),
    },
    {
      name: "move the count of a request that was not sent",
      law: "attempt count",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        countedRow(steps, 1, 0, 0).dispatch_attempts += 1;
      }),
    },
    {
      name: "count a rejected envelope twice",
      law: "attempt count",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        const row = countedRow(steps, 5, 1, 1);
        row.dispatch_attempts = Math.max(row.dispatch_attempts, 1) + 1;
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.sends-recorded-envelope",
  law: {
    statement:
      "For every send, the event identifies the originating tenant, workflow, subject and request, and carries the schema version and safe routing context recorded for that handoff.",
    authority: [IDENTIFIERS, RECORD, ISOLATION].join("\n"),
    limits: `The grammar uses schema version one, synthetic identifiers and scalar routing context. Empty and omitted context denote the same envelope. Valid supplied routing fields come from the originating request, including when the row is recovered. The stored receipt decision carries product intent and a reason, neither of which routes the event. The check covers the handoff, not the SQL that authorizes the copy.${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/ledger.ts#dispatchLedgerRequest",
  ],
  histories: recordedEnvelopeHistories,
  resolve: resolveRecordedEnvelope,
  model: firstRequests,
  reached: envelopeStates,
  driver: runDispatch,
  check: checkEnvelopes,
  calibrations: [
    {
      name: "forward the copy decision as routing context",
      law: "row envelope",
      history: { constructed: "stored routing fields" },
      corrupt: changeTrace((steps) => {
        const call = entryAt(defined(steps.at(-2)).calls, 0);
        call.input.envelope.context = { intent: "copy" };
      }),
    },
    {
      name: "fabricate matching stored and sent routes",
      law: "row envelope",
      history: { constructed: "stored routing fields" },
      corrupt: changeTrace((steps) => {
        const call = entryAt(defined(steps.at(-1)).calls, 0);
        defined(call.row).context = { partition: 97 };
        call.input.envelope.context = { partition: 97 };
      }),
    },
    {
      name: "send another tenant's envelope",
      law: "row envelope",
      history: { constructed: "stored routing fields" },
      corrupt: changeTrace((steps) => {
        entryAt(defined(steps.at(-1)).calls, 0).input.envelope.tenantId =
          tenants[1];
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.rejects-prohibited-payload",
  law: {
    statement:
      "For every request containing generated prohibited content, new or read from storage, the handoff rejects it before sending and reports rejection for an undelivered request, without copying that content into writes, diagnostics or later sends.",
    authority: [
      IDENTIFIERS,
      `${ENVELOPE}"the envelope validator rejects the event before dispatch"`,
      `${ENVELOPE}"the rejection is observable in tests and error reporting"`,
    ].join("\n"),
    limits: `The validator observes key families, size and structure: the meaning of an opaque scalar under a neutral key (including a signed URL, a secret, payment detail, email body, rendered text or encoded bytes) is indistinguishable from routing text; #2998 asks whether values are inspected. A key that names a signed URL is generated in three spellings (signedUrl, presignedLink and signedDownloadUrl) and must be rejected. Which further spellings name one is the validator's own rule, held by its example tests. A small flat full record or CRM projection with neutral scalar keys has no record-type discriminator here. Already-delivered duplicates can suppress the rejection diagnostic (#3001). Storage and future dispatch of sanitized intent are undecided (#2999).${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/ledger.ts#dispatchLedgerRequest",
  ],
  histories: payloadHistories,
  resolve: resolvePayload,
  model: prohibitedAt,
  reached: payloadStates,
  driver: runDispatch,
  check: checkPayload,
  calibrations: [
    {
      name: "substitute an unrelated exception for validation rejection",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 5);
        step.validationRejected = false;
        step.answer = null;
        step.thrown = "Error: unexpected failure";
      }),
    },
    {
      name: "conceal the storage error on a prohibited request",
      law: "rejected content",
      history: { fixed: "storage unavailable for a prohibited request" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 0);
        step.storageFailed = true;
        step.failureOperation = "insert";
        step.validationRejected = false;
        step.answer = null;
        step.thrown = null;
      }),
    },
    {
      name: "report only validation when the prohibited request insert fails",
      law: "rejected content",
      history: { fixed: "storage unavailable for a prohibited request" },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 0);
        const rejection = entryAt(steps, 1);

        if (!rejection.validationRejected || !signaled(rejection)) {
          throw new Error("the healthy insert needs a validation diagnostic");
        }

        step.storageFailed = true;
        step.failureOperation = "insert";
        step.validationRejected = true;
        step.answer = rejection.answer && { error: rejection.answer.error };
        step.thrown = rejection.thrown;
      }),
    },
    {
      name: "return the rejected body only in the fresh request context",
      law: "rejected content",
      history: { fixed: "reject emailBody before and after storage" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 0).returnedContext = { emailBody: marker };
      }),
    },
    {
      name: "return prohibited content only in scan diagnostics",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 6).scanAnswer = { error: marker };
      }),
    },
    {
      name: "return prohibited content only in the returned request's diagnostics",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        defined(entryAt(steps, 5).answer).diagnostics = {
          code: null,
          message: marker,
        };
      }),
    },
    {
      name: "persist rejected content in a transient write",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 5).writes.push({ context: { clientSecret: marker } });
      }),
    },
    {
      name: "dispatch a rejected request immediately",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 5).calls.push(entryAt(entryAt(steps, 1).calls, 0));
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.recovers-eligible-requests",
  law: {
    statement:
      "For every due outstanding money-area handoff, recovery retries under its tenant and subject claim, including pending work after interruption or disabled dispatch. It releases acquired claims after acceptance, refusal or exception and skips delivered, future, held or exhausted work. Refusals another writer records on a request during a send count toward its budget.",
    authority: [
      REPAIR,
      RESUME,
      CLAIM,
      ISOLATION,
      DEDUPE,
      EXHAUSTION,
      BOUNDED,
    ].join("\n"),
    limits: `The caller supplies a budget and sufficient batch capacity. An exhausted, externally held row may dead-letter now or after release. The law leaves backoff, scan order and counters, continuation after a thrown send, business effects and notifications open. Storage errors may surface in any form. Malformed claim RPC responses outside the SQL success/ID pairing are excluded. One interleaving is simulated: another writer records refusals on a request while its send is in flight. A competing delivery after selection for dead letter survives the batch update. Other races are outside.${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/recovery.ts#runDispatchRecoveryScan",
    "src/workflows/ledger.ts#dispatchLedgerRequest",
  ],
  histories: recoveryHistories,
  resolve: resolveRecovery,
  model: recoveryObligations,
  reached: recoveryStates,
  driver: runDispatch,
  check: checkRecovery,
  calibrations: [
    {
      name: "discard the rival receipt after parking",
      law: "claimed bounded recovery",
      history: { constructed: RIVAL_BEFORE_PARK },
      corrupt: changeTrace((steps) => {
        const step = defined(steps.find((item) => item.rivalDelivery));
        defined(
          step.rows.find((row) => row.id === step.rivalDelivery),
        ).event_ids = [];
      }),
    },
    {
      name: "retry an exhausted request forever",
      law: "claimed bounded recovery",
      history: { constructed: "claims and the last attempt" },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 4).calls.push(entryAt(entryAt(steps, 2).calls, 0));
      }),
    },
    {
      name: "forget the refusals another writer recorded",
      law: "claimed bounded recovery",
      history: { constructed: SECOND_WRITER_BUDGET },
      corrupt: changeTrace((steps) => {
        defined(
          entryAt(steps, 2).rows.find((row) => row.status === "dead_letter"),
        ).status = "failed";
        entryAt(steps, 2).calls.push({
          ...entryAt(entryAt(steps, 0).calls, 0),
          claimed: true,
        });
      }),
    },
    {
      name: "send after acquiring another subject's claim",
      law: "claimed bounded recovery",
      history: { constructed: "claims and the last attempt" },
      corrupt: changeTrace((steps) => {
        entryAt(entryAt(steps, 2).calls, 0).claimed = false;
      }),
    },
    {
      name: "leave a refused handoff in a status the scan never reads",
      law: "claimed bounded recovery",
      history: { constructed: "claims and the last attempt" },
      corrupt: changeTrace((steps) => {
        const row = entryAt(steps, 0).rows.find(
          (item) => item.status === "failed" || item.status === "pending",
        );

        if (!row) {
          throw new Error("the refused handoff needs an unhandled row");
        }

        row.status = "processing";
      }),
    },
  ],
});

const reportedOf = (step: Step) => {
  if (!step.reported) {
    throw new Error("the calibration needs a failed scan");
  }

  return step.reported;
};

oracleProperty({
  id: "workflow.ledger.reports-recovery-failures",
  law: {
    statement:
      "For every recovery scan, a step that fails for a cause other than a row's own refusal does not pass silently: the scan does not end as a success, and its report tells each such step apart from the others by what the step attempted and by the request, message or settings record it concerns, or by the list it could not read or update. Those steps are a thrown handoff, a claim release that did not succeed, an unreadable inbox, deferred inbox list or due queue, a deferred inbox outcome that was not recorded, a batch of exhausted requests whose update could not be confirmed, an unreadable list of retrying attachments, and an exhausted attachment retry whose claim could not be asked for or whose request or email could not be updated, and the report names no other step. An email stops awaiting its attachment retry once that request is dead, and only then: a retry another worker holds or has delivered keeps its record. After a failed step the scan still sends every due request and waiting message within its capacity. A due gift can go first or wait behind an exhausted retry. Recovery must not cycle through the same blocked state while the gift remains due. It sends the gift once under its live claim, records its receipt and ends the retry once unblocked. The scan keeps no claim whose release succeeded, and it ends as a success when no step failed.",
    authority: [
      NOT_SILENT,
      ROUTINE,
      RECORD,
      CLAIM,
      REPAIR,
      DEDUPE,
      ISOLATION,
      BOUNDED,
      OUTCOME,
    ].join("\n"),
    limits: `No accepted text says how the report is carried. The driver reads the list the scan's error carries and turns each entry into the step and the record it names, so the operation and field names, how often an entry repeats, the order of the entries and anything an entry adds beyond its step and record are open here. The examples in tests/unit/packages/api/workflows/dispatch-recovery-ledger.test.ts pin that form: one entry per failed step, in the order the scan meets them, under the names the recovery cron's failed step shows. The scan counters and log lines are open. Payloads are valid and no other writer moves a row outside an attachment retry, so a refused release is owed once per send and once per attachment retry the scan claimed. The deferred inbox's own recovery is outside: its stored key cannot be read, so recovery records an incomplete outcome without calling the mail provider; listing, storing and dispatching recovered mail are checked in tests/unit/packages/api/workflows/work-claims-recovery.test.ts. A claim whose release failed stays held for the rest of the history because the table does not expire claims. Messages arrive between commands, and a scan that meets them writes one millisecond after its own instant, as the database clock runs after a scan starts. A single-row scan can select either due row, including on arrival. Two subsequent unblocked scans have capacity for both. Separate histories repeat the same blockage with no new work. The cycle witness assumes a deterministic scan whose scheduling state is in the ledger, with the same clock and external claims. It sets no priority or deadline and cannot establish progress through an unbounded sequence of different states. A separate single-row history checks a failed reschedule without a gift. Other histories have capacity for every due row. A retry arrives already exhausted or already dead. Outside the repeated blockage another worker holds or delivers it only in the scan it arrives in. A staff handoff that was accepted without a record on the request is outside. A batch fault uses a one-attempt budget, and it also refuses the update of an attachment retry's request. The report identifies the failed batch as one operation, without attributing a write to any individual exhausted request.${
      SIMULATION
    }`,
  },
  owns: [
    "src/workflows/recovery.ts#runDispatchRecoveryScan",
    "src/workflows/ledger.ts#dispatchWithWorkClaim",
    "src/workflows/attachment-retry-recovery.ts#parkAttachmentRetry",
    "src/workflows/attachment-retry-recovery.ts#yieldQueuePosition",
  ],
  histories: reportHistories,
  resolve: resolveReport,
  model: reportObligations,
  reached: reportStates,
  driver: runDispatch,
  check: checkReport,
  calibrations: [
    {
      name: "lose a waiting handoff behind a held attachment retry",
      law: "reported recovery failures",
      history: { constructed: HELD_WITH_GIFT },
      corrupt: changeTrace((steps) => {
        for (const step of steps.slice(1)) {
          step.calls = step.calls.filter(
            (call) => call.row?.product_area !== "donations",
          );
        }
      }),
    },
    {
      name: "send the waiting gift without its live claim",
      law: "reported recovery failures",
      history: { constructed: HELD_WITH_GIFT },
      corrupt: changeTrace((steps) => {
        const [gift] = steps.slice(1).flatMap((step) => step.calls);
        defined(gift).claimed = false;
      }),
    },
    {
      name: "return to the same blocked state with the gift still due",
      law: "reported recovery failures",
      history: { constructed: STILL_HELD },
      corrupt: changeTrace((steps) => {
        const gift = entryAt(entryAt(steps, 0).rows, 0);
        const retry = defined(entryAt(steps, 1).rows.find(isRetryRow));

        for (const step of steps.slice(1)) {
          step.calls = [];
          step.rows = structuredClone([gift, retry]);
        }
      }),
    },
    {
      name: "send the waiting gift twice",
      law: "reported recovery failures",
      history: { constructed: UNCLAIMED_WITH_GIFT },
      corrupt: changeTrace((steps) => {
        const slots = steps.slice(1);
        const [gift] = slots.flatMap((step) => step.calls);
        const other = defined(slots.find((step) => !step.calls.length));
        other.calls.push(defined(gift));
      }),
    },
    {
      name: "lose the accepted gift receipt after a blocked retry",
      law: "reported recovery failures",
      history: { constructed: HELD_WITH_GIFT },
      corrupt: changeTrace((steps) => {
        const last = defined(steps.at(-1));

        const gift = defined(
          last.rows.find((row) => row.product_area === "donations"),
        );

        gift.event_ids = [];
      }),
    },
    {
      name: "leave the exhausted retry waiting after its claim becomes available",
      law: "reported recovery failures",
      history: { constructed: UNCLAIMED_WITH_GIFT },
      corrupt: changeTrace((steps) => {
        const last = defined(steps.at(-1));
        const retry = defined(last.rows.find(isRetryRow));
        retry.status = "failed";
        last.awaitedRetries.push(retry.subject_id);
      }),
    },
    {
      name: "end the email of a retry another worker still holds",
      law: "reported recovery failures",
      history: { constructed: RETRY_ENDED },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 1);

        const row = defined(
          step.rows.find(
            (item) => isRetryRow(item) && item.status === "failed",
          ),
        );

        step.awaitedRetries.splice(
          step.awaitedRetries.indexOf(row.subject_id),
          1,
        );
      }),
    },
    {
      name: "leave an email awaiting a dead retry without a report",
      law: "reported recovery failures",
      history: { constructed: RETRY_ENDED },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 1);

        const row = defined(
          step.rows.find(
            (item) => isRetryRow(item) && item.status === "dead_letter",
          ),
        );

        step.awaitedRetries.push(row.subject_id);
      }),
    },
    {
      name: "drop the attachment retry whose email could not be updated from the report",
      law: "reported recovery failures",
      history: { constructed: RETRY_UNENDED },
      corrupt: changeTrace((steps) => {
        const step = entryAt(steps, 1);
        step.reported = reportedOf(step).slice(1);
      }),
    },
    {
      name: "drop the due route resume after a deferred inbox read fails",
      law: "reported recovery failures",
      history: { constructed: ROUTE_RESUME_DUE },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 2).calls = [];
      }),
    },
    {
      name: "replace the previous failures with the batch error",
      law: "reported recovery failures",
      history: { constructed: BATCH_FAILED },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 3).reported = [PARK_BATCH];
      }),
    },
    {
      name: "report a failed batch when no request was exhausted",
      law: "reported recovery failures",
      history: { constructed: NO_BATCH },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 1).thrown = "unexpected batch failure";
        entryAt(steps, 1).reported = [PARK_BATCH];
      }),
    },
    {
      name: "drop the refused release of a thrown handoff",
      law: "reported recovery failures",
      history: {
        constructed: "thrown handoffs whose claim release is refused",
      },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 3).reported = reportedOf(entryAt(steps, 3)).filter(
          (step) => !step.startsWith(releaseOf("")),
        );
      }),
    },
    {
      name: "stop the scan after its first failed handoff",
      law: "reported recovery failures",
      history: {
        constructed: "thrown handoffs whose claim release is refused",
      },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 3).calls = entryAt(steps, 3).calls.slice(0, 1);
      }),
    },
    {
      name: "keep a claim whose release succeeded",
      law: "reported recovery failures",
      history: {
        constructed: "thrown handoffs whose claim release is refused",
      },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 3).remainingClaims.push(
          claimOf(tenants[1], "outbox", "subject-1"),
        );
      }),
    },
    {
      name: "name the message instead of its request in a refused inbound release",
      law: "reported recovery failures",
      history: { constructed: "inbound handoffs that throw" },
      corrupt: changeTrace((steps) => {
        for (const step of steps) {
          const inbound = step.rows.find(
            (row) =>
              row.subject_type === "email_inbound_message" &&
              step.reported?.includes(releaseOf(row.id)),
          );

          if (!inbound) {
            continue;
          }

          const index = reportedOf(step).indexOf(releaseOf(inbound.id));
          reportedOf(step)[index] = releaseOf(inbound.subject_id);

          return;
        }

        throw new Error("the calibration needs a refused inbound release");
      }),
    },
    {
      name: "report the unreadable deferred inbox list as an unreadable inbox",
      law: "reported recovery failures",
      history: { constructed: SETTINGS_UNREADABLE },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 2).reported = [READ_INBOX];
      }),
    },
    {
      name: "end the scan as a success after a deferred outcome was not recorded",
      law: "reported recovery failures",
      history: { constructed: OUTCOME_UNRECORDED },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 1).reported = null;
        entryAt(steps, 1).thrown = null;
      }),
    },
    {
      name: "report a row's own refusal as a failed step",
      law: "reported recovery failures",
      history: {
        constructed: "finished handoffs whose claim release is refused",
      },
      corrupt: changeTrace((steps) => {
        const call = defined(
          entryAt(steps, 4).calls.find((item) => item.send === "refuse"),
        );

        entryAt(steps, 4).reported = [
          ...(entryAt(steps, 4).reported ?? []),
          sendOf(call.input.envelope.dispatchRequestId),
        ];
      }),
    },
    {
      name: "end a scan in error with nothing to report",
      law: "reported recovery failures",
      history: { constructed: INBOX_UNREADABLE },
      corrupt: changeTrace((steps) => {
        entryAt(steps, 2).reported = [];
        entryAt(steps, 2).thrown = "the scan ended in error";
      }),
    },
  ],
});
