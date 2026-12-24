import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { LEASE_LOST } from "../issue-2547/harness";
import type { Answer } from "../issue-2547/harness";
import { memoryWorld as workflowWorld } from "../issue-2547/memory-world";
import { staffTenant } from "../issue-2552/harness";
import type { Arguments } from "../issue-2552/harness";
import { memoryWorld as switchWorld } from "../issue-2552/memory-world";
import type { World } from "./harness";

const text = z.string();
const whole = z.number().int();

const contentSchema = z.looseObject({
  schemaVersion: whole,
  rowCount: whole.optional(),
  rows: z.array(z.json()).optional(),
});

const problemSchema = z.object({
  code: text,
  column: whole,
  field: text.nullable(),
});

const rowSchema = z.looseObject({
  ordinal: whole,
  disposition: text,
  problems: z.array(problemSchema),
});

const heldSchema = z.object({
  p_dispatch_request_id: text,
  p_fencing_token: whole.optional(),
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

const JOB_COMMANDS = new Set([
  "read_import_job",
  "read_import_chunk",
  "record_import_outcomes",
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

interface Row {
  tenant_id: string;
  id: string;
  kind: string;
  name: string;
  status: string;
  revision: number;
  file_id: string | null;
  file_name: string | null;
  file_type: string | null;
  file_bytes: number | null;
  mapping_version: number | null;
  plan_revision: number | null;
  row_count: number | null;
  new_count: number | null;
  needs_fixing_count: number | null;
  written_count: number;
  not_written_count: number;
  confirmed_at: string | null;
  confirmed_by: string | null;
  acting_profile_id: string | null;
}

interface Plan {
  readonly operation: string;
  readonly mapping: number | null;
  readonly content: string;
  readonly count: number;
  readonly rows: Map<number, z.output<typeof rowSchema>>;
}

interface Stored {
  row: Row;
  readonly mappings: { [key: string]: Json }[];
  readonly plans: Plan[];
  readonly outcomes: Map<number, RowOutcome>;
}

const NO_PLAN = {
  plan_revision: null,
  row_count: null,
  new_count: null,
  needs_fixing_count: null,
};

export function memoryWorld(A?: string, person = randomUUID()): World {
  const switches = switchWorld(A);
  const workflows = workflowWorld(switches.A, switches.B);
  const imports = new Map<string, Stored>();
  const steps = new Map<string, string>();
  const active = new Set<string>();

  const people = new Map([
    [switches.A, person],
    [switches.B, randomUUID()],
  ]);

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

  const planChange = (
    name: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Json => {
    const revision = whole.parse(args.p_plan_revision);
    const plan = stored.plans[revision - 1];

    if (
      plan === undefined ||
      stored.row.confirmed_at !== null ||
      revision <= (stored.row.plan_revision ?? 0) ||
      plan.mapping !== stored.row.mapping_version ||
      (name === "finish_data_import_plan" && plan.operation !== operation)
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (name === "stage_data_import_rows") {
      for (const row of z.array(rowSchema).parse(args.p_rows)) {
        plan.rows.set(row.ordinal, row);
      }

      return { outcome: "staged" };
    }

    const planned = [...plan.rows.values()];

    const fixing = planned.filter(
      ({ disposition }) => disposition !== "proposed",
    ).length;

    if (planned.length !== plan.count) {
      throw new Error("incomplete");
    }

    return change(stored, operation, {
      status: "ready_to_review",
      plan_revision: revision,
      row_count: planned.length,
      new_count: planned.length - fixing,
      needs_fixing_count: fixing,
    });
  };

  const confirm = async (
    tenant: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json> => {
    const { row } = stored;
    const firstKey = `workflow-chunk/import/${row.id}/${row.plan_revision}/1`;

    if (row.plan_revision !== args.p_plan_revision) {
      return { outcome: "changed_elsewhere" };
    }

    if (row.confirmed_at !== null) {
      const requests = await workflows.requests();

      const waiting = requests.find(
        ({ idempotency_key: key, status }) =>
          key === firstKey && status === "pending",
      );

      return {
        outcome: "existing",
        import: { ...row },
        request_id: waiting?.id ?? null,
      };
    }

    if (row.needs_fixing_count !== 0) {
      return { outcome: "needs_fixing" };
    }

    if (row.row_count === 0) {
      return { outcome: "nothing_to_add" };
    }

    if (active.has(tenant)) {
      return { outcome: "other_import_running" };
    }

    const actorId = people.get(tenant) ?? "";

    change(stored, operation, {
      status: "importing",
      confirmed_at: new Date().toISOString(),
      confirmed_by: tenant,
      acting_profile_id: actorId,
    });

    const request = await workflows.create({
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
      request_id: request?.id ?? null,
    };
  };

  const work = async (
    name: string,
    args: Arguments,
  ): Promise<Answer | undefined> => {
    if (name !== "read_job_imports_switches" && !JOB_COMMANDS.has(name)) {
      return undefined;
    }

    const held = heldSchema.parse(args);
    const requests = await workflows.requests();

    const request = requests.find(
      ({ id }) => id === held.p_dispatch_request_id,
    );

    if (request === undefined) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const tenant = request.tenant_id;

    if (name === "read_job_imports_switches") {
      const states = await switches.backend("service", name, {
        p_dispatch_request_id: switches.requests.get(tenant) ?? "",
      });

      return "code" in states ? { ...states, message: "" } : states;
    }

    const stored = imports.get(`${tenant}/${request.subject_id}`);

    if (stored === undefined || stored.row.confirmed_at === null) {
      return { data: { outcome: "not_found" } };
    }

    const { row, plans, outcomes } = stored;

    if (name === "read_import_job") {
      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          acting_profile_id: row.acting_profile_id,
          acting_needs: [{ key: "imports.run" }],
          profile_id: "staff-import",
          profile_version: "1",
        },
      };
    }

    const leases = await workflows.leases();

    const lease = leases.find(
      (each) =>
        each.dispatch_request_id === request.id &&
        each.fencing_token === held.p_fencing_token &&
        each.status === "leased" &&
        Date.parse(each.lease_expires_at ?? "") > Date.now(),
    );

    if (lease === undefined) {
      return LEASE_LOST;
    }

    if (request.context.actorId !== row.acting_profile_id) {
      return { data: { outcome: "replaced" } };
    }

    const size = lease.chunk_size ?? 0;
    const from = (lease.chunk_key - 1) * size;

    const planned = [
      ...(plans[(row.plan_revision ?? 0) - 1]?.rows.values() ?? []),
    ].slice(from, from + size);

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
      if (!outcomes.has(outcome.row_number)) {
        outcomes.set(outcome.row_number, outcome);
      }
    }

    const written = [...outcomes.values()].filter(
      ({ outcome }) => outcome === "added",
    ).length;

    const done = written === row.row_count ? "done" : "needs_attention";

    stored.row = {
      ...row,
      revision: row.revision + 1,
      written_count: written,
      not_written_count: outcomes.size - written,
      status: outcomes.size === row.row_count ? done : "importing",
    };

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
    const { row, mappings, plans } = stored;

    if (
      row.revision !== args.p_expected_revision ||
      row.confirmed_at !== null
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (name === "record_data_import_file") {
      return change(stored, operation, {
        ...NO_PLAN,
        status: row.status === "draft" ? "checking_file" : row.status,
        file_id: text.parse(args.p_file_id),
        file_name: text.parse(args.p_file_name),
        file_type: text.parse(args.p_file_type),
        file_bytes: whole.parse(args.p_file_bytes),
        mapping_version: null,
      });
    }

    if (name === "record_data_import_columns") {
      mappings.push({
        version: mappings.length + 1,
        header_row: args.p_header_row ?? null,
        separator: args.p_separator ?? null,
        text_encoding: args.p_text_encoding ?? null,
        columns: args.p_columns ?? null,
        confirmed: args.p_confirmed ?? null,
      });

      return change(stored, operation, {
        ...NO_PLAN,
        mapping_version: mappings.length,
      });
    }

    const content = text.parse(args.p_content);
    const { rows, rowCount } = contentSchema.parse(JSON.parse(content));

    plans.push({
      operation,
      mapping: row.mapping_version,
      content,
      count: rows?.length ?? rowCount ?? 0,
      rows: new Map(),
    });

    return { outcome: "opened", plan_revision: plans.length };
  };

  const read = (name: string, args: Arguments, stored: Stored): Json => {
    const { row, mappings, plans } = stored;

    if (name === "read_data_import") {
      return {
        outcome: "found",
        import: { ...row },
        mapping: mappings[(row.mapping_version ?? 0) - 1] ?? null,
      };
    }

    if (name === "read_data_import_plan") {
      const plan = plans[whole.parse(args.p_plan_revision) - 1];

      return plan === undefined
        ? { outcome: "not_found" }
        : { outcome: "found", content: plan.content };
    }

    if (name === "read_data_import_outcomes") {
      return {
        outcome: "found",
        rows: [...stored.outcomes.values()]
          .filter(
            ({ row_number: number, outcome }) =>
              outcome === args.p_outcome &&
              number > whole.parse(args.p_after_row),
          )
          .sort((one, other) => one.row_number - other.row_number)
          .slice(0, whole.parse(args.p_limit))
          .map(({ row_number: ordinal, reason_code: code }) => ({
            ordinal,
            code,
          })),
      };
    }

    const planned = plans[(row.plan_revision ?? 0) - 1]?.rows.values() ?? [];

    return {
      outcome: "found",
      rows: z.array(z.json()).parse(
        [...planned]
          .filter(
            ({ ordinal, disposition }) =>
              disposition !== "proposed" &&
              ordinal > whole.parse(args.p_after_row),
          )
          .slice(0, whole.parse(args.p_limit))
          .map(({ ordinal, problems }) => ({ ordinal, problems })),
      ),
    };
  };

  const run = async (name: string, args: Arguments): Promise<Json> => {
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
          written_count: 0,
          not_written_count: 0,
          confirmed_at: null,
          confirmed_by: null,
          acting_profile_id: null,
        },
        mappings: [],
        plans: [],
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

    if (!(await isOn(tenant, stored.row.kind))) {
      return { outcome: "not_switched_on" };
    }

    if (name !== "confirm_data_import" && steps.get(operation) !== undefined) {
      return answer("existing", stored);
    }

    switch (name) {
      case "confirm_data_import": {
        return await confirm(tenant, args, stored, operation);
      }

      case "stage_data_import_rows":
      case "finish_data_import_plan": {
        return planChange(name, args, stored, operation);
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
    recorded: async () =>
      await Promise.resolve(
        z
          .json()
          .parse(
            [...imports.values()].map(({ row, mappings, plans, outcomes }) => [
              { ...row },
              mappings,
              plans.map(({ content }) => content),
              [...outcomes.values()],
            ]),
          ),
      ),
    startFirstImporter: async (tenant) => {
      await Promise.resolve(active.add(tenant));
    },
    backend: async (caller, name, args) => {
      if (!name.includes("data_import")) {
        return await switches.backend(caller, name, args);
      }

      return staffTenant(caller) === args.p_tenant_id
        ? { data: await run(name, args) }
        : { code: "42501" };
    },
  };
}
