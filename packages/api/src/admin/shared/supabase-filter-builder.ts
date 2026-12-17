export type SupabaseColumn<TRow extends object> = Extract<keyof TRow, string>;

export type SupabaseFilterValue = string | number | boolean | null;

export interface SupabaseListResult<TRow extends object> {
  data: TRow[] | null;
  error: { message: string } | null;
}

export interface AdminSupabaseFilterBuilder<TRow extends object>
  extends
    PromiseLike<SupabaseListResult<TRow>>,
    AdminSupabaseFilterMethods<TRow, AdminSupabaseFilterBuilder<TRow>> {}

export type AdminSupabaseFluentFilterBuilder<
  TRow extends object,
  TSelf,
> = AdminSupabaseFilterMethods<TRow, TSelf>;

interface AdminSupabaseFilterMethods<TRow extends object, TSelf> {
  eq: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  neq: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  gt: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  lt: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  gte: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  lte: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  in: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    values: readonly NonNullable<TRow[ColumnName]>[],
  ) => TSelf;
  is: (column: SupabaseColumn<TRow>, value: null) => TSelf;
  not: (
    column: SupabaseColumn<TRow>,
    operator: string,
    value: SupabaseFilterValue,
  ) => TSelf;
  overlaps: <ColumnName extends SupabaseColumn<TRow>>(
    column: ColumnName,
    value: NonNullable<TRow[ColumnName]>,
  ) => TSelf;
  /**
   * Raw PostgREST OR filter expression, for example:
   * `name.ilike.%ada%,email.ilike.%ada%`.
   */
  or: (filters: string) => TSelf;
  order: (
    column: SupabaseColumn<TRow>,
    options?: {
      ascending?: boolean;
      nullsFirst?: boolean;
    },
  ) => TSelf;
  limit: (count: number) => TSelf;
}
