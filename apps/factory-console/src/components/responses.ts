import { z } from "zod";

import {
  dashboardSchema,
  healthSchema,
  nodeStates,
  statuses,
} from "../lib/contracts";
import {
  CONTROL_OUTCOMES,
  CONTROLS,
  END_STATES,
  FIX_STATES,
  ISSUE_STATUSES,
  OPERATION_KINDS,
  ROUTES,
} from "../lib/factory";
import { EVIDENCE_CATEGORIES, HISTORY_KINDS } from "../lib/ledger";
import { OUTCOMES } from "../lib/performance";

const optionalText = z.string().nullish();
const texts = z.array(z.string());

const malformedSchema = z.array(
  z.object({ name: z.string(), reason: z.string() }),
);

const leaseViewSchema = z.object({ runId: z.string(), live: z.boolean() });

function availability<Data extends z.ZodType>(data: Data) {
  return z.discriminatedUnion("state", [
    z.object({
      state: z.literal("available"),
      data,
      observedAt: z.string(),
    }),
    z.object({
      state: z.literal("unavailable"),
      reason: z.string(),
      observedAt: z.string(),
    }),
  ]);
}

export const requestIdResponse = z.object({ requestId: z.string() });

export const controlReceiptResponse = z.object({
  requestId: z.string(),
  label: z.string(),
  requestedAt: z.string(),
  outcome: z.enum(CONTROL_OUTCOMES),
  message: z.string(),
  code: z.string().nullable(),
  revision: z.number().nullable(),
  runId: z.string().nullable(),
  observed: z
    .object({
      at: z.string(),
      summary: z.string(),
      recorded: z.boolean().nullable(),
    })
    .nullable(),
});

export const askResponse = z.object({
  conversation: z.string(),
  receipt: controlReceiptResponse,
});

const runViewSchema = z.object({
  id: z.string(),
  workflow_name: z.string(),
  codebase_id: z.string().nullable(),
  status: z.enum(statuses),
  started_at: z.string(),
  completed_at: z.string().nullable(),
  last_activity_at: z.string().nullable(),
  user_message: z.string(),
  parent_run_id: z.string().nullable(),
  adopted_from_run_id: z.string().nullable().optional(),
  active_nodes: texts.optional(),
  owner_observation: z
    .enum(["reachable", "unreachable", "unknown"])
    .nullable()
    .optional(),
  needs_attention: z.boolean(),
});

const runIntervalsSchema = z.object({
  attempts: z.array(
    z.object({
      node: z.string(),
      start: z.string(),
      end: z.string().nullable(),
      outcome: z.string(),
    }),
  ),
  waits: z.array(
    z.object({
      kind: z.string(),
      start: z.string(),
      end: z.string().nullable(),
    }),
  ),
  gaps: z.array(
    z.object({ start: z.string(), end: z.string(), reason: z.string() }),
  ),
  truncated: z.boolean(),
});

