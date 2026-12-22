export const rowHelpers = `
type IsTyped<T> = 0 extends 1 & T ? false : true;
type Exact<A, B> =
  IsTyped<A> extends true
    ? (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2
      ? true
      : false
    : false;
type WrongFields<Row, Expected> =
  | Exclude<keyof Row, keyof Expected>
  | {
      [K in keyof Expected]: K extends keyof Row
        ? Exact<Row[K], Expected[K]> extends true
          ? never
          : K
        : K;
    }[keyof Expected];
type ExactRow<Row, Expected> =
  [WrongFields<Row, Expected>] extends [never] ? true : WrongFields<Row, Expected>;
`;

export const rowHelperSelfTests = `
export function negExactRowAnyField() {
  const bad: ExactRow<
    { amount: ReturnType<typeof JSON.parse> },
    { amount: number }
  > = true;
  return bad;
}

export function negExactRowAnyRow() {
  const bad: ExactRow<ReturnType<typeof JSON.parse>, { amount: number }> =
    true;
  return bad;
}

export function negExactRowWiderField() {
  const bad: ExactRow<{ status: string | null }, { status: string }> = true;
  return bad;
}
`;
