import { StrictTableQuery } from "../fixtures/strict-table-client";

import type {
  CreateDispatchRequestInput,
  RequestWorkflowDispatchDeps,
  WorkflowDispatchRequestRow,
} from "../../src/workflows/ledger";

type Row = WorkflowDispatchRequestRow;
type Insert = Pick<
  Row,
  | "tenant_id"
  | "idempotency_key"
  | "product_area"
  | "workflow_name"
  | "subject_type"
  | "subject_id"
  | "context"
  | "schema_version"
  | "status"
>;
type Patch = Partial<Row>;
type Fields = Record<string, unknown>;

const TABLE = "workflow_dispatch_requests";

function column(actual: string, supported: string) {
  if (actual !== supported)
    throw new Error(
      `unmodelled ledger column ${actual}, expected ${supported}`,
    );
}

function selectAll<T>(args: unknown[], query: T) {
  if (args.length !== 0)
    throw new Error("unmodelled projection on ledger write");
  return query;
}

function shape(value: object, allowed: string[]) {
  const unknown = Object.keys(value).find((name) => !allowed.includes(name));
  if (unknown) throw new Error(`unmodelled ledger field ${unknown}`);
}

const result = <T>(data: T) => ({ data: structuredClone(data), error: null });

export class WorkflowLedgerTable {
  readonly rows: Row[] = [];
  readonly writes: object[] = [];
  readonly claims = new Map<string, string>();
  held: string | null = null;
  now = "";
  private outstanding = 0;
  private sequence = 0;

  private finish<T>(read: () => T): T {
    this.outstanding--;
    return read();
  }

  assertComplete() {
    if (this.outstanding !== 0)
      throw new Error("incomplete ledger query chain");
  }

  private write(row: Row, patch: Patch) {
    shape(patch, [
      "status",
      "dispatch_attempts",
      "event_ids",
      "dispatched_at",
      "last_error_code",
      "last_error_message",
      "next_attempt_at",
      "dead_letter_at",
    ]);
    this.writes.push(structuredClone(patch));
    Object.assign(row, structuredClone(patch));
  }

  private update(patch: Patch) {
    return {
      eq: (field: string, id: string) => {
        column(field, "id");
        return {
          in: (status: string, values: string[]) => {
            column(status, "status");
            return {
              select: (...args: unknown[]) =>
                selectAll(args, {
                  maybeSingle: () =>
                    this.finish(() => {
                      const row = this.rows.find(
                        (item) =>
                          item.id === id && values.includes(item.status),
                      );
                      if (row) this.write(row, patch);
                      return result(row ?? null);
                    }),
                }),
            };
          },
        };
      },
      in: (field: string, ids: string[]) => {
        column(field, "id");
        return {
          in: (status: string, values: string[]) =>
            this.finish(() => {
              column(status, "status");
              for (const row of this.rows.filter(
                (item) => ids.includes(item.id) && values.includes(item.status),
              ))
                this.write(row, patch);
              return result(null);
            }),
        };
      },
    };
  }

  private upsert(input: Insert, options: Fields) {
    shape(options, ["onConflict", "ignoreDuplicates"]);
    if (
      options.onConflict !== "tenant_id,idempotency_key" ||
      options.ignoreDuplicates !== true
    )
      throw new Error("unsupported ledger upsert conflict policy");
    shape(input, [
      "tenant_id",
      "idempotency_key",
      "product_area",
      "workflow_name",
      "subject_type",
      "subject_id",
      "context",
      "schema_version",
      "status",
    ]);
    return {
      select: (...args: unknown[]) =>
        selectAll(args, {
          maybeSingle: () =>
            this.finish(() => {
              if (
                this.rows.some(
                  (row) =>
                    row.tenant_id === input.tenant_id &&
                    row.idempotency_key === input.idempotency_key,
                )
              )
                return result(null);
              for (const field of [
                "tenant_id",
                "idempotency_key",
                "workflow_name",
                "subject_type",
                "subject_id",
                "product_area",
              ] as const) {
                if (!input[field])
                  throw new Error("missing required ledger column " + field);
              }
              const id = `dddddddd-dddd-4ddd-8ddd-${String(this.rows.length + 1).padStart(12, "0")}`;
              const row: Row = {
                id,
                dispatch_attempts: 0,
                event_ids: [],
                next_attempt_at: this.now,
                last_error_code: null,
                last_error_message: null,
                dispatched_at: null,
                dead_letter_at: null,
                created_at: this.now,
                updated_at: this.now,
                ...structuredClone(input),
                schema_version: input.schema_version ?? 1,
                status: input.status ?? "pending",
                context: input.context ?? {},
              };
              this.rows.push(row);
              this.writes.push(structuredClone(row));
              return result(row);
            }),
        }),
    };
  }

