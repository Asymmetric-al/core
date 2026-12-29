import type { ProposedAs } from "./column-labels";
import { COMMON_HEADERS } from "./common-headers";
import type { CommonMeaning } from "./common-headers";
import type { PeopleField } from "./import-owners";

export type FieldToMatch = Pick<PeopleField, "key" | "kind" | "label">;

export interface MatchedField {
  readonly field: string;
  readonly as: ProposedAs;
}

interface Tier {
  readonly as: ProposedAs;
  readonly find: (
    header: string,
    fields: readonly FieldToMatch[],
  ) => readonly FieldToMatch[];
}

const LEAST_SHARED = 0.75;

export const templateKey = (text: string) =>
  text
    .replaceAll(/[\p{Cf}\p{Variation_Selector}]/gu, "")
    .normalize("NFKC")
    .replaceAll(/[İı]/gu, "i")
    .trim()
    .toLowerCase();

const plainName = (text: string) =>
  templateKey(text).replaceAll(/[^\p{L}\p{M}\p{N}]/gu, "");

const COMMON = new Map(
  COMMON_HEADERS.flatMap(({ headers, means }) =>
    headers.map((header) => [plainName(header), means] as const),
  ),
);

const isMeant = (means: CommonMeaning, { key, kind }: FieldToMatch) =>
  "key" in means ? means.key === key : means.kind === kind;

function pairsIn(name: string): Map<string, number> {
  const pairs = new Map<string, number>();
  const letters = [...name.matchAll(/./gsu)].map(([letter]) => letter);

  for (const [index, letter] of letters.slice(1).entries()) {
    const pair = `${letters[index]}${letter}`;
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }

  return pairs;
}

const countIn = (pairs: ReadonlyMap<string, number>) =>
  [...pairs.values()].reduce((sum, count) => sum + count, 0);

function sharedPart(left: string, right: string): number {
  const [first, second] = [pairsIn(left), pairsIn(right)];
  const all = countIn(first) + countIn(second);

  const shared = [...first].reduce(
    (sum, [pair, count]) => sum + Math.min(count, second.get(pair) ?? 0),
    0,
  );

  return all === 0 ? 0 : (2 * shared) / all;
}

function mostSimilar(header: string, fields: readonly FieldToMatch[]) {
  const name = plainName(header);

  const near = fields.map((field) => ({
    field,
    shared: sharedPart(name, plainName(field.label)),
  }));

  const most = Math.max(LEAST_SHARED, ...near.map(({ shared }) => shared));

  return near.flatMap(({ field, shared }) => (shared === most ? [field] : []));
}

const TIERS: readonly Tier[] = [
  {
    as: "same_name",
    find: (header, fields) => {
      const normalized = templateKey(header);

      const byKey = fields.filter(({ key, kind }) =>
        kind === "restriction"
          ? templateKey(key) === normalized
          : key === header.trim(),
      );

      return byKey.length > 0
        ? byKey
        : fields.filter(({ label }) => plainName(label) === plainName(header));
    },
  },
  {
    as: "suggested",
    find: (header, fields) => {
      const means = COMMON.get(plainName(header));

      return means === undefined
        ? []
        : fields.filter((field) => isMeant(means, field));
    },
  },
  { as: "suggested", find: mostSimilar },
];

interface MappingScope {
  readonly tenantId: string;
  readonly environment: string;
  readonly sourceId: string;
  readonly kind: string;
}

interface RememberedMatch {
  readonly current: MappingScope;
  readonly saved: MappingScope & {
    readonly headers: readonly string[];
    readonly fields: readonly (string | null)[];
  };
}

function appliesTo(
  headers: readonly string[],
  { current, saved }: RememberedMatch,
): boolean {
  return (
    current.tenantId === saved.tenantId &&
    current.environment === saved.environment &&
    current.sourceId !== "" &&
    current.sourceId === saved.sourceId &&
    current.kind === saved.kind &&
    headers.length === saved.fields.length &&
    headers.length === saved.headers.length &&
    headers.every((header, index) => header === saved.headers[index])
  );
}

export function matchHeaders(
  headers: readonly string[],
  fields: readonly FieldToMatch[],
  remembered?: RememberedMatch,
): readonly (MatchedField | undefined)[] {
  if (remembered !== undefined && appliesTo(headers, remembered)) {
    const known = new Set(fields.map(({ key }) => key));

    const uneditedTemplate =
      new Set(headers).size === headers.length &&
      headers.every((header) => known.has(header));

    if (!uneditedTemplate) {
      return remembered.saved.fields.map((field) =>
        field !== null && known.has(field)
          ? { field, as: "remembered" }
          : undefined,
      );
    }
  }

  const matches = new Map<number, MatchedField>();
  let open = fields;

  for (const { as, find } of TIERS) {
    for (const [place, header] of headers.entries()) {
      if (matches.has(place) || plainName(header) === "") {
        continue;
      }

      const [field, other] = find(header, open);

      if (field !== undefined && other === undefined) {
        matches.set(place, { field: field.key, as });
      }
    }

    const taken = new Set([...matches.values()].map((match) => match.field));

    open = fields.filter(({ key }) => !taken.has(key));
  }

  return headers.map((_, place) => matches.get(place));
}
