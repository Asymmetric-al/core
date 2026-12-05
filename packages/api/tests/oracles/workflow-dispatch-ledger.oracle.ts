import {
  differs,
  oracleProperty,
  pass,
  violation,
  type Observation,
} from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

import { WorkflowLedgerTable } from "./workflow-ledger-table";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
  type CreateDispatchRequestInput,
  type WorkflowDispatchRequestRow,
} from "../../src/workflows/ledger";
import { runDispatchRecoveryScan } from "../../src/workflows/recovery";

import type {
  WorkflowDispatchInput,
  WorkflowDispatchResult,
} from "../../src/workflows/dispatch";

const tenants = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
] as const;
const payloads = [
  "empty",
  "routing",
  "emailBody",
  "renderedHtml",
  "clientSecret",
  "bankAccount",
  "attachmentBytes",
  "document",
  "rawPayload",
] as const;
type Payload = (typeof payloads)[number];
type Send = "accept" | "refuse" | "throw";
type Request = {
  kind: "request";
  preexisting?: boolean;
  area?: "donations";
  tenant: number;
  key: number;
  payload: Payload;
  variant: number;
  send: Send;
};
type Scan = {
  when: "current" | "due";
  kind: "scan";
  budget: number;
  held: number;
  delay: number;
  send: Send;
};
type Command = Request | Scan;
type History = Command[];
type Row = WorkflowDispatchRequestRow;
type Call = {
  input: WorkflowDispatchInput;
  row: Row | null;
  claimed: boolean;
  send: Send;
  ids: string[];
};
type Step = {
  rows: Row[];
  calls: Call[];
  writes: object[];
  answer: {
    id: string;
    tenant: string;
    key: string;
    ids: string[];
    outcome: string;
    error: string | null;
  } | null;
};
type Run = { steps: Step[]; crash?: string };
type Trace = readonly Observation[];

const marker = "synthetic-prohibited-content";
const forbidden = (payload: Payload) =>
  payload !== "empty" && payload !== "routing";
const request = (
  tenant = 0,
  key = 0,
  send: Send = "accept",
  payload: Payload = "routing",
  variant = 0,
): Request => ({ kind: "request", tenant, key, send, payload, variant });
const scan = (
  budget = 3,
  send: Send = "accept",
  held = -1,
  delay = 0,
): Scan => ({ kind: "scan", when: "due", budget, send, held, delay });

const sendChoice = fc.constantFrom<Send>("accept", "refuse", "throw");
const requests: fc.Arbitrary<Request> = fc.record({
  kind: fc.constant("request"),
  tenant: fc.integer({ min: 0, max: 1 }),
  key: fc.integer({ min: 0, max: 2 }),
  send: sendChoice,
  payload: fc.constantFrom(...payloads),
  variant: fc.integer({ min: 0, max: 2 }),
});
const scans: fc.Arbitrary<Scan> = fc.record({
  when: fc.constantFrom("current", "due"),
  kind: fc.constant("scan"),
  budget: fc.integer({ min: 1, max: 4 }),
  send: sendChoice,
  held: fc.integer({ min: -1, max: 1 }),
  delay: fc.integer({ min: 0, max: 60_000 }),
});
const retries = (base: Request): History => [
  { ...base, payload: "routing", send: "refuse" },
  scan(1),
  { ...base, payload: "empty", send: "accept" },
];
const histories: fc.Arbitrary<History> = fc.oneof(
  fc.array(fc.oneof(requests, scans), { minLength: 1, maxLength: 8 }),
  requests.map(retries),
);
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
  ];
};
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
  fixedSeeds: [20261204],
  bases: 1,
  states: [...declared, "prohibited duplicate after delivery"],
  constructed: [
    {
      name: "handoffs across two tenants",
      enters: declared,
      build: mainHistory,
    },
    {
      name: "prohibited duplicate of a delivered key",
      enters: ["prohibited duplicate after delivery"],
      build: (): History => [
        request(),
        request(0, 0, "refuse", "emailBody"),
        scan(),
        request(0, 0, "accept", "empty"),
      ],
    },
  ],
};