  seedStored(input: CreateDispatchRequestInput) {
    this.outstanding++;
    const stored = this.upsert(
      {
        tenant_id: input.tenantId,
        idempotency_key: input.idempotencyKey,
        product_area: input.productArea,
        workflow_name: input.workflowName,
        subject_type: input.subject.type,
        subject_id: input.subject.id,
        context: input.context ?? {},
        schema_version: 1,
        status: "pending",
      },
      { onConflict: "tenant_id,idempotency_key", ignoreDuplicates: true },
    )
      .select()
      .maybeSingle();
    if (!stored.data) throw new Error("stored fixture must have its own key");
    this.writes.pop();
    return stored.data;
  }

  private select(columns: string, ...options: unknown[]) {
    if (options.length) throw new Error("unmodelled ledger select options");
    column(columns, "*");
    const read = new StrictTableQuery(
      TABLE,
      this.rows.map((row) => ({ ...structuredClone(row) })),
    ).select(columns);
    const single = () => this.finish(() => Promise.resolve(read.single()));
    return {
      eq: (field: string, value: string) => {
        read.eq(field, value);
        if (field === "id") return { single };
        column(field, "tenant_id");
        return {
          eq: (key: string, id: string) => {
            column(key, "idempotency_key");
            read.eq(key, id);
            return { single };
          },
        };
      },
      in: (field: string, values: string[]) => {
        column(field, "status");
        return {
          lte: (date: string, now: string) => {
            column(date, "next_attempt_at");
            return {
              order: (sort: string, options: { ascending: boolean }) => {
                column(sort, "next_attempt_at");
                shape(options, ["ascending"]);
                return {
                  limit: (limit: number) =>
                    this.finish(() => {
                      const due = this.rows
                        .filter((row) => row.next_attempt_at <= now)
                        .map((row) => ({ ...structuredClone(row) }));
                      return new StrictTableQuery(TABLE, due)
                        .select(columns)
                        .in(field, values)
                        .order(sort, options)
                        .limit(limit);
                    }),
                };
              },
            };
          },
        };
      },
    };
  }

  private rpc(name: string, args: Fields) {
    const tenant = String(args.p_tenant_id);
    if (name === "acquire_workflow_work_claim") {
      shape(args, [
        "p_tenant_id",
        "p_subject_type",
        "p_subject_id",
        "p_claimed_by",
        "p_ttl_seconds",
      ]);
      for (const name of ["p_subject_type", "p_subject_id", "p_claimed_by"]) {
        if (typeof args[name] !== "string" || !args[name])
          throw new Error("missing required claim argument " + name);
      }
      const subject = [tenant, args.p_subject_type, args.p_subject_id].join(
        "/",
      );
      if (subject === this.held || this.claims.has(subject))
        return result({ acquired: false, tenant_id: tenant });
      const id = `claim-${++this.sequence}`;
      this.claims.set(subject, id);
      return result({ acquired: true, claim_id: id, tenant_id: tenant });
    }
    if (name !== "release_workflow_work_claim")
      throw new Error(`unmodelled ledger RPC ${name}`);
    shape(args, ["p_tenant_id", "p_claim_id", "p_status"]);
    const entry = [...this.claims].find(
      ([subject, id]) =>
        subject.startsWith(tenant + "/") && id === args.p_claim_id,
    );
    return result({
      released: entry ? this.claims.delete(entry[0]) : false,
      tenant_id: tenant,
    });
  }

  client() {
    return {
      from: (table: string) => {
        column(table, TABLE);
        this.outstanding++;
        return {
          select: this.select.bind(this),
          upsert: this.upsert.bind(this),
          update: this.update.bind(this),
        };
      },
      rpc: this.rpc.bind(this),
    } as unknown as RequestWorkflowDispatchDeps["client"];
  }
}