const nodeTimingSchema = z.object({
  node: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  lastEvent: z.string().nullable(),
  attempts: z.number(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  provider: z.string().nullable(),
  durationMs: z.number().nullable(),
});

export const runDetailResponse = z.object({
  run: runViewSchema,
  nodes: z.array(
    z.object({
      node_id: z.string(),
      state: z.enum(nodeStates),
      error: z.string().optional(),
    }),
  ),
  timings: z.record(z.string(), nodeTimingSchema),
  events: z.array(
    z.object({
      id: z.string(),
      event_type: z.string(),
      step_name: z.string().nullable(),
      created_at: z.string(),
    }),
  ),
  intervals: runIntervalsSchema,
  observedAt: z.string(),
});

export const artifactsResponse = z.object({
  files: z.array(
    z.object({ path: z.string(), size: z.number(), modifiedAt: z.string() }),
  ),
});

const engineStateSchema = z.object({
  health: healthSchema,
  runs: z.array(runViewSchema),
  total: z.number(),
  offset: z.number(),
  counts: dashboardSchema.shape.counts,
  details: z.record(z.string(), runDetailResponse),
  detailErrors: z.record(z.string(), z.string()),
});

const historyEntrySchema = z.object({
  round: z.number(),
  run: z.string(),
  route: optionalText,
  outcome: z.string(),
  next: optionalText,
  at: z.string(),
  startedAt: optionalText,
  summary: optionalText,
  external: z.boolean(),
});

const factoryDocViewSchema = z.object({
  v: z.literal(1),
  intake: z.enum(["open", "paused"]),
  mode: z.enum(["run", "drain", "stop"]),
  mergeHold: z.boolean(),
  reason: optionalText,
  updatedAt: z.string(),
  updatedBy: optionalText,
  requests: z.array(
    z.object({
      id: z.string(),
      action: z.string(),
      by: optionalText,
      at: z.string(),
    }),
  ),
});

const scopeDocViewSchema = z.object({
  v: z.literal(1),
  issues: z.array(z.number()),
  endState: z.enum(END_STATES),
  endStates: z.record(z.string(), z.enum(END_STATES)),
  owner: z.string(),
  approvedBy: optionalText,
  approvedAt: optionalText,
  note: optionalText,
  priorities: z.record(z.string(), z.number()),
  allowProtected: z.record(z.string(), z.union([z.literal(true), texts])),
  requests: z.array(
    z.object({ id: z.string(), by: optionalText, at: z.string() }),
  ),
});

const issueSummarySchema = z.object({
  issue: z.number(),
  admitted: z.boolean(),
  assignedAt: z.string().nullable(),
  status: z.enum([...ISSUE_STATUSES, "queued"]),
  control: z.enum(CONTROLS).nullable(),
  controlReason: z.string().nullable(),
  round: z.number(),
  route: z.string().nullable(),
  run: z
    .object({
      id: z.string(),
      startedAt: z.string(),
      route: z.string().nullable(),
    })
    .nullable(),
  lease: leaseViewSchema.nullable(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  pr: z
    .object({
      number: z.number(),
      url: z.string(),
      mergedAt: z.string().nullable(),
    })
    .nullable(),
  blocker: z
    .object({
      code: z.string(),
      detail: z.string().nullable(),
      recovery: z.string().nullable(),
      at: z.string().nullable(),
      route: z.string().nullable(),
    })
    .nullable(),
  priority: z.number().nullable(),
  endState: z.string().nullable(),
  owner: z.string().nullable(),
  inScope: z.boolean(),
  repair: z
    .object({
      acceptance: z.number(),
      implementation: z.number(),
      reviewOnly: z.boolean(),
      source: z.string().nullable(),
    })
    .nullable(),
  parked: z
    .object({
      areas: texts,
      holders: z.record(z.string(), z.number()),
      at: z.string().nullable(),
    })
    .nullable(),
  mergedOutside: z.boolean().nullable(),
  history: z.array(historyEntrySchema),
  reviews: z
    .record(
      z.string(),
      z.object({
        decision: z.string(),
        findings: z.number(),
        sealedAt: z.string(),
      }),
    )
    .nullable(),
  finalDecision: z.string().nullable(),
  updatedAt: z.string().nullable(),
  cleanupUnconfirmed: z.literal(true).optional(),
});

const selectionDecisionSchema = z.object({
  at: z.string(),
  run: z.string(),
  issue: z.number(),
  assignment: optionalText,
  frontier: texts,
  reason: z
    .object({
      summary: optionalText,
      sources: texts.optional(),
      expectedBenefit: optionalText,
      affectedAreas: texts.optional(),
      uncertainty: optionalText,
    })
    .nullish(),
});

const attentionItemSchema = z.object({
  fingerprint: z.string(),
  title: z.string(),
  scope: z.string(),
  report: optionalText,
  status: z.string(),
  at: z.string(),
});

const analysisIndexEntrySchema = z.object({
  run: z.string(),
  scope: z.string(),
  trigger: z.string(),
  digest: optionalText,
  status: z.string(),
  at: z.string(),
  findings: z.number(),
});

const factoryStateSchema = z.object({
  factory: factoryDocViewSchema.nullable(),
  scope: scopeDocViewSchema.nullable(),
  issues: z.array(issueSummarySchema),
  malformed: malformedSchema,
  selection: z.array(selectionDecisionSchema),
  attention: z.array(attentionItemSchema),
  analysis: z.array(analysisIndexEntrySchema),
});

export const snapshotResponse = z.object({
  identity: z.object({
    instance: z.string(),
    operator: z.string(),
    codebase: z.string(),
  }),
  observedAt: z.string(),
  engine: availability(engineStateSchema),
  factory: availability(factoryStateSchema),
  runIssues: z.record(z.string(), z.array(z.number())),
  settings: z.object({
    capacity: z.number().nullable(),
    owners: texts.nullable(),
    configReason: z.string().nullable(),
    repository: z.string().nullable(),
    fixture: z.string().nullable(),
  }),
});

const reviewViewSchema = z.object({
  decision: z.string(),
  candidate: optionalText,
  acceptance: optionalText,
  findings: z.number(),
  sealedAt: z.string(),
  run: z.string(),
  cleared: z.boolean().optional(),
  carriedFrom: optionalText,
});

const workItemViewSchema = z.object({
  v: z.literal(1),
  issue: z.number(),
  assignment: z.object({
    id: z.string(),
    owner: z.string(),
    endState: z.enum(END_STATES),
    assignedAt: z.string(),
    assignedBy: optionalText,
    reason: optionalText,
  }),
  control: z.enum(CONTROLS),
  controlReason: optionalText,
  status: z.enum(ISSUE_STATUSES),
  route: z.enum(ROUTES).nullable(),
  round: z.number(),
  run: z
    .object({
      id: z.string(),
      startedAt: z.string(),
      route: optionalText,
    })
    .nullable(),
  branch: optionalText,
  base: optionalText,
  head: optionalText,
  acceptance: z
    .object({
      revision: z.string(),
      criteria: z.array(
        z.object({
          id: z.string(),
          statement: z.string(),
          check: z.string(),
          evidence: z.string(),
        }),
      ),
      tests: z.array(texts),
      gaps: texts,
      checks: texts,
      at: z.string(),
      run: z.string(),
    })
    .nullish(),
  reviews: z.record(z.string(), reviewViewSchema).nullish(),
  final: z
    .object({
      decision: z.string(),
      candidate: optionalText,
      acceptanceRevision: optionalText,
      criteria: z.array(
        z.object({ id: z.string(), result: z.string(), evidence: z.string() }),
      ),
      at: z.string(),
      run: z.string(),
      carriedFrom: optionalText,
    })
    .nullish(),
  pr: z
    .object({
      number: z.number(),
      url: z.string(),
      head: optionalText,
      publishedAt: optionalText,
      mergedAt: optionalText,
      mergeCommit: optionalText,
      onTarget: z.boolean().optional(),
      mergedBy: z.enum(["factory", "external"]).nullish(),
      issueClosed: z.boolean().optional(),
      pending: z
        .object({
          head: optionalText,
          base: optionalText,
          from: optionalText,
          carried: z.boolean().optional(),
          at: optionalText,
        })
        .nullish(),
      mergeRequest: z
        .object({ head: optionalText, at: optionalText, run: optionalText })
        .nullish(),
    })
    .nullish(),
  brief: z
    .object({
      summary: z.string(),
      source_paths: texts,
      test_paths: texts,
      docs_only: z.boolean().optional(),
      shared_areas: texts.optional(),
      out_of_scope: texts.optional(),
      sources: texts.optional(),
      uncertainty: optionalText,
      repair: z
        .object({
          acceptance: texts,
          implementation: texts,
          reviewOnly: z.boolean(),
          source: z.string().nullable(),
        })
        .nullish(),
      contextFingerprint: optionalText,
    })
    .nullish(),
  blocker: z
    .object({
      code: z.string(),
      detail: optionalText,
      recovery: optionalText,
      at: optionalText,
      route: z.enum(ROUTES).nullish(),
    })
    .nullish(),
  nativeFaults: z
    .object({
      schema: z.literal("core-native-faults/v1"),
      runId: optionalText,
      runStatus: optionalText,
      action: z.string(),
      reason: z.string(),
      preserveOwnership: z.boolean(),
      automaticRetry: z.literal(false),
      faults: z.array(
        z.object({
          nodeId: z.string(),
          eventId: z.string(),
          failureKind: optionalText,
          providerClass: optionalText,
          resetAt: optionalText,
          retryAfterMs: z.number().nullish(),
        }),
      ),
      wait: z
        .object({
          owner: z.string(),
          nodeId: z.string(),
          kind: z.string(),
          pauseId: optionalText,
          waitingSince: z.string(),
          resumeAt: optionalText,
        })
        .nullable(),
    })
    .nullish(),
  parked: z
    .object({
      areas: texts,
      holders: z.record(z.string(), z.number()),
      at: optionalText,
    })
    .nullish(),
  workRounds: z.number(),
  feedbackRounds: z.number(),
  lastRefusal: z
    .object({ run: optionalText, code: z.string(), at: optionalText })
    .nullable(),
  history: z.array(historyEntrySchema),
  requests: z.array(
    z.object({
      id: z.string(),
      action: z.string(),
      by: optionalText,
      at: z.string(),
      policy: z.object({ from: z.string(), to: z.string() }).nullable(),
      profileRebound: z.boolean(),
    }),
  ),
  updatedAt: z.string(),
});

const feedbackDocViewSchema = z.object({
  v: z.literal(1),
  dispositions: z.record(
    z.string(),
    z.object({
      action: z.string(),
      reason: optionalText,
      head: optionalText,
      kind: optionalText,
      status: z.enum(FIX_STATES).nullish(),
      fixedIn: optionalText,
      resolvedAt: optionalText,
      at: z.string(),
      run: optionalText,
    }),
  ),
});

const roundTraceSchema = z.object({
  round: z.number().nullable(),
  run: z.string(),
  route: z.string().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  status: z.string().nullable(),
  intervals: runIntervalsSchema.nullable(),
  error: z.string().nullable(),
});

export const issueDetailResponse = z.object({
  issue: z.number(),
  observedAt: z.string(),
  requestUrl: z.string().nullable(),
  item: workItemViewSchema.nullable(),
  lease: leaseViewSchema.nullable(),
  feedback: feedbackDocViewSchema.nullable(),
  inScope: z.boolean(),
  priority: z.number().nullable(),
  allowProtected: z.union([z.literal(true), texts]).nullable(),
  rounds: z.array(roundTraceSchema),
});

const chatMessageSchema = z.object({
  role: z.enum(["operator", "samson"]),
  text: z.string(),
  request: optionalText,
  at: z.string(),
  run: optionalText,
  sources: texts.optional(),
  failed: z.boolean().optional(),
  operation: z
    .object({
      kind: z.enum(OPERATION_KINDS),
      issue: z.number(),
      issues: z.array(z.number()),
      endState: z.enum(["PR_READY", "MERGED", "unchanged"]),
      reason: z.string(),
      status: optionalText,
    })
    .nullish(),
});

export const chatViewResponse = z.object({
  observedAt: z.string(),
  conversations: z.array(
    z.object({
      id: z.string(),
      messages: z.array(
        chatMessageSchema.extend({
          applied: z
            .object({
              requestId: z.string(),
              recorded: z.boolean().nullable(),
            })
            .nullable(),
        }),
      ),
      updatedAt: z.string().nullable(),
    }),
  ),
  answering: z.array(
    z.object({
      runId: z.string(),
      status: z.string(),
      startedAt: z.string(),
    }),
  ),
  answeringError: z.string().nullable(),
  malformed: malformedSchema,
});

export const conversationResponse = z.object({
  observedAt: z.string(),
  doc: z
    .object({ v: z.literal(1), messages: z.array(chatMessageSchema) })
    .nullable(),
});

export const analysisReportResponse = z.object({
  v: z.literal(1),
  run: z.string(),
  scope: z.string(),
  trigger: z.string(),
  status: z.string(),
  problem: optionalText,
  at: z.string(),
  result: z
    .object({
      result: z.string(),
      observations: z.array(z.object({ text: z.string(), evidence: texts })),
      findings: z.array(
        z.object({
          title: z.string(),
          material: z.boolean(),
          explanation: z.string(),
          alternatives: texts,
          evidence: texts,
          next_step: z.string(),
          how_to_tell: z.string(),
        }),
      ),
      coverage_limits: texts,
    })
    .nullish(),
});

const pageBase = {
  observedAt: z.string(),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
  malformed: malformedSchema,
};

export const ledgerPageResponse = z.discriminatedUnion("view", [
  z.object({
    ...pageBase,
    view: z.literal("history"),
    events: z.array(
      z.object({
        id: z.string(),
        at: z.string(),
        kind: z.enum(HISTORY_KINDS),
        issue: z.number().nullable(),
        title: z.string(),
        detail: z.string().nullable(),
        sources: texts,
        actor: z.string().nullable(),
        outcome: z.string().nullable(),
        run: z.string().nullable(),
        link: z.string().nullable(),
      }),
    ),
    counts: z.record(z.enum(HISTORY_KINDS), z.number()),
  }),
  z.object({
    ...pageBase,
    view: z.literal("evidence"),
    rows: z.array(
      z.object({
        id: z.string(),
        issue: z.number(),
        at: z.string().nullable(),
        category: z.enum(EVIDENCE_CATEGORIES),
        source: z.string(),
        result: z.string(),
        candidate: z.string().nullable(),
        current: z.boolean().nullable(),
        detail: z.string().nullable(),
        run: z.string().nullable(),
        link: z.string().nullable(),
      }),
    ),
    counts: z.record(
      z.enum(EVIDENCE_CATEGORIES),
      z.object({ current: z.number(), superseded: z.number() }),
    ),
  }),
]);

const statisticSchema = z.object({
  n: z.number(),
  enough: z.boolean(),
  median: z.number().nullable(),
  low: z.number().nullable(),
  high: z.number().nullable(),
  latestAt: z.string().nullable(),
});

export const performanceResponse = z.object({
  observedAt: z.string(),
  minSample: z.number(),
  totals: z.object({
    delivered: z.number(),
    verified: z.number(),
    unverified: z.number(),
    blocked: z.number(),
  }),
  cycle: z.record(z.enum(OUTCOMES), statisticSchema),
  wait: statisticSchema.extend({ unavailable: z.string().nullable() }),
  rework: z.object({
    n: z.number(),
    reworked: z.number(),
    enough: z.boolean(),
    share: z.number().nullable(),
  }),
  owners: z.array(
    z.object({
      owner: z.string(),
      verified: z.number(),
      delivered: z.number(),
      medianCycleMs: z.number().nullable(),
      reworked: z.number(),
    }),
  ),
  deliveries: z.array(
    z.object({
      issue: z.number(),
      owner: z.string(),
      outcome: z.enum(OUTCOMES),
      endState: z.string(),
      assignedAt: z.string(),
      at: z.string().nullable(),
      cycleMs: z.number().nullable(),
      waitMs: z.number().nullable(),
      repairRounds: z.number(),
      rounds: z.number(),
      verified: z.boolean(),
      reason: z.string().nullable(),
      mergedOutside: z.boolean().nullable(),
      pr: z.object({ number: z.number(), url: z.string() }).nullable(),
    }),
  ),
  malformed: malformedSchema,
});
