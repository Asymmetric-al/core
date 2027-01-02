import { expect } from "vitest";

export type PayoutChange =
  | [string, string]
  | { fromCents: number; toCents: number };

const AMOUNT = /("(?:debit_|credit_)?amount\\*":\s*-?)(\d+)(?=\s*[,}])/gu;

export function replacePayoutValues(
  serialized: string,
  changes: PayoutChange[],
) {
  let text = serialized;

  for (const change of changes) {
    if (Array.isArray(change)) {
      const [from, to] = change;
      expect(text).toContain(from);
      text = text.replaceAll(from, to);
      continue;
    }

    const { fromCents, toCents } = change;

    const changed = text.replaceAll(
      AMOUNT,
      (whole, prefix: string, cents: string) =>
        cents === String(fromCents) ? `${prefix}${toCents}` : whole,
    );

    expect(changed, `Expected a payout amount of ${fromCents}`).not.toBe(text);
    text = changed;
  }

  return text;
}
