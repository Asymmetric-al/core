import {
  UnsupportedLedgerQueryError,
  comparable,
  only,
  supported,
  tableName,
} from "./workflow-ledger-rows";
import type { FixtureRow, Result } from "./workflow-ledger-rows";
import { StrictTableQuery } from "../fixtures/strict-table-client";

type Matcher = (row: FixtureRow) => boolean;

type Execute = (matches: Matcher) => FixtureRow[] | Result;

export class LedgerQuery extends Promise<Result> {
  static override get [Symbol.species]() {
    return Promise;
  }

  private readonly execute: Execute;
  private readonly exactCount: boolean;
  private readonly filters: Matcher[] = [];
  private readonly orders: {
    column: keyof FixtureRow;
    ascending: boolean;
    nullsFirst: boolean;
  }[] = [];
  private count = Infinity;
  private projection: string | null = null;
  private mode: "single" | "maybeSingle" | null = null;
  constructor(execute: Execute, exactCount = false) {
    super((resolve, reject) => {
      queueMicrotask(() => {
        this.result().then(resolve).catch(reject);
      });
    });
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
  select(selection = "*", ...options: unknown[]) {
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

    this.projection = stripped.length ? stripped.join(", ") : "*";

    return this;
  }
  single() {
    this.mode = "single";

    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";

    return this;
  }
  private async result(): Promise<Result> {
    const response = this.execute((row) =>
      this.filters.every((filter) => filter(row)),
    );

    if (!Array.isArray(response)) {
      return response;
    }

    const count = this.exactCount ? { count: response.length } : {};

    if (this.projection === null) {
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

    const query = new StrictTableQuery(tableName, rows).select(this.projection);
    const projected = this.mode ? await query[this.mode]() : await query;

    return { ...projected, ...count };
  }
}
