import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { LEASE_LOST } from "../issue-2547/harness";
import type { Answer, RequestRow } from "../issue-2547/harness";
import { memoryWorld as workflowWorld } from "../issue-2547/memory-world";
import { staffTenant } from "../issue-2552/harness";
import type { Arguments } from "../issue-2552/harness";
import { memoryWorld as switchWorld } from "../issue-2552/memory-world";
import {
  isFileJobCommand,
  isUploadCommand,
  memoryFiles,
} from "../issue-2558/memory-files";
import type { World } from "./harness";
import {
  columnUse,
  countsOf,
  decide,
  householdRows,
  isChecked,
  NO_CHECK,
  NO_PLAN,
  NOT_PLANNED,
  planChunk,
  peopleIn,
  planGone,
  recordsOf,
  rowsOf,
  writesToMatch,
} from "./memory-plan";
import type { Plan, PlannedImport, Reviewed, StagedRow } from "./memory-plan";
import {
  firstRowWith,
  isWritable,
  leftOutAtConfirm,
  requiredIn,
  sameFieldsAtConfirm,
  sourceFieldsIn,
  strippedChanges,
  strippedRow,
} from "../issue-2560/memory-rights";
import type { LeftOutField } from "../issue-2560/memory-rights";

const text = z.string();
const whole = z.number().int();

const heldSchema = z.object({
  p_dispatch_request_id: text,
  p_fencing_token: whole.optional(),
  p_only_waiting: z.boolean().optional(),
  p_outcomes: z
    .array(
      z.object({
        row_number: whole,
        outcome: z.enum([
          "added",
          "not_added",
          "filled_in",
          "not_filled_in",
          "kept",
        ]),
        reason_code: text.nullable(),
        added_record_id: text.nullable(),
      }),
    )
    .default([]),
});

const writableIn = (plan: Plan, keys: readonly string[]) => {
  const leftOut = new Set(keys);

  const mayWrite = (staged: StagedRow) =>
    isWritable(plan.content, leftOut, staged, householdRows(plan, staged));

  return {
    ...peopleIn(
      plan,
      mayWrite,
      (key) => leftOut.has(key),
      !sourceFieldsIn(plan.content).some((key) => leftOut.has(key)),
    ),
    not_writable: [...plan.rows.values()].filter(
      (staged) =>
        (staged.planned === "new" || writesToMatch(staged)) &&
        !mayWrite(staged),
    ).length,
  };
};

const HOUR_MS = 3_600_000;

const isOutOfDate = ({ plan_started_at: startedAt }: PlannedImport) =>
  Date.parse(startedAt ?? "") < Date.now() - 24 * HOUR_MS;

const duplicatesSchema = z.array(
  z.object({
    row_number: whole,
    duplicate_id: text.nullable(),
    duplicate_kind: text.nullable(),
    other_record_id: text.nullable(),
  }),
);

const SOURCES = "read_import_chunk_sources";

const JOB_COMMANDS = new Set([
  SOURCES,
  "read_import_unfiled_duplicates",
  "record_import_duplicates",
  "request_waiting_import",
  "read_waiting_import",
  "start_waiting_import",
  "stop_import_job",
  "read_import_job",
  "read_import_chunk",
  "record_import_outcomes",
  "record_import_lost_fields",
]);

const PLAN_COMMANDS = new Set([
  "read_import_plan_job",
  "read_import_plan_chunk",
  "open_import_plan",
  "stage_import_plan_rows",
  "record_import_plan_rows",
  "finish_import_plan",
  "stop_import_plan",
]);

const NAMESPACE_COMMANDS = new Set([
  "list_imports_source_namespaces",
  "register_imports_source_namespace",
]);

const REVIEW_COMMANDS = new Set([
  "read_import_duplicates",
  "read_import_review_records",
  "read_import_review_rows",
  "decide_import_review_rows",
]);

const CLAIMS = new Set([
  "acquire_workflow_work_claim",
  "release_workflow_work_claim",
]);

const given = (args: JsonObject): Arguments =>
  Object.fromEntries(
    Object.entries(args).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );

const claimed = ({ p_tenant_id: tenant }: Arguments): Answer => ({
  data: {
    tenant_id: tenant ?? null,
    acquired: true,
    released: true,
    claim_id: randomUUID(),
  },
});

type RowOutcome = z.output<typeof heldSchema>["p_outcomes"][number];

interface Row extends PlannedImport {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly file_name: string | null;
  readonly file_bytes: number | null;
  readonly source_namespace_id: string | null;
  readonly written_count: number;
  readonly not_written_count: number;
  readonly filled_in_count: number;
  readonly not_filled_in_count: number;
  readonly kept_outcome_count: number;
  readonly moved_to_kept_count: number;
  readonly incomplete_count: number;
  readonly confirmed_by: string | null;
  readonly acting_profile_id: string | null;
  readonly acting_assignment_id: string | null;
  readonly importing_stopped: string | null;
  readonly started_at: string | null;
}

interface Stored extends Reviewed {
  row: Row;
  confirmedRevision?: number;
  readonly mappings: { [key: string]: Json }[];
  readonly outcomes: Map<number, RowOutcome>;
  readonly duplicates: Map<number, z.output<typeof duplicatesSchema>[number]>;
  leftOut: Map<string, LeftOutField>;
}

const FITTING = new Map([
  ["new", new Set(["added", "not_added"])],
  ["fill_in", new Set(["filled_in", "not_filled_in", "kept"])],
  ["kept", new Set(["not_filled_in", "kept"])],
]);

const NOTHING_WRITTEN = new Set(["not_added", "not_filled_in"]);

