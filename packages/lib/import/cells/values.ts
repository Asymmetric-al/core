import { createBlankTest } from "./column";

export interface OptionChoice {
  readonly source: string;
  readonly optionId: string | null;
}

export interface OptionColumn {
  readonly column: number;
  readonly field: string;
  readonly optionIds: readonly string[];
  readonly choices: readonly OptionChoice[];
}

export function optionVariant(value: string): string {
  const compact = value
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("ς", "σ")
    .replaceAll(/\s/gu, "");

  return compact.replaceAll(/\p{P}/gu, "") || compact;
}

export function countOptionValues(
  values: Iterable<string>,
  blankTokens?: readonly string[],
) {
  const isBlank = createBlankTest(blankTokens);
  const groups = new Map<string, { source: string; rows: number }>();

  for (const source of values) {
    if (isBlank(source)) {
      continue;
    }

    const key = optionVariant(source);
    const known = groups.get(key);

    if (known) {
      known.rows += 1;
    } else {
      groups.set(key, { source, rows: 1 });
    }
  }

  return [...groups.values()];
}

export function createOptionReader({ optionIds, choices }: OptionColumn) {
  const allowed = new Set(optionIds.filter((id) => id.trim() !== ""));
  const byValue = new Map<string, string | null | undefined>();

  for (const { source, optionId } of choices) {
    const key = optionVariant(source);
    const conflict = byValue.has(key) && byValue.get(key) !== optionId;

    byValue.set(
      key,
      !conflict && (optionId === null || allowed.has(optionId))
        ? optionId
        : undefined,
    );
  }

  return (source: string) => byValue.get(optionVariant(source));
}