const epoch = 1_800_000_000_000;
function resolveDispatch(history: History) {
  return history;
}
function keyOf(tenant: string, key: string) {
  return tenant + "/" + key;
}
function requestInput(command: Request): CreateDispatchRequestInput {
  const context: Row["context"] =
    command.payload === "empty"
      ? {}
      : command.payload === "routing"
        ? {
            partition: command.variant,
            active: true,
            origin: "manual",
            page: null,
          }
        : { [command.payload]: marker };
  return {
    tenantId: tenants[command.tenant]!,
    idempotencyKey: "key-" + command.key,
    productArea: command.area ?? "email",
    workflowName: (command.area ?? "email") + "/process-" + command.key,
    subject: { type: "outbox", id: "subject-" + command.key },
    context,
  };
}
const rowKey = (row: Row) => keyOf(row.tenant_id, row.idempotency_key);
const commandKey = (cmd: Request) =>
  keyOf(tenants[cmd.tenant]!, "key-" + cmd.key);

async function runDispatch(
  plan: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const table = new WorkflowLedgerTable();
  const client = table.client();
  const steps: Step[] = [];
  let clock = epoch;
  let receipt = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (const command of plan) {
      let scanTime = clock;
      if (command.kind === "scan" && command.when === "due")
        scanTime =
          Math.max(
            clock,
            ...table.rows.map((row) => Date.parse(row.next_attempt_at)),
          ) + command.delay;
      vi.setSystemTime(clock);
      table.now = new Date(clock).toISOString();
      table.held =
        command.kind === "scan" && command.held >= 0
          ? tenants[command.held] + "/outbox/subject-0"
          : null;
      const calls: Call[] = [];
      const injected = new Error("scripted transport exception");
      const dispatcher = async (
        input: WorkflowDispatchInput,
      ): Promise<WorkflowDispatchResult> => {
        const row = table.rows.find(
          (item) => item.id === input.envelope.dispatchRequestId,
        );
        const ids =
          command.send === "accept"
            ? ["event-" + ++receipt, "ack-" + receipt]
            : [];
        calls.push({
          input: structuredClone(input),
          row: structuredClone(row ?? null),
          send: command.send,
          ids,
          claimed:
            row !== undefined &&
            table.claims.has(
              [row.tenant_id, row.subject_type, row.subject_id].join("/"),
            ),
        });
        if (command.send === "throw") throw injected;
        return {
          dispatched: command.send === "accept",
          eventIds: [...ids],
          error: command.send === "refuse" ? "executor refused" : null,
        };
      };
      let answer: Step["answer"] = null;
      try {
        if (command.kind === "request") {
          const input = requestInput(command);
          const result = command.preexisting
            ? await dispatchLedgerRequest(
                { client, dispatcher },
                mapWorkflowDispatchRequestRow(table.seedStored(input)),
              )
            : await requestWorkflowDispatch({ client, dispatcher }, input);
          answer = {
            id: result.request.id,
            tenant: result.request.tenantId,
            key: result.request.idempotencyKey,
            ids: result.request.eventIds,
            outcome: result.outcome,
            error: result.error,
          };
        } else {
          await runDispatchRecoveryScan(
            { client, dispatcher },
            { now: new Date(scanTime), maxAttempts: command.budget },
          );
        }
      } catch (error) {
        if (error !== injected) throw error;
      }
      table.assertComplete();
      clock = scanTime;
      steps.push({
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
  if (trace.length !== 1 || trace[0]?.checkpoint !== "history")
    return { steps: [], crash: "missing history" };
  return trace[0].value as Run;
}
function completed(trace: Trace, plan: History, law: string) {
  const { steps, crash } = readRun(trace);
  return crash
    ? violation("history", crash, law)
    : differs("history", law, steps.length, plan.length);
}
function dispatchStates(plan: History, trace: Trace) {
  const states = new Set<string>();
  const requested = new Set<string>();
  const { steps } = readRun(trace);
  for (const [i, step] of steps.entries()) {
    const cmd = plan[i]!;
    if (cmd.kind === "request") {
      const key = commandKey(cmd);
      if (
        forbidden(cmd.payload) &&
        !step.calls.length &&
        steps[i - 1]?.rows.some(
          (row) => rowKey(row) === key && row.status === "dispatched",
        )
      )
        states.add("prohibited duplicate after delivery");
      if (requested.has(key) && step.rows.some((row) => rowKey(row) === key))
        states.add("repeated key");
      requested.add(key);
      if (
        forbidden(cmd.payload) &&
        step.calls.length === 0 &&
        step.answer?.outcome === "failed"
      )
        states.add("rejected payload");
    }
    if (
      step.rows.some((a) =>
        step.rows.some(
          (b) =>
            a.tenant_id !== b.tenant_id &&
            a.idempotency_key === b.idempotency_key,
        ),
      )
    )
      states.add("same key across tenants");
    if (step.calls.some((call) => call.send === "throw"))
      states.add("thrown send");
    if (
      cmd.kind === "scan" &&
      step.calls.some(
        (call) =>
          call.send === "accept" &&
          step.rows.some(
            (row) => row.id === call.row?.id && row.status === "dispatched",
          ),
      )
    )
      states.add("accepted recovery");
    if (step.rows.some((row) => row.status === "dead_letter"))
      states.add("dead letter");
  }
  return states;
}

function requestedKeys(plan: History) {
  const keys = new Set<string>();
  return plan.map((cmd) => {
    if (cmd.kind === "request") keys.add(commandKey(cmd));
    return [...keys].sort();
  });
}
function checkIntent(plan: History, trace: Trace, expected: string[][]) {
  const law = "durable intent";
  const incomplete = completed(trace, plan, law);
  if (incomplete) return incomplete;
  const ids = new Map<string, string>();
  for (const [i, step] of readRun(trace).steps.entries()) {
    const cmd = plan[i]!;
    const wrong = differs(
      "history",
      law,
      step.rows.map(rowKey).sort(),
      expected[i],
    );
    if (wrong) return wrong;
    for (const row of step.rows) {
      const key = rowKey(row);
      if (ids.has(key) && ids.get(key) !== row.id)
        return violation(
          "history",
          "a repeated key replaced its durable request",
          law,
        );
      ids.set(key, row.id);
    }
    if (
      step.calls.some(
        (call) =>
          !call.row ||
          !expected[i]?.includes(rowKey(call.row)) ||
          (cmd.kind === "request" && rowKey(call.row) !== commandKey(cmd)),
      )
    )
      return violation("history", "send preceded its own durable intent", law);
    if (
      cmd.kind === "request" &&
      step.answer &&
      (ids.get(commandKey(cmd)) !== step.answer.id ||
        keyOf(step.answer.tenant, step.answer.key) !== commandKey(cmd))
    )
      return violation("history", "caller received another key's request", law);
  }
  return pass;
}

function firstRequests(plan: History) {
  const first = new Map<string, Request>();
  for (const cmd of plan)
    if (cmd.kind === "request" && !first.has(commandKey(cmd)))
      first.set(commandKey(cmd), cmd);
  return Object.fromEntries(first);
}
function checkEnvelopes(
  plan: History,
  trace: Trace,
  first: Record<string, Request>,
) {
  const law = "row envelope";
  const incomplete = completed(trace, plan, law);
  if (incomplete) return incomplete;
  for (const step of readRun(trace).steps)
    for (const { input, row } of step.calls) {
      if (!row || !first[rowKey(row)])
        return violation("history", "envelope has no originating request", law);
      const origin = requestInput(first[rowKey(row)]!);
      const expected = {
        tenantId: origin.tenantId,
        workflowName: origin.workflowName,
        subject: origin.subject,
        schemaVersion: 1,
        dispatchRequestId: row.id,
      };
      const stored = {
        tenantId: row.tenant_id,
        workflowName: row.workflow_name,
        subject: { type: row.subject_type, id: row.subject_id },
        schemaVersion: row.schema_version,
        dispatchRequestId: row.id,
      };
      const { context, ...envelope } = input.envelope;
      const wrong =
        differs("history", law, stored, expected) ??
        differs("history", law, envelope, expected) ??
        differs("history", law, input.name, origin.workflowName) ??
        differs("history", law, context ?? {}, row.context);
      if (wrong) return wrong;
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
  fixedSeeds: [20261204],
  bases: 1,
  states: ["new payload rejected", "stored payload rejected"],
  constructed: [
    {
      name: "new and previously stored content",
      enters: ["new payload rejected", "stored payload rejected"],
      build: (base: PayloadHistory): PayloadHistory => ({
        commands: mainHistory(base.commands),
        payload: "attachmentBytes",
      }),
    },
  ],
};
const recordedEnvelopeHistories = {
  ...payloadHistories,
  states: ["stored routing context"],
  constructed: [
    {
      name: "stored routing fields",
      enters: ["stored routing context"],
      build: (base: PayloadHistory): PayloadHistory => ({
        commands: base.commands,
        payload: "routing",
      }),
    },
  ],
};
function envelopeStates(plan: History, trace: Trace) {
  const stored = readRun(trace).steps.at(-1)?.calls[0];
  const cmd = plan.at(-1);
  return cmd?.kind === "request" &&
    cmd.preexisting &&
    stored?.row &&
    Object.keys(stored.row.context).length
    ? ["stored routing context"]
    : [];
}
function resolvePayload(history: PayloadHistory): History {
  return [
    ...history.commands,
    { ...request(0, 3, "accept", history.payload), preexisting: true },
  ];
}
function payloadStates(plan: History, trace: Trace) {
  const reached = new Set<string>();
  for (const [i, step] of readRun(trace).steps.entries()) {
    const command = plan[i]!;
    if (
      command.kind === "request" &&
      forbidden(command.payload) &&
      step.answer?.outcome === "failed" &&
      !step.calls.length
    )
      reached.add(
        command.preexisting
          ? "stored payload rejected"
          : "new payload rejected",
      );
  }
  return reached;
}
function prohibitedAt(plan: History) {
  return plan.map((cmd) => cmd.kind === "request" && forbidden(cmd.payload));
}
function checkPayload(plan: History, trace: Trace, rejected: boolean[]) {
  const law = "rejected content";
  const incomplete = completed(trace, plan, law);
  if (incomplete) return incomplete;
  for (const [i, step] of readRun(trace).steps.entries()) {
    const cmd = plan[i]!;
    const prior = readRun(trace).steps[i - 1]?.rows ?? [];
    if (rejected[i] && cmd.kind === "request") {
      if (step.calls.length !== 0)
        return violation(
          "history",
          "rejected request reached the dispatcher",
          law,
        );
      const delivered = prior.some(
        (row) => rowKey(row) === commandKey(cmd) && row.status === "dispatched",
      );
      if (
        !delivered &&
        (step.answer?.outcome !== "failed" ||
          !step.answer.error?.trim() ||
          step.rows.some(
            (row) =>
              rowKey(row) === commandKey(cmd) && row.status === "dispatched",
          ))
      )
        return violation(
          "history",
          "prohibited envelope was not reported as rejected",
          law,
        );
    }
    const writtenRows =
      cmd.kind === "request" && cmd.preexisting
        ? step.rows.filter((row) => rowKey(row) !== commandKey(cmd))
        : step.rows;
    if (
      JSON.stringify([
        writtenRows,
        step.writes,
        step.calls,
        step.answer,
      ]).includes(marker)
    )
      return violation(
        "history",
        "prohibited content reached storage, caller diagnostics or transport",
        law,
      );
  }
  return pass;
}
function scriptedOutcomes(plan: History) {
  return plan.map((cmd) => cmd.send);
}
function checkReceipt(plan: History, trace: Trace, outcomes: Send[]) {
  const law = "recorded acceptance";
  const incomplete = completed(trace, plan, law);
  if (incomplete) return incomplete;
  for (const [i, step] of readRun(trace).steps.entries())
    for (const call of step.calls) {
      if (
        outcomes[i] !== "accept" ||
        (plan[i]?.kind === "request" && call.row?.status === "dead_letter")
      )
        continue;
      const row = step.rows.find(
        (item) => item.id === call.input.envelope.dispatchRequestId,
      );
      const immediate = plan[i]?.kind === "request";
      const wrong = differs(
        "history",
        law,
        {
          status: row?.status,
          eventIds: row?.event_ids,
          ...(immediate && {
            caller: step.answer?.outcome,
            callerEventIds: step.answer?.ids,
          }),
        },
        {
          status: "dispatched",
          eventIds: call.ids,
          ...(immediate && { caller: "dispatched", callerEventIds: call.ids }),
        },
      );
      if (wrong) return wrong;
    }
  return pass;
}
function checkDuplicates(plan: History, trace: Trace, expected: string[][]) {
  const law = "duplicate handoff";
  const incomplete = completed(trace, plan, law);
  if (incomplete) return incomplete;
  const delivered = new Set<string>();
  const tokens = new Map<string, string>();
  const keys = new Map<string, string>();
  for (const [i, step] of readRun(trace).steps.entries()) {
    for (const call of step.calls) {
      if (!call.row)
        return violation("history", "send without a request row", law);
      const key = rowKey(call.row);
      if (!expected[i]!.includes(key))
        return violation(
          "history",
          "dedupe identity has no requested key",
          law,
        );
      if (delivered.has(key) || call.row.status === "dispatched")
        return violation("history", "sent a delivered request again", law);
      const token = call.input.dedupeId;
      if (
        !token ||
        (tokens.has(key) && tokens.get(key) !== token) ||
        (keys.has(token) && keys.get(token) !== key)
      )
        return violation(
          "history",
          "handoff deduplication identity changed or collided",
          law,
        );
      tokens.set(key, token);
      keys.set(token, key);
    }
    for (const row of step.rows)
      if (row.status === "dispatched") delivered.add(rowKey(row));
  }
  return pass;
}

type Recovery = {
  first: "accept" | "refuse";
  second: "accept" | "refuse";
  scans: Scan[];
};
const recoveryCases: fc.Arbitrary<Recovery> = fc.record({
  first: fc.constantFrom("accept", "refuse"),
  second: fc.constantFrom("accept", "refuse"),
  scans: fc.array(
    fc.record({
      kind: fc.constant("scan"),
      when: fc.constant("due"),
      budget: fc.integer({ min: 1, max: 4 }),
      held: fc.integer({ min: -1, max: 1 }),
      send: fc.constantFrom("accept", "refuse"),
      delay: fc.integer({ min: 0, max: 60_000 }),
    }),
    { minLength: 1, maxLength: 6 },
  ),
});
function resolveRecovery(history: Recovery): History {
  return [
    { ...request(0, 0, history.first), area: "donations" },
    { ...request(1, 0, history.second), area: "donations" },
    ...history.scans,
  ];
}
const recoveryEdges = [
  "claimed elsewhere",
  "recovered after refusal",
  "attempt budget exhausted",
  "last attempt available",
];
const recoveryHistories = {
  arbitrary: recoveryCases,
  runs: 20,
  fixedSeeds: [20261204],
  bases: 1,
  states: recoveryEdges,
  constructed: [
    {
      name: "claims and the last attempt",
      enters: recoveryEdges,
      build: (base: Recovery): Recovery => ({
        first: "refuse",
        second: "refuse",
        scans: [
          scan(2, "refuse", 0),
          scan(2, "accept", -1, base.scans[0]!.delay),
          scan(4),
        ],
      }),
    },
  ],
};
function recoveryStates(plan: History, trace: Trace) {
  const states = new Set<string>();
  const { steps } = readRun(trace);
  for (const [i, cmd] of plan.entries()) {
    const step = steps[i];
    if (cmd.kind !== "scan" || !step) continue;
    const prior = steps[i - 1]?.rows ?? [];
    for (const row of prior) {
      const call = step.calls.find((c) => c.row?.id === row.id);
      if (
        call?.send === "accept" &&
        (row.status === "failed" || row.status === "pending") &&
        step.rows.some((r) => r.id === row.id && r.status === "dispatched")
      )
        states.add("recovered after refusal");
      if (call && row.dispatch_attempts === cmd.budget - 1)
        states.add("last attempt available");
      if (
        !call &&
        (row.status === "failed" || row.status === "pending") &&
        row.tenant_id === tenants[cmd.held] &&
        row.dispatch_attempts < cmd.budget
      )
        states.add("claimed elsewhere");
      if (
        !call &&
        (row.status === "failed" || row.status === "pending") &&
        step.rows.some((r) => r.id === row.id && r.status === "dead_letter")
      )
        states.add("attempt budget exhausted");
    }
  }
  return states;
}
function recoveryObligations(plan: History) {
  const outstanding = new Map<string, number>();
  const exhausted = new Set<string>();
  const delivered = new Set<string>();
  return plan.map((cmd) => {
    const sends: string[] = [];
    if (cmd.kind === "request") {
      const key = commandKey(cmd);
      sends.push(key);
      if (cmd.send === "refuse") outstanding.set(key, 1);
      else delivered.add(key);
    } else {
      for (const [key, refusals] of outstanding) {
        if (refusals >= cmd.budget) {
          exhausted.add(key);
          outstanding.delete(key);
        } else if (!key.startsWith(tenants[cmd.held] + "/")) {
          sends.push(key);
          if (cmd.send === "accept") {
            delivered.add(key);
            outstanding.delete(key);
          } else outstanding.set(key, refusals + 1);
        }
      }
    }
    return {
      sends: sends.sort(),
      exhausted: [...exhausted].sort(),
      delivered: [...delivered].sort(),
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
  if (incomplete) return incomplete;
  for (const [i, step] of readRun(trace).steps.entries()) {
    const wanted = expected[i]!;
    const wrong =
      differs(
        "history",
        law,
        step.calls.map((call) => (call.row ? rowKey(call.row) : null)).sort(),
        wanted.sends,
      ) ??
      differs(
        "history",
        law,
        step.rows
          .filter((row) => row.status === "dead_letter")
          .map(rowKey)
          .sort(),
        wanted.exhausted,
      ) ??
      differs(
        "history",
        law,
        step.rows
          .filter((row) => row.status === "dispatched")
          .map(rowKey)
          .sort(),
        wanted.delivered,
      );
    if (wrong) return wrong;
    if (plan[i]?.kind === "scan" && step.calls.some((call) => !call.claimed))
      return violation(
        "history",
        "recovery sent without its tenant and subject claim",
        law,
      );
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
const RECORD =
  LEDGER +
  '"Every request to hand work to workflow orchestration MUST be recorded in the shared product-owned workflow dispatch ledger."';
const DEDUPE =
  LEDGER +
  '"duplicate handoffs are prevented by the ledger status and event deduplication"';
const ISOLATION =
  TENANT + '"no run can read or affect another tenant\'s records"';
const IDENTIFIERS =
  ENVELOPE +
  '"Workflow events MUST use a standard schema-versioned envelope carrying tenant ID, workflow name, durable product record reference, dispatch request ID, and safe routing/audit context only."';
const REPAIR =
  LEDGER +
  '"the dispatch recovery scan later finds the request and completes the handoff"';
const CLAIM =
  LEDGER +
  '"Each retryable business effect MUST be guarded by a product work claim so manual replay, recovery scans, and workflow retries cannot run the same effect concurrently."';
const EXHAUSTION =
  'openspec/specs/workflow-orchestration/spec.md § Workflow Problems Escalate By Tenant Notification Policy :: "exhausts retries and dead-letters"';
oracleProperty({
  id: "workflow.ledger.records-intent",
  law: {
    statement:
      "For every requested tenant and idempotency key, a single durable request exists before its send and survives each subsequent command, including a thrown send.",
    authority: [RECORD, DEDUPE, ISOLATION].join("\n"),
    limits:
      "The identity promise covers serial requests and scripted transport failures. Database failures and concurrent inserts are outside the driver." +
      SIMULATION,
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
      name: "lose a row after a thrown send",
      law: "durable intent",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        steps[4]!.rows = [];
      }),
    },
    {
      name: "send before inserting intent",
      law: "durable intent",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        steps[0]!.calls[0]!.row = null;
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
    limits:
      "The deduplication token's format and executor retention period are unspecified. Immediate requests reusing dead letters have no resend rule." +
      SIMULATION,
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
        steps[3]!.calls.push(steps[2]!.calls[0]!);
      }),
    },
    {
      name: "reuse another tenant's event token",
      law: "duplicate handoff",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        steps[1]!.calls[0]!.input.dedupeId =
          steps[0]!.calls[0]!.input.dedupeId!;
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.records-acceptance",
  law: {
    statement:
      "For every send accepted outside immediate reuse of a dead-lettered request, the row records delivery and its event IDs by the end of the command, and an immediate caller sees that delivery.",
    authority: [RECORD, DEDUPE].join("\n"),
    limits:
      "An accepted immediate send on a reused dead-lettered key is excluded because today's guarded update leaves the row dead-lettered and reports failure. Whether to resend that key is open." +
      SIMULATION,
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
      name: "discard accepted event IDs",
      law: "recorded acceptance",
      history: { constructed: "handoffs across two tenants" },
      corrupt: changeTrace((steps) => {
        steps[1]!.rows.find((row) => row.status === "dispatched")!.event_ids =
          [];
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
    limits:
      "The grammar uses schema version one, synthetic identifiers and scalar routing context. Empty and omitted context denote the same envelope. Retention of every optional input field at insert is unspecified." +
      SIMULATION,
  },
  owns: [
    "src/workflows/ledger.ts#requestWorkflowDispatch",
    "src/workflows/ledger.ts#dispatchLedgerRequest",
  ],
  histories: recordedEnvelopeHistories,
  resolve: resolvePayload,
  model: firstRequests,
  reached: envelopeStates,
  driver: runDispatch,
  check: checkEnvelopes,
  calibrations: [
    {
      name: "send another tenant's envelope",
      law: "row envelope",
      history: { constructed: "stored routing fields" },
      corrupt: changeTrace((steps) => {
        steps.at(-1)!.calls[0]!.input.envelope.tenantId = tenants[1];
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
      ENVELOPE + '"the envelope validator rejects the event before dispatch"',
      ENVELOPE + '"the rejection is observable in tests and error reporting"',
    ].join("\n"),
    limits:
      "Synthetic prohibited values use representative email, HTML, secret, bank, attachment, document and raw-payload fields. Previously stored content is supplied as input only. The contract leaves eligibility of a sanitized intent open." +
      SIMULATION,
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
      name: "persist rejected content in a transient write",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        steps[5]!.writes.push({ context: { clientSecret: marker } });
      }),
    },
    {
      name: "dispatch a rejected request immediately",
      law: "rejected content",
      history: { constructed: "new and previously stored content" },
      corrupt: changeTrace((steps) => {
        steps[5]!.calls.push(steps[1]!.calls[0]!);
      }),
    },
  ],
});

oracleProperty({
  id: "workflow.ledger.recovers-eligible-requests",
  law: {
    statement:
      "For every all-due scan over recorded money-area handoffs with scripted refusals or acceptances, recovery retries outstanding work under its tenant and subject claim, completes an accepted handoff, and skips delivered, externally claimed or retry-exhausted work.",
    authority: [REPAIR, CLAIM, DEDUPE, EXHAUSTION].join("\n"),
    limits:
      "The caller supplies the attempt budget. Histories scan at or after all stored due times with sufficient batch capacity. They leave default budgets, backoff, scan order, business effects and staff notifications open." +
      SIMULATION,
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
      name: "retry an exhausted request forever",
      law: "claimed bounded recovery",
      history: { constructed: "claims and the last attempt" },
      corrupt: changeTrace((steps) => {
        steps[4]!.calls.push(steps[2]!.calls[0]!);
      }),
    },
    {
      name: "send after acquiring another subject's claim",
      law: "claimed bounded recovery",
      history: { constructed: "claims and the last attempt" },
      corrupt: changeTrace((steps) => {
        steps[2]!.calls[0]!.claimed = false;
      }),
    },
  ],
});