function outcomeCounts(
  outcomes: ReadonlyMap<number, RowOutcome>,
  rows: readonly StagedRow[],
) {
  const known = [...outcomes.values()];

  const count = (wanted: string) =>
    known.filter(({ outcome }) => outcome === wanted).length;

  const filledIn = new Set(
    rows.flatMap(({ planned, content }) =>
      planned === "fill_in" ? [content.ordinal] : [],
    ),
  );

  return {
    written_count: count("added"),
    not_written_count: count("not_added"),
    filled_in_count: count("filled_in"),
    not_filled_in_count: count("not_filled_in"),
    kept_outcome_count: count("kept"),
    moved_to_kept_count: known.filter(
      ({ outcome, row_number: row }) => outcome === "kept" && filledIn.has(row),
    ).length,
    incomplete_count: known.filter(
      ({ outcome, reason_code: reason }) =>
        !NOTHING_WRITTEN.has(outcome) && reason !== null,
    ).length,
  };
}

const unfiledOf = ({ row, plans, outcomes, duplicates }: Stored) =>
  [...(plans.get(row.plan_revision ?? 0)?.rows ?? [])].flatMap(
    ([number, staged]) => {
      const outcome = outcomes.get(number);

      return staged.planned === "new" &&
        staged.reason_code !== null &&
        outcome?.outcome === "added" &&
        !duplicates.has(number)
        ? [
            {
              row: number,
              added_record_id: outcome.added_record_id,
              matched_id: staged.record_id,
              reason_code: staged.reason_code,
            },
          ]
        : [];
    },
  );

const newMember = () => ({
  assignmentId: randomUUID(),
  userId: randomUUID(),
});

