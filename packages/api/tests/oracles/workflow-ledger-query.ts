import { z } from "zod";

import {
  UnsupportedLedgerQueryError,
  comparable,
  only,
  supported,
  tableName,
} from "./workflow-ledger-rows";
import type { Fields, FixtureRow, Result } from "./workflow-ledger-rows";
import { SupabaseQuery } from "../fixtures/supabase-query";
import { StrictTableQuery } from "../fixtures/strict-table-client";

type Matcher = (row: FixtureRow) => boolean;

type Execute = (matches: Matcher) => FixtureRow[] | Result;

const nullableText = z.string().nullable();

function storedRow(row: FixtureRow) {
  if (row.context === null) {
    throw new Error("invalid ledger context");
  }

  return {
    ...row,
    context: row.context,
    last_error_code: nullableText.parse(row.last_error_code),
    last_error_message: nullableText.parse(row.last_error_message),
  };
}

const historyColumns =
  "id, idempotency_key, status, dispatch_attempts, created_at";

const historyRow = ({
  id,
  idempotency_key,
  status,
  dispatch_attempts,
  created_at,
}: FixtureRow) => ({
  id,
  idempotency_key,
  status,
  dispatch_attempts,
  created_at,
});

export class LedgerQuery<Data = null> extends SupabaseQuery<Result<Data>> {
  private readonly project?: (rows: FixtureRow[]) => Promise<Result<Data>>;
  private readonly execute: Execute;
  private readonly exactCount: boolean;
  private readonly filters: Matcher[] = [];
  private readonly orders: {
    column: keyof FixtureRow;
    ascending: boolean;
    nullsFirst: boolean;
  }[] = [];
  private count = Infinity;
  constructor(
    execute: Execute,
    exactCount = false,
    project?: (rows: FixtureRow[]) => Promise<Result<Data>>,
  ) {
    super();
    this.project = project;
    this.execute = execute;
    this.exactCount = exactCount;
  }
  eq(field: string, value: unknown) {
    if (field === "tenants.status") {
      this.filters.push(() => value === "active");

      return this;
    }

    return this.in(field, [value]);
  }
  neq(field: string, value: unknown) {
    const column = supported(field);
    const excluded = comparable(field, value);
    this.filters.push((row) => {
      const actual = comparable(field, row[column]);

      return actual !== null && excluded !== null && actual !== excluded;
    });

    return this;
  }
  in(field: string, values: unknown[]) {
    const column = supported(field);

    const allowed = new Set(
      values.flatMap((value) => {
        const key = comparable(field, value);

        return key === null ? [] : [key];
      }),
    );

    this.filters.push((row) => {
      const value = comparable(field, row[column]);

      return value !== null && allowed.has(value);
    });

    return this;
  }
  lte(field: string, upper: unknown) {
    const column = supported(field);
    const limit = comparable(field, upper);
    this.filters.push((row) => {
      const value = comparable(field, row[column]);

      return value !== null && limit !== null && value <= limit;
    });

    return this;
  }
  order(
    field: string,
    options: { ascending?: boolean; nullsFirst?: boolean } = {},
  ) {
    only(Object.keys(options), ["ascending", "nullsFirst"]);
    const ascending = options.ascending ?? true;
    this.orders.push({
      column: supported(field),
      ascending,
      nullsFirst: options.nullsFirst ?? !ascending,
    });

    return this;
  }
  limit(count: number) {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error("invalid ledger limit");
    }

    this.count = count;

    return this;
  }
  private derive<Next>(project: (rows: FixtureRow[]) => Promise<Result<Next>>) {
    const query = new LedgerQuery(this.execute, this.exactCount, project);
    query.filters.push(...this.filters);
    query.orders.push(...this.orders);
    query.count = this.count;

    return query;
  }
  select<Name extends string = "*">(value?: Name, ...options: unknown[]) {
    const selection = value ?? "*";

    if (options.length) {
      throw new UnsupportedLedgerQueryError("unmodelled ledger select options");
    }

    const stripped = selection
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "" && part !== "tenants!inner(status)");

    if (stripped.length !== 1 || stripped[0] !== "*") {
      for (const key of stripped) {
        supported(key);
      }
    }

    const selected = <Row extends Fields>(project: (row: FixtureRow) => Row) =>
      this.derive(async (rows) => ({ data: rows.map(project), error: null }));

    const choices = {
      get [selection](): LedgerQuery<Fields[]> {
        return selected((row) =>
          stripped.length && stripped[0] !== "*"
            ? Object.fromEntries(
                stripped.map((column) => [
                  column,
                  row[supported(column)] ?? null,
                ]),
              )
            : row,
        );
      },
      get "*"() {
        return selected(storedRow);
      },
      get "*, tenants!inner(status)"() {
        return selected(storedRow);
      },
      get id() {
        return selected(({ id }) => ({ id }));
      },
      get [historyColumns]() {
        return selected(historyRow);
      },
    };

    return choices[selection];
  }
  private one<Row extends Fields>(this: LedgerQuery<Row[]>, optional: boolean) {
    return this.derive<Row>(async (rows) => {
      const result = await this.project?.(rows);

      if (!result?.data) {
        return { data: null, error: result?.error ?? null };
      }

      const query = new StrictTableQuery(tableName, result.data).select();

      const { error } = await (optional ? query.maybeSingle() : query.single());

      return { data: error ? null : (result.data[0] ?? null), error };
    });
  }
  single<Row extends Fields>(this: LedgerQuery<Row[]>) {
    return this.one(false);
  }
  maybeSingle<Row extends Fields>(this: LedgerQuery<Row[]>) {
    return this.one(true);
  }
  protected async result(): Promise<Result<Data>> {
    const response = this.execute((row) =>
      this.filters.every((filter) => filter(row)),
    );

    if (!Array.isArray(response)) {
      return response;
    }

    const count = this.exactCount ? { count: response.length } : {};

    if (!this.project) {
      return { data: null, error: null, ...count };
    }

    const rows = response
      .sort((a, b) => {
        for (const { column, ascending, nullsFirst } of this.orders) {
          const left = comparable(column, a[column]);
          const right = comparable(column, b[column]);

          if (left === right) {
            continue;
          }

          if (left === null || right === null) {
            return (left === null) === nullsFirst ? -1 : 1;
          }

          return (left < right ? -1 : 1) * (ascending ? 1 : -1);
        }

        return 0;
      })
      .slice(0, this.count)
      .map((row) => ({ ...structuredClone(row) }));

    return { ...(await this.project(rows)), ...count };
  }
}
