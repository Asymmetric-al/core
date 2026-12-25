import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { LEASE_LOST } from "../issue-2547/harness";
import type { Answer, RequestRow } from "../issue-2547/harness";
import { memoryWorld as workflowWorld } from "../issue-2547/memory-world";
import { staffTenant } from "../issue-2552/harness";
import type { Arguments } from "../issue-2552/harness";
import { memoryWorld as switchWorld } from "../issue-2552/memory-world";
import type { World } from "./harness";
import {
  countsOf,
  decide,
  isChecked,
  NO_CHECK,
  NO_PLAN,
  NOT_PLANNED,
  planChunk,
  planGone,
  recordsOf,
  rowsOf,
} from "./memory-plan";
import type { PlannedImport, Reviewed } from "./memory-plan";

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
        outcome: z.enum(["added", "not_added"]),
        reason_code: text.nullable(),
        added_record_id: text.nullable(),
      }),
    )
    .default([]),
});

const HOUR_MS = 3_600_000;

const isOutOfDate = ({ plan_started_at: startedAt }: PlannedImport) =>
  Date.parse(startedAt ?? "") < Date.now() - 24 * HOUR_MS;

const JOB_COMMANDS = new Set([
  "request_waiting_import",
  "read_waiting_import",
  "start_waiting_import",
  "stop_import_job",
  "read_import_job",
  "read_import_chunk",
  "record_import_outcomes",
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

const REVIEW_COMMANDS = new Set([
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
  readonly written_count: number;
  readonly not_written_count: number;
  readonly confirmed_by: string | null;
  readonly acting_profile_id: string | null;
  readonly acting_assignment_id: string | null;
  readonly importing_stopped: string | null;
  readonly started_at: string | null;
}

interface Stored extends Reviewed {
  row: Row;
  readonly mappings: { [key: string]: Json }[];
  readonly outcomes: Map<number, RowOutcome>;
}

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
  const imports = new Map<string, Stored>();
  const steps = new Map<string, string>();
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
    const { row } = stored;
    const firstKey = `workflow-chunk/import/${row.id}/${row.plan_revision}/1`;

    if (row.plan_revision !== args.p_plan_revision) {
      return { outcome: "changed_elsewhere" };
    }

    if (row.confirmed_at !== null) {
      return {
        outcome: "existing",
        import: { ...row },
        request_id: await waitingRequest(firstKey),
      };
    }

    if (row.revision !== args.p_expected_revision) {
      return { outcome: "changed_elsewhere" };
    }

    if (steps.has(operation)) {
      return undefined;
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

    if (row.new_count === 0) {
      return { outcome: "nothing_to_add" };
    }

    const waits =
      oldestWaiting(tenant) !== undefined ||
      runningImport(tenant) !== undefined ||
      (await pausedStillWrites(tenant));

    if ((waits && args.p_may_wait !== true) || firstImporter.has(tenant)) {
      return { outcome: "other_import_running" };
    }

    const actorId = people.get(tenant) ?? "";

    confirmations.add(operation);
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
      await requestNext(tenant);

      return {
        outcome: "recorded",
        import: { ...stored.row },
        request_id: null,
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

  const leaseOf = async (requestId: string, token: number | undefined) => {
    const leases = await workflows.leases();

    return leases.find(
      (each) =>
        each.dispatch_request_id === requestId &&
        each.fencing_token === token &&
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

    await stopImport(stored, "authority_lost");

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

  const givenUpStarts = async (limit: number): Promise<string[]> => {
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

    return [...found.values()].slice(0, limit);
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
      !PLAN_COMMANDS.has(name)
    ) {
      return undefined;
    }

    const held = heldSchema.parse(args);
    const requests = await workflows.requests();

    const call = requests.find(({ id }) => id === held.p_dispatch_request_id);

    if (call === undefined) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const tenant = call.tenant_id;

    if (name === "read_job_imports_switches") {
      const states = await switches.backend("service", name, {
        p_dispatch_request_id: switches.requests.get(tenant) ?? "",
      });

      return "code" in states ? { ...states, message: "" } : states;
    }

    if (PLAN_COMMANDS.has(name) !== (call.subject_type === "import_plan")) {
      return { data: { outcome: "not_found" } };
    }

    if (PLAN_COMMANDS.has(name)) {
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
                  file_id: row.file_id,
                  file_type: row.file_type,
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

    if (isLost && name === "read_import_chunk") {
      return AUTHORITY_LOST;
    }

    const size = lease.chunk_size ?? 0;
    const from = (lease.chunk_key - 1) * size;

    const planned = [
      ...(plans.get(row.plan_revision ?? 0)?.rows.values() ?? []),
    ].flatMap(({ position, planned: group, content }) =>
      position > from && position <= from + size && group === "new"
        ? [content]
        : [],
    );

    if (name === "read_import_chunk") {
      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          row_count: row.row_count,
          rows: z
            .array(z.json())
            .parse(planned.filter(({ ordinal }) => !outcomes.has(ordinal))),
        },
      };
    }

    if (
      row.status !== "importing" ||
      !held.p_outcomes.every(({ row_number: wanted }) =>
        planned.some(({ ordinal }) => ordinal === wanted),
      )
    ) {
      return { code: "22023", message: "refused" };
    }

    for (const outcome of held.p_outcomes) {
      if (
        !outcomes.has(outcome.row_number) &&
        (!isLost || outcome.outcome === "added")
      ) {
        outcomes.set(outcome.row_number, outcome);
      }
    }

    const written = [...outcomes.values()].filter(
      ({ outcome }) => outcome === "added",
    ).length;

    const waiting =
      (row.left_out_count ?? 0) +
      (row.held_count ?? 0) +
      (row.fill_in_count ?? 0);

    const done =
      written === row.new_count && waiting === 0 ? "done" : "needs_attention";

    const isFinished = outcomes.size === row.new_count;

    stored.row = {
      ...stored.row,
      revision: row.revision + 1,
      written_count: written,
      not_written_count: outcomes.size - written,
      status: isFinished ? done : "importing",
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
        written_count: written,
        not_written_count: outcomes.size - written,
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

    mappings.push({
      version: mappings.length + 1,
      header_row: args.p_header_row ?? null,
      separator: args.p_separator ?? null,
      text_encoding: args.p_text_encoding ?? null,
      columns: args.p_columns ?? null,
      confirmed: args.p_confirmed ?? null,
    });

    return change(stored, operation, {
      ...planGone(row),
      ...NO_CHECK,
      mapping_version: mappings.length,
    });
  };

  const read = (name: string, args: Arguments, stored: Stored): Json => {
    const { row, mappings, plans } = stored;

    if (name === "read_data_import") {
      return {
        outcome: "found",
        import: { ...row },
        time_zone: "Asia/Bangkok",
        waits_for: waitsFor(stored),
        check_opened: plans.has(row.checking_revision ?? 0),
        mapping: mappings[(row.mapping_version ?? 0) - 1] ?? null,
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
          ...NO_PLAN,
          ...NOT_PLANNED,
          ...NO_CHECK,
          last_plan_revision: 0,
          reviewed_plan_revision: null,
          written_count: 0,
          not_written_count: 0,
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
      };

      imports.set(`${tenant}/${operation}`, stored);

      return answer("recorded", stored);
    }

    const stored = imports.get(`${tenant}/${text.parse(args.p_import_id)}`);

    if (stored === undefined) {
      return { outcome: "not_found" };
    }

    if (name.startsWith("read_")) {
      return read(name, args, stored);
    }

    const counted =
      name === "confirm_data_import" &&
      stored.row.confirmed_at !== null &&
      stored.row.plan_revision === args.p_plan_revision;

    if (!counted && !(await isOn(tenant, stored.row.kind))) {
      return { outcome: "not_switched_on" };
    }

    if (name === "request_data_import_plan" && confirmations.has(operation)) {
      return undefined;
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
    recorded: async () =>
      await Promise.resolve(
        z
          .json()
          .parse(
            [...imports.values()].map(
              ({ row, mappings, plans, decisions, outcomes }) => [
                { ...row },
                mappings,
                [...plans.values()].map(({ content, rows, held }) => [
                  content,
                  [...rows.values()],
                  held.map((hold) => ({ ...hold })),
                ]),
                decisions,
                [...outcomes.values()],
              ],
            ),
          ),
      ),
    startFirstImporter: async (tenant) => {
      await Promise.resolve(firstImporter.add(tenant));
    },
    endFirstImporter: async (tenant) => {
      await Promise.resolve(firstImporter.delete(tenant));
    },
    backend: async (caller, name, args) => {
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
