export interface JsonText {
  readonly json: string;
}

export const decimalText = (cents: number): string => {
  const digits = String(Math.abs(cents)).padStart(3, "0");

  return `${cents < 0 ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
};

export const jsonText = (value: string | boolean): JsonText => ({
  json: JSON.stringify(value),
});

export const jsonAmount = (cents: number): JsonText => ({
  json: decimalText(cents),
});

export const jsonList = (items: readonly JsonText[]): JsonText => ({
  json: `[${items.map(({ json }) => json).join(",")}]`,
});

export const jsonRecord = (
  members: Readonly<Record<string, JsonText | null>>,
): JsonText => ({
  json: `{${Object.entries(members)
    .flatMap(([name, value]) =>
      value === null ? [] : [`${JSON.stringify(name)}:${value.json}`],
    )
    .join(",")}}`,
});

const DECIMAL = /^(?<sign>-?)(?<whole>\d{1,13})(?:\.(?<part>\d{1,2})0*)?$/u;

export const centsOf = (amount: number | string): number | null => {
  const found = DECIMAL.exec(String(amount))?.groups;

  if (found === undefined) {
    return null;
  }

  const cents = Number(`${found.whole}${(found.part ?? "").padEnd(2, "0")}`);

  return found.sign === "-" && cents !== 0 ? -cents : cents;
};