export function memoryWorld(
  A?: string,
  person = randomUUID(),
  member = newMember(),
): World {
  const switches = switchWorld(A);
  const workflows = workflowWorld(switches.A, switches.B);
  const files = memoryFiles(workflows);
  const imports = new Map<string, Stored>();
  const steps = new Map<string, string>();
  const namespaces = new Map<string, Arguments & { readonly id: string }>();
  const confirmations = new Set<string>();
  const firstImporter = new Set<string>();
  const turns: Stored[] = [];

  const people = new Map([
    [switches.A, person],
    [switches.B, randomUUID()],
  ]);

  const staff = new Map([
    [switches.A, member],
    [switches.B, newMember()],
  ]);

  const members = new Map<
    string,
    { readonly tenant: string; readonly userId: string }
  >(
    [...staff].map(([tenant, { assignmentId, userId }]) => [
      assignmentId,
      { tenant, userId },
    ]),
  );

  const answer = (outcome: string, { row }: Stored): Json => ({
    outcome,
    import: { ...row },
  });

  const isOn = async (tenant: string, kind: string) => {
    const trail = await switches.trail();

    return (
      trail.findLast((row) => row.tenant_id === tenant && row.target === kind)
        ?.is_on === true
    );
  };

  const change = (stored: Stored, operation: string, changes: Partial<Row>) => {
    stored.row = {
      ...stored.row,
      ...changes,
      revision: stored.row.revision + 1,
    };
    steps.set(operation, stored.row.id);

    return answer("recorded", stored);
  };

  const waitingRequest = async (key: string) => {
    const requests = await workflows.requests();

    return (
      requests.find(
        ({ idempotency_key: known, status }) =>
          known === key && status === "pending",
      )?.id ?? null
    );
  };

  const runningImport = (tenant: string) =>
    [...imports.values()].find(
      ({ row }) =>
        row.tenant_id === tenant &&
        row.status === "importing" &&
        row.importing_stopped === null,
    );

  const pausedStillWrites = async (tenant: string) => {
    const leases = await workflows.leases();

    return leases.some(
      ({
        subject_type: type,
        subject_id: id,
        status,
        lease_expires_at: ends,
      }) => {
        const row = imports.get(`${tenant}/${id}`)?.row;

        return (
          type === "import" &&
          status === "leased" &&
          Date.parse(ends ?? "") > Date.now() &&
          row?.status === "importing" &&
          row.importing_stopped !== null
        );
      },
    );
  };

  const isBusy = async (tenant: string) =>
    runningImport(tenant) !== undefined ||
    firstImporter.has(tenant) ||
    (await pausedStillWrites(tenant));

  const oldestWaiting = (tenant: string) =>
    turns.find(
      ({ row }) =>
        row.tenant_id === tenant && row.status === "waiting_to_start",
    );

  const waitsFor = ({ row }: Stored): Json => {
    if (row.status !== "waiting_to_start") {
      return null;
    }

    const running = runningImport(row.tenant_id)?.row;

    if (running !== undefined) {
      return {
        job: "import",
        kind: running.kind,
        started_at: running.started_at,
        started_by: "Grace Field",
      };
    }

    const none = { kind: null, started_at: null, started_by: null };

    if (firstImporter.has(row.tenant_id)) {
      return { job: "first_importer", ...none };
    }

    return oldestWaiting(row.tenant_id)?.row.id === row.id
      ? null
      : { job: "older_import", ...none };
  };

  const requestNext = async (
    tenant: string,
  ): Promise<RequestRow | undefined> => {
    const next = oldestWaiting(tenant)?.row;

    if (next === undefined || runningImport(tenant) !== undefined) {
      return undefined;
    }

    const requests = await workflows.requests();

    const isAsked = requests.some(
      (each) =>
        each.subject_id === next.id &&
        each.subject_type === "import" &&
        (["pending", "failed"].includes(each.status) ||
          (each.status === "dispatched" && each.lease_expires_at !== null)),
    );

    if (isAsked) {
      return undefined;
    }

    const key = `workflow-chunk/import/${next.id}/${next.plan_revision}/1`;

    const isKnown = requests.some(
      ({ idempotency_key: known }) => known === key,
    );

    return await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: next.id },
      idempotencyKey: isKnown ? `${key}/${randomUUID()}` : key,
      context: {
        planRevision: next.plan_revision ?? 0,
        chunk: 1,
        actorId: next.acting_profile_id ?? "",
      },
    });
  };

  const stopImport = async (stored: Stored, code: string) => {
    const { row } = stored;

    if (
      !["waiting_to_start", "importing"].includes(row.status) ||
      row.importing_stopped !== null
    ) {
      return;
    }

    stored.row = {
      ...row,
      status: row.status === "waiting_to_start" ? "stopped" : row.status,
      importing_stopped: code,
    };
    await requestNext(row.tenant_id);
  };

  const request = async (
    tenant: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json> => {
    const { row, mappings, plans } = stored;

    const keyOf = (revision: number) =>
      `workflow-chunk/import_plan/${row.id}/${revision}/1`;

    if (row.checking_operation_id === operation) {
      return {
        outcome: "existing",
        import: { ...row },
        request_id: await waitingRequest(keyOf(row.checking_revision ?? 0)),
      };
    }

    if (
      row.revision !== args.p_expected_revision ||
      row.confirmed_at !== null ||
      mappings[(row.mapping_version ?? 0) - 1]?.confirmed !== true
    ) {
      return { outcome: "changed_elsewhere" };
    }

    const actorId = people.get(tenant) ?? "";
    const revision = Math.max(row.last_plan_revision, ...plans.keys()) + 1;

    stored.row = {
      ...row,
      ...planGone(row),
      last_plan_revision: revision,
      checking_revision: revision,
      checking_operation_id: operation,
      checking_profile_id: actorId,
      checking_assignment_id: staff.get(tenant)?.assignmentId ?? null,
      checking_started_at: new Date().toISOString(),
      checking_stopped: null,
      revision: row.revision + 1,
    };

    const added = await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import_plan", id: row.id },
      idempotencyKey: keyOf(revision),
      context: { planRevision: revision, chunk: 1, actorId },
    });

    return {
      outcome: "recorded",
      import: { ...stored.row },
      request_id: added?.id ?? null,
    };
  };

  const review = async (name: string, args: Arguments): Promise<Answer> => {
    const found = members.get(text.parse(args.p_membership_id));

    if (found === undefined || found.userId !== args.p_actor_user_id) {
      return { code: "42501", message: "refused" };
    }

    const { tenant, userId: user } = found;
    const stored = imports.get(`${tenant}/${text.parse(args.p_import_id)}`);

    if (stored === undefined) {
      return { data: { outcome: "not_found" } };
    }

    if (name === "read_import_review_rows") {
      return { data: rowsOf(stored, args, user) };
    }

    if (name === "read_import_review_records") {
      return { data: recordsOf(stored, args) };
    }

    if (name === "read_import_duplicates") {
      const wanted = z.array(whole).parse(args.p_rows);

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          plan_revision: stored.row.plan_revision,
          waiting: unfiledOf(stored).length > 0,
          fitted: wanted.flatMap((number) => {
            const ids = stored.plans
              .get(stored.row.plan_revision ?? 0)
              ?.rows.get(number)?.fitted_record_ids;

            return ids === null || ids === undefined
              ? []
              : [{ row: number, record_ids: [...ids] }];
          }),
          rows: [...stored.duplicates.values()].flatMap(
            ({ row_number: number, ...duplicate }) =>
              wanted.includes(number) && duplicate.duplicate_id !== null
                ? [
                    {
                      ...duplicate,
                      row: number,
                      added_record_id:
                        stored.outcomes.get(number)?.added_record_id ?? null,
                    },
                  ]
                : [],
          ),
        },
      };
    }

    if (!(await isOn(tenant, stored.row.kind))) {
      return { data: { outcome: "not_switched_on" } };
    }

    const operation = text.parse(args.p_operation_id);

    const saved = (outcome: string, decided: number): Answer => ({
      data: {
        outcome,
        tenant_id: tenant,
        import: { ...stored.row },
        decided,
      },
    });

    if (steps.has(operation)) {
      return saved(
        "existing",
        stored.decisions.filter(({ operation_id: made }) => made === operation)
          .length,
      );
    }

    const plan = stored.plans.get(stored.row.plan_revision ?? 0);
    const decided = decide(stored, args, user);

    if (plan === undefined || decided === undefined) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    if (decided === 0) {
      return saved("existing", 0);
    }

    change(stored, operation, countsOf(plan));

    return saved("recorded", decided);
  };

  const confirm = async (
    tenant: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json | undefined> => {
    const stillWrites = await pausedStillWrites(tenant);
    const { row } = stored;
    const firstKey = `workflow-chunk/import/${row.id}/${row.plan_revision}/1`;

    const replay =
      confirmations.has(operation) && steps.get(operation) === row.id;

    if (steps.has(operation) && !replay) {
      return undefined;
    }

    if (
      row.plan_revision !== args.p_plan_revision ||
      (row.confirmed_at !== null &&
        !replay &&
        (stored.confirmedRevision !== args.p_expected_revision ||
          !sameFieldsAtConfirm(stored.leftOut, args.p_left_out_fields)))
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (row.confirmed_at !== null) {
      return {
        outcome: "existing",
        import: { ...row },
        request_id:
          row.status === "waiting_to_start" && firstImporter.has(tenant)
            ? null
            : await waitingRequest(firstKey),
      };
    }

    if (row.revision !== args.p_expected_revision) {
      return { outcome: "changed_elsewhere" };
    }

    if (isOutOfDate(row)) {
      return { outcome: "check_out_of_date" };
    }

    if (row.needs_fixing_count !== 0) {
      return { outcome: "needs_fixing" };
    }

    if (row.needs_decision_count !== 0) {
      return { outcome: "needs_decision" };
    }

    if ((row.new_count ?? 0) + (row.update_count ?? 0) === 0) {
      return { outcome: "nothing_to_add" };
    }

    const waits =
      oldestWaiting(tenant) !== undefined ||
      runningImport(tenant) !== undefined ||
      firstImporter.has(tenant) ||
      stillWrites;

    if (waits && args.p_may_wait !== true) {
      return { outcome: "other_import_running" };
    }

    const actorId = people.get(tenant) ?? "";

    const leftOut = leftOutAtConfirm(
      stored.plans.get(row.plan_revision ?? 0)?.content ?? "",
      args.p_left_out_fields,
    );

    if (leftOut === undefined) {
      return undefined;
    }

    const planned = stored.plans.get(row.plan_revision ?? 0);

    const checkBindings =
      row.source_namespace_id !== null && (row.update_count ?? 0) > 0;

    const writable =
      planned === undefined || (leftOut.size === 0 && !checkBindings)
        ? undefined
        : writableIn(planned, [...leftOut.keys()]);

    if (writable?.source_conflict) {
      return { outcome: "needs_fixing" };
    }

    if (writable !== undefined && writable.new + writable.updates === 0) {
      return { outcome: "nothing_editable" };
    }

    stored.leftOut = new Map(leftOut);
    confirmations.add(operation);
    stored.confirmedRevision = row.revision;
    change(stored, operation, {
      status: waits ? "waiting_to_start" : "importing",
      started_at: waits ? null : new Date().toISOString(),
      confirmed_at: new Date().toISOString(),
      confirmed_by: tenant,
      acting_profile_id: actorId,
      acting_assignment_id: staff.get(tenant)?.assignmentId ?? null,
    });
    turns.push(stored);

    if (waits) {
      const next = await requestNext(tenant);

      return {
        outcome: "recorded",
        import: { ...stored.row },
        request_id:
          next?.subject_id === row.id && !firstImporter.has(tenant)
            ? next.id
            : null,
      };
    }

    const added = await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: row.id },
      idempotencyKey: firstKey,
      context: { planRevision: row.plan_revision ?? 0, chunk: 1, actorId },
    });

    return {
      outcome: "recorded",
      import: { ...stored.row },
      request_id: added?.id ?? null,
    };
  };

  const leaseOf = async (
    requestId: string,
    token: number | undefined,
    anyToken = false,
  ) => {
    const leases = await workflows.leases();

    return leases.find(
      (each) =>
        each.dispatch_request_id === requestId &&
        (anyToken || each.fencing_token === token) &&
        each.status === "leased" &&
        Date.parse(each.lease_expires_at ?? "") > Date.now(),
    );
  };

  const AUTHORITY_LOST: Answer = { data: { outcome: "authority_lost" } };

  const isProved = (assignmentId: string | null) =>
    assignmentId !== null && members.has(assignmentId);

  const mayCheck = (stored: Stored) => {
    if (isProved(stored.row.checking_assignment_id)) {
      return true;
    }

    stored.row = { ...stored.row, checking_stopped: "authority_lost" };

    return false;
  };

  const mayImport = async (stored: Stored) => {
    if (
      stored.row.importing_stopped === null &&
      isProved(stored.row.acting_assignment_id)
    ) {
      return true;
    }

    if (["importing", "waiting_to_start"].includes(stored.row.status)) {
      await stopImport(stored, "authority_lost");
    }

    return false;
  };

  const startWaiting = async (stored: Stored): Promise<string> => {
    const { row } = stored;

    if (row.status !== "waiting_to_start") {
      return "started";
    }

    if (!(await isOn(row.tenant_id, row.kind))) {
      return "not_switched_on";
    }

    if (isOutOfDate(row)) {
      await stopImport(stored, "check_out_of_date");

      return "check_out_of_date";
    }

    if (await isBusy(row.tenant_id)) {
      return "other_import_running";
    }

    stored.row = {
      ...row,
      status: "importing",
      started_at: new Date().toISOString(),
    };

    return "started";
  };

  const sourcesOf = ({ row }: Stored, rows: Json[]): Answer => ({
    data: {
      outcome: "found",
      tenant_id: row.tenant_id,
      namespace: namespaces.get(row.source_namespace_id ?? "") ?? null,
      rows,
    },
  });

  const planWork = async (
    name: string,
    args: Arguments,
    { id, context, subject_id: subject, tenant_id: tenant }: RequestRow,
  ): Promise<Answer> => {
    const stored = imports.get(`${tenant}/${subject}`);

    if (stored === undefined) {
      return { data: { outcome: "not_found" } };
    }

    if (name === "read_import_plan_job" || name === "stop_import_plan") {
      if (!isChecked(stored, context)) {
        return { data: { outcome: "replaced" } };
      }

      if (!mayCheck(stored)) {
        return AUTHORITY_LOST;
      }

      if (name === "stop_import_plan") {
        stored.row = {
          ...stored.row,
          checking_stopped: text.parse(args.p_code),
        };

        return { data: { outcome: "stopped", tenant_id: tenant } };
      }

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          acting_profile_id: stored.row.checking_profile_id,
        },
      };
    }

    const lease = await leaseOf(id, whole.parse(args.p_fencing_token));

    if (lease === undefined) {
      return LEASE_LOST;
    }

    if (!isChecked(stored, context)) {
      return { data: { outcome: "replaced" } };
    }

    if (!mayCheck(stored)) {
      return AUTHORITY_LOST;
    }

    if (name === SOURCES) {
      return sourcesOf(stored, []);
    }

    if (name !== "finish_import_plan") {
      return planChunk(
        name,
        stored,
        { chunk: lease.chunk_key, size: lease.chunk_size ?? 0 },
        args,
      );
    }

    const { row } = stored;
    const revision = row.checking_revision ?? 0;
    const plan = stored.plans.get(revision);

    if (
      plan === undefined ||
      plan.rows.size !== plan.count ||
      [...plan.rows.values()].some(({ planned }) => planned === "checking")
    ) {
      return {
        code: "23514",
        message: "imports_migration_plan_is_incomplete",
      };
    }

    change(stored, row.checking_operation_id ?? "", {
      ...countsOf(plan),
      ...NO_CHECK,
      status: "ready_to_review",
      plan_revision: revision,
      reviewed_plan_revision: revision,
      plan_started_at: row.checking_started_at,
    });

    return {
      data: { outcome: "finished", tenant_id: tenant, row_count: plan.count },
    };
  };

  const givenUpStarts = async (limit: number) => {
    const all = await workflows.requests();
    const starts = all.filter(({ subject_type: type }) => type === "import");

    const found = new Map(
      starts
        .filter(
          ({ status, context, subject_id: subject }, at) =>
            status === "dead_letter" &&
            context.chunk === 1 &&
            starts.findLastIndex(
              ({ subject_id: other }) => other === subject,
            ) === at,
        )
        .map(({ tenant_id: tenant, id }) => [tenant, id]),
    );

    return [...found]
      .slice(0, limit)
      .map(([tenant, id]) => ({ tenant_id: tenant, request_id: id }));
  };

  const work = async (
    name: string,
    args: Arguments,
  ): Promise<Answer | undefined> => {
    if (REVIEW_COMMANDS.has(name)) {
      return await review(name, args);
    }

    if (name === "list_given_up_import_starts") {
      return { data: await givenUpStarts(whole.parse(args.p_limit)) };
    }

    if (
      name !== "read_job_imports_switches" &&
      !JOB_COMMANDS.has(name) &&
      !PLAN_COMMANDS.has(name) &&
      !isFileJobCommand(name)
    ) {
      return undefined;
    }

    const held = heldSchema.parse(args);
    const requests = await workflows.requests();

    const call = requests.find(({ id }) => id === held.p_dispatch_request_id);

    if (
      call === undefined ||
      ([
        "read_waiting_import",
        "start_waiting_import",
        "stop_import_job",
        "request_waiting_import",
      ].includes(name) &&
        call.tenant_id !== args.p_expected_tenant_id)
    ) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const tenant = call.tenant_id;

    if (name === "read_job_imports_switches") {
      const states = await switches.backend("service", name, {
        p_dispatch_request_id: switches.requests.get(tenant) ?? "",
      });

      return "code" in states ? { ...states, message: "" } : states;
    }

    if (isFileJobCommand(name)) {
      const beforeClaim =
        name === "stop_import_file_read" && held.p_fencing_token === undefined;

      const lease = await leaseOf(call.id, held.p_fencing_token, beforeClaim);

      if (beforeClaim && lease !== undefined) {
        return { data: { outcome: "replaced" } };
      }

      return files.worker(
        name,
        args,
        call,
        (importId) => imports.get(`${tenant}/${importId}`)?.row,
        lease !== undefined,
        isProved,
      );
    }

    const isCheck = call.subject_type === "import_plan";

    if (name !== SOURCES && PLAN_COMMANDS.has(name) !== isCheck) {
      return { data: { outcome: "not_found" } };
    }

    if (isCheck) {
      return await planWork(name, args, call);
    }

    const stored = imports.get(`${tenant}/${call.subject_id}`);

    if (stored === undefined || stored.row.confirmed_at === null) {
      return { data: { outcome: "not_found" } };
    }

    const { row, plans, outcomes } = stored;

    if (name === "request_waiting_import") {
      const next = await requestNext(tenant);

      return {
        data:
          next === undefined
            ? { outcome: "nothing_to_request", tenant_id: tenant }
            : { outcome: "requested", tenant_id: tenant, request: next },
      };
    }

    if (name === "read_waiting_import") {
      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          is_waiting: row.status === "waiting_to_start",
        },
      };
    }

    if (
      row.status === "stopped" ||
      (row.status === "waiting_to_start" && call.status === "dead_letter")
    ) {
      return { data: { outcome: "replaced" } };
    }

    if (name === "start_waiting_import" || name === "stop_import_job") {
      if (!(await mayImport(stored))) {
        return AUTHORITY_LOST;
      }

      if (name === "stop_import_job") {
        if (held.p_only_waiting === true && row.status !== "waiting_to_start") {
          return { data: { outcome: "unchanged", tenant_id: tenant } };
        }

        await stopImport(stored, text.parse(args.p_code));

        return { data: { outcome: "stopped", tenant_id: tenant } };
      }

      return {
        data: {
          outcome: await startWaiting(stored),
          tenant_id: tenant,
        },
      };
    }

    if (name === "read_import_job") {
      if (!(await mayImport(stored))) {
        return AUTHORITY_LOST;
      }

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          acting_profile_id: row.acting_profile_id,
          acting_needs: [{ key: "imports.run" }],
          profile_id: "staff-import",
          profile_version: "1",
          waiting:
            row.status === "waiting_to_start"
              ? {
                  upload: files.describe(row.file_id),
                  mapping_version: row.mapping_version,
                  content: plans.get(row.plan_revision ?? 0)?.content ?? "",
                  is_out_of_date: isOutOfDate(row),
                }
              : null,
        },
      };
    }

    const lease = await leaseOf(call.id, held.p_fencing_token);

    if (lease === undefined) {
      return LEASE_LOST;
    }

    if (
      call.context.actorId !== row.acting_profile_id ||
      row.status === "waiting_to_start"
    ) {
      return { data: { outcome: "replaced" } };
    }

    const isLost = !(await mayImport(stored));

    if (
      isLost &&
      name !== "record_import_outcomes" &&
      name !== "record_import_lost_fields"
    ) {
      return AUTHORITY_LOST;
    }

    const size = lease.chunk_size ?? 0;
    const from = (lease.chunk_key - 1) * size;

    const plan = plans.get(row.plan_revision ?? 0);

    if (plan === undefined) {
      return { data: { outcome: "not_found" } };
    }

    const planned = [...plan.rows.values()].filter(
      (staged) =>
        staged.position > from &&
        staged.position <= from + size &&
        (staged.planned === "new" || writesToMatch(staged)),
    );

    if (name === SOURCES) {
      return sourcesOf(
        stored,
        planned.flatMap(
          ({
            content: { ordinal },
            source_id: sourceId,
            decision,
            reason_code: reason,
            fitted_record_ids: fitted,
          }) =>
            outcomes.has(ordinal)
              ? []
              : [
                  {
                    row: ordinal,
                    source_id: sourceFieldsIn(plan.content).some((key) =>
                      stored.leftOut.has(key),
                    )
                      ? null
                      : sourceId,
                    separate_from:
                      decision === "add_as_new" && fitted !== null
                        ? [...fitted]
                        : null,
                    chosen:
                      decision === "use_match" &&
                      reason !== "address_from_service",
                  },
                ],
        ),
      );
    }

    if (name === "read_import_unfiled_duplicates") {
      const unfiled = unfiledOf(stored);

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          more: unfiled.length > size,
          rows: unfiled.slice(0, size),
        },
      };
    }

    if (name === "record_import_duplicates") {
      const filed = duplicatesSchema.parse(args.p_duplicates);
      const due = new Set(unfiledOf(stored).map((each) => each.row));

      if (
        !filed.every(
          ({ row_number: number }) =>
            due.has(number) || stored.duplicates.has(number),
        )
      ) {
        return { code: "22023", message: "refused" };
      }

      for (const duplicate of filed) {
        if (!stored.duplicates.has(duplicate.row_number)) {
          stored.duplicates.set(duplicate.row_number, duplicate);
        }
      }

      return { data: { outcome: "recorded", tenant_id: tenant } };
    }

    if (name === "read_import_chunk") {
      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          row_count: row.row_count,
          plan_revision: row.plan_revision,
          confirmed_on: row.confirmed_at?.slice(0, 10) ?? null,
          use: columnUse(plan),
          left_out_fields: [...stored.leftOut.keys()],
          lost_fields: [...stored.leftOut.values()].flatMap((left) =>
            left.reason_code === "right_ended" ? [left.field_key] : [],
          ),
          required_fields: requiredIn(plan.content),
          rows: z.array(z.json()).parse(
            planned.flatMap((staged) => {
              if (outcomes.has(staged.content.ordinal)) {
                return [];
              }

              const handed = {
                ordinal: staged.content.ordinal,
                ...strippedRow(plan.content, stored.leftOut, staged.content),
                planned: staged.planned,
                household_rows: householdRows(plan, staged),
              };

              return staged.planned === "new"
                ? [handed]
                : [
                    {
                      ...handed,
                      record_id: staged.record_id,
                      record_revision: staged.record_revision,
                      fitted_record_ids: staged.fitted_record_ids,
                      ...strippedChanges(stored.leftOut, staged.changes ?? []),
                    },
                  ];
            }),
          ),
        },
      };
    }

    if (
      row.status !== "importing" ||
      !held.p_outcomes.every(({ row_number: wanted, outcome }) =>
        planned.some(
          (staged) =>
            staged.content.ordinal === wanted &&
            FITTING.get(staged.planned)?.has(outcome) === true,
        ),
      )
    ) {
      return { code: "22023", message: "refused" };
    }

    for (const outcome of held.p_outcomes) {
      if (
        !outcomes.has(outcome.row_number) &&
        (!isLost || !NOTHING_WRITTEN.has(outcome.outcome))
      ) {
        outcomes.set(outcome.row_number, outcome);
      }
    }

    if (!isLost && name === "record_import_lost_fields") {
      const due = planned.flatMap(({ content }) =>
        outcomes.has(content.ordinal) ? [] : [content],
      );

      for (const key of z.array(text).parse(args.p_fields)) {
        const first = firstRowWith(due, key);

        if (first !== undefined && !stored.leftOut.has(key)) {
          stored.leftOut.set(key, {
            field_key: key,
            reason_code: "right_ended",
            first_row: first,
          });
        }
      }
    }

    const counts = outcomeCounts(outcomes, [...plan.rows.values()]);

    const isDone =
      counts.not_written_count === 0 &&
      counts.not_filled_in_count === 0 &&
      counts.incomplete_count === 0 &&
      row.left_out_count === 0 &&
      row.held_count === 0;

    const isFinished =
      outcomes.size === (row.new_count ?? 0) + (row.update_count ?? 0);

    const ended = isDone ? "done" : "needs_attention";

    stored.row = {
      ...stored.row,
      ...counts,
      revision: row.revision + 1,
      status: isFinished ? ended : "importing",
      importing_stopped: isFinished ? null : stored.row.importing_stopped,
    };

    if (isFinished) {
      await requestNext(tenant);
    }

    if (isLost && !isFinished) {
      return AUTHORITY_LOST;
    }

    return {
      data: {
        outcome: "recorded",
        tenant_id: tenant,
        status: stored.row.status,
        written_count: counts.written_count,
        not_written_count: counts.not_written_count,
      },
    };
  };

  const edit = (
    name: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Json => {
    const { row, mappings } = stored;

    if (
      row.revision !== args.p_expected_revision ||
      row.confirmed_at !== null
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (name === "record_data_import_file") {
      return change(stored, operation, {
        ...planGone(row),
        ...NO_CHECK,
        status: row.status === "draft" ? "checking_file" : row.status,
        file_id: text.parse(args.p_file_id),
        file_name: text.parse(args.p_file_name),
        file_type: text.parse(args.p_file_type),
        file_bytes: whole.parse(args.p_file_bytes),
        mapping_version: null,
      });
    }

    const source = text.nullable().parse(args.p_source_namespace_id ?? null);

    if (
      source !== null &&
      namespaces.get(source)?.tenant_id !== row.tenant_id
    ) {
      return { outcome: "source_not_found" };
    }

    mappings.push({
      file_id: row.file_id,
      version: mappings.length + 1,
      header_row: args.p_header_row ?? null,
      separator: args.p_separator ?? null,
      text_encoding: args.p_text_encoding ?? null,
      columns: args.p_columns ?? null,
      confirmed: args.p_confirmed ?? null,
    });

    const namespaceId = args.p_confirmed === true ? source : null;

    return change(stored, operation, {
      ...planGone(row),
      ...NO_CHECK,
      mapping_version: mappings.length,
      source_namespace_id: namespaceId,
      reviewed_plan_revision:
        row.source_namespace_id === namespaceId
          ? row.reviewed_plan_revision
          : null,
    });
  };

  const read = (name: string, args: Arguments, stored: Stored): Json => {
    const { row, mappings, plans } = stored;

    if (name === "read_data_import") {
      const plan = plans.get(row.plan_revision ?? 0);

      const isCounted =
        row.confirmed_at === null &&
        row.needs_fixing_count === 0 &&
        row.needs_decision_count === 0;

      return {
        outcome: "found",
        import: { ...row },
        time_zone: "Asia/Bangkok",
        people: isCounted && plan !== undefined ? peopleIn(plan) : null,
        waits_for: waitsFor(stored),
        check_opened: plans.has(row.checking_revision ?? 0),
        mapping: mappings[(row.mapping_version ?? 0) - 1] ?? null,
        left_out_fields: [...stored.leftOut.values()].map((left) => ({
          ...left,
        })),
      };
    }

    if (name === "read_data_import_plan") {
      const plan = plans.get(whole.parse(args.p_plan_revision));

      return plan === undefined
        ? { outcome: "not_found" }
        : { outcome: "found", content: plan.content };
    }

    const planned = plans.get(row.plan_revision ?? 0)?.rows.values() ?? [];

    return {
      outcome: "found",
      rows: [...planned]
        .filter(
          ({ planned: group, content }) =>
            group === "needs_fixing" &&
            content.ordinal > whole.parse(args.p_after_row),
        )
        .slice(0, whole.parse(args.p_limit))
        .map(({ content }) => ({
          ordinal: content.ordinal,
          problems: content.problems.map(({ code, column, field }) => ({
            code,
            column,
            field,
          })),
        })),
    };
  };

  const run = async (
    name: string,
    args: Arguments,
  ): Promise<Json | undefined> => {
    const tenant = text.parse(args.p_tenant_id);
    const operation = text.safeParse(args.p_operation_id).data ?? "";

    if (name === "start_data_import") {
      const kind = text.parse(args.p_kind);

      if (!(await isOn(tenant, kind))) {
        return { outcome: "not_switched_on" };
      }

      const known = imports.get(`${tenant}/${operation}`);

      if (known !== undefined) {
        return answer("existing", known);
      }

      const stored: Stored = {
        row: {
          tenant_id: tenant,
          id: operation,
          kind,
          name: "People import, 1 May 2027, 09:00",
          status: "draft",
          revision: 1,
          file_id: null,
          file_name: null,
          file_type: null,
          file_bytes: null,
          mapping_version: null,
          source_namespace_id: null,
          ...NO_PLAN,
          ...NOT_PLANNED,
          ...NO_CHECK,
          last_plan_revision: 0,
          reviewed_plan_revision: null,
          ...outcomeCounts(new Map(), []),
          confirmed_at: null,
          confirmed_by: null,
          acting_profile_id: null,
          acting_assignment_id: null,
          importing_stopped: null,
          started_at: null,
        },
        mappings: [],
        plans: new Map(),
        decisions: [],
        outcomes: new Map(),
        duplicates: new Map(),
        leftOut: new Map(),
      };

      imports.set(`${tenant}/${operation}`, stored);

      return answer("recorded", stored);
    }

    const stored = imports.get(`${tenant}/${text.parse(args.p_import_id)}`);

    if (stored === undefined) {
      return { outcome: "not_found" };
    }

    const fileCall = {
      previous: () =>
        stored.mappings
          .filter((m) => m.file_id === stored.row.file_id)
          .flatMap((m) => z.array(z.json()).parse(m.columns)),
      row: () => stored.row,
      person: people.get(tenant) ?? "",
      member: {
        user: staff.get(tenant)?.userId ?? "",
        assignment: staff.get(tenant)?.assignmentId ?? "",
      },
      recordFile: (file: Arguments) =>
        edit(
          "record_data_import_file",
          { ...file, p_expected_revision: stored.row.revision },
          stored,
          text.parse(file.p_operation_id),
        ),
    };

    if (["read_data_import_file", "read_data_import_header"].includes(name)) {
      return await files.human(name, args, fileCall);
    }

    if (name === "count_data_import_people") {
      const plan = stored.plans.get(stored.row.plan_revision ?? 0);

      return {
        outcome: "found",
        tenant_id: tenant,
        people:
          plan === undefined
            ? { new: 0, updates: 0, not_writable: 0 }
            : writableIn(plan, z.array(text).parse(args.p_left_out_fields)),
      };
    }

    if (name.startsWith("read_")) {
      return read(name, args, stored);
    }

    const counted =
      name === "confirm_data_import" && stored.row.confirmed_at !== null;

    if (!counted && !(await isOn(tenant, stored.row.kind))) {
      return { outcome: "not_switched_on" };
    }

    if (name === "request_data_import_plan" && confirmations.has(operation)) {
      return undefined;
    }

    if (isUploadCommand(name)) {
      return await files.human(name, args, fileCall);
    }

    if (name !== "confirm_data_import" && steps.get(operation) !== undefined) {
      const known = { outcome: "existing", import: { ...stored.row } };

      return name === "request_data_import_plan"
        ? { ...known, request_id: null }
        : known;
    }

    switch (name) {
      case "confirm_data_import": {
        return await confirm(tenant, args, stored, operation);
      }

      case "request_data_import_plan": {
        return await request(tenant, args, stored, operation);
      }

      default: {
        return edit(name, args, stored, operation);
      }
    }
  };

  const nameSource = (name: string, args: Arguments): Json => {
    const tenant = text.parse(args.p_tenant_id);

    const own = [...namespaces.values()].filter(
      ({ tenant_id: owner }) => owner === tenant,
    );

    if (name === "list_imports_source_namespaces") {
      return { outcome: "found", namespaces: own };
    }

    const wanted = {
      source_system: args.p_source_system ?? null,
      installation: args.p_installation ?? null,
      mode: args.p_mode ?? null,
    };

    const known = own.find(
      (each) =>
        each.source_system === wanted.source_system &&
        each.installation === wanted.installation &&
        each.mode === wanted.mode,
    );

    const namespace = known ?? {
      id: randomUUID(),
      tenant_id: tenant,
      environment: "preview",
      ...wanted,
    };

    namespaces.set(namespace.id, namespace);

    return {
      outcome: known === undefined ? "registered" : "existing",
      namespace,
    };
  };

  return {
    ...switches,
    work: {
      ...workflows,
      rpc: async (name, args) =>
        CLAIMS.has(name)
          ? claimed(given(args))
          : ((await work(name, given(args))) ??
            (await workflows.rpc(name, args))),
    },
    outcomes: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ outcomes }) => [...outcomes.values()])
          .toSorted((first, second) => first.row_number - second.row_number),
      ),
    receiving: async ({ tenantId, importId, fileId, from }) => {
      const draft = imports.get(`${tenantId}/${importId}`)?.row;

      return await Promise.resolve(
        draft?.confirmed_at === null &&
          files
            .recorded()
            .some(
              (file) =>
                file.tenant_id === tenantId &&
                file.import_id === importId &&
                file.id === fileId &&
                file.import_revision === draft.revision &&
                file.state === "receiving" &&
                file.received_bytes === from,
            ),
      );
    },
    personOf: (tenant) => people.get(tenant) ?? randomUUID(),
    assignmentOf: (tenant) => staff.get(tenant) ?? newMember(),
    addColleague: async (tenant) => {
      const colleague = newMember();
      members.set(colleague.assignmentId, {
        tenant,
        userId: colleague.userId,
      });

      return await Promise.resolve(colleague);
    },
    replaceStaff: async (tenant) => {
      const colleague = newMember();
      staff.set(tenant, colleague);
      people.set(tenant, randomUUID());
      members.set(colleague.assignmentId, {
        tenant,
        userId: colleague.userId,
      });
      await Promise.resolve();
    },
    endAssignment: async (tenant) => {
      members.delete(staff.get(tenant)?.assignmentId ?? "");
      await Promise.resolve();
    },
    heldRows: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ plans }) =>
            [...plans.values()].flatMap(({ held }) => held),
          ),
      ),
    loseUpload: async (importId) => {
      files.lose(importId);
      await Promise.resolve();
    },
    agePlan: async (importId, hours) => {
      for (const stored of imports.values()) {
        const { row } = stored;

        if (row.id === importId && row.plan_started_at !== null) {
          const aged = Date.parse(row.plan_started_at) - hours * HOUR_MS;
          stored.row = {
            ...row,
            plan_started_at: new Date(aged).toISOString(),
          };
        }
      }

      await Promise.resolve();
    },
    duplicates: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ duplicates }) => [...duplicates.values()]),
      ),
    recorded: async () =>
      await Promise.resolve(
        z
          .json()
          .parse([
            files.recorded(),
            ...[...imports.values()].map(
              ({ row, mappings, plans, decisions, outcomes, duplicates }) => [
                { ...row },
                mappings,
                [...plans.values()].map(({ content, rows, held }) => [
                  content,
                  [...rows.values()],
                  held.map((hold) => ({ ...hold })),
                ]),
                decisions,
                [...outcomes.values()],
                [...duplicates.values()],
              ],
            ),
          ]),
      ),
    startFirstImporter: async (tenant) => {
      await Promise.resolve(firstImporter.add(tenant));
    },
    endFirstImporter: async (tenant) => {
      await Promise.resolve(firstImporter.delete(tenant));
    },
    backend: async (caller, name, args) => {
      if (NAMESPACE_COMMANDS.has(name)) {
        return staffTenant(caller) === args.p_tenant_id
          ? { data: await Promise.resolve(nameSource(name, args)) }
          : { code: "42501" };
      }

      if (!name.includes("data_import")) {
        return await switches.backend(caller, name, args);
      }

      if (staffTenant(caller) !== args.p_tenant_id) {
        return { code: "42501" };
      }

      const data = await run(name, args);

      return data === undefined ? { code: "22023" } : { data };
    },
  };
}
